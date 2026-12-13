"""Studio accounts: sign-up, sign-in, sessions, throttling and optional enforcement."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import create_app

GOOD = {"name": "Ada Lovelace", "email": "Ada@Example.com", "password": "correct horse battery"}


@pytest.fixture
def auth_settings(settings):
    settings.password_iterations = 1000  # fast hashing for tests
    return settings


@pytest.fixture
def api(auth_settings):
    with TestClient(create_app(auth_settings)) as c:
        yield c


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def test_signup_login_me_logout(api):
    r = api.post("/auth/signup", json=GOOD)
    assert r.status_code == 201
    body = r.json()
    assert body["user"]["email"] == "ada@example.com"  # normalised
    assert "password" not in str(body).lower().replace("password_hash", "")
    token = body["token"]

    me = api.get("/auth/me", headers=bearer(token))
    assert me.status_code == 200 and me.json()["user"]["name"] == "Ada Lovelace"

    login = api.post("/auth/login", json={"email": " ADA@example.com ", "password": GOOD["password"]})
    assert login.status_code == 200
    second = login.json()["token"]
    assert second != token

    assert api.post("/auth/logout", headers=bearer(second)).json() == {"ok": True}
    assert api.get("/auth/me", headers=bearer(second)).status_code == 401
    assert api.get("/auth/me", headers=bearer(token)).status_code == 200  # other sessions are unaffected


def test_signup_validation_and_duplicates(api):
    bad = api.post("/auth/signup", json={"name": "", "email": "nope", "password": "short"})
    assert bad.status_code == 422
    fields = {d["field"] for d in bad.json()["error"]["details"]}
    assert fields == {"name", "email", "password"}

    assert api.post("/auth/signup", json=GOOD).status_code == 201
    dup = api.post("/auth/signup", json={**GOOD, "email": "ada@example.COM"})
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "email_taken"


def test_wrong_credentials_are_indistinguishable_and_throttled(api):
    api.post("/auth/signup", json=GOOD)
    unknown = api.post("/auth/login", json={"email": "who@example.com", "password": "whatever123"})
    wrong = api.post("/auth/login", json={"email": GOOD["email"], "password": "not the password"})
    assert unknown.status_code == wrong.status_code == 401
    assert unknown.json()["error"]["message"] == wrong.json()["error"]["message"]

    for _ in range(4):
        api.post("/auth/login", json={"email": GOOD["email"], "password": "still wrong"})
    locked = api.post("/auth/login", json={"email": GOOD["email"], "password": GOOD["password"]})
    assert locked.status_code == 429  # even the right password waits out the lock


def test_tokens_are_not_stored_in_clear(api, auth_settings):
    token = api.post("/auth/signup", json=GOOD).json()["token"]
    import sqlite3

    rows = sqlite3.connect(auth_settings.db_path).execute("SELECT token_hash FROM auth_sessions").fetchall()
    assert rows and all(token not in r[0] for r in rows)
    hashes = [r[0] for r in sqlite3.connect(auth_settings.db_path).execute("SELECT password_hash FROM users")]
    assert hashes[0].startswith("pbkdf2_sha256$") and GOOD["password"] not in hashes[0]


def test_expired_session_is_refused(api, auth_settings):
    token = api.post("/auth/signup", json=GOOD).json()["token"]
    import sqlite3

    con = sqlite3.connect(auth_settings.db_path)
    con.execute("UPDATE auth_sessions SET expires_at = '2000-01-01 00:00:00.000000'")
    con.commit()
    assert api.get("/auth/me", headers=bearer(token)).status_code == 401


def test_api_is_open_by_default_and_guarded_when_required(auth_settings):
    with TestClient(create_app(auth_settings)) as open_api:
        assert open_api.get("/auth/config").json()["require_auth"] is False
        assert open_api.get("/workspaces").status_code == 200

    auth_settings.auth_require = True
    with TestClient(create_app(auth_settings)) as locked:
        assert locked.get("/health").status_code == 200  # liveness stays public
        refused = locked.get("/workspaces")
        assert refused.status_code == 401 and refused.json()["error"]["code"] == "auth_required"
        token = locked.post("/auth/signup", json=GOOD).json()["token"]
        assert locked.get("/workspaces", headers=bearer(token)).status_code == 200
        assert locked.get("/workspaces", headers=bearer("garbage")).status_code == 401


def test_signup_can_be_disabled(auth_settings):
    auth_settings.auth_allow_signup = False
    with TestClient(create_app(auth_settings)) as c:
        r = c.post("/auth/signup", json=GOOD)
        assert r.status_code == 400 and r.json()["error"]["code"] == "signup_disabled"
