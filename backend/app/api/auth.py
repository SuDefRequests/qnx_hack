"""Studio accounts: sign-up, sign-in, sign-out and the current session."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from ..dependencies import Container, get_container
from ..errors import Unauthorized
from ..services.auth_service import public_user

router = APIRouter(prefix="/auth", tags=["auth"])


class SignupBody(BaseModel):
    name: str = Field(..., max_length=200)
    email: str = Field(..., max_length=300)
    password: str = Field(..., max_length=1000)


class LoginBody(BaseModel):
    email: str = Field(..., max_length=300)
    password: str = Field(..., max_length=1000)


def bearer_token(request: Request) -> Optional[str]:
    header = request.headers.get("authorization", "")
    scheme, _, value = header.partition(" ")
    return value.strip() if scheme.lower() == "bearer" and value.strip() else None


def require_user(request: Request, c: Container = Depends(get_container)):
    """Dependency: the signed-in user, or 401. Used on every router when AION_REQUIRE_AUTH=1."""
    found = c.auth.authenticate(bearer_token(request))
    if found is None:
        raise Unauthorized("Sign in to use AION Studio.", code="auth_required")
    return found[0]


@router.get("/config", summary="Whether sign-in is enforced and sign-up is open")
def auth_config(c: Container = Depends(get_container)):
    return {"require_auth": c.settings.auth_require, "allow_signup": c.settings.auth_allow_signup,
            "session_days": c.settings.auth_session_days}


@router.post("/signup", status_code=201, summary="Create an account and start a session")
def signup(body: SignupBody, request: Request, c: Container = Depends(get_container)):
    return c.auth.signup(body.name, body.email, body.password, request.headers.get("user-agent"))


@router.post("/login", summary="Start a session")
def login(body: LoginBody, request: Request, c: Container = Depends(get_container)):
    client = request.client.host if request.client else "unknown"
    return c.auth.login(body.email, body.password, client, request.headers.get("user-agent"))


@router.get("/me", summary="The signed-in user")
def me(request: Request, c: Container = Depends(get_container)):
    found = c.auth.authenticate(bearer_token(request))
    if found is None:
        raise Unauthorized("Not signed in, or the session expired.", code="auth_required")
    user, expires = found
    return {"user": public_user(user), "expires_at": expires.isoformat()}


@router.post("/logout", summary="End the current session")
def logout(request: Request, c: Container = Depends(get_container)):
    c.auth.logout(bearer_token(request))
    return {"ok": True}
