"""Structured API errors: {"error": {"code", "message", "details"}}."""

from __future__ import annotations

from typing import Any, Optional


class AionError(Exception):
    status_code = 500
    code = "internal_error"

    def __init__(self, message: str, details: Optional[Any] = None, code: Optional[str] = None):
        super().__init__(message)
        self.message = message
        self.details = details
        if code:
            self.code = code

    def to_dict(self) -> dict:
        return {"error": {"code": self.code, "message": self.message, "details": self.details}}


class BadRequest(AionError):
    status_code = 400
    code = "invalid_operation"


class NotFound(AionError):
    status_code = 404
    code = "not_found"


class Conflict(AionError):
    status_code = 409
    code = "conflict"


class ValidationFailed(AionError):
    status_code = 422
    code = "validation_failed"


class GuestUnavailable(AionError):
    status_code = 503
    code = "qnx_unavailable"


class Unauthorized(AionError):
    status_code = 401
    code = "unauthorized"


class TooManyRequests(AionError):
    status_code = 429
    code = "too_many_attempts"
