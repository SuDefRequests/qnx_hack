"""Sign-up, sign-in and session tokens.

Passwords are hashed with salted PBKDF2-HMAC-SHA256 and compared in constant time. A session token is
256 random bits handed to the browser once; only its SHA-256 is stored, so a leaked database cannot be
replayed as live sessions. Failed sign-ins are throttled per address to slow guessing.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional, Tuple

from ..config import Settings
from ..errors import BadRequest, Conflict, TooManyRequests, Unauthorized, ValidationFailed
from ..models import User
from ..repositories import users as repo

EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]{1,64}@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,24}$")
MIN_PASSWORD = 8
MAX_PASSWORD = 128
MAX_FAILURES = 5
LOCK_SECONDS = 60
FAILURE_WINDOW_SECONDS = 15 * 60


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")


def hash_password(password: str, iterations: int) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, iterations, salt_b64, digest_b64 = stored.split("$")
        if scheme != "pbkdf2_sha256":
            return False
        expected = base64.b64decode(digest_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), base64.b64decode(salt_b64), int(iterations))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(expected, actual)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def public_user(user: User) -> dict:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


class AuthService:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._failures: Dict[str, Tuple[int, float, float]] = {}  # key -> (count, first_failure, locked_until)
        self._lock = threading.Lock()
        # Verified against when the email is unknown, so timing does not reveal which emails exist.
        self._decoy = hash_password(secrets.token_urlsafe(12), settings.password_iterations)

    # ---- validation -------------------------------------------------
    @staticmethod
    def normalize_email(email: str) -> str:
        return (email or "").strip().lower()

    def _validate_signup(self, name: str, email: str, password: str) -> Tuple[str, str]:
        problems = []
        name = " ".join((name or "").split())
        if not 1 <= len(name) <= 80:
            problems.append({"field": "name", "message": "Enter your name (up to 80 characters)."})
        email = self.normalize_email(email)
        if len(email) > 254 or not EMAIL_RE.match(email):
            problems.append({"field": "email", "message": "Enter a valid email address."})
        if len(password or "") < MIN_PASSWORD:
            problems.append({"field": "password", "message": f"Use at least {MIN_PASSWORD} characters."})
        elif len(password) > MAX_PASSWORD:
            problems.append({"field": "password", "message": f"Use at most {MAX_PASSWORD} characters."})
        elif password.strip() == "" or password.lower() in {"password", "12345678", "qwertyui", "password1"}:
            problems.append({"field": "password", "message": "Choose a password that is harder to guess."})
        if problems:
            raise ValidationFailed("Please correct the highlighted fields.", problems)
        return name, email

    # ---- throttling -------------------------------------------------
    def _check_throttle(self, key: str) -> None:
        with self._lock:
            entry = self._failures.get(key)
            if entry and entry[2] > time.time():
                wait = int(entry[2] - time.time()) + 1
                raise TooManyRequests(f"Too many failed sign-in attempts. Try again in {wait} seconds.", {"retry_after": wait})

    def _record_failure(self, key: str) -> None:
        now = time.time()
        with self._lock:
            count, first, _ = self._failures.get(key, (0, now, 0.0))
            if now - first > FAILURE_WINDOW_SECONDS:
                count, first = 0, now
            count += 1
            self._failures[key] = (count, first, now + LOCK_SECONDS if count >= MAX_FAILURES else 0.0)

    def _clear_failures(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)

    # ---- operations -------------------------------------------------
    def _open_session(self, user: User, user_agent: Optional[str]) -> dict:
        token = secrets.token_urlsafe(32)
        expires = datetime.now(timezone.utc) + timedelta(days=self.settings.auth_session_days)
        repo.add_session(token_hash(token), user.id, expires, (user_agent or "")[:200] or None)
        return {"user": public_user(user), "token": token, "expires_at": expires.isoformat()}

    def signup(self, name: str, email: str, password: str, user_agent: Optional[str] = None) -> dict:
        if not self.settings.auth_allow_signup:
            raise BadRequest("Sign-up is disabled on this host. Ask an administrator for an account.", code="signup_disabled")
        name, email = self._validate_signup(name, email, password)
        if repo.by_email(email) is not None:
            raise Conflict("An account with this email already exists. Sign in instead.", code="email_taken")
        user = repo.create(str(uuid.uuid4()), email, name, hash_password(password, self.settings.password_iterations))
        repo.touch_login(user.id)
        return self._open_session(user, user_agent)

    def login(self, email: str, password: str, client_key: str, user_agent: Optional[str] = None) -> dict:
        email = self.normalize_email(email)
        key = f"{client_key}|{email}"
        self._check_throttle(key)
        user = repo.by_email(email) if email and len(password or "") <= MAX_PASSWORD else None
        ok = verify_password(password or "", user.password_hash if user else self._decoy)
        if user is None or not ok:
            self._record_failure(key)
            raise Unauthorized("Invalid email or password.", code="invalid_credentials")
        self._clear_failures(key)
        repo.touch_login(user.id)
        return self._open_session(user, user_agent)

    def authenticate(self, token: Optional[str]) -> Optional[Tuple[User, datetime]]:
        if not token or len(token) > 200:
            return None
        found = repo.session_user(token_hash(token))
        if found is None:
            return None
        user, sess = found
        expires = sess.expires_at if sess.expires_at.tzinfo else sess.expires_at.replace(tzinfo=timezone.utc)
        return user, expires

    def logout(self, token: Optional[str]) -> None:
        if token:
            repo.delete_session(token_hash(token))
