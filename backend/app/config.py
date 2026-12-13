"""Environment-based configuration for the AION host backend.

Every machine-specific value (paths, QNX guest address, toolchain location)
comes from the environment or a local ``.env`` file. Nothing here is accepted
from HTTP requests.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

try:  # python-dotenv is optional at runtime
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover
    load_dotenv = None  # type: ignore[assignment]

#: Repository root (``qnx_hack/``).
ROOT_DIR = Path(__file__).resolve().parents[2]

if load_dotenv is not None:
    load_dotenv(ROOT_DIR / ".env", override=False)

_HOST_RE = re.compile(r"^[A-Za-z0-9.\-]{1,253}$")
_USER_RE = re.compile(r"^[a-z_][a-z0-9_\-]{0,31}$")
_DIR_RE = re.compile(r"^/[A-Za-z0-9_./\-]{1,200}$")
_VARIANT_RE = re.compile(r"^gcc_nto[a-z0-9_]{1,24}$")


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _env_bool(name: str, default: bool) -> bool:
    raw = _env(name, "1" if default else "0").lower()
    return raw in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    raw = _env(name, str(default))
    try:
        return int(raw)
    except ValueError:
        return default


def _path(name: str, default: Path) -> Path:
    raw = _env(name)
    return Path(raw).expanduser().resolve() if raw else default


def _validated(value: str, pattern: "re.Pattern[str]") -> Optional[str]:
    return value if value and pattern.match(value) and ".." not in value else None


@dataclass
class Settings:
    root_dir: Path = ROOT_DIR
    data_dir: Path = field(default_factory=lambda: _path("AION_DATA_DIR", ROOT_DIR / "data"))
    generated_dir: Path = field(default_factory=lambda: _path("AION_GENERATED_DIR", ROOT_DIR / "compiler" / "generated"))
    build_dir: Path = field(default_factory=lambda: _path("AION_BUILD_DIR", ROOT_DIR / "build"))
    runtime_src_dir: Path = ROOT_DIR / "runtime"
    scripts_dir: Path = ROOT_DIR / "scripts"
    default_spec_path: Path = ROOT_DIR / "compiler" / "specifications" / "warehouse_bot.yaml"

    host: str = field(default_factory=lambda: _env("AION_HOST", "127.0.0.1"))
    port: int = field(default_factory=lambda: _env_int("AION_PORT", 8000))
    cors_origins: List[str] = field(
        default_factory=lambda: [
            o.strip()
            for o in _env("AION_CORS_ORIGINS", "http://127.0.0.1:5173,http://localhost:5173").split(",")
            if o.strip()
        ]
    )
    seed_demo_runs: bool = field(default_factory=lambda: _env_bool("AION_SEED_DEMO_RUNS", True))

    # Studio accounts. Sign-in is always available; AION_REQUIRE_AUTH=1 additionally makes the API
    # refuse requests without a valid session (off by default so scripts and tests keep working).
    auth_require: bool = field(default_factory=lambda: _env_bool("AION_REQUIRE_AUTH", False))
    auth_allow_signup: bool = field(default_factory=lambda: _env_bool("AION_ALLOW_SIGNUP", True))
    auth_session_days: int = field(default_factory=lambda: max(1, min(90, _env_int("AION_SESSION_DAYS", 7))))
    password_iterations: int = field(default_factory=lambda: max(1000, _env_int("AION_PBKDF2_ITERATIONS", 600_000)))
    log_level: str = field(default_factory=lambda: _env("AION_LOG_LEVEL", "INFO"))

    # QNX guest (never exposed publicly; host-only network expected)
    qnx_guest_host: Optional[str] = field(default_factory=lambda: _validated(_env("QNX_GUEST_HOST"), _HOST_RE))
    qnx_guest_port: int = field(default_factory=lambda: _env_int("QNX_GUEST_PORT", 7070))
    qnx_ssh_user: Optional[str] = field(default_factory=lambda: _validated(_env("QNX_SSH_USER", "root"), _USER_RE))
    qnx_deploy_dir: Optional[str] = field(default_factory=lambda: _validated(_env("QNX_DEPLOY_DIR", "/tmp/aion"), _DIR_RE))
    qnx_connect_timeout_s: float = 1.0
    qnx_read_timeout_s: float = 0.5

    # Robot controller (aion_controller on the QNX target; defaults to the guest host)
    hw_host: Optional[str] = field(default_factory=lambda: _validated(_env("AION_HW_HOST") or _env("QNX_GUEST_HOST"), _HOST_RE))
    hw_port: int = field(default_factory=lambda: _env_int("AION_HW_PORT", 7071))
    hw_serial_device: Optional[str] = field(default_factory=lambda: _validated(_env("QNX_SERIAL_DEVICE", "/dev/ser1"), _DIR_RE))
    hw_connect_timeout_s: float = 1.0
    hw_command_timeout_s: float = 2.0

    # QNX toolchain
    qnx_sdp_env: Optional[Path] = field(default_factory=lambda: _path("QNX_SDP_ENV", Path("/nonexistent")) if _env("QNX_SDP_ENV") else None)
    qnx_variant: Optional[str] = field(default_factory=lambda: _validated(_env("QNX_VARIANT"), _VARIANT_RE))

    @property
    def runs_dir(self) -> Path:
        return self.data_dir / "runs"

    @property
    def exports_dir(self) -> Path:
        return self.data_dir / "exports"

    @property
    def db_path(self) -> Path:
        raw = _env("AION_DB_PATH")
        return Path(raw).expanduser().resolve() if raw else self.data_dir / "aion.sqlite3"

    def ensure_dirs(self) -> None:
        for d in (self.data_dir, self.runs_dir, self.exports_dir, self.generated_dir, self.build_dir):
            d.mkdir(parents=True, exist_ok=True)


_settings: Optional[Settings] = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings


def override_settings(settings: Settings) -> None:
    """Used by tests to point the backend at a temporary directory."""
    global _settings
    _settings = settings
