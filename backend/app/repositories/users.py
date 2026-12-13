"""Accounts and sessions."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional, Tuple

from sqlalchemy import delete, select

from ..database.db import session_scope
from ..models import AuthSession, User


def count_users() -> int:
    with session_scope() as s:
        return len(list(s.scalars(select(User.id))))


def by_email(email: str) -> Optional[User]:
    with session_scope() as s:
        return s.scalars(select(User).where(User.email == email)).first()


def create(user_id: str, email: str, name: str, password_hash: str) -> User:
    with session_scope() as s:
        row = User(id=user_id, email=email, name=name, password_hash=password_hash)
        s.add(row)
        return row


def touch_login(user_id: str) -> None:
    with session_scope() as s:
        row = s.get(User, user_id)
        if row is not None:
            row.last_login_at = datetime.now(timezone.utc)


def add_session(token_hash: str, user_id: str, expires_at: datetime, user_agent: Optional[str]) -> None:
    with session_scope() as s:
        s.add(AuthSession(token_hash=token_hash, user_id=user_id, expires_at=expires_at, user_agent=user_agent))


def session_user(token_hash: str) -> Optional[Tuple[User, AuthSession]]:
    """The user and session for a token hash, or None when it is unknown or expired."""
    with session_scope() as s:
        sess = s.get(AuthSession, token_hash)
        if sess is None:
            return None
        expires = sess.expires_at if sess.expires_at.tzinfo else sess.expires_at.replace(tzinfo=timezone.utc)
        if expires <= datetime.now(timezone.utc):
            s.delete(sess)
            return None
        user = s.get(User, sess.user_id)
        return (user, sess) if user is not None else None


def delete_session(token_hash: str) -> None:
    with session_scope() as s:
        s.execute(delete(AuthSession).where(AuthSession.token_hash == token_hash))


def purge_expired() -> int:
    with session_scope() as s:
        result = s.execute(delete(AuthSession).where(AuthSession.expires_at <= datetime.now(timezone.utc)))
        return result.rowcount or 0
