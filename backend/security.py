"""
Módulo de Seguridad, Hashing de Contraseñas (PBKDF2-HMAC-SHA256),
Gestión de Sesiones Persistentes, Tickets HMAC y Control de Acceso Basado en Roles (RBAC).
"""

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from backend.database import new_id, now_iso

PBKDF2_ITERATIONS = 260_000
SESSION_DURATION_HOURS = 24 * 7  # 7 días

ROLE_DUENO = "dueno"
ROLE_TENDERO = "tendero"
VALID_ROLES = {ROLE_DUENO, ROLE_TENDERO}

# Hash sintético constante para igualar tiempos de respuesta cuando un usuario no existe
_DUMMY_PASSWORD_HASH = (
    f"pbkdf2_sha256${PBKDF2_ITERATIONS}$"
    "00112233445566778899aabbccddeeff$"
    + ("0" * 64)
)

# Clave HMAC efímera de proceso (o persistente vía KAIRO_APP_SECRET) para tickets firmados de corta duración
_EPHEMERAL_SECRET = secrets.token_hex(32)


def _get_signing_secret() -> bytes:
    configured = os.environ.get("KAIRO_APP_SECRET", "").strip()
    return (configured or _EPHEMERAL_SECRET).encode("utf-8")


class AuthError(Exception):
    def __init__(self, message: str, status_code: int = 401):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def hash_password(plain_password: str) -> str:
    if not plain_password or len(plain_password) < 8:
        raise ValueError("La contraseña debe tener al menos 8 caracteres.")
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        plain_password.encode("utf-8"),
        bytes.fromhex(salt),
        PBKDF2_ITERATIONS,
    )
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(plain_password: str, stored_hash: str) -> bool:
    try:
        algorithm, iterations_str, salt, expected_hex = stored_hash.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        iterations = int(iterations_str)
        dk = hashlib.pbkdf2_hmac(
            "sha256",
            plain_password.encode("utf-8"),
            bytes.fromhex(salt),
            iterations,
        )
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def constant_time_dummy_verify(plain_password: str) -> None:
    """Ejecuta PBKDF2 de forma constante para prevenir enumeración de usuarios por tiempo."""
    verify_password(plain_password or "dummy-check", _DUMMY_PASSWORD_HASH)


def sign_ephemeral_ticket(payload: Dict[str, Any], ttl_seconds: int = 600) -> str:
    """Genera un ticket HMAC-SHA256 de corta duración (ej. registro guiado tras validar Google)."""
    body = {**payload, "exp": int(time.time()) + ttl_seconds}
    encoded = base64.urlsafe_b64encode(
        json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ).decode("ascii").rstrip("=")
    sig = hmac.new(_get_signing_secret(), encoded.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{encoded}.{sig}"


def verify_ephemeral_ticket(ticket: str) -> Dict[str, Any]:
    try:
        encoded, sig = str(ticket or "").split(".", 1)
        expected = hmac.new(_get_signing_secret(), encoded.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            raise AuthError("Ticket de registro inválido o alterado.", 401)
        padding = "=" * ((4 - len(encoded) % 4) % 4)
        data = json.loads(base64.urlsafe_b64decode(encoded + padding).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            raise AuthError("El ticket de registro expiró. Vuelve a iniciar el proceso con Google.", 401)
        return data
    except AuthError:
        raise
    except Exception:
        raise AuthError("Ticket de registro inválido.", 401)


def hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def cleanup_expired_sessions(conn) -> None:
    """Elimina sesiones expiradas o revocadas hace más de 30 días para evitar crecimiento infinito."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).replace(microsecond=0).isoformat()
    conn.execute(
        "DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)",
        (cutoff, cutoff),
    )


def create_session(conn, user_id: str, ip_address: str = "", user_agent: str = "") -> str:
    cleanup_expired_sessions(conn)
    raw_token = secrets.token_urlsafe(36)
    token_hash = hash_session_token(raw_token)
    now = datetime.now(timezone.utc).replace(microsecond=0)
    expires = now + timedelta(hours=SESSION_DURATION_HOURS)

    conn.execute(
        """
        INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, ip_address, user_agent)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            new_id("ses"),
            user_id,
            token_hash,
            now.isoformat(),
            expires.isoformat(),
            ip_address[:80] if ip_address else None,
            user_agent[:255] if user_agent else None,
        ),
    )
    return raw_token


def revoke_session(conn, raw_token: str) -> None:
    if not raw_token:
        return
    token_hash = hash_session_token(raw_token)
    conn.execute(
        "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
        (now_iso(), token_hash),
    )


def revoke_all_user_sessions(conn, user_id: str) -> None:
    conn.execute(
        "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
        (now_iso(), user_id),
    )


def get_authenticated_user(conn, raw_token: Optional[str]) -> dict:
    if not raw_token:
        raise AuthError("Sesión no iniciada o token ausente.", 401)

    token_hash = hash_session_token(raw_token)
    row = conn.execute(
        """
        SELECT
            s.id AS session_id,
            s.expires_at,
            s.revoked_at,
            u.id AS user_id,
            u.store_id,
            u.username,
            u.full_name,
            u.role_code,
            u.is_active,
            u.google_sub,
            u.google_email,
            r.name AS role_name,
            st.store_name,
            st.nit AS store_nit,
            st.owner_name AS store_owner_name,
            st.owner_document AS store_owner_doc,
            st.address AS store_address,
            st.neighborhood AS store_neighborhood,
            st.phone AS store_phone,
            st.city AS store_city
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        JOIN roles r ON r.code = u.role_code
        LEFT JOIN stores st ON st.id = u.store_id
        WHERE s.token_hash = ?
        """,
        (token_hash,),
    ).fetchone()

    if not row:
        raise AuthError("Sesión inválida o inexistente.", 401)

    if row["revoked_at"] is not None:
        raise AuthError("La sesión ha sido cerrada.", 401)

    if not row["is_active"]:
        raise AuthError("El usuario se encuentra desactivado.", 403)

    now_str = now_iso()
    if row["expires_at"] < now_str:
        raise AuthError("La sesión ha expirado. Inicia sesión nuevamente.", 401)

    store_dict = None
    if row["store_id"]:
        store_dict = {
            "id": row["store_id"],
            "store_name": row["store_name"] or "Tienda Kairo",
            "nit": row["store_nit"] or "",
            "owner_name": row["store_owner_name"] or "",
            "owner_document": row["store_owner_doc"] or "",
            "address": row["store_address"] or "",
            "neighborhood": row["store_neighborhood"] or "",
            "phone": row["store_phone"] or "",
            "city": row["store_city"] or "",
        }

    return {
        "id": row["user_id"],
        "store_id": row["store_id"] or "main_store",
        "username": row["username"],
        "full_name": row["full_name"],
        "role": row["role_code"],
        "role_name": row["role_name"],
        "is_active": bool(row["is_active"]),
        "google_sub": row["google_sub"],
        "google_email": row["google_email"],
        "store": store_dict,
    }


def require_role(user: dict, allowed_roles: set) -> None:
    if not user:
        raise AuthError("No autenticado.", 401)
    if user.get("role") not in allowed_roles:
        raise AuthError(
            "Acceso denegado: tu rol no tiene permisos para ejecutar esta operación.",
            403,
        )
