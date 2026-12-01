"""
Capa de Servicios de Dominio y Reglas de Negocio (Backend).
Implementa:
- Inicialización segura del primer usuario Dueño (sin credenciales predeterminadas expuestas)
- Autenticación y gestión de usuarios (Dueño y Tendero)
- Gestión de categorías y productos
- Gestión de lotes con política FEFO (First-Expired, First-Out) + FIFO y bloqueo de vencidos
- Movimientos de inventario auditables (entradas, salidas, mermas, ajustes)
- Registro atómico de ventas con validación en servidor, cálculo confiable e idempotencia
"""

import base64
import json
import math
import os
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Dict, List, Optional

from backend.database import colombia_date_bounds_utc, new_id, now_iso, today_iso
from backend.security import (
    ROLE_DUENO,
    ROLE_TENDERO,
    VALID_ROLES,
    AuthError,
    constant_time_dummy_verify,
    create_session,
    hash_password,
    require_role,
    revoke_all_user_sessions,
    sign_ephemeral_ticket,
    verify_ephemeral_ticket,
    verify_password,
)

DISCRETE_UNITS = {"und", "caja"}
VALID_UNITS = {"und", "kg", "lb", "lt", "gr", "caja"}
VALID_PAYMENT_METHODS = {"efectivo", "nequi", "bancolombia", "daviplata", "transferencia", "mixto"}
MAX_IMAGE_DATA_URL_BYTES = 1_200_000


class DomainError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def round_money(val: Any) -> float:
    if isinstance(val, bool) or val is None:
        raise DomainError("Importe monetario inválido.")
    try:
        n = float(val)
    except (TypeError, ValueError):
        raise DomainError("Importe monetario inválido.")
    if not math.isfinite(n):
        raise DomainError("Importe monetario fuera de rango finito.")
    try:
        dec = Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        return float(dec)
    except (InvalidOperation, ValueError):
        return round(n, 2)


def round_qty(val: Any) -> float:
    if isinstance(val, bool) or val is None:
        raise DomainError("Cantidad numérica inválida.")
    try:
        n = float(val)
    except (TypeError, ValueError):
        raise DomainError("Cantidad numérica inválida.")
    if not math.isfinite(n):
        raise DomainError("Cantidad numérica fuera de rango finito.")
    try:
        dec = Decimal(str(val)).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
        return float(dec)
    except (InvalidOperation, ValueError):
        return round(n, 3)


def validate_unit_qty(qty: float, unit: str, label: str = "La cantidad") -> float:
    clean_qty = round_qty(qty)
    if str(unit or "und").lower() in DISCRETE_UNITS and abs(clean_qty - round(clean_qty)) > 1e-6:
        raise DomainError(f"{label} para unidad '{unit}' debe ser un número entero.")
    return clean_qty


def parse_strict_bool(val: Any, default: bool = True) -> bool:
    if val is None:
        return default
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    s = str(val).strip().lower()
    if s in ("true", "1", "yes", "si", "sí"):
        return True
    if s in ("false", "0", "no", ""):
        return False
    return default


def validate_safe_image_url(url: Any, allow_https: bool = True) -> Optional[str]:
    clean = str(url or "").strip()
    if not clean:
        return None
    if len(clean) > MAX_IMAGE_DATA_URL_BYTES:
        raise DomainError("La imagen supera el tamaño máximo permitido (1.2 MB).")
    if (
        clean.startswith("data:image/jpeg;base64,")
        or clean.startswith("data:image/png;base64,")
        or clean.startswith("data:image/webp;base64,")
    ):
        return clean
    if allow_https and clean.startswith("https://") and len(clean) <= 2048:
        return clean
    raise DomainError("Formato de imagen no permitido por seguridad (usa JPEG, PNG, WebP o HTTPS).")


def _format_store_dict(row) -> Optional[Dict[str, Any]]:
    if not row or not row["store_id"]:
        return None
    keys = row.keys()
    return {
        "id": row["store_id"],
        "store_name": row["store_name"] or "Tienda Kairo",
        "nit": row["store_nit"] if "store_nit" in keys else (row["nit"] if "nit" in keys else ""),
        "owner_name": row["store_owner_name"] if "store_owner_name" in keys else "",
        "owner_document": row["store_owner_doc"] if "store_owner_doc" in keys else "",
        "address": row["store_address"] if "store_address" in keys else "",
        "neighborhood": row["store_neighborhood"] if "store_neighborhood" in keys else "",
        "phone": row["store_phone"] if "store_phone" in keys else "",
        "city": row["store_city"] if "store_city" in keys else "",
    }


def _next_store_folio(conn, store_id: str) -> str:
    """Genera un folio consecutivo único por tienda (POS-000001) dentro de la transacción activa."""
    conn.execute(
        "INSERT OR IGNORE INTO store_sequences (store_id, last_sale_seq) VALUES (?, 0)",
        (store_id,),
    )
    conn.execute(
        "UPDATE store_sequences SET last_sale_seq = last_sale_seq + 1 WHERE store_id = ?",
        (store_id,),
    )
    seq_row = conn.execute(
        "SELECT last_sale_seq FROM store_sequences WHERE store_id = ?",
        (store_id,),
    ).fetchone()
    next_num = int(seq_row["last_sale_seq"]) if seq_row else 1
    folio = f"POS-{next_num:06d}"
    while conn.execute(
        "SELECT 1 FROM sales WHERE store_id = ? AND folio = ?",
        (store_id, folio),
    ).fetchone():
        next_num += 1
        conn.execute(
            "UPDATE store_sequences SET last_sale_seq = ? WHERE store_id = ?",
            (next_num, store_id),
        )
        folio = f"POS-{next_num:06d}"
    return folio


def validate_date_str(date_str: Optional[str], field_name: str, allow_none: bool = True) -> Optional[str]:
    if date_str is None or str(date_str).strip() == "":
        if allow_none:
            return None
        raise DomainError(f"El campo {field_name} es obligatorio.")
    clean = str(date_str).strip()[:10]
    try:
        datetime.strptime(clean, "%Y-%m-%d")
        return clean
    except ValueError:
        raise DomainError(f"El campo {field_name} debe tener formato YYYY-MM-DD.")


# =============================================================================
# 1. INICIALIZACIÓN, PERFIL DE TIENDA Y USUARIOS
# =============================================================================

def is_system_initialized(conn) -> bool:
    row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
    return bool(row and row["cnt"] > 0)


