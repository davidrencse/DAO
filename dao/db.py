from datetime import datetime, timezone
from uuid import NAMESPACE_URL, uuid5, uuid4

from sqlalchemy import JSON, Float, ForeignKey, Integer, String, UniqueConstraint, create_engine, event
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker
from sqlalchemy.pool import StaticPool


def now():
    return datetime.now(timezone.utc)


def stamp():
    return now().isoformat()


def stable(kind: str, key: str):
    return str(uuid5(NAMESPACE_URL, f'dao:{kind}:{key}'))


class Base(DeclarativeBase):
    pass


class Entity(Base):
    __tablename__ = 'entities'
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    university_id: Mapped[str] = mapped_column(String(36), index=True)
    kind: Mapped[str] = mapped_column(String(40), index=True)
    name: Mapped[str] = mapped_column(String(300))
    parent_id: Mapped[str | None] = mapped_column(ForeignKey('entities.id'), nullable=True)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    timezone: Mapped[str] = mapped_column(String(80), default='America/New_York')
    aliases: Mapped[list] = mapped_column(JSON, default=list)
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    provenance: Mapped[dict] = mapped_column(JSON, default=dict)


class Record(Base):
    __tablename__ = 'records'
    __table_args__ = (UniqueConstraint('kind', 'source_id', 'external_id'),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    university_id: Mapped[str] = mapped_column(String(36), index=True)
    entity_id: Mapped[str | None] = mapped_column(ForeignKey('entities.id'), nullable=True, index=True)
    kind: Mapped[str] = mapped_column(String(40), index=True)
    source_id: Mapped[str] = mapped_column(String(100), index=True)
    external_id: Mapped[str] = mapped_column(String(300))
    payload: Mapped[dict] = mapped_column(JSON)
    source_url: Mapped[str] = mapped_column(String(2000))
    retrieved_at: Mapped[str] = mapped_column(String(40))
    expires_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    verification: Mapped[str] = mapped_column(String(30), default='unverified')
    fingerprint: Mapped[str] = mapped_column(String(64), default='')


class Student(Base):
    __tablename__ = 'students'
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    university_id: Mapped[str] = mapped_column(String(36))
    preferences: Mapped[dict] = mapped_column(JSON, default=dict)
    token_hash: Mapped[str] = mapped_column(String(64), default='')
    updated_at: Mapped[str] = mapped_column(String(40), default=stamp)


class Commitment(Base):
    __tablename__ = 'commitments'
    __table_args__ = (UniqueConstraint('student_id', 'external_id'),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    student_id: Mapped[str] = mapped_column(ForeignKey('students.id'), index=True)
    external_id: Mapped[str] = mapped_column(String(300))
    payload: Mapped[dict] = mapped_column(JSON)
    provenance: Mapped[dict] = mapped_column(JSON)


class Task(Base):
    __tablename__ = 'tasks'
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    student_id: Mapped[str] = mapped_column(ForeignKey('students.id'), index=True)
    payload: Mapped[dict] = mapped_column(JSON)


class Feedback(Base):
    __tablename__ = 'feedback'
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    student_id: Mapped[str] = mapped_column(ForeignKey('students.id'), index=True)
    signal: Mapped[str] = mapped_column(String(30))
    category: Mapped[str] = mapped_column(String(50))
    consent: Mapped[bool]
    created_at: Mapped[str] = mapped_column(String(40), default=stamp)


class Reservation(Base):
    __tablename__ = 'reservations'
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    student_id: Mapped[str] = mapped_column(ForeignKey('students.id'), index=True)
    idempotency_key: Mapped[str] = mapped_column(String(100), unique=True)
    state: Mapped[str] = mapped_column(String(40))
    payload: Mapped[dict] = mapped_column(JSON)
    authorization_hash: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[str] = mapped_column(String(40))
    updated_at: Mapped[str] = mapped_column(String(40), default=stamp)


class Artifact(Base):
    __tablename__ = 'artifacts'
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    kind: Mapped[str] = mapped_column(String(40), index=True)
    state: Mapped[str] = mapped_column(String(40))
    payload: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(String(40), default=stamp)


class SourceState(Base):
    __tablename__ = 'source_state'
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    state: Mapped[str] = mapped_column(String(40), default='unknown')
    last_attempt: Mapped[str | None] = mapped_column(String(40), nullable=True)
    last_success: Mapped[str | None] = mapped_column(String(40), nullable=True)
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    count: Mapped[int] = mapped_column(Integer, default=0)


class Quota(Base):
    __tablename__ = 'provider_quota'
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    units: Mapped[int] = mapped_column(Integer, default=0)


def database(url):
    kwargs = {'connect_args': {'check_same_thread': False}} if url.startswith('sqlite') else {}
    if url in ('sqlite://', 'sqlite:///:memory:'):
        kwargs['poolclass'] = StaticPool
    engine = create_engine(url, **kwargs)
    if url.startswith('sqlite'):
        @event.listens_for(engine, 'connect')
        def configure(connection, _):
            connection.execute('PRAGMA foreign_keys=ON')
            connection.execute('PRAGMA busy_timeout=5000')
    Base.metadata.create_all(engine)
    return engine, sessionmaker(engine, expire_on_commit=False)
