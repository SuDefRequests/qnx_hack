"""SQLAlchemy ORM models (SQLite). Large traces live in data/runs/, not here."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class SchemaMigration(Base):
    __tablename__ = "schema_migrations"
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    applied_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Workspace(Base):
    """One robot project: its own specification history, runs and experiments."""
    __tablename__ = "workspaces"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    template: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # Archived workspaces are hidden; their traces stay on disk unchanged.
    archived_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class Specification(Base):
    __tablename__ = "specifications"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    workspace_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    version: Mapped[int] = mapped_column(Integer, index=True)
    machine: Mapped[str] = mapped_column(String(64))
    spec_hash: Mapped[str] = mapped_column(String(64), index=True)
    yaml_text: Mapped[str] = mapped_column(Text)
    canonical_json: Mapped[str] = mapped_column(Text)
    is_current: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Compilation(Base):
    __tablename__ = "compilations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    spec_id: Mapped[Optional[int]] = mapped_column(ForeignKey("specifications.id"), nullable=True)
    spec_hash: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    ok: Mapped[bool] = mapped_column(Boolean)
    diagnostics_json: Mapped[str] = mapped_column(Text, default="[]")
    stages_json: Mapped[str] = mapped_column(Text, default="[]")
    artifact_dir: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    artifact_hashes_json: Mapped[str] = mapped_column(Text, default="{}")
    duration_ms: Mapped[float] = mapped_column(Float, default=0.0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Build(Base):
    __tablename__ = "builds"
    id: Mapped[str] = mapped_column(String(48), primary_key=True)  # build id
    kind: Mapped[str] = mapped_column(String(16))  # qnx | host_check
    spec_hash: Mapped[str] = mapped_column(String(64), index=True)
    compile_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    status: Mapped[str] = mapped_column(String(16))  # RUNNING | SUCCEEDED | FAILED | UNAVAILABLE
    exit_code: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    variant: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    output_dir: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    log_path: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    artifacts_json: Mapped[str] = mapped_column(Text, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class Deployment(Base):
    __tablename__ = "deployments"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    build_id: Mapped[str] = mapped_column(String(48), index=True)
    spec_hash: Mapped[str] = mapped_column(String(64))
    target: Mapped[str] = mapped_column(String(300))
    status: Mapped[str] = mapped_column(String(16))  # SUCCEEDED | FAILED | UNAVAILABLE
    log: Mapped[str] = mapped_column(Text, default="")
    verified_hello: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Run(Base):
    __tablename__ = "runs"
    run_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    label: Mapped[str] = mapped_column(String(200))
    scenario: Mapped[str] = mapped_column(String(32), index=True)
    kind: Mapped[str] = mapped_column(String(16), index=True)  # run | replay | fork
    mode: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16), index=True)
    spec_hash: Mapped[str] = mapped_column(String(64), index=True)
    build_id: Mapped[str] = mapped_column(String(48))
    parent_run_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    fork_tick: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    experiment_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    faults_json: Mapped[str] = mapped_column(Text, default="[]")
    trace_complete: Mapped[bool] = mapped_column(Boolean, default=False)
    goal_reached: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    metrics_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class Experiment(Base):
    __tablename__ = "experiments"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    workspace_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200))
    parent_run_id: Mapped[str] = mapped_column(String(36), index=True)
    child_run_id: Mapped[str] = mapped_column(String(36), index=True)
    requested_fork_tick: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    checkpoint_tick: Mapped[int] = mapped_column(Integer)
    patch_json: Mapped[str] = mapped_column(Text)
    original_faults_json: Mapped[str] = mapped_column(Text)
    modified_faults_json: Mapped[str] = mapped_column(Text)
    spec_hash: Mapped[str] = mapped_column(String(64))
    build_id: Mapped[str] = mapped_column(String(48))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class ReplayResult(Base):
    __tablename__ = "replays"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    source_run_id: Mapped[str] = mapped_column(String(36), index=True)
    replay_run_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    status: Mapped[str] = mapped_column(String(16))  # COMPLETED | FAILED | UNAVAILABLE
    mode: Mapped[str] = mapped_column(String(16))
    total_ticks: Mapped[int] = mapped_column(Integer, default=0)
    matching_ticks: Mapped[int] = mapped_column(Integer, default=0)
    mismatching_ticks: Mapped[int] = mapped_column(Integer, default=0)
    first_mismatch_tick: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    transport_errors: Mapped[int] = mapped_column(Integer, default=0)
    details_json: Mapped[str] = mapped_column(Text, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)


class User(Base):
    """A person who can sign in to Studio. Passwords are stored only as salted PBKDF2 hashes."""
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    email: Mapped[str] = mapped_column(String(254), unique=True, index=True)  # always lower-case
    name: Mapped[str] = mapped_column(String(80))
    password_hash: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_login_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class AuthSession(Base):
    """A signed-in session. Only the SHA-256 of the bearer token is stored, never the token."""
    __tablename__ = "auth_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    user_agent: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