def setup_initial_owner(conn, payload: Dict[str, Any], ip: str = "", ua: str = "") -> Dict[str, Any]:
    if is_system_initialized(conn):
        raise DomainError("El sistema ya fue inicializado con una cuenta de Dueño.", 409)

    username = str(payload.get("username") or "").strip().lower()
    full_name = str(payload.get("full_name") or "").strip()
    password = str(payload.get("password") or "")

    if len(username) < 3 or " " in username:
        raise DomainError("El nombre de usuario debe tener al menos 3 caracteres sin espacios.")
    if len(full_name) < 2:
        raise DomainError("El nombre completo es obligatorio.")
    if len(password) < 8:
        raise DomainError("La contraseña debe tener mínimo 8 caracteres.")

    user_id = new_id("usr")
    now = now_iso()
    pwd_hash = hash_password(password)

    store_id = str(payload.get("store_id") or "main_store").strip()
    store_name = str(payload.get("store_name") or "Tienda Kairo Central").strip()
    nit = str(payload.get("nit") or "900.123.456-7").strip()
    owner_doc = str(payload.get("owner_document") or "").strip()
    address = str(payload.get("address") or "").strip()
    neighborhood = str(payload.get("neighborhood") or "").strip()
    phone = str(payload.get("phone") or "").strip()
    city = str(payload.get("city") or "").strip()

    # Actualizar o insertar registro de tienda con los datos reales ingresados
    existing_store = conn.execute("SELECT id FROM stores WHERE id = ?", (store_id,)).fetchone()
    if existing_store:
        conn.execute(
            """
            UPDATE stores
            SET store_name = ?, nit = ?, owner_name = ?, owner_document = ?,
                address = ?, neighborhood = ?, phone = ?, city = ?, updated_at = ?
            WHERE id = ?
            """,
            (store_name, nit, full_name, owner_doc, address, neighborhood, phone, city, now, store_id),
        )
    else:
        conn.execute(
            """
            INSERT INTO stores (id, store_name, nit, owner_name, owner_document, address, neighborhood, phone, city, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (store_id, store_name, nit, full_name, owner_doc, address, neighborhood, phone, city, now, now),
        )

    conn.execute(
        "INSERT OR IGNORE INTO store_sequences (store_id, last_sale_seq) VALUES (?, 0)",
        (store_id,),
    )

    conn.execute(
        """
        INSERT INTO users (id, store_id, username, full_name, password_hash, role_code, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
        """,
        (user_id, store_id, username, full_name, pwd_hash, ROLE_DUENO, now, now),
    )

    default_categories = [
        ("cat_abarrotes", "Abarrotes", "Alimentos no perecederos y despensa general"),
        ("cat_lacteos", "Lácteos y Refrigerados", "Leche, derivados lácteos y refrigerados con control de vencimiento"),
        ("cat_bebidas", "Bebidas", "Aguas, refrescos, maltas y jugos"),
        ("cat_granos", "Granos y Cereales", "Arroz, lentejas, fríjol y harinas"),
        ("cat_aseo", "Aseo y Hogar", "Productos de limpieza e higiene"),
    ]
    for cid, cname, cdesc in default_categories:
        conn.execute(
            "INSERT OR IGNORE INTO categories (id, store_id, name, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)",
            (cid, store_id, cname, cdesc, now),
        )

    raw_token = create_session(conn, user_id, ip, ua)
    return {
        "token": raw_token,
        "user": {
            "id": user_id,
            "store_id": store_id,
            "username": username,
            "full_name": full_name,
            "role": ROLE_DUENO,
            "role_name": "Dueño",
            "is_active": True,
            "store": {
                "id": store_id,
                "store_name": store_name,
                "nit": nit,
                "owner_name": full_name,
                "owner_document": owner_doc,
                "address": address,
                "neighborhood": neighborhood,
                "phone": phone,
                "city": city,
            },
        },
    }


def authenticate_user(conn, username: str, password: str, ip: str = "", ua: str = "") -> Dict[str, Any]:
    clean_user = str(username or "").strip().lower()
    if not clean_user or not password:
        raise AuthError("Ingresa tu usuario y contraseña.", 400)

    row = conn.execute(
        """
        SELECT u.*, r.name AS role_name,
               st.store_name, st.nit AS store_nit, st.owner_name AS store_owner_name,
               st.owner_document AS store_owner_doc,
               st.address AS store_address, st.neighborhood AS store_neighborhood,
               st.phone AS store_phone, st.city AS store_city
        FROM users u
        JOIN roles r ON r.code = u.role_code
        LEFT JOIN stores st ON st.id = u.store_id
        WHERE u.username = ?
        """,
        (clean_user,),
    ).fetchone()

    if not row:
        constant_time_dummy_verify(password)
        raise AuthError("Credenciales inválidas. Verifica tu usuario y contraseña.", 401)

    if not verify_password(password, row["password_hash"]):
        raise AuthError("Credenciales inválidas. Verifica tu usuario y contraseña.", 401)

    if not row["is_active"]:
        raise AuthError("Esta cuenta se encuentra desactivada. Contacta al Dueño.", 403)

    raw_token = create_session(conn, row["id"], ip, ua)
    return {
        "token": raw_token,
        "user": {
            "id": row["id"],
            "store_id": row["store_id"] or "main_store",
            "username": row["username"],
            "full_name": row["full_name"],
            "role": row["role_code"],
            "role_name": row["role_name"],
            "is_active": bool(row["is_active"]),
            "google_sub": row["google_sub"],
            "google_email": row["google_email"],
            "store": _format_store_dict(row),
        },
    }


def update_store_profile(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"
    existing = conn.execute("SELECT * FROM stores WHERE id = ?", (store_id,)).fetchone()
    if not existing:
        raise DomainError("Negocio no encontrado.", 404)

    store_name = str(payload.get("store_name", existing["store_name"])).strip()
    nit = str(payload.get("nit", existing["nit"])).strip()
    owner_name = str(payload.get("owner_name", existing["owner_name"])).strip()
    owner_doc = str(payload.get("owner_document", existing["owner_document"] or "")).strip()
    address = str(payload.get("address", existing["address"] or "")).strip()
    neighborhood = str(payload.get("neighborhood", existing["neighborhood"] or "")).strip()
    phone = str(payload.get("phone", existing["phone"] or "")).strip()
    city = str(payload.get("city", existing["city"] or "")).strip()

    if len(store_name) < 2:
        raise DomainError("El nombre del negocio debe tener al menos 2 caracteres.")
    if len(nit) < 4:
        raise DomainError("El NIT o identificación tributaria es obligatorio.")

    now = now_iso()
    conn.execute(
        """
        UPDATE stores
        SET store_name = ?, nit = ?, owner_name = ?, owner_document = ?,
            address = ?, neighborhood = ?, phone = ?, city = ?, updated_at = ?
        WHERE id = ?
        """,
        (store_name, nit, owner_name, owner_doc, address, neighborhood, phone, city, now, store_id),
    )
    return {
        "id": store_id,
        "store_name": store_name,
        "nit": nit,
        "owner_name": owner_name,
        "owner_document": owner_doc,
        "address": address,
        "neighborhood": neighborhood,
        "phone": phone,
        "city": city,
        "updated_at": now,
    }


def change_own_password(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    current_pwd = str(payload.get("current_password") or "")
    new_pwd = str(payload.get("new_password") or "")
    if len(new_pwd) < 8:
        raise DomainError("La nueva contraseña debe tener mínimo 8 caracteres.")

    row = conn.execute("SELECT * FROM users WHERE id = ?", (current_user["id"],)).fetchone()
    if not row:
        raise DomainError("Usuario no encontrado.", 404)
    if row["password_hash"] != "GOOGLE_OAUTH_ACCOUNT":
        if not current_pwd or not verify_password(current_pwd, row["password_hash"]):
            raise AuthError("La contraseña actual es incorrecta.", 401)

    new_hash = hash_password(new_pwd)
    conn.execute(
        "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
        (new_hash, now_iso(), current_user["id"]),
    )
    revoke_all_user_sessions(conn, current_user["id"])
    new_token = create_session(conn, current_user["id"])
    return {"ok": True, "token": new_token}


def list_users(conn, current_user: dict) -> List[Dict[str, Any]]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"
    rows = conn.execute(
        """
        SELECT u.id, u.username, u.full_name, u.role_code, r.name AS role_name,
               u.is_active, u.created_at, u.updated_at,
               (SELECT COUNT(*) FROM sales s WHERE s.user_id = u.id AND s.store_id = ?) AS total_sales_count
        FROM users u
        JOIN roles r ON r.code = u.role_code
        WHERE u.store_id = ?
        ORDER BY u.created_at ASC
        """,
        (store_id, store_id),
    ).fetchall()

    return [
        {
            "id": r["id"],
            "username": r["username"],
            "full_name": r["full_name"],
            "role": r["role_code"],
            "role_name": r["role_name"],
            "is_active": bool(r["is_active"]),
            "total_sales_count": r["total_sales_count"],
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }
        for r in rows
    ]


def create_user(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    username = str(payload.get("username") or "").strip().lower()
    full_name = str(payload.get("full_name") or "").strip()
    password = str(payload.get("password") or "")
    role_code = str(payload.get("role") or ROLE_TENDERO).strip().lower()

    if len(username) < 3 or " " in username:
        raise DomainError("El usuario debe tener al menos 3 caracteres sin espacios.")
    if len(full_name) < 2:
        raise DomainError("El nombre completo es obligatorio.")
    if len(password) < 8:
        raise DomainError("La contraseña debe tener al menos 8 caracteres.")
    if role_code not in VALID_ROLES:
        raise DomainError("Rol inválido. Solo existen 'dueno' y 'tendero'.")

    # users.username es único globalmente para iniciar sesión sin selector de tienda
    exists = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
    if exists:
        raise DomainError(f"El nombre de usuario '{username}' ya no está disponible.", 409)

    uid = new_id("usr")
    now = now_iso()
    pwd_hash = hash_password(password)

    conn.execute(
        """
        INSERT INTO users (id, store_id, username, full_name, password_hash, role_code, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
        """,
        (uid, store_id, username, full_name, pwd_hash, role_code, now, now),
    )

    return {
        "id": uid,
        "store_id": store_id,
        "username": username,
        "full_name": full_name,
        "role": role_code,
        "role_name": "Dueño" if role_code == ROLE_DUENO else "Tendero",
        "is_active": True,
        "created_at": now,
    }


def update_user(conn, current_user: dict, target_user_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    target = conn.execute("SELECT * FROM users WHERE id = ? AND store_id = ?", (target_user_id, store_id)).fetchone()
    if not target:
        raise DomainError("Usuario no encontrado en este negocio.", 404)

    full_name = str(payload.get("full_name", target["full_name"])).strip()
    role_code = str(payload.get("role", target["role_code"])).strip().lower()
    is_active = parse_strict_bool(payload.get("is_active"), default=bool(target["is_active"]))

    if role_code not in VALID_ROLES:
        raise DomainError("Rol inválido.")
    if len(full_name) < 2:
        raise DomainError("El nombre completo es obligatorio.")

    # Impedir que el único Dueño activo se desactive o se quite el rol de Dueño
    if target["role_code"] == ROLE_DUENO and (not is_active or role_code != ROLE_DUENO):
        other_owners = conn.execute(
            "SELECT COUNT(*) AS cnt FROM users WHERE role_code = 'dueno' AND is_active = 1 AND store_id = ? AND id != ?",
            (store_id, target_user_id),
        ).fetchone()
        if not other_owners or other_owners["cnt"] == 0:
            raise DomainError("No puedes desactivar ni degradar al único Dueño activo del negocio.")

    now = now_iso()
    new_password = payload.get("password")
    role_changed = role_code != target["role_code"]

    if new_password:
        pwd_hash = hash_password(str(new_password))
        conn.execute(
            """
            UPDATE users
            SET full_name = ?, role_code = ?, is_active = ?, password_hash = ?, updated_at = ?
            WHERE id = ? AND store_id = ?
            """,
            (full_name, role_code, 1 if is_active else 0, pwd_hash, now, target_user_id, store_id),
        )
    else:
        conn.execute(
            """
            UPDATE users
            SET full_name = ?, role_code = ?, is_active = ?, updated_at = ?
            WHERE id = ? AND store_id = ?
            """,
            (full_name, role_code, 1 if is_active else 0, now, target_user_id, store_id),
        )

    # Revocar sesiones activas ante desactivación, cambio de contraseña o cambio de rol
    if not is_active or bool(new_password) or role_changed:
        revoke_all_user_sessions(conn, target_user_id)

    return {
        "id": target_user_id,
        "username": target["username"],
        "full_name": full_name,
        "role": role_code,
        "role_name": "Dueño" if role_code == ROLE_DUENO else "Tendero",
        "is_active": is_active,
        "updated_at": now,
    }


# =============================================================================
# 2. CATEGORÍAS, PRODUCTOS Y LOTES (FEFO + FIFO)
# =============================================================================

def list_categories(conn, current_user: Optional[dict] = None) -> List[Dict[str, Any]]:
    store_id = (current_user.get("store_id") if current_user else None) or "main_store"
    rows = conn.execute(
        "SELECT id, store_id, name, description, is_active, created_at FROM categories WHERE store_id = ? ORDER BY name ASC",
        (store_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def create_category(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"
    name = str(payload.get("name") or "").strip()
    description = str(payload.get("description") or "").strip() or None
    if len(name) < 2:
        raise DomainError("El nombre de la categoría debe tener al menos 2 caracteres.")

    exists = conn.execute("SELECT id FROM categories WHERE name = ? AND store_id = ?", (name, store_id)).fetchone()
    if exists:
        raise DomainError(f"La categoría '{name}' ya existe en tu negocio.", 409)

    cid = new_id("cat")
    now = now_iso()
    conn.execute(
        "INSERT INTO categories (id, store_id, name, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)",
        (cid, store_id, name, description, now),
    )
    return {"id": cid, "store_id": store_id, "name": name, "description": description, "is_active": 1, "created_at": now}


def sort_lots_fefo_fifo(lots: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Política consistente de salida de inventario:
    1. Primero los productos con fecha de vencimiento más próxima (FEFO: First-Expired, First-Out).
    2. Los lotes sin vencimiento van después de los perecederos.
    3. En caso de empate (o ambos sin vencimiento), primero el de fecha de ingreso más antigua (FIFO).
    """
    def sort_key(lot: Dict[str, Any]):
        exp = lot.get("expiration_date")
        has_exp = 0 if exp else 1
        exp_val = exp if exp else "9999-12-31"
        entry_val = lot.get("entry_date") or "9999-12-31"
        created_val = lot.get("created_at") or ""
        return (has_exp, exp_val, entry_val, created_val)

    return sorted(lots, key=sort_key)


def enrich_lot_status(lot: Dict[str, Any], ref_date: str) -> Dict[str, Any]:
    qty = round_qty(lot["available_quantity"])
    exp = lot.get("expiration_date")
    is_expired = bool(exp and exp < ref_date)
    days_to_expire = None
    is_expiring_soon = False

    if exp:
        try:
            d_exp = datetime.strptime(exp, "%Y-%m-%d").date()
            d_ref = datetime.strptime(ref_date, "%Y-%m-%d").date()
            days_to_expire = (d_exp - d_ref).days
            is_expiring_soon = 0 <= days_to_expire <= 7
        except ValueError:
            pass

    if qty <= 0:
        status = "AGOTADO"
    elif is_expired:
        status = "VENCIDO"
    elif is_expiring_soon:
        status = "PROXIMO_A_VENCER"
    else:
        status = "DISPONIBLE"

    return {
        **lot,
        "available_quantity": qty,
        "initial_quantity": round_qty(lot["initial_quantity"]),
        "unit_cost": round_money(lot["unit_cost"]),
        "is_expired": is_expired,
        "is_expiring_soon": is_expiring_soon,
        "days_to_expire": days_to_expire,
        "status": status,
    }


def _generate_unique_sku(conn, store_id: str, name: str) -> str:
    prefix = re.sub(r"[^A-Z0-9]", "", name.upper())[:4] or "PROD"
    for i in range(1, 5000):
        candidate = f"{prefix}-{i:04d}"
        if not conn.execute(
            "SELECT 1 FROM products WHERE store_id = ? AND sku = ?",
            (store_id, candidate),
        ).fetchone():
            return candidate
    return f"SKU-{new_id('x')[-6:].upper()}"


def list_products(conn, current_user: dict, include_inactive: bool = False) -> List[Dict[str, Any]]:
    ref_date = today_iso()
    is_owner = current_user.get("role") == ROLE_DUENO
    store_id = current_user.get("store_id") or "main_store"

    where_clause = "WHERE p.store_id = ?" if (is_owner and include_inactive) else "WHERE p.store_id = ? AND p.is_active = 1"
    prod_rows = conn.execute(
        f"""
        SELECT p.*, c.name AS category_name
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id AND c.store_id = p.store_id
        {where_clause}
        ORDER BY p.name ASC
        """,
        (store_id,),
    ).fetchall()

    lot_rows = conn.execute("SELECT * FROM lots WHERE store_id = ?", (store_id,)).fetchall()
    lots_by_product: Dict[str, List[Dict[str, Any]]] = {}
    for lr in lot_rows:
        d = enrich_lot_status(dict(lr), ref_date)
        lots_by_product.setdefault(d["product_id"], []).append(d)

    results = []
    for pr in prod_rows:
        p_lots = sort_lots_fefo_fifo(lots_by_product.get(pr["id"], []))
        sellable_lots = [
            l for l in p_lots if l["available_quantity"] > 0 and not l["is_expired"]
        ]
        expired_lots = [
            l for l in p_lots if l["available_quantity"] > 0 and l["is_expired"]
        ]
        expiring_soon_lots = [
            l for l in sellable_lots if l["is_expiring_soon"]
        ]

        available_stock = round_qty(sum(l["available_quantity"] for l in sellable_lots))
        expired_stock = round_qty(sum(l["available_quantity"] for l in expired_lots))
        next_lot = sellable_lots[0] if sellable_lots else None
        next_exp = next_lot["expiration_date"] if next_lot else None
        min_stock = round_qty(pr["min_stock"])

        p_keys = pr.keys()
        unit_cost = round_money(pr["unit_cost"] if "unit_cost" in p_keys and pr["unit_cost"] is not None else 0)
        if unit_cost == 0 and next_lot and next_lot.get("unit_cost", 0) > 0:
            unit_cost = round_money(next_lot["unit_cost"])

        item = {
            "id": pr["id"],
            "sku": pr["sku"],
            "barcode": pr["barcode"],
            "name": pr["name"],
            "description": pr["description"] if "description" in p_keys else None,
            "category_id": pr["category_id"],
            "category_name": pr["category_name"] or "Sin categoría",
            "unit": pr["unit"],
            "unit_cost": unit_cost,
            "sale_price": round_money(pr["sale_price"]),
            "min_stock": min_stock,
            "color_tag": pr["color_tag"] if "color_tag" in p_keys else None,
            "image_url": pr["image_url"] if "image_url" in p_keys else None,
            "is_active": bool(pr["is_active"]),
            "available_stock": available_stock,
            "expired_stock": expired_stock,
            "is_low_stock": available_stock <= min_stock,
            "next_lot_number": next_lot["lot_number"] if next_lot else None,
            "next_lot_expiration": next_exp,
            "next_expiration": next_exp,
            "expiring_soon_count": len(expiring_soon_lots),
            "expired_lots_count": len(expired_lots),
            "active_lots_count": len(sellable_lots),
        }

        if is_owner:
            item["lots"] = p_lots

        results.append(item)

    return results


def _validate_category_ownership(conn, store_id: str, category_id: Optional[str]) -> Optional[str]:
    if not category_id:
        return None
    cat = conn.execute(
        "SELECT id FROM categories WHERE id = ? AND store_id = ?",
        (category_id, store_id),
    ).fetchone()
    if not cat:
        raise DomainError("La categoría seleccionada no pertenece a este negocio.", 400)
    return cat["id"]


def create_product(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    name = str(payload.get("name") or "").strip()
    raw_sku = str(payload.get("sku") or "").strip().upper()
    barcode = str(payload.get("barcode") or "").strip() or None
    category_id = _validate_category_ownership(conn, store_id, payload.get("category_id") or None)
    unit = str(payload.get("unit") or "und").strip().lower()
    sale_price = round_money(payload.get("sale_price", 0))
    unit_cost = round_money(payload.get("unit_cost", 0) if payload.get("unit_cost") is not None else 0)
    min_stock = round_qty(payload.get("min_stock", 5))
    description = str(payload.get("description") or "").strip()[:500] or None
    color_tag = str(payload.get("color_tag") or "").strip()[:24] or None
    image_url = validate_safe_image_url(payload.get("image_url"), allow_https=True)

    if len(name) < 2:
        raise DomainError("El nombre del producto es obligatorio.")
    if unit not in VALID_UNITS:
        raise DomainError("Unidad de medida no válida.")
    if sale_price <= 0:
        raise DomainError("El precio de venta debe ser mayor a cero.")
    if unit_cost < 0:
        raise DomainError("El costo unitario no puede ser negativo.")
    if min_stock < 0:
        raise DomainError("El stock mínimo no puede ser negativo.")

    sku = raw_sku or _generate_unique_sku(conn, store_id, name)

    if conn.execute("SELECT id FROM products WHERE sku = ? AND store_id = ?", (sku, store_id)).fetchone():
        raise DomainError(f"Ya existe un producto con el SKU '{sku}' en tu negocio.", 409)
    if barcode and conn.execute("SELECT id FROM products WHERE barcode = ? AND store_id = ?", (barcode, store_id)).fetchone():
        raise DomainError(f"Ya existe un producto con el código de barras '{barcode}' en tu negocio.", 409)

    pid = new_id("prd")
    now = now_iso()

    conn.execute(
        """
        INSERT INTO products (
            id, store_id, sku, barcode, name, description, category_id, unit,
            unit_cost, sale_price, min_stock, color_tag, image_url, is_active, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        """,
        (
            pid, store_id, sku, barcode, name, description, category_id, unit,
            unit_cost, sale_price, min_stock, color_tag, image_url, now, now,
        ),
    )

    initial_lot = payload.get("initial_lot")
    if isinstance(initial_lot, dict) and round_qty(initial_lot.get("quantity", 0)) > 0:
        create_lot(
            conn,
            current_user,
            {
                "product_id": pid,
                "lot_number": initial_lot.get("lot_number") or f"L-{today_iso().replace('-', '')}-01",
                "quantity": initial_lot.get("quantity"),
                "unit_cost": initial_lot.get("unit_cost", unit_cost),
                "entry_date": initial_lot.get("entry_date") or today_iso(),
                "expiration_date": initial_lot.get("expiration_date"),
                "notes": initial_lot.get("notes") or "Lote inicial de apertura",
            },
        )

    prods = list_products(conn, current_user, include_inactive=True)
    return next(p for p in prods if p["id"] == pid)


def update_product(conn, current_user: dict, product_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    existing = conn.execute("SELECT * FROM products WHERE id = ? AND store_id = ?", (product_id, store_id)).fetchone()
    if not existing:
        raise DomainError("Producto no encontrado en este negocio.", 404)

    name = str(payload.get("name", existing["name"])).strip()
    sku = str(payload.get("sku", existing["sku"])).strip().upper()
    barcode_raw = payload.get("barcode", existing["barcode"])
    barcode = str(barcode_raw).strip() if barcode_raw else None
    category_id = _validate_category_ownership(
        conn, store_id, payload.get("category_id", existing["category_id"]) or None
    )
    unit = str(payload.get("unit", existing["unit"])).strip().lower()
    sale_price = round_money(payload.get("sale_price", existing["sale_price"]))
    unit_cost = round_money(payload.get("unit_cost", existing["unit_cost"] or 0))
    min_stock = round_qty(payload.get("min_stock", existing["min_stock"]))
    is_active = parse_strict_bool(payload.get("is_active"), default=bool(existing["is_active"]))
    description = (
        str(payload.get("description", existing["description"] or "")).strip()[:500] or None
    )
    color_tag = (
        str(payload.get("color_tag", existing["color_tag"] or "")).strip()[:24] or None
    )
    if "image_url" in payload:
        image_url = validate_safe_image_url(payload.get("image_url"), allow_https=True)
    else:
        image_url = existing["image_url"]

    if len(name) < 2:
        raise DomainError("El nombre del producto es obligatorio.")
    if not sku:
        raise DomainError("El código SKU es obligatorio.")
    if unit not in VALID_UNITS:
        raise DomainError("Unidad de medida no válida.")
    if sale_price <= 0:
        raise DomainError("El precio de venta debe ser mayor a cero.")
    if unit_cost < 0:
        raise DomainError("El costo unitario no puede ser negativo.")
    if min_stock < 0:
        raise DomainError("El stock mínimo no puede ser negativo.")

    dup_sku = conn.execute(
        "SELECT id FROM products WHERE sku = ? AND store_id = ? AND id != ?", (sku, store_id, product_id)
    ).fetchone()
    if dup_sku:
        raise DomainError(f"El SKU '{sku}' ya está asignado a otro producto en este negocio.", 409)

    if barcode:
        dup_bar = conn.execute(
            "SELECT id FROM products WHERE barcode = ? AND store_id = ? AND id != ?", (barcode, store_id, product_id)
        ).fetchone()
        if dup_bar:
            raise DomainError(f"El código de barras '{barcode}' ya pertenece a otro producto en este negocio.", 409)

    conn.execute(
        """
        UPDATE products
        SET sku = ?, barcode = ?, name = ?, description = ?, category_id = ?, unit = ?,
            unit_cost = ?, sale_price = ?, min_stock = ?, color_tag = ?, image_url = ?,
            is_active = ?, updated_at = ?
        WHERE id = ? AND store_id = ?
        """,
        (
            sku, barcode, name, description, category_id, unit,
            unit_cost, sale_price, min_stock, color_tag, image_url,
            1 if is_active else 0, now_iso(), product_id, store_id,
        ),
    )

    prods = list_products(conn, current_user, include_inactive=True)
    return next(p for p in prods if p["id"] == product_id)


def list_all_lots(conn, current_user: dict, product_id: Optional[str] = None) -> List[Dict[str, Any]]:
    require_role(current_user, {ROLE_DUENO})
    ref_date = today_iso()
    store_id = current_user.get("store_id") or "main_store"

    params: List[Any] = [store_id]
    where_sql = "WHERE l.store_id = ?"
    if product_id:
        where_sql += " AND l.product_id = ?"
        params.append(product_id)

    rows = conn.execute(
        f"""
        SELECT l.*, p.name AS product_name, p.sku AS product_sku, p.unit AS product_unit
        FROM lots l
        JOIN products p ON p.id = l.product_id
        {where_sql}
        """,
        tuple(params),
    ).fetchall()

    enriched = [enrich_lot_status(dict(r), ref_date) for r in rows]
    return sort_lots_fefo_fifo(enriched)


def create_lot(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    product_id = str(payload.get("product_id") or "").strip()
    lot_number = str(payload.get("lot_number") or "").strip().upper()
    unit_cost = round_money(payload.get("unit_cost", 0))
    entry_date = validate_date_str(payload.get("entry_date") or today_iso(), "fecha de ingreso", allow_none=False)
    expiration_date = validate_date_str(payload.get("expiration_date"), "fecha de vencimiento", allow_none=True)
    notes = str(payload.get("notes") or "").strip() or None

    prod = conn.execute("SELECT id, name, unit FROM products WHERE id = ? AND store_id = ?", (product_id, store_id)).fetchone()
    if not prod:
        raise DomainError("El producto seleccionado no existe en tu negocio.", 404)

    quantity = validate_unit_qty(payload.get("quantity", 0), prod["unit"], "La cantidad del lote")

    if not lot_number:
        raise DomainError("El código de lote es obligatorio.")
    if quantity <= 0:
        raise DomainError("La cantidad del lote debe ser mayor a cero.")
    if unit_cost < 0:
        raise DomainError("El costo unitario no puede ser negativo.")

    dup = conn.execute(
        "SELECT id FROM lots WHERE product_id = ? AND lot_number = ? AND store_id = ?",
        (product_id, lot_number, store_id),
    ).fetchone()
    if dup:
        raise DomainError(f"El lote '{lot_number}' ya existe para este producto en tu negocio.", 409)

    lid = new_id("lot")
    now = now_iso()

    conn.execute(
        """
        INSERT INTO lots (
            id, store_id, product_id, lot_number, entry_date, expiration_date,
            unit_cost, initial_quantity, available_quantity, notes,
            created_by, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            lid, store_id, product_id, lot_number, entry_date, expiration_date,
            unit_cost, quantity, quantity, notes, current_user["id"], now, now,
        ),
    )

    conn.execute(
        """
        INSERT INTO inventory_movements (
            id, store_id, product_id, lot_id, movement_type, quantity,
            previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
        )
        VALUES (?, ?, ?, ?, 'ENTRADA_LOTE', ?, 0, ?, ?, ?, ?, ?, ?)
        """,
        (
            new_id("mov"), store_id, product_id, lid, quantity, quantity, unit_cost,
            notes or f"Ingreso de lote {lot_number}", lid, current_user["id"], now,
        ),
    )

    lots = list_all_lots(conn, current_user, product_id=product_id)
    return next(l for l in lots if l["id"] == lid)


def adjust_lot_inventory(conn, current_user: dict, lot_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    lot = conn.execute(
        """
        SELECT l.*, p.unit AS product_unit
        FROM lots l
        JOIN products p ON p.id = l.product_id
        WHERE l.id = ? AND l.store_id = ?
        """,
        (lot_id, store_id),
    ).fetchone()
    if not lot:
        raise DomainError("Lote no encontrado en tu negocio.", 404)

    operation = str(payload.get("operation") or "AJUSTE_DIRECTO").strip().upper()
    reason = str(payload.get("reason") or "").strip()
    if len(reason) < 3:
        raise DomainError("Debes indicar un motivo claro para el movimiento de inventario.")

    prev_qty = round_qty(lot["available_quantity"])
    qty_input = validate_unit_qty(payload.get("quantity", 0), lot["product_unit"], "La cantidad del ajuste")

    if operation == "ENTRADA_AJUSTE":
        if qty_input <= 0:
            raise DomainError("La cantidad de entrada debe ser mayor a cero.")
        new_qty = round_qty(prev_qty + qty_input)
        delta = qty_input
    elif operation == "SALIDA_MERMA":
        if qty_input <= 0:
            raise DomainError("La cantidad de salida debe ser mayor a cero.")
        if qty_input > prev_qty:
            raise DomainError(f"No puedes retirar {qty_input} unidades; el lote solo tiene {prev_qty}.")
        new_qty = round_qty(prev_qty - qty_input)
        delta = -qty_input
    elif operation == "AJUSTE_DIRECTO":
        if qty_input < 0:
            raise DomainError("El nuevo saldo del lote no puede ser negativo.")
        new_qty = qty_input
        delta = round_qty(new_qty - prev_qty)
    else:
        raise DomainError("Tipo de operación de inventario no válido.")

    expiration_date = validate_date_str(
        payload.get("expiration_date", lot["expiration_date"]),
        "fecha de vencimiento",
        allow_none=True,
    )
    unit_cost = round_money(payload.get("unit_cost", lot["unit_cost"]))
    if unit_cost < 0:
        raise DomainError("El costo unitario no puede ser negativo.")

    new_initial = round_qty(max(round_qty(lot["initial_quantity"]), new_qty))
    now = now_iso()

    conn.execute(
        """
        UPDATE lots
        SET initial_quantity = ?, available_quantity = ?, expiration_date = ?, unit_cost = ?, updated_at = ?
        WHERE id = ? AND store_id = ?
        """,
        (new_initial, new_qty, expiration_date, unit_cost, now, lot_id, store_id),
    )

    if delta != 0:
        conn.execute(
            """
            INSERT INTO inventory_movements (
                id, store_id, product_id, lot_id, movement_type, quantity,
                previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                new_id("mov"), store_id, lot["product_id"], lot_id, operation, delta,
                prev_qty, new_qty, unit_cost, reason, lot_id, current_user["id"], now,
            ),
        )

    lots = list_all_lots(conn, current_user, product_id=lot["product_id"])
    return next(l for l in lots if l["id"] == lot_id)


def list_inventory_movements(conn, current_user: dict, filters: Dict[str, Any]) -> List[Dict[str, Any]]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    clauses = ["m.store_id = ?"]
    params: List[Any] = [store_id]

    if filters.get("product_id"):
        clauses.append("m.product_id = ?")
        params.append(filters["product_id"])
    if filters.get("movement_type"):
        clauses.append("m.movement_type = ?")
        params.append(filters["movement_type"])
    if filters.get("date_from"):
        start_utc, _ = colombia_date_bounds_utc(str(filters["date_from"]))
        clauses.append("m.created_at >= ?")
        params.append(start_utc)
    if filters.get("date_to"):
        _, end_utc = colombia_date_bounds_utc(str(filters["date_to"]))
        clauses.append("m.created_at < ?")
        params.append(end_utc)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    rows = conn.execute(
        f"""
        SELECT m.*, p.name AS product_name, p.sku AS product_sku, p.unit AS product_unit,
               l.lot_number, u.full_name AS user_name
        FROM inventory_movements m
        JOIN products p ON p.id = m.product_id
        LEFT JOIN lots l ON l.id = m.lot_id
        JOIN users u ON u.id = m.user_id
        {where_sql}
        ORDER BY m.created_at DESC
        LIMIT 500
        """,
        tuple(params),
    ).fetchall()

    return [dict(r) for r in rows]


# =============================================================================
# 3. REGISTRO DE VENTAS (TRANSACCIÓN ATÓMICA + ASIGNACIÓN FEFO/FIFO)
# =============================================================================

def register_sale(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    store_id = current_user.get("store_id") or "main_store"

    items_req = payload.get("items")
    if not isinstance(items_req, list) or len(items_req) == 0:
        raise DomainError("El carrito de venta está vacío.")

    payment_method = str(payload.get("payment_method") or "efectivo").strip().lower()
    pm_row = conn.execute(
        "SELECT * FROM payment_methods WHERE code = ? AND is_active = 1",
        (payment_method,),
    ).fetchone()
    if not pm_row:
        raise DomainError(
            "Método de pago no válido. Usa efectivo, nequi, bancolombia, daviplata, transferencia o mixto."
        )

    client_op_id = str(payload.get("client_operation_id") or "").strip() or None
    if client_op_id:
        existing_sale = conn.execute(
            "SELECT id FROM sales WHERE client_operation_id = ? AND store_id = ?",
            (client_op_id, store_id),
        ).fetchone()
        if existing_sale:
            return get_sale_by_id(conn, current_user, existing_sale["id"])

    ref_date = today_iso()
    now = now_iso()

    # Consolidar cantidades si el mismo producto viene repetido en el payload
    consolidated: Dict[str, float] = {}
    for line in items_req:
        if not isinstance(line, dict):
            raise DomainError("Formato de línea de venta inválido.")
        pid = str(line.get("product_id") or "").strip()
        qty = round_qty(line.get("quantity", 0))
        if not pid or qty <= 0:
            raise DomainError("Cada línea de venta debe tener un producto válido y cantidad mayor a 0.")
        consolidated[pid] = round_qty(consolidated.get(pid, 0) + qty)

    sale_id = new_id("vta")
    folio = _next_store_folio(conn, store_id)

    subtotal_sale = 0.0
    prepared_items = []

    for pid, needed_qty in consolidated.items():
        prod = conn.execute("SELECT * FROM products WHERE id = ? AND store_id = ?", (pid, store_id)).fetchone()
        if not prod or not prod["is_active"]:
            raise DomainError(f"El producto solicitado ({pid}) no existe o está inactivo en este negocio.")

        needed_qty = validate_unit_qty(needed_qty, prod["unit"], f"La cantidad de '{prod['name']}'")

        lot_rows = conn.execute(
            "SELECT * FROM lots WHERE product_id = ? AND store_id = ?",
            (pid, store_id),
        ).fetchall()
        enriched_lots = [enrich_lot_status(dict(r), ref_date) for r in lot_rows]
        ordered_lots = sort_lots_fefo_fifo(enriched_lots)
        sellable_lots = [
            l for l in ordered_lots if l["available_quantity"] > 0 and not l["is_expired"]
        ]

        total_available = round_qty(sum(l["available_quantity"] for l in sellable_lots))
        if total_available < needed_qty:
            raise DomainError(
                f"Existencias insuficientes para '{prod['name']}': solicitado {needed_qty} {prod['unit']}, "
                f"disponible en lotes vigentes {total_available} {prod['unit']}."
            )

        remaining = needed_qty
        allocations = []
        for lot in sellable_lots:
            if remaining <= 0:
                break
            avail = lot["available_quantity"]
            take = round_qty(min(avail, remaining))
            new_avail = round_qty(avail - take)
            remaining = round_qty(remaining - take)

            allocations.append(
                {
                    "lot_id": lot["id"],
                    "lot_number": lot["lot_number"],
                    "take_qty": take,
                    "prev_stock": avail,
                    "new_stock": new_avail,
                    "unit_cost": lot["unit_cost"],
                }
            )

        unit_price = round_money(prod["sale_price"])
        line_subtotal = round_money(unit_price * needed_qty)
        subtotal_sale = round_money(subtotal_sale + line_subtotal)

        prepared_items.append(
            {
                "sale_item_id": new_id("sit"),
                "product": prod,
                "quantity": needed_qty,
                "unit_price": unit_price,
                "subtotal": line_subtotal,
                "allocations": allocations,
            }
        )

    # Descuento e impuesto (IVA) calculados en servidor
    raw_discount = payload.get("discount_amount", 0)
    discount_amount = round_money(raw_discount if raw_discount is not None and raw_discount != "" else 0)
    if discount_amount < 0:
        raise DomainError("El descuento no puede ser negativo.")
    if discount_amount > subtotal_sale:
        raise DomainError("El descuento no puede superar el subtotal de la venta.")

    taxable_base = round_money(subtotal_sale - discount_amount)
    raw_tax_rate = payload.get("tax_rate", 0)
    tax_rate = round_money(raw_tax_rate if raw_tax_rate is not None and raw_tax_rate != "" else 0)
    if tax_rate < 0 or tax_rate > 100:
        raise DomainError("La tarifa de impuesto debe estar entre 0% y 100%.")
    tax_amount = round_money(taxable_base * (tax_rate / 100.0)) if tax_rate > 0 else 0.0
    total_sale = round_money(taxable_base + tax_amount)

    # Validación de cobro y desglose de pago (Efectivo, Digitales y Mixto)
    raw_received = payload.get("amount_received")
    payment_breakdown_json = None

    if payment_method == "efectivo":
        amount_received = round_money(raw_received if raw_received is not None and raw_received != "" else total_sale)
        if amount_received < total_sale:
            raise DomainError(
                f"El efectivo recibido (${amount_received:,.0f}) es menor al total de la venta (${total_sale:,.0f})."
            )
        change_amount = round_money(amount_received - total_sale)
        payment_breakdown_json = json.dumps(
            {"cash_amount": total_sale, "transfer_amount": 0.0, "transfer_channel": None},
            ensure_ascii=False,
        )
    elif payment_method == "mixto":
        bd = payload.get("payment_breakdown") if isinstance(payload.get("payment_breakdown"), dict) else {}
        cash_part = round_money(bd.get("cash_amount", 0))
        transfer_part = round_money(bd.get("transfer_amount", 0))
        transfer_channel = str(bd.get("transfer_channel") or "nequi").strip().lower()
        if transfer_channel not in {"nequi", "bancolombia", "daviplata", "transferencia"}:
            transfer_channel = "transferencia"
        if cash_part <= 0 or transfer_part <= 0:
            raise DomainError("El pago mixto requiere un monto mayor a $0 tanto en efectivo como en transferencia.")
        if transfer_part > total_sale:
            raise DomainError("El monto de transferencia en pago mixto no puede exceder el total de la venta.")
        cash_needed = round_money(total_sale - transfer_part)
        if cash_part < cash_needed:
            raise DomainError(
                f"Efectivo insuficiente para cubrir el saldo del pago mixto (requiere ${cash_needed:,.0f})."
            )
        change_amount = round_money(cash_part - cash_needed)
        amount_received = round_money(cash_part + transfer_part)
        payment_breakdown_json = json.dumps(
            {
                "cash_amount": cash_needed,
                "cash_received": cash_part,
                "transfer_amount": transfer_part,
                "transfer_channel": transfer_channel,
            },
            ensure_ascii=False,
        )
    else:
        amount_received = total_sale
        change_amount = 0.0
        payment_breakdown_json = json.dumps(
            {"cash_amount": 0.0, "transfer_amount": total_sale, "transfer_channel": payment_method},
            ensure_ascii=False,
        )

    notes = str(payload.get("notes") or "").strip()[:500] or None

    # Evidencia de transferencia (estrictamente raster base64, sin URLs externas arbitrarias)
    tv_payload = payload.get("transfer_verification")
    tv_json = None
    if isinstance(tv_payload, dict) and tv_payload and payment_method != "efectivo":
        photo_url = validate_safe_image_url(tv_payload.get("photo_data_url"), allow_https=False)
        raw_mode = str(tv_payload.get("verification_mode") or "").strip().upper()
        if raw_mode not in {
            "REGISTRO_MANUAL",
            "REVISION_MANUAL",
            "COMPROBANTE_ADJUNTO",
            "EVIDENCIA_FOTO_QR",
            "PENDIENTE",
            "RECHAZADO",
        }:
            raw_mode = "COMPROBANTE_ADJUNTO" if photo_url else "REGISTRO_MANUAL"
        clean_tv = {
            "channel": str(tv_payload.get("channel") or payment_method).strip(),
            "reference": str(tv_payload.get("reference") or "").strip()[:80],
            "verification_mode": raw_mode,
            "payment_confirmation_status": str(
                tv_payload.get("payment_confirmation_status")
                or ("COMPROBANTE_APORTADO" if photo_url else "REGISTRADO_MANUALMENTE")
            ).strip(),
            "photo_data_url": photo_url,
            "timestamp": str(tv_payload.get("timestamp") or now),
            "timestamp_display": str(tv_payload.get("timestamp_display") or now),
        }
        tv_json = json.dumps(clean_tv, ensure_ascii=False)

    open_shift_row = conn.execute(
        "SELECT id FROM cash_shifts WHERE store_id = ? AND status = 'ABIERTO' LIMIT 1",
        (store_id,),
    ).fetchone()
    active_shift_id = open_shift_row["id"] if open_shift_row else None

    conn.execute(
        """
        INSERT INTO sales (
            id, store_id, shift_id, folio, client_operation_id, user_id, payment_method_code,
            subtotal, discount_amount, tax_rate, tax_amount, total, amount_received, change_amount,
            payment_breakdown_json, status, notes, transfer_verification_json, print_count, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETADA', ?, ?, 0, ?)
        """,
        (
            sale_id, store_id, active_shift_id, folio, client_op_id, current_user["id"], payment_method,
            subtotal_sale, discount_amount, tax_rate, tax_amount, total_sale, amount_received, change_amount,
            payment_breakdown_json, notes, tv_json, now,
        ),
    )

    for item in prepared_items:
        p = item["product"]
        conn.execute(
            """
            INSERT INTO sale_items (
                id, sale_id, product_id, product_name_snapshot,
                sku_snapshot, unit_snapshot, quantity, unit_price, subtotal
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                item["sale_item_id"], sale_id, p["id"], p["name"], p["sku"], p["unit"],
                item["quantity"], item["unit_price"], item["subtotal"],
            ),
        )

        for alloc in item["allocations"]:
            conn.execute(
                "UPDATE lots SET available_quantity = ?, updated_at = ? WHERE id = ? AND store_id = ?",
                (alloc["new_stock"], now, alloc["lot_id"], store_id),
            )
            conn.execute(
                """
                INSERT INTO sale_lot_allocations (id, sale_item_id, lot_id, lot_number, quantity, unit_cost)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("sla"), item["sale_item_id"], alloc["lot_id"],
                    alloc["lot_number"], alloc["take_qty"], alloc["unit_cost"],
                ),
            )
            conn.execute(
                """
                INSERT INTO inventory_movements (
                    id, store_id, product_id, lot_id, movement_type, quantity,
                    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
                )
                VALUES (?, ?, ?, ?, 'SALIDA_VENTA', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("mov"), store_id, p["id"], alloc["lot_id"], -alloc["take_qty"],
                    alloc["prev_stock"], alloc["new_stock"], alloc["unit_cost"],
                    f"Venta {folio} (Lote {alloc['lot_number']})", sale_id, current_user["id"], now,
                ),
            )

    if active_shift_id:
        persist_open_shift_totals(conn, store_id, active_shift_id)

    return get_sale_by_id(conn, current_user, sale_id)


def _assemble_sale_dict(row, items_list: List[Dict[str, Any]], returns_list: List[Dict[str, Any]]) -> Dict[str, Any]:
    tv_data = None
    if row["transfer_verification_json"]:
        try:
            tv_data = json.loads(row["transfer_verification_json"])
        except Exception:
            tv_data = None

    breakdown = None
    if "payment_breakdown_json" in row.keys() and row["payment_breakdown_json"]:
        try:
            breakdown = json.loads(row["payment_breakdown_json"])
        except Exception:
            breakdown = None

    store_snapshot = _format_store_dict(row) if "store_name" in row.keys() else None
    keys = row.keys()

    return {
        "id": row["id"],
        "store_id": row["store_id"],
        "shift_id": row["shift_id"],
        "folio": row["folio"],
        "user_id": row["user_id"],
        "seller_name": row["seller_name"],
        "seller_username": row["seller_username"],
        "payment_method": row["payment_method_code"],
        "payment_method_name": row["payment_method_name"],
        "subtotal": round_money(row["subtotal"]),
        "discount_amount": round_money(row["discount_amount"] if "discount_amount" in keys and row["discount_amount"] is not None else 0),
        "tax_rate": round_money(row["tax_rate"] if "tax_rate" in keys and row["tax_rate"] is not None else 0),
        "tax_amount": round_money(row["tax_amount"] if "tax_amount" in keys and row["tax_amount"] is not None else 0),
        "total": round_money(row["total"]),
        "amount_received": round_money(row["amount_received"]),
        "change_amount": round_money(row["change_amount"]),
        "payment_breakdown": breakdown,
        "status": row["status"],
        "notes": row["notes"],
        "transfer_verification": tv_data,
        "voided_at": row["voided_at"],
        "voided_by": row["voided_by"],
        "voided_by_name": row["voided_by_name"],
        "voided_by_username": row["voided_by_username"],
        "void_reason": row["void_reason"],
        "refund_issued": bool(row["refund_issued"]),
        "refund_method": row["refund_method"],
        "refund_amount": round_money(row["refund_amount"] or 0),
        "refund_shift_id": row["refund_shift_id"],
        "print_count": int(row["print_count"] if "print_count" in keys and row["print_count"] is not None else 0),
        "store_snapshot": store_snapshot,
        "returns": returns_list,
        "created_at": row["created_at"],
        "items": items_list,
    }


def get_sale_by_id(conn, current_user: dict, sale_id: str) -> Dict[str, Any]:
    store_id = current_user.get("store_id") or "main_store"
    row = conn.execute(
        """
        SELECT s.*, u.full_name AS seller_name, u.username AS seller_username,
               pm.name AS payment_method_name,
               vu.full_name AS voided_by_name, vu.username AS voided_by_username,
               st.store_name, st.nit AS store_nit, st.owner_name AS store_owner_name,
               st.owner_document AS store_owner_doc,
               st.address AS store_address, st.neighborhood AS store_neighborhood,
               st.phone AS store_phone, st.city AS store_city
        FROM sales s
        JOIN users u ON u.id = s.user_id
        JOIN payment_methods pm ON pm.code = s.payment_method_code
        LEFT JOIN users vu ON vu.id = s.voided_by
        LEFT JOIN stores st ON st.id = s.store_id
        WHERE s.id = ? AND s.store_id = ?
        """,
        (sale_id, store_id),
    ).fetchone()

    if not row:
        raise DomainError("Venta no encontrada en este negocio.", 404)

    if current_user["role"] == ROLE_TENDERO and row["user_id"] != current_user["id"]:
        raise AuthError("No tienes permiso para consultar ventas de otros usuarios.", 403)

    items_rows = conn.execute(
        "SELECT * FROM sale_items WHERE sale_id = ?",
        (sale_id,),
    ).fetchall()

    item_ids = [ir["id"] for ir in items_rows]
    allocs_by_item: Dict[str, List[Dict[str, Any]]] = {}
    if item_ids:
        placeholders = ",".join("?" for _ in item_ids)
        alloc_rows = conn.execute(
            f"SELECT sale_item_id, lot_id, lot_number, quantity, unit_cost FROM sale_lot_allocations WHERE sale_item_id IN ({placeholders})",
            tuple(item_ids),
        ).fetchall()
        for a in alloc_rows:
            allocs_by_item.setdefault(a["sale_item_id"], []).append(
                {
                    "lot_id": a["lot_id"],
                    "lot_number": a["lot_number"],
                    "quantity": round_qty(a["quantity"]),
                    "unit_cost": round_money(a["unit_cost"]),
                }
            )

    items_list = [
        {
            "id": ir["id"],
            "product_id": ir["product_id"],
            "product_name": ir["product_name_snapshot"],
            "sku": ir["sku_snapshot"],
            "product_sku": ir["sku_snapshot"],
            "unit": ir["unit_snapshot"],
            "quantity": round_qty(ir["quantity"]),
            "unit_price": round_money(ir["unit_price"]),
            "subtotal": round_money(ir["subtotal"]),
            "lots": allocs_by_item.get(ir["id"], []),
        }
        for ir in items_rows
    ]

    ret_rows = conn.execute(
        """
        SELECT sr.*, u.full_name AS user_name
        FROM sale_returns sr
        JOIN users u ON u.id = sr.user_id
        WHERE sr.sale_id = ? AND sr.store_id = ?
        ORDER BY sr.created_at DESC
        """,
        (sale_id, store_id),
    ).fetchall()
    returns_list = [
        {
            "id": rr["id"],
            "reason": rr["reason"],
            "refund_method": rr["refund_method"],
            "refund_amount": round_money(rr["refund_amount"]),
            "user_name": rr["user_name"],
            "items": json.loads(rr["items_json"] or "[]"),
            "created_at": rr["created_at"],
        }
        for rr in ret_rows
    ]

    return _assemble_sale_dict(row, items_list, returns_list)


def register_sale_print(conn, current_user: dict, sale_id: str) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    sale = get_sale_by_id(conn, current_user, sale_id)
    store_id = current_user.get("store_id") or "main_store"
    conn.execute(
        "UPDATE sales SET print_count = COALESCE(print_count, 0) + 1 WHERE id = ? AND store_id = ?",
        (sale_id, store_id),
    )
    sale["print_count"] = int(sale.get("print_count", 0)) + 1
    return sale


def list_sales(conn, current_user: dict, filters: Dict[str, Any]) -> Dict[str, Any]:
    store_id = current_user.get("store_id") or "main_store"
    clauses = ["s.store_id = ?"]
    params: List[Any] = [store_id]

    if current_user["role"] == ROLE_TENDERO:
        clauses.append("s.user_id = ?")
        params.append(current_user["id"])
    elif filters.get("user_id"):
        clauses.append("s.user_id = ?")
        params.append(filters["user_id"])

    if filters.get("shift_id"):
        clauses.append("s.shift_id = ?")
        params.append(filters["shift_id"])
    if filters.get("status"):
        clauses.append("s.status = ?")
        params.append(str(filters["status"]).upper())
    if filters.get("date_from"):
        start_utc, _ = colombia_date_bounds_utc(str(filters["date_from"]))
        clauses.append("s.created_at >= ?")
        params.append(start_utc)
    if filters.get("date_to"):
        _, end_utc = colombia_date_bounds_utc(str(filters["date_to"]))
        clauses.append("s.created_at < ?")
        params.append(end_utc)
    if filters.get("payment_method"):
        clauses.append("s.payment_method_code = ?")
        params.append(str(filters["payment_method"]).lower())
    if filters.get("product_id"):
        clauses.append(
            "EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.product_id = ?)"
        )
        params.append(filters["product_id"])

    where_sql = f"WHERE {' AND '.join(clauses)}"

    # Resumen agregado SQL sobre TODO el rango filtrado (sin truncar por LIMIT 150)
    agg_rows = conn.execute(
        f"""
        SELECT s.status, s.payment_method_code, COUNT(*) AS cnt, COALESCE(SUM(s.total), 0) AS sum_total
        FROM sales s
        {where_sql}
        GROUP BY s.status, s.payment_method_code
        """,
        tuple(params),
    ).fetchall()

    totals_by_method = {
        "efectivo": 0.0,
        "nequi": 0.0,
        "bancolombia": 0.0,
        "daviplata": 0.0,
        "transferencia": 0.0,
        "mixto": 0.0,
    }
    total_count = 0
    completed_count = 0
    voided_count = 0
    grand_total = 0.0
    voided_total = 0.0

    for ar in agg_rows:
        cnt = int(ar["cnt"] or 0)
        amt = round_money(ar["sum_total"] or 0)
        total_count += cnt
        if ar["status"] in ("COMPLETADA", "DEVOLUCION_PARCIAL"):
            completed_count += cnt
            grand_total = round_money(grand_total + amt)
            pm = ar["payment_method_code"]
            totals_by_method[pm] = round_money(totals_by_method.get(pm, 0.0) + amt)
        elif ar["status"] == "ANULADA":
            voided_count += cnt
            voided_total = round_money(voided_total + amt)

    # Cargar hasta 150 ventas recientes por lotes (sin N+1)
    sale_rows = conn.execute(
        f"""
        SELECT s.*, u.full_name AS seller_name, u.username AS seller_username,
               pm.name AS payment_method_name,
               vu.full_name AS voided_by_name, vu.username AS voided_by_username,
               st.store_name, st.nit AS store_nit, st.owner_name AS store_owner_name,
               st.owner_document AS store_owner_doc,
               st.address AS store_address, st.neighborhood AS store_neighborhood,
               st.phone AS store_phone, st.city AS store_city
        FROM sales s
        JOIN users u ON u.id = s.user_id
        JOIN payment_methods pm ON pm.code = s.payment_method_code
        LEFT JOIN users vu ON vu.id = s.voided_by
        LEFT JOIN stores st ON st.id = s.store_id
        {where_sql}
        ORDER BY s.created_at DESC
        LIMIT 150
        """,
        tuple(params),
    ).fetchall()

    sale_ids = [r["id"] for r in sale_rows]
    items_by_sale: Dict[str, List[Dict[str, Any]]] = {}
    returns_by_sale: Dict[str, List[Dict[str, Any]]] = {}

    if sale_ids:
        ph = ",".join("?" for _ in sale_ids)
        all_items = conn.execute(
            f"SELECT * FROM sale_items WHERE sale_id IN ({ph})",
            tuple(sale_ids),
        ).fetchall()
        item_ids = [ir["id"] for ir in all_items]
        allocs_by_item: Dict[str, List[Dict[str, Any]]] = {}
        if item_ids:
            iph = ",".join("?" for _ in item_ids)
            for a in conn.execute(
                f"SELECT sale_item_id, lot_id, lot_number, quantity, unit_cost FROM sale_lot_allocations WHERE sale_item_id IN ({iph})",
                tuple(item_ids),
            ).fetchall():
                allocs_by_item.setdefault(a["sale_item_id"], []).append(
                    {
                        "lot_id": a["lot_id"],
                        "lot_number": a["lot_number"],
                        "quantity": round_qty(a["quantity"]),
                        "unit_cost": round_money(a["unit_cost"]),
                    }
                )
        for ir in all_items:
            items_by_sale.setdefault(ir["sale_id"], []).append(
                {
                    "id": ir["id"],
                    "product_id": ir["product_id"],
                    "product_name": ir["product_name_snapshot"],
                    "sku": ir["sku_snapshot"],
                    "product_sku": ir["sku_snapshot"],
                    "unit": ir["unit_snapshot"],
                    "quantity": round_qty(ir["quantity"]),
                    "unit_price": round_money(ir["unit_price"]),
                    "subtotal": round_money(ir["subtotal"]),
                    "lots": allocs_by_item.get(ir["id"], []),
                }
            )

        for rr in conn.execute(
            f"""
            SELECT sr.*, u.full_name AS user_name
            FROM sale_returns sr
            JOIN users u ON u.id = sr.user_id
            WHERE sr.sale_id IN ({ph}) AND sr.store_id = ?
            ORDER BY sr.created_at DESC
            """,
            tuple(sale_ids) + (store_id,),
        ).fetchall():
            returns_by_sale.setdefault(rr["sale_id"], []).append(
                {
                    "id": rr["id"],
                    "reason": rr["reason"],
                    "refund_method": rr["refund_method"],
                    "refund_amount": round_money(rr["refund_amount"]),
                    "user_name": rr["user_name"],
                    "items": json.loads(rr["items_json"] or "[]"),
                    "created_at": rr["created_at"],
                }
            )

    sales_list = [
        _assemble_sale_dict(r, items_by_sale.get(r["id"], []), returns_by_sale.get(r["id"], []))
        for r in sale_rows
    ]

    return {
        "sales": sales_list,
        "summary": {
            "count": total_count,
            "returned_count": len(sales_list),
            "truncated": total_count > len(sales_list),
            "completed_count": completed_count,
            "voided_count": voided_count,
            "grand_total": grand_total,
            "voided_total": voided_total,
            "by_payment_method": totals_by_method,
        },
    }


# =============================================================================
# 4. AUTENTICACIÓN GOOGLE, REGISTRO RÁPIDO DE NEGOCIO Y MIGRACIÓN
# =============================================================================

def decode_and_verify_google_id_token(id_token: str) -> Dict[str, Any]:
    """
    Decodifica y verifica un ID Token JWT de Google Identity Services (GIS).
    En producción (cuando GOOGLE_CLIENT_ID está configurado y no se ejecuta en modo offline de pruebas),
    valida criptográficamente el token contra el endpoint oficial tokeninfo de Google además de iss/aud/exp/email_verified.
    """
    token_clean = str(id_token or "").strip()
    parts = token_clean.split(".")
    if len(parts) != 3:
        raise DomainError("Token de identidad de Google (JWT) con estructura inválida.", 400)

    payload_b64 = parts[1]
    padding = "=" * ((4 - len(payload_b64) % 4) % 4)
    try:
        raw_bytes = base64.urlsafe_b64decode(payload_b64 + padding)
        claims = json.loads(raw_bytes.decode("utf-8"))
    except Exception:
        raise DomainError("No se pudo decodificar el payload del token de Google.", 400)

    iss = str(claims.get("iss") or "")
    if iss not in ("https://accounts.google.com", "accounts.google.com"):
        raise DomainError("Emisor (iss) del token de Google no autorizado.", 401)

    try:
        exp = float(claims.get("exp") or 0)
    except (TypeError, ValueError):
        exp = 0
    if exp <= time.time():
        raise DomainError("El token de sesión de Google ha expirado.", 401)

    expected_aud = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    if expected_aud and str(claims.get("aud") or "") != expected_aud:
        raise DomainError("El token de Google no corresponde al GOOGLE_CLIENT_ID de esta aplicación.", 401)

    if claims.get("email_verified") is False or str(claims.get("email_verified")).lower() == "false":
        raise DomainError("El correo de la cuenta de Google no está verificado.", 401)

    allow_offline_test = os.environ.get("KAIRO_ALLOW_UNVERIFIED_GOOGLE_JWT_FOR_TESTS", "").strip() == "1"
    if expected_aud and not allow_offline_test:
        url = f"https://oauth2.googleapis.com/tokeninfo?id_token={urllib.parse.quote(token_clean, safe='')}"
        try:
            req = urllib.request.Request(url, headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=6) as resp:
                verified = json.loads(resp.read().decode("utf-8"))
        except Exception:
            raise DomainError("No se pudo verificar la firma criptográfica del token con Google.", 401)
        if str(verified.get("aud") or "") != expected_aud:
            raise DomainError("Audiencia del token rechazada por Google.", 401)
        if str(verified.get("email_verified") or "").lower() not in ("true", "1"):
            raise DomainError("Google indica que el correo no está verificado.", 401)
        return verified

    return claims


def authenticate_google_user(conn, google_payload: Dict[str, Any], ip: str = "", ua: str = "") -> Dict[str, Any]:
    credential_jwt = str(google_payload.get("credential") or "").strip()
    configured_client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    allow_simulated = (
        not configured_client_id
        and os.environ.get("KAIRO_DISABLE_SIMULATED_GOOGLE", "").strip() != "1"
    )
    auth_mode = "simulated_test"

    if credential_jwt:
        claims = decode_and_verify_google_id_token(credential_jwt)
        google_sub = str(claims.get("sub") or "").strip()
        google_email = str(claims.get("email") or "").strip().lower()
        full_name = str(claims.get("name") or claims.get("given_name") or "").strip()
        picture = str(claims.get("picture") or "")
        auth_mode = "google_gis_real"
    else:
        if not allow_simulated:
            raise AuthError(
                "El acceso con Google requiere un token JWT oficial verificado (GOOGLE_CLIENT_ID activo).",
                401,
            )
        google_sub = str(google_payload.get("sub") or google_payload.get("google_sub") or google_payload.get("id") or "").strip()
        google_email = str(google_payload.get("email") or google_payload.get("google_email") or "").strip().lower()
        full_name = str(google_payload.get("name") or google_payload.get("full_name") or "").strip()
        picture = str(google_payload.get("picture") or "")

    if not google_sub and not google_email:
        raise DomainError("Datos de identidad de Google insuficientes.", 400)

    # Buscar estrictamente por google_sub primero; por email solo cuando ya existe vínculo Google
    row = conn.execute(
        """
        SELECT u.*, r.name AS role_name,
               st.store_name, st.nit AS store_nit, st.owner_name AS store_owner_name,
               st.owner_document AS store_owner_doc,
               st.address AS store_address, st.neighborhood AS store_neighborhood,
               st.phone AS store_phone, st.city AS store_city
        FROM users u
        JOIN roles r ON r.code = u.role_code
        LEFT JOIN stores st ON st.id = u.store_id
        WHERE (u.google_sub = ? AND ? != '')
           OR (u.google_email = ? AND ? != '' AND u.password_hash = 'GOOGLE_OAUTH_ACCOUNT')
        """,
        (google_sub, google_sub, google_email, google_email),
    ).fetchone()

    if row:
        if not row["is_active"]:
            raise AuthError("Esta cuenta se encuentra desactivada. Contacta al Dueño.", 403)
        if not row["google_sub"] and google_sub:
            conn.execute("UPDATE users SET google_sub = ? WHERE id = ?", (google_sub, row["id"]))

        raw_token = create_session(conn, row["id"], ip, ua)
        return {
            "registered": True,
            "auth_mode": auth_mode,
            "token": raw_token,
            "user": {
                "id": row["id"],
                "store_id": row["store_id"] or "main_store",
                "username": row["username"],
                "full_name": row["full_name"],
                "role": row["role_code"],
                "role_name": row["role_name"],
                "is_active": bool(row["is_active"]),
                "google_sub": google_sub,
                "google_email": google_email,
                "store": _format_store_dict(row),
            },
        }

    reg_ticket = sign_ephemeral_ticket(
        {
            "purpose": "google_register",
            "google_sub": google_sub,
            "google_email": google_email,
            "full_name": full_name,
            "auth_mode": auth_mode,
        },
        ttl_seconds=900,
    )

    return {
        "registered": False,
        "needs_registration": True,
        "auth_mode": auth_mode,
        "registration_ticket": reg_ticket,
        "google_profile": {
            "google_sub": google_sub,
            "email": google_email,
            "full_name": full_name,
            "picture": picture,
        },
    }


def complete_google_store_registration(conn, payload: Dict[str, Any], ip: str = "", ua: str = "") -> Dict[str, Any]:
    configured_client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    reg_ticket = str(payload.get("registration_ticket") or "").strip()

    if reg_ticket:
        verified = verify_ephemeral_ticket(reg_ticket)
        if verified.get("purpose") != "google_register":
            raise AuthError("Ticket de registro no válido.", 401)
        google_sub = str(verified.get("google_sub") or "").strip()
        google_email = str(verified.get("google_email") or "").strip().lower()
        full_name = str(payload.get("full_name") or payload.get("name") or verified.get("full_name") or "").strip()
    else:
        if configured_client_id and os.environ.get("KAIRO_ALLOW_UNVERIFIED_GOOGLE_JWT_FOR_TESTS", "").strip() != "1":
            raise AuthError(
                "Registro con Google requiere un ticket de verificación válido emitido por /api/auth/google.",
                401,
            )
        google_sub = str(payload.get("google_sub") or payload.get("sub") or "").strip()
        google_email = str(payload.get("google_email") or payload.get("email") or "").strip().lower()
        full_name = str(payload.get("full_name") or payload.get("name") or "").strip()

    store_name = str(payload.get("store_name") or "").strip()
    nit = str(payload.get("nit") or "").strip()
    owner_name = str(payload.get("owner_name") or full_name).strip()
    owner_document = str(payload.get("owner_document") or "").strip()
    address = str(payload.get("address") or "").strip()
    neighborhood = str(payload.get("neighborhood") or "").strip()
    phone = str(payload.get("phone") or "").strip()
    city = str(payload.get("city") or "").strip()

    if not google_sub and not google_email:
        raise DomainError("Faltan datos de autenticación de Google.")
    if len(store_name) < 2:
        raise DomainError("El nombre de la tienda o negocio es obligatorio (mínimo 2 caracteres).")
    if len(full_name) < 2:
        raise DomainError("El nombre del propietario o encargado es obligatorio.")

    existing = conn.execute(
        "SELECT id FROM users WHERE (google_sub = ? AND ? != '') OR (google_email = ? AND ? != '')",
        (google_sub, google_sub, google_email, google_email),
    ).fetchone()
    if existing:
        raise DomainError("Esta cuenta de Google ya se encuentra registrada. Inicia sesión directamente.", 409)

    store_id = new_id("sto")
    user_id = new_id("usr")
    now = now_iso()

    base_user = (google_email.split("@")[0] if google_email else "dueno").lower()
    clean_username = "".join(c for c in base_user if c.isalnum() or c == "_")[:12] or "dueno"
    username = f"{clean_username}_{user_id[-4:]}"

    conn.execute(
        """
        INSERT INTO stores (id, store_name, nit, owner_name, owner_document, address, neighborhood, phone, city, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (store_id, store_name, nit or "900.000.000-1", owner_name or full_name, owner_document, address, neighborhood, phone, city, now, now),
    )
    conn.execute(
        "INSERT OR IGNORE INTO store_sequences (store_id, last_sale_seq) VALUES (?, 0)",
        (store_id,),
    )

    conn.execute(
        """
        INSERT INTO users (id, store_id, username, full_name, password_hash, role_code, is_active, google_sub, google_email, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
        """,
        (user_id, store_id, username, full_name, "GOOGLE_OAUTH_ACCOUNT", ROLE_DUENO, google_sub, google_email, now, now),
    )

    default_categories = [
        ("cat_abarrotes", "Abarrotes", "Alimentos no perecederos y despensa general"),
        ("cat_lacteos", "Lácteos y Refrigerados", "Leche, derivados lácteos y refrigerados con control de vencimiento"),
        ("cat_bebidas", "Bebidas", "Aguas, refrescos, maltas y jugos"),
        ("cat_granos", "Granos y Cereales", "Arroz, lentejas, fríjol y harinas"),
        ("cat_aseo", "Aseo y Hogar", "Productos de limpieza e higiene"),
    ]
    for cid_prefix, cname, cdesc in default_categories:
        cat_id = f"{cid_prefix}_{store_id[-6:]}"
        conn.execute(
            "INSERT OR IGNORE INTO categories (id, store_id, name, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)",
            (cat_id, store_id, cname, cdesc, now),
        )

    raw_token = create_session(conn, user_id, ip, ua)
    return {
        "token": raw_token,
        "user": {
            "id": user_id,
            "store_id": store_id,
            "username": username,
            "full_name": full_name,
            "role": ROLE_DUENO,
            "role_name": "Dueño",
            "is_active": True,
            "google_sub": google_sub,
            "google_email": google_email,
            "store": {
                "id": store_id,
                "store_name": store_name,
                "nit": nit,
                "owner_name": owner_name or full_name,
                "owner_document": owner_document,
                "address": address,
                "neighborhood": neighborhood,
                "phone": phone,
                "city": city,
            },
        },
    }


def migrate_local_data_to_store(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"
    now = now_iso()

    categories = payload.get("categories") or []
    products = payload.get("products") or []
    lots = payload.get("lots") or []

    migrated_cats = 0
    migrated_prods = 0
    migrated_lots = 0

    cat_id_map: Dict[str, str] = {}
    for c in categories:
        if not isinstance(c, dict):
            continue
        raw_cid = str(c.get("id") or "").strip()
        cname = str(c.get("name") or "").strip()
        if len(cname) < 2:
            continue
        exists = conn.execute(
            "SELECT id FROM categories WHERE name = ? AND store_id = ?",
            (cname, store_id),
        ).fetchone()
        if exists:
            if raw_cid:
                cat_id_map[raw_cid] = exists["id"]
            continue
        new_cid = new_id("cat")
        conn.execute(
            "INSERT INTO categories (id, store_id, name, description, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (new_cid, store_id, cname, str(c.get("description") or "") or None, 1 if parse_strict_bool(c.get("is_active"), True) else 0, now),
        )
        if raw_cid:
            cat_id_map[raw_cid] = new_cid
        migrated_cats += 1

    prod_id_map: Dict[str, str] = {}
    for p in products:
        if not isinstance(p, dict):
            continue
        raw_pid = str(p.get("id") or "").strip()
        sku = str(p.get("sku") or "").strip().upper()
        name = str(p.get("name") or "").strip()
        if not sku or len(name) < 2:
            continue
        try:
            sale_price = round_money(p.get("sale_price", 0))
            min_stock = round_qty(p.get("min_stock", 5))
            unit_cost = round_money(p.get("unit_cost", 0) or 0)
        except DomainError:
            continue
        if sale_price <= 0 or min_stock < 0 or unit_cost < 0:
            continue
        unit = str(p.get("unit") or "und").strip().lower()
        if unit not in VALID_UNITS:
            unit = "und"
        barcode = str(p.get("barcode") or "").strip() or None
        exists = conn.execute(
            "SELECT id FROM products WHERE sku = ? AND store_id = ?",
            (sku, store_id),
        ).fetchone()
        if exists:
            if raw_pid:
                prod_id_map[raw_pid] = exists["id"]
            continue
        if barcode and conn.execute("SELECT id FROM products WHERE barcode = ? AND store_id = ?", (barcode, store_id)).fetchone():
            barcode = None
        mapped_cat = cat_id_map.get(str(p.get("category_id") or "").strip())
        new_pid = new_id("prd")
        conn.execute(
            """
            INSERT INTO products (id, store_id, sku, barcode, name, category_id, unit, unit_cost, sale_price, min_stock, is_active, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (new_pid, store_id, sku, barcode, name, mapped_cat, unit, unit_cost, sale_price, min_stock, 1 if parse_strict_bool(p.get("is_active"), True) else 0, now, now),
        )
        if raw_pid:
            prod_id_map[raw_pid] = new_pid
        migrated_prods += 1

    for l in lots:
        if not isinstance(l, dict):
            continue
        raw_pid = str(l.get("product_id") or "").strip()
        pid = prod_id_map.get(raw_pid)
        if not pid:
            found_p = conn.execute("SELECT id FROM products WHERE id = ? AND store_id = ?", (raw_pid, store_id)).fetchone()
            pid = found_p["id"] if found_p else None
        lot_num = str(l.get("lot_number") or "").strip().upper()
        if not pid or not lot_num:
            continue
        exists = conn.execute(
            "SELECT id FROM lots WHERE product_id = ? AND lot_number = ? AND store_id = ?",
            (pid, lot_num, store_id),
        ).fetchone()
        if exists:
            continue
        try:
            init_qty = round_qty(l.get("initial_quantity") or l.get("quantity") or 0)
            avail_qty = round_qty(l.get("available_quantity") if l.get("available_quantity") is not None else init_qty)
            unit_cost = round_money(l.get("unit_cost", 0) or 0)
        except DomainError:
            continue
        if init_qty < 0 or avail_qty < 0 or unit_cost < 0:
            continue
        conn.execute(
            """
            INSERT INTO lots (id, store_id, product_id, lot_number, entry_date, expiration_date, unit_cost, initial_quantity, available_quantity, notes, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                new_id("lot"), store_id, pid, lot_num,
                validate_date_str(l.get("entry_date") or today_iso(), "fecha de ingreso", allow_none=False),
                validate_date_str(l.get("expiration_date"), "fecha de vencimiento", allow_none=True),
                unit_cost, init_qty, avail_qty, l.get("notes"), current_user["id"], now, now,
            ),
        )
        migrated_lots += 1

    return {
        "migrated_categories": migrated_cats,
        "migrated_products": migrated_prods,
        "migrated_lots": migrated_lots,
        "migrated_sales": 0,
    }


# =============================================================================
# 5. ARQUEO DE CAJA (TURNOS, EGRESOS Y CIERRE) Y ANULACIÓN ATÓMICA DE VENTAS
# =============================================================================

def compute_shift_metrics(conn, store_id: str, shift_id: str) -> Dict[str, Any]:
    """
    Cálculo 100% puro (solo lectura, compatible con PRAGMA query_only = ON) de métricas de turno:
    - Cobros en efectivo (incluyendo la fracción en efectivo de pagos mixtos)
    - Cobros digitales / transferencia (nequi, bancolombia, daviplata, transferencia y fracción digital de mixtos)
    - Egresos en efectivo y devoluciones en efectivo (anulaciones y devoluciones parciales)
    - Efectivo esperado = base_inicial + cobros_brutos_efectivo - egresos_efectivo - devoluciones_efectivo
    """
    shift_row = conn.execute(
        "SELECT * FROM cash_shifts WHERE id = ? AND store_id = ?",
        (shift_id, store_id),
    ).fetchone()
    if not shift_row:
        raise DomainError("Turno de caja no encontrado.", 404)

    opening_cash = round_money(shift_row["opening_cash"])

    sales_rows = conn.execute(
        """
        SELECT payment_method_code, status, total, payment_breakdown_json
        FROM sales
        WHERE store_id = ? AND shift_id = ?
        """,
        (store_id, shift_id),
    ).fetchall()

    by_method = {
        "efectivo": 0.0,
        "nequi": 0.0,
        "bancolombia": 0.0,
        "daviplata": 0.0,
        "transferencia": 0.0,
        "mixto": 0.0,
    }
    gross_cash_collected = 0.0
    active_cash_sales = 0.0
    transfer_sales_total = 0.0
    completed_sales_count = 0
    voided_sales_count = 0

    for s in sales_rows:
        pm = s["payment_method_code"]
        tot = round_money(s["total"])
        st = s["status"]
        cash_component = tot if pm == "efectivo" else 0.0
        transfer_component = 0.0 if pm == "efectivo" else tot

        if pm == "mixto" and s["payment_breakdown_json"]:
            try:
                bd = json.loads(s["payment_breakdown_json"])
                cash_component = round_money(bd.get("cash_amount", 0))
                transfer_component = round_money(bd.get("transfer_amount", 0))
            except Exception:
                pass

        if st in ("COMPLETADA", "DEVOLUCION_PARCIAL"):
            completed_sales_count += 1
            by_method[pm] = round_money(by_method.get(pm, 0.0) + tot)
            active_cash_sales = round_money(active_cash_sales + cash_component)
            gross_cash_collected = round_money(gross_cash_collected + cash_component)
            transfer_sales_total = round_money(transfer_sales_total + transfer_component)
        elif st == "ANULADA":
            voided_sales_count += 1
            gross_cash_collected = round_money(gross_cash_collected + cash_component)

    exp_row = conn.execute(
        "SELECT COALESCE(SUM(amount), 0) AS total_exp FROM cash_expenses WHERE store_id = ? AND shift_id = ?",
        (store_id, shift_id),
    ).fetchone()
    cash_expenses_total = round_money(exp_row["total_exp"] if exp_row else 0.0)

    ref_row = conn.execute(
        """
        SELECT COALESCE(SUM(refund_amount), 0) AS total_ref
        FROM sales
        WHERE store_id = ? AND refund_shift_id = ? AND status = 'ANULADA' AND refund_issued = 1 AND refund_method = 'efectivo'
        """,
        (store_id, shift_id),
    ).fetchone()
    void_cash_refunds = round_money(ref_row["total_ref"] if ref_row else 0.0)

    ret_cash_row = conn.execute(
        """
        SELECT COALESCE(SUM(refund_amount), 0) AS total_ret_cash
        FROM sale_returns
        WHERE store_id = ? AND shift_id = ? AND refund_method = 'efectivo'
        """,
        (store_id, shift_id),
    ).fetchone()
    partial_cash_refunds = round_money(ret_cash_row["total_ret_cash"] if ret_cash_row else 0.0)
    cash_refunds_total = round_money(void_cash_refunds + partial_cash_refunds)

    transfer_ref_row = conn.execute(
        """
        SELECT COALESCE(SUM(refund_amount), 0) AS total_tref
        FROM sales
        WHERE store_id = ? AND refund_shift_id = ? AND status = 'ANULADA' AND refund_issued = 1 AND refund_method != 'efectivo'
        """,
        (store_id, shift_id),
    ).fetchone()
    ret_transfer_row = conn.execute(
        """
        SELECT COALESCE(SUM(refund_amount), 0) AS total_ret_t
        FROM sale_returns
        WHERE store_id = ? AND shift_id = ? AND refund_method != 'efectivo'
        """,
        (store_id, shift_id),
    ).fetchone()
    transfer_refunds_total = round_money(
        (transfer_ref_row["total_tref"] if transfer_ref_row else 0.0)
        + (ret_transfer_row["total_ret_t"] if ret_transfer_row else 0.0)
    )

    expected_cash = round_money(opening_cash + gross_cash_collected - cash_expenses_total - cash_refunds_total)

    return {
        "opening_cash": opening_cash,
        "active_cash_sales": active_cash_sales,
        "gross_cash_collected": gross_cash_collected,
        "transfer_sales_total": transfer_sales_total,
        "cash_expenses_total": cash_expenses_total,
        "cash_refunds_total": cash_refunds_total,
        "transfer_refunds_total": transfer_refunds_total,
        "expected_cash": expected_cash,
        "by_payment_method": by_method,
        "completed_sales_count": completed_sales_count,
        "voided_sales_count": voided_sales_count,
    }


def persist_open_shift_totals(conn, store_id: str, shift_id: str) -> Dict[str, Any]:
    """Recalcula y persiste los totales de un turno ABIERTO únicamente dentro de transacciones de escritura."""
    metrics = compute_shift_metrics(conn, store_id, shift_id)
    conn.execute(
        """
        UPDATE cash_shifts
        SET cash_sales_total = ?,
            transfer_sales_total = ?,
            cash_expenses_total = ?,
            cash_refunds_total = ?,
            expected_cash = ?
        WHERE id = ? AND store_id = ? AND status = 'ABIERTO'
        """,
        (
            metrics["active_cash_sales"],
            metrics["transfer_sales_total"],
            metrics["cash_expenses_total"],
            metrics["cash_refunds_total"],
            metrics["expected_cash"],
            shift_id,
            store_id,
        ),
    )
    return metrics


# Alias retrocompatible para pruebas existentes
recalculate_open_shift_totals = persist_open_shift_totals


def format_shift_detail(conn, store_id: str, shift_id: str) -> Dict[str, Any]:
    row = conn.execute(
        """
        SELECT cs.*,
               uo.full_name AS opened_by_name, uo.username AS opened_by_username,
               uc.full_name AS closed_by_name, uc.username AS closed_by_username
        FROM cash_shifts cs
        JOIN users uo ON uo.id = cs.opened_by
        LEFT JOIN users uc ON uc.id = cs.closed_by
        WHERE cs.id = ? AND cs.store_id = ?
        """,
        (shift_id, store_id),
    ).fetchone()
    if not row:
        raise DomainError("Turno no encontrado.", 404)

    metrics = compute_shift_metrics(conn, store_id, shift_id)

    expenses_rows = conn.execute(
        """
        SELECT ce.*, u.full_name AS user_name, u.username
        FROM cash_expenses ce
        JOIN users u ON u.id = ce.user_id
        WHERE ce.shift_id = ? AND ce.store_id = ?
        ORDER BY ce.created_at DESC
        """,
        (shift_id, store_id),
    ).fetchall()

    # Incluir ajustes post-cierre tanto en el turno original cerrado como en el turno activo que asumió el reembolso
    post_adj_rows = conn.execute(
        """
        SELECT pca.*, s.folio AS sale_folio, u.full_name AS user_name
        FROM post_closure_adjustments pca
        JOIN sales s ON s.id = pca.sale_id
        JOIN users u ON u.id = pca.user_id
        WHERE (pca.original_shift_id = ? OR pca.active_shift_id = ?) AND pca.store_id = ?
        ORDER BY pca.created_at DESC
        """,
        (shift_id, shift_id, store_id),
    ).fetchall()

    is_closed = row["status"] == "CERRADO"
    closed_snap = None
    if is_closed and "closed_snapshot_json" in row.keys() and row["closed_snapshot_json"]:
        try:
            closed_snap = json.loads(row["closed_snapshot_json"])
        except Exception:
            closed_snap = None

    expected_val = round_money(row["expected_cash"]) if is_closed else metrics["expected_cash"]
    counted_val = round_money(row["counted_cash"]) if row["counted_cash"] is not None else None
    diff_val = round_money(row["difference_cash"]) if row["difference_cash"] is not None else None

    return {
        "id": row["id"],
        "store_id": row["store_id"],
        "status": row["status"],
        "opened_by": row["opened_by"],
        "opened_by_name": row["opened_by_name"],
        "opened_by_username": row["opened_by_username"],
        "opened_at": row["opened_at"],
        "closed_by": row["closed_by"],
        "closed_by_name": row["closed_by_name"],
        "closed_by_username": row["closed_by_username"],
        "closed_at": row["closed_at"],
        "opening_cash": round_money(row["opening_cash"]),
        "cash_sales_total": round_money(row["cash_sales_total"]) if is_closed else metrics["active_cash_sales"],
        "gross_cash_collected": closed_snap["gross_cash_collected"] if closed_snap else metrics["gross_cash_collected"],
        "transfer_sales_total": round_money(row["transfer_sales_total"]) if is_closed else metrics["transfer_sales_total"],
        "cash_expenses_total": round_money(row["cash_expenses_total"]) if is_closed else metrics["cash_expenses_total"],
        "cash_refunds_total": round_money(row["cash_refunds_total"]) if is_closed else metrics["cash_refunds_total"],
        "transfer_refunds_total": closed_snap["transfer_refunds_total"] if closed_snap else metrics["transfer_refunds_total"],
        "expected_cash": expected_val,
        "counted_cash": counted_val,
        "difference_cash": diff_val,
        "difference_status": row["difference_status"],
        "by_payment_method": closed_snap["by_payment_method"] if closed_snap else metrics["by_payment_method"],
        "completed_sales_count": closed_snap["completed_sales_count"] if closed_snap else metrics["completed_sales_count"],
        "voided_sales_count": closed_snap["voided_sales_count"] if closed_snap else metrics["voided_sales_count"],
        "notes": row["notes"],
        "closing_notes": row["closing_notes"],
        "expenses": [
            {
                "id": e["id"],
                "shift_id": e["shift_id"],
                "amount": round_money(e["amount"]),
                "reason": e["reason"],
                "category": e["category"],
                "user_id": e["user_id"],
                "user_name": e["user_name"],
                "username": e["username"],
                "created_at": e["created_at"],
            }
            for e in expenses_rows
        ],
        "post_closure_adjustments": [
            {
                "id": p["id"],
                "sale_id": p["sale_id"],
                "sale_folio": p["sale_folio"],
                "original_shift_id": p["original_shift_id"],
                "active_shift_id": p["active_shift_id"],
                "refund_amount": round_money(p["refund_amount"]),
                "refund_method": p["refund_method"],
                "reason": p["reason"],
                "user_name": p["user_name"],
                "created_at": p["created_at"],
            }
            for p in post_adj_rows
        ],
    }


def open_cash_shift(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    store_id = current_user.get("store_id") or "main_store"

    existing = conn.execute(
        "SELECT id, opened_by, opened_at FROM cash_shifts WHERE store_id = ? AND status = 'ABIERTO' LIMIT 1",
        (store_id,),
    ).fetchone()
    if existing:
        raise DomainError(
            "Ya existe un turno de caja abierto en este negocio. Debes cerrar el turno actual antes de abrir uno nuevo.",
            409,
        )

    opening_cash = round_money(payload.get("opening_cash", 0))
    if opening_cash < 0:
        raise DomainError("La base inicial en efectivo no puede ser negativa.")

    notes = str(payload.get("notes") or "").strip()[:400] or None
    shift_id = new_id("shf")
    now = now_iso()

    conn.execute(
        """
        INSERT INTO cash_shifts (
            id, store_id, opened_by, opened_at, opening_cash,
            cash_sales_total, transfer_sales_total, cash_expenses_total, cash_refunds_total,
            expected_cash, status, notes
        )
        VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, ?, 'ABIERTO', ?)
        """,
        (shift_id, store_id, current_user["id"], now, opening_cash, opening_cash, notes),
    )

    return format_shift_detail(conn, store_id, shift_id)


def get_current_cash_shift(conn, current_user: dict, filters: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    store_id = current_user.get("store_id") or "main_store"
    filters = filters or {}

    open_row = conn.execute(
        "SELECT id FROM cash_shifts WHERE store_id = ? AND status = 'ABIERTO' LIMIT 1",
        (store_id,),
    ).fetchone()

    active_shift = format_shift_detail(conn, store_id, open_row["id"]) if open_row else None

    # Restringir historial completo de arqueos al Dueño (evita fuga de ingresos totales al Tendero)
    if current_user.get("role") != ROLE_DUENO:
        return {
            "active_shift": active_shift,
            "history": [],
        }

    clauses = ["store_id = ?"]
    params: List[Any] = [store_id]
    if filters.get("date_from"):
        start_utc, _ = colombia_date_bounds_utc(str(filters["date_from"]))
        clauses.append("opened_at >= ?")
        params.append(start_utc)
    if filters.get("date_to"):
        _, end_utc = colombia_date_bounds_utc(str(filters["date_to"]))
        clauses.append("opened_at < ?")
        params.append(end_utc)

    where_sql = " AND ".join(clauses)
    history_rows = conn.execute(
        f"""
        SELECT id FROM cash_shifts
        WHERE {where_sql}
        ORDER BY opened_at DESC
        LIMIT 100
        """,
        tuple(params),
    ).fetchall()

    history = [format_shift_detail(conn, store_id, r["id"]) for r in history_rows]

    return {
        "active_shift": active_shift,
        "history": history,
    }


def register_cash_expense(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    store_id = current_user.get("store_id") or "main_store"

    open_row = conn.execute(
        "SELECT id, expected_cash FROM cash_shifts WHERE store_id = ? AND status = 'ABIERTO' LIMIT 1",
        (store_id,),
    ).fetchone()
    if not open_row:
        raise DomainError("No hay un turno de caja abierto para registrar el egreso en efectivo.", 409)

    shift_id = open_row["id"]
    amount = round_money(payload.get("amount", 0))
    reason = str(payload.get("reason") or "").strip()
    category = str(payload.get("category") or "PROVEEDOR_MENOR").strip().upper()

    if amount <= 0:
        raise DomainError("El monto del egreso debe ser mayor a $0.")
    if len(reason) < 3:
        raise DomainError("Debes indicar el motivo del egreso (mínimo 3 caracteres).")

    expense_id = new_id("exp")
    now = now_iso()

    conn.execute(
        """
        INSERT INTO cash_expenses (id, store_id, shift_id, amount, reason, category, user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (expense_id, store_id, shift_id, amount, reason, category, current_user["id"], now),
    )

    persist_open_shift_totals(conn, store_id, shift_id)
    updated_shift = format_shift_detail(conn, store_id, shift_id)
    created_exp = next((e for e in updated_shift["expenses"] if e["id"] == expense_id), None)

    return {
        "expense": created_exp,
        "shift": updated_shift,
    }


def close_cash_shift(conn, current_user: dict, shift_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    store_id = current_user.get("store_id") or "main_store"

    shift_row = conn.execute(
        "SELECT * FROM cash_shifts WHERE id = ? AND store_id = ?",
        (shift_id, store_id),
    ).fetchone()
    if not shift_row:
        raise DomainError("Turno de caja no encontrado en este negocio.", 404)

    if shift_row["status"] == "CERRADO":
        raise DomainError("Este turno de caja ya fue cerrado previamente.", 409)

    if "counted_cash" not in payload or payload.get("counted_cash") is None or str(payload.get("counted_cash")).strip() == "":
        raise DomainError("Debes ingresar el efectivo físico contado en el cajón para cerrar el turno.")

    counted_cash = round_money(payload.get("counted_cash"))
    if counted_cash < 0:
        raise DomainError("El efectivo contado no puede ser negativo.")

    closing_notes = str(payload.get("closing_notes") or payload.get("notes") or "").strip()[:500] or None

    metrics = compute_shift_metrics(conn, store_id, shift_id)
    expected_cash = metrics["expected_cash"]
    difference_cash = round_money(counted_cash - expected_cash)

    if abs(difference_cash) < 0.01:
        difference_cash = 0.0
        diff_status = "CUADRADO"
    elif difference_cash > 0:
        diff_status = "SOBRANTE"
    else:
        diff_status = "FALTANTE"

    closed_snapshot = {
        "gross_cash_collected": metrics["gross_cash_collected"],
        "transfer_refunds_total": metrics["transfer_refunds_total"],
        "by_payment_method": metrics["by_payment_method"],
        "completed_sales_count": metrics["completed_sales_count"],
        "voided_sales_count": metrics["voided_sales_count"],
    }

    now = now_iso()

    conn.execute(
        """
        UPDATE cash_shifts
        SET status = 'CERRADO',
            closed_by = ?,
            closed_at = ?,
            cash_sales_total = ?,
            transfer_sales_total = ?,
            cash_expenses_total = ?,
            cash_refunds_total = ?,
            expected_cash = ?,
            counted_cash = ?,
            difference_cash = ?,
            difference_status = ?,
            closing_notes = ?,
            closed_snapshot_json = ?
        WHERE id = ? AND store_id = ?
        """,
        (
            current_user["id"],
            now,
            metrics["active_cash_sales"],
            metrics["transfer_sales_total"],
            metrics["cash_expenses_total"],
            metrics["cash_refunds_total"],
            expected_cash,
            counted_cash,
            difference_cash,
            diff_status,
            closing_notes,
            json.dumps(closed_snapshot, ensure_ascii=False),
            shift_id,
            store_id,
        ),
    )

    return format_shift_detail(conn, store_id, shift_id)


def void_sale(conn, current_user: dict, sale_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    sale_row = conn.execute(
        "SELECT * FROM sales WHERE id = ? AND store_id = ?",
        (sale_id, store_id),
    ).fetchone()
    if not sale_row:
        raise DomainError("Venta no encontrada en este negocio.", 404)

    void_op_id = str(payload.get("void_operation_id") or payload.get("client_operation_id") or "").strip() or None

    if sale_row["status"] == "ANULADA":
        if void_op_id and sale_row["void_operation_id"] == void_op_id:
            return get_sale_by_id(conn, current_user, sale_id)
        raise DomainError(f"La venta {sale_row['folio']} ya fue anulada previamente. No se puede devolver el stock dos veces.", 409)

    if void_op_id:
        conflict = conn.execute(
            "SELECT id FROM sales WHERE store_id = ? AND void_operation_id = ? AND id != ?",
            (store_id, void_op_id, sale_id),
        ).fetchone()
        if conflict:
            raise DomainError("El identificador de operación de anulación ya fue usado en otra venta.", 409)

    reason = str(payload.get("reason") or payload.get("void_reason") or "").strip()
    if len(reason) < 3:
        raise DomainError("El motivo de anulación es obligatorio (mínimo 3 caracteres).")

    refund_issued = parse_strict_bool(payload.get("refund_issued"), default=True)
    raw_refund_method = str(payload.get("refund_method") or sale_row["payment_method_code"]).strip().lower()
    if raw_refund_method not in VALID_PAYMENT_METHODS:
        raw_refund_method = sale_row["payment_method_code"]

    refund_method = raw_refund_method if refund_issued else None
    refund_amount = round_money(sale_row["total"]) if refund_issued else 0.0

    now = now_iso()

    items_rows = conn.execute(
        "SELECT * FROM sale_items WHERE sale_id = ?",
        (sale_id,),
    ).fetchall()

    for item in items_rows:
        alloc_rows = conn.execute(
            "SELECT * FROM sale_lot_allocations WHERE sale_item_id = ?",
            (item["id"],),
        ).fetchall()

        for alloc in alloc_rows:
            lot_row = conn.execute(
                "SELECT * FROM lots WHERE id = ? AND store_id = ?",
                (alloc["lot_id"], store_id),
            ).fetchone()
            if not lot_row:
                continue

            prev_stock = round_qty(lot_row["available_quantity"])
            restore_qty = round_qty(alloc["quantity"])
            new_stock = round_qty(prev_stock + restore_qty)

            conn.execute(
                "UPDATE lots SET available_quantity = ?, updated_at = ? WHERE id = ? AND store_id = ?",
                (new_stock, now, lot_row["id"], store_id),
            )

            conn.execute(
                """
                INSERT INTO inventory_movements (
                    id, store_id, product_id, lot_id, movement_type, quantity,
                    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
                )
                VALUES (?, ?, ?, ?, 'ENTRADA_ANULACION', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("mov"), store_id, item["product_id"], lot_row["id"], restore_qty,
                    prev_stock, new_stock, round_money(alloc["unit_cost"]),
                    f"Anulación venta {sale_row['folio']} (Lote {alloc['lot_number']}): {reason}",
                    sale_id, current_user["id"], now,
                ),
            )

    open_shift_row = conn.execute(
        "SELECT id FROM cash_shifts WHERE store_id = ? AND status = 'ABIERTO' LIMIT 1",
        (store_id,),
    ).fetchone()
    current_open_shift_id = open_shift_row["id"] if open_shift_row else None

    original_shift_id = sale_row["shift_id"]
    original_shift_status = None
    if original_shift_id:
        orig_shf = conn.execute(
            "SELECT status FROM cash_shifts WHERE id = ? AND store_id = ?",
            (original_shift_id, store_id),
        ).fetchone()
        if orig_shf:
            original_shift_status = orig_shf["status"]

    refund_shift_id = current_open_shift_id if refund_issued else None

    if original_shift_status == "CERRADO" or (original_shift_id is None and refund_issued):
        conn.execute(
            """
            INSERT INTO post_closure_adjustments (
                id, store_id, original_shift_id, active_shift_id, sale_id,
                refund_amount, refund_method, reason, user_id, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                new_id("pca"), store_id, original_shift_id, current_open_shift_id, sale_id,
                refund_amount, refund_method or "SIN_DEVOLUCION", reason, current_user["id"], now,
            ),
        )

    conn.execute(
        """
        UPDATE sales
        SET status = 'ANULADA',
            voided_at = ?,
            voided_by = ?,
            void_reason = ?,
            void_operation_id = ?,
            refund_issued = ?,
            refund_method = ?,
            refund_amount = ?,
            refund_shift_id = ?
        WHERE id = ? AND store_id = ?
        """,
        (
            now, current_user["id"], reason, void_op_id,
            1 if refund_issued else 0, refund_method, refund_amount, refund_shift_id,
            sale_id, store_id,
        ),
    )

    if current_open_shift_id:
        persist_open_shift_totals(conn, store_id, current_open_shift_id)

    return get_sale_by_id(conn, current_user, sale_id)


def create_partial_return(conn, current_user: dict, sale_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Registra una devolución parcial de uno o varios ítems de una venta completada,
    reingresando existencias a los lotes exactos asignados y registrando Kardex ENTRADA_DEVOLUCION.
    """
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    sale_row = conn.execute(
        "SELECT * FROM sales WHERE id = ? AND store_id = ?",
        (sale_id, store_id),
    ).fetchone()
    if not sale_row:
        raise DomainError("Venta no encontrada en este negocio.", 404)
    if sale_row["status"] == "ANULADA":
        raise DomainError("No se puede registrar devolución parcial sobre una venta ya anulada.", 409)

    reason = str(payload.get("reason") or "").strip()
    if len(reason) < 3:
        raise DomainError("Debes indicar un motivo para la devolución (mínimo 3 caracteres).")

    req_items = payload.get("items")
    if not isinstance(req_items, list) or len(req_items) == 0:
        raise DomainError("Selecciona al menos un producto para devolver.")

    refund_method = str(payload.get("refund_method") or sale_row["payment_method_code"]).strip().lower()
    if refund_method not in VALID_PAYMENT_METHODS:
        refund_method = "efectivo"

    # Calcular cantidades ya devueltas previamente para esta venta
    prior_returns = conn.execute(
        "SELECT items_json FROM sale_returns WHERE sale_id = ? AND store_id = ?",
        (sale_id, store_id),
    ).fetchall()
    returned_by_item: Dict[str, float] = {}
    for pr in prior_returns:
        for ri in json.loads(pr["items_json"] or "[]"):
            iid = ri.get("sale_item_id")
            if iid:
                returned_by_item[iid] = round_qty(returned_by_item.get(iid, 0) + float(ri.get("quantity", 0)))

    sale_items = {
        r["id"]: r
        for r in conn.execute("SELECT * FROM sale_items WHERE sale_id = ?", (sale_id,)).fetchall()
    }

    sale_items_by_prod = {r["product_id"]: r for r in sale_items.values()}

    now = now_iso()
    total_refund = 0.0
    processed_lines = []

    for req in req_items:
        item_id = str(req.get("sale_item_id") or "").strip()
        si = sale_items.get(item_id)
        if not si and req.get("product_id"):
            si = sale_items_by_prod.get(str(req.get("product_id")).strip())
            if si:
                item_id = si["id"]
        if not si:
            raise DomainError("Línea de venta no encontrada para devolución.", 400)
        qty_to_return = validate_unit_qty(req.get("quantity", 0), si["unit_snapshot"], f"Cantidad a devolver de '{si['product_name_snapshot']}'")
        if qty_to_return <= 0:
            raise DomainError("La cantidad a devolver debe ser mayor a cero.")
        already_ret = returned_by_item.get(item_id, 0.0)
        max_allowed = round_qty(round_qty(si["quantity"]) - already_ret)
        if qty_to_return > max_allowed:
            raise DomainError(
                f"Solo puedes devolver hasta {max_allowed} {si['unit_snapshot']} de '{si['product_name_snapshot']}'."
            )

        # Restaurar lotes proporcionalmente desde sale_lot_allocations
        allocs = conn.execute(
            "SELECT * FROM sale_lot_allocations WHERE sale_item_id = ?",
            (item_id,),
        ).fetchall()
        remaining = qty_to_return
        restored_lots = []
        for alloc in allocs:
            if remaining <= 0:
                break
            take_back = round_qty(min(round_qty(alloc["quantity"]), remaining))
            if take_back <= 0:
                continue
            lot_row = conn.execute(
                "SELECT * FROM lots WHERE id = ? AND store_id = ?",
                (alloc["lot_id"], store_id),
            ).fetchone()
            if not lot_row:
                continue
            prev_stock = round_qty(lot_row["available_quantity"])
            new_stock = round_qty(prev_stock + take_back)
            conn.execute(
                "UPDATE lots SET available_quantity = ?, updated_at = ? WHERE id = ? AND store_id = ?",
                (new_stock, now, lot_row["id"], store_id),
            )
            conn.execute(
                """
                INSERT INTO inventory_movements (
                    id, store_id, product_id, lot_id, movement_type, quantity,
                    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
                )
                VALUES (?, ?, ?, ?, 'ENTRADA_DEVOLUCION', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("mov"), store_id, si["product_id"], lot_row["id"], take_back,
                    prev_stock, new_stock, round_money(alloc["unit_cost"]),
                    f"Devolución parcial {sale_row['folio']} (Lote {alloc['lot_number']}): {reason}",
                    sale_id, current_user["id"], now,
                ),
            )
            restored_lots.append({"lot_id": lot_row["id"], "lot_number": alloc["lot_number"], "quantity": take_back})
            remaining = round_qty(remaining - take_back)

        line_refund = round_money(round_money(si["unit_price"]) * qty_to_return)
        total_refund = round_money(total_refund + line_refund)
        processed_lines.append(
            {
                "sale_item_id": item_id,
                "product_id": si["product_id"],
                "product_name": si["product_name_snapshot"],
                "quantity": qty_to_return,
                "unit_price": round_money(si["unit_price"]),
                "refund_subtotal": line_refund,
                "lots": restored_lots,
            }
        )

    open_shift_row = conn.execute(
        "SELECT id FROM cash_shifts WHERE store_id = ? AND status = 'ABIERTO' LIMIT 1",
        (store_id,),
    ).fetchone()
    current_open_shift_id = open_shift_row["id"] if open_shift_row else None

    conn.execute(
        """
        INSERT INTO sale_returns (
            id, store_id, sale_id, shift_id, user_id, reason, refund_method, refund_amount, items_json, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            new_id("ret"), store_id, sale_id, current_open_shift_id, current_user["id"],
            reason, refund_method, total_refund, json.dumps(processed_lines, ensure_ascii=False), now,
        ),
    )

    conn.execute(
        "UPDATE sales SET status = 'DEVOLUCION_PARCIAL' WHERE id = ? AND store_id = ? AND status = 'COMPLETADA'",
        (sale_id, store_id),
    )

    if current_open_shift_id:
        persist_open_shift_totals(conn, store_id, current_open_shift_id)

    return get_sale_by_id(conn, current_user, sale_id)


# =============================================================================
# 6. MURO DE RESEÑAS PRIVADO (PERSISTIDO EN SQLITE POR NEGOCIO)
# =============================================================================

def list_reviews(conn, current_user: dict) -> List[Dict[str, Any]]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    store_id = current_user.get("store_id") or "main_store"
    rows = conn.execute(
        """
        SELECT id, store_id, user_id, author_name, author_role, rating, category, comment, created_at
        FROM reviews
        WHERE store_id = ?
        ORDER BY created_at DESC
        LIMIT 100
        """,
        (store_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def create_review(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO, ROLE_TENDERO})
    store_id = current_user.get("store_id") or "main_store"
    try:
        rating = int(payload.get("rating", 0))
    except (TypeError, ValueError):
        rating = 0
    if rating < 1 or rating > 5:
        raise DomainError("La calificación debe estar entre 1 y 5 estrellas.")
    category = str(payload.get("category") or "Velocidad del POS").strip()[:80]
    comment = str(payload.get("comment") or "").strip()[:1000]
    if len(comment) < 5:
        raise DomainError("Escribe un comentario de al menos 5 caracteres.")

    rid = new_id("rev")
    now = now_iso()
    author_name = current_user.get("full_name") or current_user.get("username") or "Usuario"
    author_role = current_user.get("role_name") or ("Dueño" if current_user.get("role") == ROLE_DUENO else "Tendero")

    conn.execute(
        """
        INSERT INTO reviews (id, store_id, user_id, author_name, author_role, rating, category, comment, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (rid, store_id, current_user["id"], author_name, author_role, rating, category, comment, now),
    )
    return {
        "id": rid,
        "store_id": store_id,
        "user_id": current_user["id"],
        "author_name": author_name,
        "author_role": author_role,
        "rating": rating,
        "category": category,
        "comment": comment,
        "created_at": now,
    }

