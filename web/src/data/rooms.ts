import type { Building, Sourced } from './types'
import type { IndoorModel } from './indoor'
import { bookableLabel } from './interior'
import { getStudyRooms } from './api'

export type RoomSlot = { start: string; end: string; free: boolean }
export type RoomAvailability = { roomId: string; label: string; level: number; capacity: number | null; slots: RoomSlot[] }

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 4294967295 }

export async function getRoomAvailability(b: Building, interior: IndoorModel | null, day: Date): Promise<Sourced<RoomAvailability[]>> {
  if (b.facilityId) {
    const start = new Date(day); start.setMinutes(start.getMinutes() < 30 ? 30 : 60, 0, 0)
    const live = await getStudyRooms(b.facilityId, start, new Date(start.getTime() + 60 * 60000))
    if (live && (live.rooms.length || live.room_catalog?.length || live.status !== 'unknown' || live.reason)) {
      const freeIds = new Set(live.rooms.map((r) => r.id))
      const catalog = live.room_catalog?.length ? live.room_catalog : live.rooms
      const data = catalog.map((r) => ({ roomId: r.id, label: r.name ?? `Room ${r.id}`, level: 0, capacity: r.capacity ?? null, slots: [{ start: start.toISOString(), end: new Date(start.getTime() + 3600000).toISOString(), free: freeIds.has(r.id) }] }))
      if (data.length) return { data, status: live.rooms.length ? 'verified' : 'unavailable', source: live.reason ?? 'NYU LibCal via DAO backend', note: live.source_url }
      if (live.reason) return { data: [], status: 'unavailable', source: live.reason, note: live.source_url }
    }
  }
  const label = bookableLabel(b)
  if (!interior || !label) return { data: [], status: 'unavailable', source: 'No bookable spaces known for this building' }
  const rooms = interior.nodes.filter((n) => n.kind === 'room' && n.label?.startsWith(label)).slice(0, 8)
  const start = new Date(day); start.setMinutes(0, 0, 0)
  const data = rooms.map((r) => ({
    roomId: r.id, label: r.label!, level: r.level, capacity: 4 + Math.round(hash(r.id) * 6),
    slots: Array.from({ length: 8 }, (_, i) => {
      const a = new Date(start.getTime() + i * 30 * 60000), e = new Date(a.getTime() + 30 * 60000)
      return { start: a.toISOString(), end: e.toISOString(), free: hash(r.id + i + a.getHours()) > 0.45 }
    }),
  }))
  return { data, status: 'simulated', source: 'Simulated availability on illustrative rooms — connect the backend LibCal adapter for real bookings' }
}
