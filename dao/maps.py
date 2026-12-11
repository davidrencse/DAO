import asyncio
import math
from datetime import datetime

import httpx
from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from .db import Entity, Quota, now


class MapsUnavailable(Exception):
    pass


class GoogleMaps:
    def __init__(self, settings, sessions):
        self.settings, self.sessions = settings, sessions
        self.lock = asyncio.Lock()

    def consume(self, units):
        if not self.settings.maps_key:
            raise MapsUnavailable('Google Maps credentials unavailable')
        ident = 'google:' + now().date().isoformat()
        limit = min(self.settings.maps_daily_units, int(self.settings.maps_daily_budget / self.settings.maps_unit_cost)) if self.settings.maps_unit_cost > 0 else 0
        with self.sessions() as session:
            insert = sqlite_insert if session.bind.dialect.name == 'sqlite' else pg_insert
            session.execute(insert(Quota).values(id=ident, units=0).on_conflict_do_nothing(index_elements=['id']))
            changed = session.execute(update(Quota).where(Quota.id == ident, Quota.units + units <= limit).values(units=Quota.units + units)).rowcount
            if not changed:
                session.rollback()
                raise MapsUnavailable('Configured Maps quota or conservative cost allowance exhausted')
            session.commit()

    async def request(self, method, url, *, mask=None, units=1, body=None, params=None):
        async with self.lock:
            self.consume(units)
        headers = {'X-Goog-Api-Key': self.settings.maps_key}
        if mask:
            headers['X-Goog-FieldMask'] = mask
        try:
            async with httpx.AsyncClient(timeout=12) as client:
                response = await client.request(method, url, json=body, params=params, headers=headers)
                response.raise_for_status()
                return response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise MapsUnavailable('Google Maps upstream request failed') from error

    async def places(self, query):
        return await self.request('POST', 'https://places.googleapis.com/v1/places:searchText', mask='places.id,places.displayName,places.formattedAddress,places.location', body={'textQuery': query, 'pageSize': 10})

    async def details(self, place_id):
        if not place_id.replace('_', '').replace('-', '').isalnum():
            raise ValueError('Invalid place ID')
        return await self.request('GET', f'https://places.googleapis.com/v1/places/{place_id}', mask='id,displayName,location,regularOpeningHours,currentOpeningHours,businessStatus,googleMapsUri,attributions')

    async def geocode(self, address):
        result = await self.request('GET', 'https://maps.googleapis.com/maps/api/geocode/json', params={'address': address, 'key': self.settings.maps_key})
        if result.get('status') not in ('OK','ZERO_RESULTS'):
            raise MapsUnavailable('Google Geocoding unavailable: '+str(result.get('status','UNKNOWN_ERROR')))
        return result

    async def matrix(self, origins, destinations, mode='WALK', departure=None):
        if not origins or not destinations or len(origins) * len(destinations) > 100:
            raise ValueError('Matrix must contain between 1 and 100 elements')
        def waypoint(coordinate):
            return {'waypoint': {'location': {'latLng': {'latitude': coordinate[0], 'longitude': coordinate[1]}}}}
        body = {'origins': [waypoint(c) for c in origins], 'destinations': [waypoint(c) for c in destinations], 'travelMode': mode}
        if departure and mode == 'TRANSIT':
            body['departureTime'] = departure.isoformat()
        data = await self.request('POST', 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', mask='originIndex,destinationIndex,status,condition,distanceMeters,duration', units=len(origins)*len(destinations), body=body)
        return data

    async def between(self, session, origin_id, destination_id, mode='WALK', departure=None):
        origin, destination = session.get(Entity, origin_id), session.get(Entity, destination_id)
        if not origin or not destination:
            raise ValueError('Unknown travel facility')
        if origin_id == destination_id:
            return {'duration_seconds': 0, 'distance_meters': 0, 'status': 'measured', 'provider': 'same_location', 'mode': mode, 'reason': None}
        base = {'duration_seconds': None, 'distance_meters': None, 'status': 'unknown', 'provider': 'unavailable', 'mode': mode, 'reason': None}
        if any(v is None for v in (origin.latitude, origin.longitude, destination.latitude, destination.longitude)):
            return {**base, 'reason': 'Coordinates unavailable'}
        try:
            result = await self.matrix([(origin.latitude, origin.longitude)], [(destination.latitude, destination.longitude)], mode, departure)
            item = result[0]
            if item.get('status', {}).get('code', 0) or item.get('condition') != 'ROUTE_EXISTS':
                return {**base, 'reason': 'No route returned by Google'}
            return {**base, 'duration_seconds': math.ceil(float(item['duration'].removesuffix('s'))), 'distance_meters': item.get('distanceMeters', 0), 'status': 'estimated' if 'estimated' in (origin.details.get('coordinate_status'), destination.details.get('coordinate_status')) else 'predicted', 'provider': 'google_routes', 'attribution': 'Google Maps', 'reason': 'Seed coordinates are approximate' if origin.details.get('coordinate_status') == 'estimated' else None}
        except MapsUnavailable as error:
            reason = str(error)
        if mode != 'WALK' or origin.parent_id != destination.parent_id:
            return {**base, 'reason': reason + '; transit/cross-campus routing requires an authoritative route'}
        lat1, lat2 = math.radians(origin.latitude), math.radians(destination.latitude)
        dlat, dlon = lat2-lat1, math.radians(destination.longitude-origin.longitude)
        distance = 6371000 * 2 * math.asin(math.sqrt(math.sin(dlat/2)**2 + math.cos(lat1)*math.cos(lat2)*math.sin(dlon/2)**2)) * 1.4
        return {**base, 'duration_seconds': math.ceil(distance/1.1), 'distance_meters': math.ceil(distance), 'status': 'estimated', 'provider': 'geodesic_development_estimate', 'reason': reason + '; approximate coordinates and street detour factor; route not verified'}
