"""SQLite engine, sessions and a small versioned migration runner."""

from __future__ import annotations

import logging
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator, List, Optional, Tuple

from sqlalchemy import create_engine, event, inspect, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from ..models import Base, SchemaMigration

log = logging.getLogger("aion.db")

_engine: Optional[Engine] = None
_Session: Optional[sessionmaker] = None


def _migration_1(engine: Engine) -> None:
    """Initial schema."""
    Base.metadata.create_all(engine)


DEFAULT_WORKSPACE_ID = "default"


def _migration_2(engine: Engine) -> None:
    """Workspaces: each spec history, run and experiment belongs to one workspace.
    Rows recorded before workspaces existed are assigned to the default workspace."""
    from sqlalchemy import text

    from ..models import Workspace

    Workspace.__table__.create(engine, checkfirst=True)
    with engine.begin() as conn:
        for table in ("specifications", "runs", "experiments"):
            columns = {c["name"] for c in inspect(conn).get_columns(table)}
            if "workspace_id" not in columns:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN workspace_id VARCHAR(36)"))
                conn.execute(text(f"CREATE INDEX IF NOT EXISTS ix_{table}_workspace_id ON {table} (workspace_id)"))
        has_any = conn.execute(text("SELECT COUNT(*) FROM workspaces")).scalar()
        if not has_any:
            conn.execute(
                text("INSERT INTO workspaces (id, name, template, is_active, created_at) "
                     "VALUES (:id, :name, NULL, 1, CURRENT_TIMESTAMP)"),
                {"id": DEFAULT_WORKSPACE_ID, "name": "Warehouse Robotics"},
            )
        for table in ("specifications", "runs", "experiments"):
            conn.execute(text(f"UPDATE {table} SET workspace_id = :id WHERE workspace_id IS NULL"),
                         {"id": DEFAULT_WORKSPACE_ID})


def _migration_3(engine: Engine) -> None:
    """Accounts and sessions for Studio sign-in."""
    from ..models import AuthSession, User

    User.__table__.create(engine, checkfirst=True)
    AuthSession.__table__.create(engine, checkfirst=True)


# Append (version, name, fn) to evolve the schema; never edit applied entries.
MIGRATIONS: List[Tuple[int, str, Callable[[Engine], None]]] = [
    (1, "initial_schema", _migration_1),
    (2, "workspaces", _migration_2),
    (3, "auth", _migration_3),
]


def init_db(db_path: Path) -> Engine:
    global _engine, _Session
    db_path.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(f"sqlite:///{db_path}", future=True, connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _pragmas(dbapi_conn, _record):  # pragma: no cover - trivial
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA busy_timeout=5000")
        cur.close()

    SchemaMigration.__table__.create(engine, checkfirst=True)
    _Session = sessionmaker(bind=engine, expire_on_commit=False, future=True)
    with _Session() as s:
        applied = {m.version for m in s.scalars(select(SchemaMigration))}
    for version, name, fn in MIGRATIONS:
        if version in applied:
            continue
        log.info("applying migration %s %s", version, name)
        fn(engine)
        with _Session.begin() as s:
            s.add(SchemaMigration(version=version, name=name))
    _engine = engine
    return engine


def tables(engine: Engine) -> List[str]:
    return sorted(inspect(engine).get_table_names())


@contextmanager
def session_scope() -> Iterator[Session]:
    """Transaction per unit of work: commit on success, roll back on error."""
    if _Session is None:
        raise RuntimeError("database not initialised")
    session = _Session()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
