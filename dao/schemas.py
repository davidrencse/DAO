from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)


class Interval(Strict):
    start: datetime
    end: datetime

    @field_validator('start', 'end')
    @classmethod
    def aware(cls, value):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError('Timezone offset required')
        return value

    @model_validator(mode='after')
    def ordered(self):
        if self.end.timestamp() <= self.start.timestamp():
            raise ValueError('end must be after start')
        return self


class ClassMeeting(Interval):
    kind: Literal['class', 'meeting', 'personal'] = 'class'
    external_id: str = Field(min_length=1, max_length=300)
    title: str = Field(min_length=1, max_length=300)
    course_id: str | None = None
    facility_id: str | None = None
    location: str | None = None
    timezone: str = 'America/New_York'
    rrule: str | None = Field(default=None, max_length=500)
    exceptions: list[datetime] = Field(default_factory=list, max_length=200)
    additions: list[datetime] = Field(default_factory=list, max_length=200)
    status: Literal['confirmed', 'cancelled'] = 'confirmed'

    @field_validator('timezone')
    @classmethod
    def valid_zone(cls, value):
        try:
            ZoneInfo(value)
        except ZoneInfoNotFoundError as error:
            raise ValueError('Unknown IANA timezone') from error
        return value


    @model_validator(mode='after')
    def bounded_recurrence(self):
        if any(value.tzinfo is None for value in self.exceptions+self.additions):
            raise ValueError('Recurrence exceptions and additions require timezone offsets')
        if self.rrule:
            from dateutil.rrule import rrulestr
            rule = rrulestr(self.rrule, dtstart=self.start.astimezone(ZoneInfo(self.timezone)))
            if not hasattr(rule, '_freq') or rule._freq > 3 or (rule._count is not None and rule._count > 10000):
                raise ValueError('Only bounded daily, weekly, monthly, or yearly academic recurrence is supported')
        return self


class ClassImport(Strict):
    format: Literal['json', 'csv', 'ics', 'text', 'pdf']
    content: str = Field(max_length=2_000_000)
    timezone: str = 'America/New_York'
    accept_unambiguous_only: bool = False


class Preferences(Strict):
    preferred_study_locations: list[str] = Field(default_factory=list, max_length=30)
    preferred_gym_locations: list[str] = Field(default_factory=list, max_length=30)
    workout_hours: list[int] = Field(default_factory=lambda: [8, 17], max_length=24)
    meal_hours: list[int] = Field(default_factory=lambda: [12, 18], max_length=24)
    interests: list[str] = Field(default_factory=list, max_length=30)
    max_walking_meters: int = Field(default=2500, ge=0, le=30000)
    congestion_tolerance: float = Field(default=.6, ge=0, le=1)
    study_minutes: int = Field(default=60, ge=15, le=240)
    transport_modes: list[Literal['WALK', 'TRANSIT']] = Field(default_factory=lambda: ['WALK'])
    flexibility_minutes: int = Field(default=30, ge=0, le=180)
    academic_priority: float = Field(default=1, ge=0, le=5)
    category_weights: dict[str, float] = Field(default_factory=dict)
    eligibility: list[str] = Field(default_factory=lambda: ['nyu_student'])
    external_training_consent: bool = False

    @field_validator('workout_hours', 'meal_hours')
    @classmethod
    def hours(cls, values):
        if any(v < 0 or v > 23 for v in values):
            raise ValueError('hours must be between 0 and 23')
        return values


class ActivityRequest(Strict):
    id: str = Field(min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=300)
    kind: Literal['study', 'gym', 'meal', 'event', 'lab', 'break']
    duration_minutes: int = Field(ge=5, le=480)
    facility_ids: list[str] = Field(default_factory=list, max_length=12)
    earliest: datetime | None = None
    latest: datetime | None = None
    deadline: datetime | None = None
    required: bool = False
    reservation_id: str | None = None
    requires_reservation: bool = False
    eligibility: list[str] = Field(default_factory=list)
    event_id: str | None = None
    priority: int = Field(default=5, ge=1, le=100)

    @field_validator('earliest', 'latest', 'deadline')
    @classmethod
    def aware(cls, value):
        if value is not None and value.tzinfo is None:
            raise ValueError('Timezone offset required')
        return value


class DayRequest(Strict):
    date: date
    timezone: str = 'America/New_York'
    day_start: int = Field(default=8, ge=0, le=23)
    day_end: int = Field(default=22, ge=1, le=24)
    activities: list[ActivityRequest] = Field(default_factory=list, max_length=15)
    task_ids: list[str] = Field(default_factory=list, max_length=15)
    default_task_minutes: int | None = Field(default=None, ge=5, le=480)
    alternatives: int = Field(default=3, ge=1, le=5)
    transition_buffer_minutes: int = Field(default=5, ge=0, le=60)
    travel_mode: Literal['WALK', 'TRANSIT'] = 'WALK'
    allow_estimated_travel: bool = False
    allow_simulated_forecasts: bool = True
    use_default_activities: bool = True
    origin_facility_id: str | None = None

    @model_validator(mode='after')
    def valid(self):
        try:
            ZoneInfo(self.timezone)
        except ZoneInfoNotFoundError as error:
            raise ValueError('Unknown IANA timezone') from error
        if self.day_end <= self.day_start:
            raise ValueError('day_end must exceed day_start')
        if len({a.id for a in self.activities}) != len(self.activities):
            raise ValueError('Activity IDs must be unique')
        if len(set(self.task_ids)) != len(self.task_ids) or len(self.activities)+len(self.task_ids)>15:
            raise ValueError('Select at most 15 distinct tasks and activities in total')
        return self


class FeedbackIn(Strict):
    signal: Literal['accepted', 'rejected', 'rescheduled', 'selected_alternative', 'completed']
    category: Literal['engineering', 'cybersecurity', 'artificial_intelligence', 'entrepreneurship', 'networking', 'fitness', 'sports', 'research', 'arts', 'social', 'study']
    consent: bool = False


class ObservationIn(Strict):
    facility_id: str
    observed_at: datetime
    occupancy_fraction: float = Field(ge=0, le=1)
    sample_size: int = Field(default=1, ge=1, le=1000)
    measurement: Literal['user_report', 'sensor'] = 'user_report'

    @field_validator('observed_at')
    @classmethod
    def aware(cls, value):
        if value.tzinfo is None:
            raise ValueError('Timezone offset required')
        return value


class TravelRequest(Strict):
    origin_id: str
    destination_id: str
    mode: Literal['WALK', 'TRANSIT'] = 'WALK'
    departure: datetime | None = None

    @field_validator('departure')
    @classmethod
    def aware(cls, value):
        if value and value.tzinfo is None:
            raise ValueError('Timezone offset required')
        return value


class PrepareReservation(Interval):
    facility_id: str
    room_id: str
    attendees: int = Field(default=2, ge=1, le=100)
    idempotency_key: str = Field(min_length=8, max_length=100)


class ConfirmReservation(Strict):
    authorization_token: str = Field(min_length=20, max_length=200)
    explicitly_authorized: bool


class QuickPlanRequest(Strict):
    date: date
    activities: list[ActivityRequest] = Field(default_factory=list, max_length=11)


class SimulateClosureRequest(Strict):
    date: date
    schedule_id: str
    alternative_index: int = Field(default=0, ge=0, le=4)


class ReplanRequest(Strict):
    day: DayRequest
    previous_schedule_id: str
    previous_alternative_index: int = Field(default=0, ge=0, le=4)
    reasons: list[Literal['closure', 'congestion', 'room_change', 'event_cancelled', 'transport_delay', 'student_change', 'new_event']]
