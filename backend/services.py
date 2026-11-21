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
import os
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from backend.database import new_id, now_iso, today_iso
from backend.security import (
    ROLE_DUENO,
    ROLE_TENDERO,
    VALID_ROLES,
    AuthError,
    create_session,
    hash_password,
    require_role,
    revoke_all_user_sessions,
    verify_password,
)


class DomainError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def round_money(val: Any) -> float:
    try:
        n = float(val)
    except (TypeError, ValueError):
        raise DomainError("Importe monetario inválido.")
    return round(n, 2)


def round_qty(val: Any) -> float:
    try:
        n = float(val)
    except (TypeError, ValueError):
        raise DomainError("Cantidad numérica inválida.")
    return round(n, 3)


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
# 1. INICIALIZACIÓN Y USUARIOS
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

    # Asegurar registro de tienda
    conn.execute(
        """
        INSERT OR IGNORE INTO stores (id, store_name, nit, owner_name, owner_document, address, neighborhood, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            store_id,
            store_name,
            nit,
            full_name,
            str(payload.get("owner_document") or ""),
            str(payload.get("address") or ""),
            str(payload.get("neighborhood") or ""),
            now,
            now,
        ),
    )

    conn.execute(
        """
        INSERT INTO users (id, store_id, username, full_name, password_hash, role_code, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
        """,
        (user_id, store_id, username, full_name, pwd_hash, ROLE_DUENO, now, now),
    )

    # Crear categorías base limpias (sin datos ficticios engañosos, solo clasificación estándar)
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
               st.address AS store_address, st.neighborhood AS store_neighborhood
        FROM users u
        JOIN roles r ON r.code = u.role_code
        LEFT JOIN stores st ON st.id = u.store_id
        WHERE u.username = ?
        """,
        (clean_user,),
    ).fetchone()

    if not row or not verify_password(password, row["password_hash"]):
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
            "store": {
                "id": row["store_id"],
                "store_name": row["store_name"] or "Tienda Kairo",
                "nit": row["store_nit"] or "",
            } if row["store_id"] else None,
        },
    }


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

    exists = conn.execute("SELECT id FROM users WHERE username = ? AND store_id = ?", (username, store_id)).fetchone()
    if exists:
        raise DomainError(f"El nombre de usuario '{username}' ya está registrado en este negocio.", 409)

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
    is_active = bool(payload.get("is_active", bool(target["is_active"])))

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

    if not is_active:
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
        "SELECT id, name, description, is_active, created_at FROM categories WHERE store_id = ? OR store_id = 'main_store' ORDER BY name ASC",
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
        raise DomainError(f"La categoría '{name}' ya existe.", 409)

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


def list_products(conn, current_user: dict, include_inactive: bool = False) -> List[Dict[str, Any]]:
    ref_date = today_iso()
    is_owner = current_user.get("role") == ROLE_DUENO
    store_id = current_user.get("store_id") or "main_store"

    where_clause = "WHERE p.store_id = ?" if (is_owner and include_inactive) else "WHERE p.store_id = ? AND p.is_active = 1"
    prod_rows = conn.execute(
        f"""
        SELECT p.*, c.name AS category_name
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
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
        p_Lots = sort_lots_fefo_fifo(lots_by_product.get(pr["id"], []))
        sellable_lots = [
            l for l in p_Lots if l["available_quantity"] > 0 and not l["is_expired"]
        ]
        expired_lots = [
            l for l in p_Lots if l["available_quantity"] > 0 and l["is_expired"]
        ]
        expiring_soon_lots = [
            l for l in sellable_lots if l["is_expiring_soon"]
        ]

        available_stock = round_qty(sum(l["available_quantity"] for l in sellable_lots))
        expired_stock = round_qty(sum(l["available_quantity"] for l in expired_lots))
        next_lot = sellable_lots[0] if sellable_lots else None

        item = {
            "id": pr["id"],
            "sku": pr["sku"],
            "barcode": pr["barcode"],
            "name": pr["name"],
            "category_id": pr["category_id"],
            "category_name": pr["category_name"] or "Sin categoría",
            "unit": pr["unit"],
            "sale_price": round_money(pr["sale_price"]),
            "min_stock": round_qty(pr["min_stock"]),
            "is_active": bool(pr["is_active"]),
            "available_stock": available_stock,
            "expired_stock": expired_stock,
            "is_low_stock": available_stock <= round_qty(pr["min_stock"]),
            "next_lot_number": next_lot["lot_number"] if next_lot else None,
            "next_lot_expiration": next_lot["expiration_date"] if next_lot else None,
            "expiring_soon_count": len(expiring_soon_lots),
            "expired_lots_count": len(expired_lots),
            "active_lots_count": len(sellable_lots),
        }

        if is_owner:
            item["lots"] = p_Lots

        results.append(item)

    return results


def create_product(conn, current_user: dict, payload: Dict[str, Any]) -> Dict[str, Any]:
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    name = str(payload.get("name") or "").strip()
    sku = str(payload.get("sku") or "").strip().upper()
    barcode = str(payload.get("barcode") or "").strip() or None
    category_id = payload.get("category_id") or None
    unit = str(payload.get("unit") or "und").strip().lower()
    sale_price = round_money(payload.get("sale_price", 0))
    min_stock = round_qty(payload.get("min_stock", 5))

    if len(name) < 2:
        raise DomainError("El nombre del producto es obligatorio.")
    if not sku:
        raise DomainError("El código SKU es obligatorio.")
    if unit not in {"und", "kg", "lb", "lt", "gr", "caja"}:
        raise DomainError("Unidad de medida no válida.")
    if sale_price <= 0:
        raise DomainError("El precio de venta debe ser mayor a cero.")
    if min_stock < 0:
        raise DomainError("El stock mínimo no puede ser negativo.")

    if conn.execute("SELECT id FROM products WHERE sku = ? AND store_id = ?", (sku, store_id)).fetchone():
        raise DomainError(f"Ya existe un producto con el SKU '{sku}' en tu negocio.", 409)
    if barcode and conn.execute("SELECT id FROM products WHERE barcode = ? AND store_id = ?", (barcode, store_id)).fetchone():
        raise DomainError(f"Ya existe un producto con el código de barras '{barcode}' en tu negocio.", 409)

    pid = new_id("prd")
    now = now_iso()

    conn.execute(
        """
        INSERT INTO products (id, store_id, sku, barcode, name, category_id, unit, sale_price, min_stock, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        """,
        (pid, store_id, sku, barcode, name, category_id, unit, sale_price, min_stock, now, now),
    )

    # Si se incluye un lote inicial opcional al crear el producto
    initial_lot = payload.get("initial_lot")
    if isinstance(initial_lot, dict) and round_qty(initial_lot.get("quantity", 0)) > 0:
        create_lot(
            conn,
            current_user,
            {
                "product_id": pid,
                "lot_number": initial_lot.get("lot_number") or f"L-{today_iso().replace('-', '')}-01",
                "quantity": initial_lot.get("quantity"),
                "unit_cost": initial_lot.get("unit_cost", 0),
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
    category_id = payload.get("category_id", existing["category_id"]) or None
    unit = str(payload.get("unit", existing["unit"])).strip().lower()
    sale_price = round_money(payload.get("sale_price", existing["sale_price"]))
    min_stock = round_qty(payload.get("min_stock", existing["min_stock"]))
    is_active = bool(payload.get("is_active", bool(existing["is_active"])))

    if len(name) < 2:
        raise DomainError("El nombre del producto es obligatorio.")
    if not sku:
        raise DomainError("El código SKU es obligatorio.")
    if sale_price <= 0:
        raise DomainError("El precio de venta debe ser mayor a cero.")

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
        SET sku = ?, barcode = ?, name = ?, category_id = ?, unit = ?,
            sale_price = ?, min_stock = ?, is_active = ?, updated_at = ?
        WHERE id = ? AND store_id = ?
        """,
        (
            sku,
            barcode,
            name,
            category_id,
            unit,
            sale_price,
            min_stock,
            1 if is_active else 0,
            now_iso(),
            product_id,
            store_id,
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
    quantity = round_qty(payload.get("quantity", 0))
    unit_cost = round_money(payload.get("unit_cost", 0))
    entry_date = validate_date_str(payload.get("entry_date") or today_iso(), "fecha de ingreso", allow_none=False)
    expiration_date = validate_date_str(payload.get("expiration_date"), "fecha de vencimiento", allow_none=True)
    notes = str(payload.get("notes") or "").strip() or None

    prod = conn.execute("SELECT id, name FROM products WHERE id = ? AND store_id = ?", (product_id, store_id)).fetchone()
    if not prod:
        raise DomainError("El producto seleccionado no existe en tu negocio.", 404)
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
            lid,
            store_id,
            product_id,
            lot_number,
            entry_date,
            expiration_date,
            unit_cost,
            quantity,
            quantity,
            notes,
            current_user["id"],
            now,
            now,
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
            new_id("mov"),
            store_id,
            product_id,
            lid,
            quantity,
            quantity,
            unit_cost,
            notes or f"Ingreso de lote {lot_number}",
            lid,
            current_user["id"],
            now,
        ),
    )

    lots = list_all_lots(conn, current_user, product_id=product_id)
    return next(l for l in lots if l["id"] == lid)


def adjust_lot_inventory(conn, current_user: dict, lot_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Permite al Dueño registrar entradas adicionales, salidas por merma/daño o ajustes sobre un lote,
    manteniendo trazabilidad en inventory_movements.
    """
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    lot = conn.execute("SELECT * FROM lots WHERE id = ? AND store_id = ?", (lot_id, store_id)).fetchone()
    if not lot:
        raise DomainError("Lote no encontrado en tu negocio.", 404)

    operation = str(payload.get("operation") or "AJUSTE_DIRECTO").strip().upper()
    reason = str(payload.get("reason") or "").strip()
    if len(reason) < 3:
        raise DomainError("Debes indicar un motivo claro para el movimiento de inventario.")

    prev_qty = round_qty(lot["available_quantity"])
    qty_input = round_qty(payload.get("quantity", 0))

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
    now = now_iso()

    conn.execute(
        """
        UPDATE lots
        SET available_quantity = ?, expiration_date = ?, unit_cost = ?, updated_at = ?
        WHERE id = ? AND store_id = ?
        """,
        (new_qty, expiration_date, unit_cost, now, lot_id, store_id),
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
                new_id("mov"),
                store_id,
                lot["product_id"],
                lot_id,
                operation,
                delta,
                prev_qty,
                new_qty,
                unit_cost,
                reason,
                lot_id,
                current_user["id"],
                now,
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
        clauses.append("substr(m.created_at, 1, 10) >= ?")
        params.append(str(filters["date_from"])[:10])
    if filters.get("date_to"):
        clauses.append("substr(m.created_at, 1, 10) <= ?")
        params.append(str(filters["date_to"])[:10])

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
        LIMIT 250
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
        raise DomainError("Método de pago no válido. Usa efectivo, nequi o daviplata.")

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
        pid = str(line.get("product_id") or "").strip()
        qty = round_qty(line.get("quantity", 0))
        if not pid or qty <= 0:
            raise DomainError("Cada línea de venta debe tener un producto válido y cantidad mayor a 0.")
        consolidated[pid] = round_qty(consolidated.get(pid, 0) + qty)

    sale_id = new_id("vta")
    count_row = conn.execute("SELECT COUNT(*) AS cnt FROM sales WHERE store_id = ?", (store_id,)).fetchone()
    next_num = (count_row["cnt"] if count_row else 0) + 1
    folio = f"POS-{next_num:06d}"

    subtotal_sale = 0.0
    prepared_items = []

    for pid, needed_qty in consolidated.items():
        prod = conn.execute("SELECT * FROM products WHERE id = ? AND store_id = ?", (pid, store_id)).fetchone()
        if not prod or not prod["is_active"]:
            raise DomainError(f"El producto solicitado ({pid}) no existe o está inactivo en este negocio.")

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

    total_sale = subtotal_sale
    raw_received = payload.get("amount_received")
    if payment_method == "efectivo":
        amount_received = round_money(raw_received if raw_received is not None else total_sale)
        if amount_received < total_sale:
            raise DomainError(
                f"El efectivo recibido (${amount_received:,.0f}) es menor al total de la venta (${total_sale:,.0f})."
            )
        change_amount = round_money(amount_received - total_sale)
    else:
        amount_received = total_sale
        change_amount = 0.0

    notes = str(payload.get("notes") or "").strip() or None

    # Transfer verification serialization and safe prefix validation
    tv_payload = payload.get("transfer_verification")
    tv_json = None
    if isinstance(tv_payload, dict) and tv_payload:
        photo_url = str(tv_payload.get("photo_data_url") or "")
        if photo_url and not (
            photo_url.startswith("data:image/jpeg;base64,")
            or photo_url.startswith("data:image/png;base64,")
            or photo_url.startswith("data:image/webp;base64,")
            or photo_url.startswith("https://")
        ):
            raise DomainError("Formato de imagen de comprobante no permitido por seguridad.")
        clean_tv = {
            "channel": str(tv_payload.get("channel") or payment_method).strip(),
            "reference": str(tv_payload.get("reference") or "").strip(),
            "verification_mode": str(tv_payload.get("verification_mode") or ("EVIDENCIA_FOTO_QR" if photo_url else "REVISION_MANUAL")).strip(),
            "photo_data_url": photo_url or None,
            "timestamp": str(tv_payload.get("timestamp") or now),
            "timestamp_display": str(tv_payload.get("timestamp_display") or now),
        }
        tv_json = json.dumps(clean_tv, ensure_ascii=False)

    # Vincular venta automáticamente al turno de caja abierto de la tienda (si existe)
    open_shift_row = conn.execute(
        "SELECT id FROM cash_shifts WHERE store_id = ? AND status = 'ABIERTO' LIMIT 1",
        (store_id,),
    ).fetchone()
    active_shift_id = open_shift_row["id"] if open_shift_row else None

    # Insertar cabecera de venta
    conn.execute(
        """
        INSERT INTO sales (
            id, store_id, shift_id, folio, client_operation_id, user_id, payment_method_code,
            subtotal, total, amount_received, change_amount, status, notes, transfer_verification_json, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETADA', ?, ?, ?)
        """,
        (
            sale_id,
            store_id,
            active_shift_id,
            folio,
            client_op_id,
            current_user["id"],
            payment_method,
            subtotal_sale,
            total_sale,
            amount_received,
            change_amount,
            notes,
            tv_json,
            now,
        ),
    )

    # Insertar detalles, descontar lotes y registrar movimientos de inventario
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
                item["sale_item_id"],
                sale_id,
                p["id"],
                p["name"],
                p["sku"],
                p["unit"],
                item["quantity"],
                item["unit_price"],
                item["subtotal"],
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
                    new_id("sla"),
                    item["sale_item_id"],
                    alloc["lot_id"],
                    alloc["lot_number"],
                    alloc["take_qty"],
                    alloc["unit_cost"],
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
                    new_id("mov"),
                    store_id,
                    p["id"],
                    alloc["lot_id"],
                    -alloc["take_qty"],
                    alloc["prev_stock"],
                    alloc["new_stock"],
                    alloc["unit_cost"],
                    f"Venta {folio} (Lote {alloc['lot_number']})",
                    sale_id,
                    current_user["id"],
                    now,
                ),
            )

    if active_shift_id:
        recalculate_open_shift_totals(conn, store_id, active_shift_id)

    return get_sale_by_id(conn, current_user, sale_id)


def get_sale_by_id(conn, current_user: dict, sale_id: str) -> Dict[str, Any]:
    store_id = current_user.get("store_id") or "main_store"
    row = conn.execute(
        """
        SELECT s.*, u.full_name AS seller_name, u.username AS seller_username,
               pm.name AS payment_method_name,
               vu.full_name AS voided_by_name, vu.username AS voided_by_username
        FROM sales s
        JOIN users u ON u.id = s.user_id
        JOIN payment_methods pm ON pm.code = s.payment_method_code
        LEFT JOIN users vu ON vu.id = s.voided_by
        WHERE s.id = ? AND s.store_id = ?
        """,
        (sale_id, store_id),
    ).fetchone()

    if not row:
        raise DomainError("Venta no encontrada en este negocio.", 404)

    # El Tendero únicamente puede consultar sus propias ventas operativas
    if current_user["role"] == ROLE_TENDERO and row["user_id"] != current_user["id"]:
        raise AuthError("No tienes permiso para consultar ventas de otros usuarios.", 403)

    items_rows = conn.execute(
        "SELECT * FROM sale_items WHERE sale_id = ?",
        (sale_id,),
    ).fetchall()

    items_list = []
    for ir in items_rows:
        alloc_rows = conn.execute(
            "SELECT lot_id, lot_number, quantity, unit_cost FROM sale_lot_allocations WHERE sale_item_id = ?",
            (ir["id"],),
        ).fetchall()
        items_list.append(
            {
                "id": ir["id"],
                "product_id": ir["product_id"],
                "product_name": ir["product_name_snapshot"],
                "sku": ir["sku_snapshot"],
                "unit": ir["unit_snapshot"],
                "quantity": round_qty(ir["quantity"]),
                "unit_price": round_money(ir["unit_price"]),
                "subtotal": round_money(ir["subtotal"]),
                "lots": [dict(a) for a in alloc_rows],
            }
        )

    tv_data = None
    if row["transfer_verification_json"]:
        try:
            tv_data = json.loads(row["transfer_verification_json"])
        except Exception:
            tv_data = None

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
        "total": round_money(row["total"]),
        "amount_received": round_money(row["amount_received"]),
        "change_amount": round_money(row["change_amount"]),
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
        "created_at": row["created_at"],
        "items": items_list,
    }


def list_sales(conn, current_user: dict, filters: Dict[str, Any]) -> Dict[str, Any]:
    store_id = current_user.get("store_id") or "main_store"
    clauses = ["s.store_id = ?"]
    params: List[Any] = [store_id]

    # Restricción estricta para Tendero: solo sus propias ventas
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
        clauses.append("substr(s.created_at, 1, 10) >= ?")
        params.append(str(filters["date_from"])[:10])
    if filters.get("date_to"):
        clauses.append("substr(s.created_at, 1, 10) <= ?")
        params.append(str(filters["date_to"])[:10])
    if filters.get("payment_method"):
        clauses.append("s.payment_method_code = ?")
        params.append(str(filters["payment_method"]).lower())
    if filters.get("product_id"):
        clauses.append(
            "EXISTS (SELECT 1 FROM sale_items si WHERE si.sale_id = s.id AND si.product_id = ?)"
        )
        params.append(filters["product_id"])

    where_sql = f"WHERE {' AND '.join(clauses)}"

    rows = conn.execute(
        f"""
        SELECT s.id
        FROM sales s
        {where_sql}
        ORDER BY s.created_at DESC
        LIMIT 150
        """,
        tuple(params),
    ).fetchall()

    sales_list = [get_sale_by_id(conn, current_user, r["id"]) for r in rows]

    totals_by_method = {"efectivo": 0.0, "nequi": 0.0, "bancolombia": 0.0, "daviplata": 0.0}
    grand_total = 0.0
    voided_total = 0.0
    voided_count = 0
    for s in sales_list:
        if s["status"] == "COMPLETADA":
            grand_total = round_money(grand_total + s["total"])
            pm = s["payment_method"]
            totals_by_method[pm] = round_money(totals_by_method.get(pm, 0.0) + s["total"])
        elif s["status"] == "ANULADA":
            voided_total = round_money(voided_total + s["total"])
            voided_count += 1

    return {
        "sales": sales_list,
        "summary": {
            "count": len(sales_list),
            "completed_count": len(sales_list) - voided_count,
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
    Decodifica y verifica las reclamaciones estándar (iss, aud, exp, sub, email)
    de un ID Token JWT emitido por Google Identity Services (GIS).
    """
    parts = str(id_token or "").strip().split(".")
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

    exp = float(claims.get("exp") or 0)
    if exp <= time.time():
        raise DomainError("El token de sesión de Google ha expirado.", 401)

    expected_aud = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    if expected_aud and str(claims.get("aud") or "") != expected_aud:
        raise DomainError("El token de Google no corresponde al GOOGLE_CLIENT_ID de esta aplicación.", 401)

    return claims


def authenticate_google_user(conn, google_payload: Dict[str, Any], ip: str = "", ua: str = "") -> Dict[str, Any]:
    credential_jwt = str(google_payload.get("credential") or "").strip()
    auth_mode = "simulated_test"

    if credential_jwt:
        claims = decode_and_verify_google_id_token(credential_jwt)
        google_sub = str(claims.get("sub") or "").strip()
        google_email = str(claims.get("email") or "").strip().lower()
        full_name = str(claims.get("name") or claims.get("given_name") or "").strip()
        picture = str(claims.get("picture") or "")
        auth_mode = "google_gis_real"
    else:
        google_sub = str(google_payload.get("sub") or google_payload.get("google_sub") or google_payload.get("id") or "").strip()
        google_email = str(google_payload.get("email") or google_payload.get("google_email") or "").strip().lower()
        full_name = str(google_payload.get("name") or google_payload.get("full_name") or "").strip()
        picture = str(google_payload.get("picture") or "")

    if not google_sub and not google_email:
        raise DomainError("Datos de identidad de Google insuficientes.", 400)

    # Buscar usuario por google_sub o por email
    query = """
        SELECT u.*, r.name AS role_name,
               st.store_name, st.nit AS store_nit, st.owner_name AS store_owner_name,
               st.address AS store_address, st.neighborhood AS store_neighborhood
        FROM users u
        JOIN roles r ON r.code = u.role_code
        LEFT JOIN stores st ON st.id = u.store_id
        WHERE (u.google_sub = ? AND ? != '') OR (u.google_email = ? AND ? != '')
    """
    row = conn.execute(query, (google_sub, google_sub, google_email, google_email)).fetchone()

    if row:
        if not row["is_active"]:
            raise AuthError("Esta cuenta se encuentra desactivada. Contacta al Dueño.", 403)
        # Si no tenía google_sub guardado, actualizarlo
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
                "store": {
                    "id": row["store_id"],
                    "store_name": row["store_name"] or "Tienda Kairo",
                    "nit": row["store_nit"] or "",
                    "owner_name": row["store_owner_name"] or "",
                    "address": row["store_address"] or "",
                    "neighborhood": row["store_neighborhood"] or "",
                } if row["store_id"] else None,
            },
        }

    # Si es la primera vez que entra con este Google
    return {
        "registered": False,
        "needs_registration": True,
        "auth_mode": auth_mode,
        "google_profile": {
            "google_sub": google_sub,
            "email": google_email,
            "full_name": full_name,
            "picture": picture,
        },
    }


def complete_google_store_registration(conn, payload: Dict[str, Any], ip: str = "", ua: str = "") -> Dict[str, Any]:
    google_sub = str(payload.get("google_sub") or payload.get("sub") or "").strip()
    google_email = str(payload.get("google_email") or payload.get("email") or "").strip().lower()
    full_name = str(payload.get("full_name") or payload.get("name") or "").strip()

    store_name = str(payload.get("store_name") or "").strip()
    nit = str(payload.get("nit") or "").strip()
    owner_name = str(payload.get("owner_name") or full_name).strip()
    owner_document = str(payload.get("owner_document") or "").strip()
    address = str(payload.get("address") or "").strip()
    neighborhood = str(payload.get("neighborhood") or "").strip()

    if not google_sub and not google_email:
        raise DomainError("Faltan datos de autenticación de Google.")
    if len(store_name) < 2:
        raise DomainError("El nombre de la tienda o negocio es obligatorio (mínimo 2 caracteres).")
    if len(full_name) < 2:
        raise DomainError("El nombre del propietario o encargado es obligatorio.")

    # Verificar si ya existe este google_sub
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

    # Crear negocio
    conn.execute(
        """
        INSERT INTO stores (id, store_name, nit, owner_name, owner_document, address, neighborhood, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (store_id, store_name, nit or "900.000.000-1", owner_name or full_name, owner_document, address, neighborhood, now, now),
    )

    # Crear usuario Dueño
    conn.execute(
        """
        INSERT INTO users (id, store_id, username, full_name, password_hash, role_code, is_active, google_sub, google_email, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
        """,
        (user_id, store_id, username, full_name, "GOOGLE_OAUTH_ACCOUNT", ROLE_DUENO, google_sub, google_email, now, now),
    )

    # Crear categorías base para esta nueva tienda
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
    sales = payload.get("sales") or []

    migrated_cats = 0
    migrated_prods = 0
    migrated_lots = 0
    migrated_sales = 0

    # 1. Categorías
    for c in categories:
        cid = str(c.get("id") or new_id("cat")).strip()
        cname = str(c.get("name") or "").strip()
        if not cname:
            continue
        exists = conn.execute("SELECT id FROM categories WHERE (id = ? OR name = ?) AND store_id = ?", (cid, cname, store_id)).fetchone()
        if not exists:
            conn.execute(
                "INSERT INTO categories (id, store_id, name, description, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (cid, store_id, cname, c.get("description"), 1 if c.get("is_active", True) else 0, c.get("created_at") or now),
            )
            migrated_cats += 1

    # 2. Productos
    for p in products:
        pid = str(p.get("id") or new_id("prd")).strip()
        sku = str(p.get("sku") or "").strip().upper()
        name = str(p.get("name") or "").strip()
        if not sku or not name:
            continue
        barcode = str(p.get("barcode") or "").strip() or None
        exists = conn.execute("SELECT id FROM products WHERE (id = ? OR sku = ?) AND store_id = ?", (pid, sku, store_id)).fetchone()
        if not exists:
            conn.execute(
                """
                INSERT INTO products (id, store_id, sku, barcode, name, category_id, unit, sale_price, min_stock, is_active, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pid,
                    store_id,
                    sku,
                    barcode,
                    name,
                    p.get("category_id"),
                    p.get("unit") or "und",
                    float(p.get("sale_price", 0)),
                    float(p.get("min_stock", 5)),
                    1 if p.get("is_active", True) else 0,
                    p.get("created_at") or now,
                    p.get("updated_at") or now,
                ),
            )
            migrated_prods += 1

    # 3. Lotes
    for l in lots:
        lid = str(l.get("id") or new_id("lot")).strip()
        pid = str(l.get("product_id") or "").strip()
        lot_num = str(l.get("lot_number") or "").strip().upper()
        if not pid or not lot_num:
            continue
        prod_exists = conn.execute("SELECT id FROM products WHERE id = ? AND store_id = ?", (pid, store_id)).fetchone()
        if not prod_exists:
            continue
        exists = conn.execute("SELECT id FROM lots WHERE (id = ? OR (product_id = ? AND lot_number = ?)) AND store_id = ?", (lid, pid, lot_num, store_id)).fetchone()
        if not exists:
            init_qty = float(l.get("initial_quantity") or l.get("quantity") or 0)
            avail_qty = float(l.get("available_quantity") if l.get("available_quantity") is not None else init_qty)
            conn.execute(
                """
                INSERT INTO lots (id, store_id, product_id, lot_number, entry_date, expiration_date, unit_cost, initial_quantity, available_quantity, notes, created_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    lid,
                    store_id,
                    pid,
                    lot_num,
                    l.get("entry_date") or today_iso(),
                    l.get("expiration_date"),
                    float(l.get("unit_cost", 0)),
                    init_qty,
                    avail_qty,
                    l.get("notes"),
                    current_user["id"],
                    l.get("created_at") or now,
                    l.get("updated_at") or now,
                ),
            )
            migrated_lots += 1

    # 4. Ventas
    for s in sales:
        sid = str(s.get("id") or new_id("vta")).strip()
        folio = str(s.get("folio") or f"MIG-{sid[-6:]}").strip()
        exists = conn.execute("SELECT id FROM sales WHERE (id = ? OR folio = ?) AND store_id = ?", (sid, folio, store_id)).fetchone()
        if not exists:
            conn.execute(
                """
                INSERT INTO sales (id, store_id, folio, client_operation_id, user_id, payment_method_code, subtotal, total, amount_received, change_amount, status, notes, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sid,
                    store_id,
                    folio,
                    s.get("client_operation_id"),
                    current_user["id"],
                    s.get("payment_method") or "efectivo",
                    float(s.get("subtotal") or s.get("total") or 0),
                    float(s.get("total") or 0),
                    float(s.get("amount_received") or s.get("total") or 0),
                    float(s.get("change_amount") or 0),
                    s.get("status") or "COMPLETADA",
                    s.get("notes"),
                    s.get("created_at") or now,
                ),
            )
            migrated_sales += 1

    return {
        "migrated_categories": migrated_cats,
        "migrated_products": migrated_prods,
        "migrated_lots": migrated_lots,
        "migrated_sales": migrated_sales,
    }


# =============================================================================
# 5. ARQUEO DE CAJA (TURNOS, EGRESOS Y CIERRE) Y ANULACIÓN ATÓMICA DE VENTAS
# =============================================================================

def recalculate_open_shift_totals(conn, store_id: str, shift_id: str) -> Dict[str, Any]:
    """
    Recalcula en vivo los totales del turno:
    - Cobros netos en efectivo (ventas COMPLETADA o ANULADA que originalmente cobró efectivo)
    - Ventas por transferencia (nequi, bancolombia, daviplata) de ventas COMPLETADA
    - Egresos en efectivo registrados en el turno
    - Devoluciones en efectivo registradas en el turno
    - Efectivo esperado en el cajón = base_inicial + cobros_netos_efectivo - egresos_efectivo - devoluciones_efectivo
    Nota contable:
    - Si una venta en efectivo se anula SIN devolución de efectivo (refund_issued=0), el dinero cobrado permanece en el cajón.
    - Si se anula CON devolución de efectivo (refund_issued=1, refund_method='efectivo'):
      * Si la venta pertenecía a este mismo turno abierto, podemos verla reflejada en cash_sales_total (o cobros brutos) menos cash_refunds_total, de modo que el neto en cajón sea 0 y quede trazado tanto el ingreso como la salida por devolución.
    """
    shift_row = conn.execute(
        "SELECT * FROM cash_shifts WHERE id = ? AND store_id = ?",
        (shift_id, store_id),
    ).fetchone()
    if not shift_row:
        raise DomainError("Turno de caja no encontrado.", 404)

    opening_cash = round_money(shift_row["opening_cash"])

    # 1. Ventas activas (COMPLETADA) del turno por método de pago
    sales_rows = conn.execute(
        """
        SELECT payment_method_code, status, total, refund_issued, refund_method, refund_amount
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

        if st == "COMPLETADA":
            completed_sales_count += 1
            by_method[pm] = round_money(by_method.get(pm, 0.0) + tot)
            if pm == "efectivo":
                active_cash_sales = round_money(active_cash_sales + tot)
                gross_cash_collected = round_money(gross_cash_collected + tot)
            else:
                transfer_sales_total = round_money(transfer_sales_total + tot)
        elif st == "ANULADA":
            voided_sales_count += 1
            # Si fue cobrada originalmente en efectivo, ese efectivo entró al cajón al momento de la venta
            if pm == "efectivo":
                gross_cash_collected = round_money(gross_cash_collected + tot)

    # 2. Egresos en efectivo del turno
    exp_row = conn.execute(
        "SELECT COALESCE(SUM(amount), 0) AS total_exp FROM cash_expenses WHERE store_id = ? AND shift_id = ?",
        (store_id, shift_id),
    ).fetchone()
    cash_expenses_total = round_money(exp_row["total_exp"] if exp_row else 0.0)

    # 3. Devoluciones en efectivo imputadas a este turno (refund_shift_id = shift_id y refund_method = 'efectivo')
    ref_row = conn.execute(
        """
        SELECT COALESCE(SUM(refund_amount), 0) AS total_ref
        FROM sales
        WHERE store_id = ? AND refund_shift_id = ? AND status = 'ANULADA' AND refund_issued = 1 AND refund_method = 'efectivo'
        """,
        (store_id, shift_id),
    ).fetchone()
    cash_refunds_total = round_money(ref_row["total_ref"] if ref_row else 0.0)

    # Devoluciones por transferencia en este turno (informativas, no afectan efectivo en cajón)
    transfer_ref_row = conn.execute(
        """
        SELECT COALESCE(SUM(refund_amount), 0) AS total_tref
        FROM sales
        WHERE store_id = ? AND refund_shift_id = ? AND status = 'ANULADA' AND refund_issued = 1 AND refund_method != 'efectivo'
        """,
        (store_id, shift_id),
    ).fetchone()
    transfer_refunds_total = round_money(transfer_ref_row["total_tref"] if transfer_ref_row else 0.0)

    # El efectivo esperado en cajón parte de la base inicial + todo el efectivo que entró por ventas del turno
    # menos los egresos en efectivo y menos las devoluciones en efectivo entregadas desde el cajón.
    expected_cash = round_money(opening_cash + gross_cash_collected - cash_expenses_total - cash_refunds_total)

    if shift_row["status"] == "ABIERTO":
        conn.execute(
            """
            UPDATE cash_shifts
            SET cash_sales_total = ?,
                transfer_sales_total = ?,
                cash_expenses_total = ?,
                cash_refunds_total = ?,
                expected_cash = ?
            WHERE id = ? AND store_id = ?
            """,
            (
                active_cash_sales,
                transfer_sales_total,
                cash_expenses_total,
                cash_refunds_total,
                expected_cash,
                shift_id,
                store_id,
            ),
        )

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

    metrics = recalculate_open_shift_totals(conn, store_id, shift_id)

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

    post_adj_rows = conn.execute(
        """
        SELECT pca.*, s.folio AS sale_folio, u.full_name AS user_name
        FROM post_closure_adjustments pca
        JOIN sales s ON s.id = pca.sale_id
        JOIN users u ON u.id = pca.user_id
        WHERE pca.original_shift_id = ? AND pca.store_id = ?
        ORDER BY pca.created_at DESC
        """,
        (shift_id, store_id),
    ).fetchall()

    # Si el turno ya está cerrado, respetamos inmutablemente el snapshot de expected_cash, counted_cash y difference_cash del cierre
    is_closed = row["status"] == "CERRADO"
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
        "gross_cash_collected": metrics["gross_cash_collected"],
        "transfer_sales_total": round_money(row["transfer_sales_total"]) if is_closed else metrics["transfer_sales_total"],
        "cash_expenses_total": round_money(row["cash_expenses_total"]) if is_closed else metrics["cash_expenses_total"],
        "cash_refunds_total": round_money(row["cash_refunds_total"]) if is_closed else metrics["cash_refunds_total"],
        "transfer_refunds_total": metrics["transfer_refunds_total"],
        "expected_cash": expected_val,
        "counted_cash": counted_val,
        "difference_cash": diff_val,
        "difference_status": row["difference_status"],
        "by_payment_method": metrics["by_payment_method"],
        "completed_sales_count": metrics["completed_sales_count"],
        "voided_sales_count": metrics["voided_sales_count"],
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
    """
    Abre un turno de caja para la tienda actual.
    Política multi-tendero: Un único cajón físico compartido por establecimiento (1 turno ABIERTO por store_id).
    """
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

    notes = str(payload.get("notes") or "").strip() or None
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

    clauses = ["store_id = ?"]
    params: List[Any] = [store_id]
    if filters.get("date_from"):
        clauses.append("substr(opened_at, 1, 10) >= ?")
        params.append(str(filters["date_from"])[:10])
    if filters.get("date_to"):
        clauses.append("substr(opened_at, 1, 10) <= ?")
        params.append(str(filters["date_to"])[:10])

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
    """
    Registra una salida/egreso menor en efectivo del cajón durante un turno abierto
    (ej. pago a proveedor de pan/leche, hielo, bolsas, domicilio).
    """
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

    updated_shift = format_shift_detail(conn, store_id, shift_id)
    created_exp = next((e for e in updated_shift["expenses"] if e["id"] == expense_id), None)

    return {
        "expense": created_exp,
        "shift": updated_shift,
    }


def close_cash_shift(conn, current_user: dict, shift_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Cierra un turno abierto registrando el efectivo físico contado en cajón
    y determinando sobrante, faltante o arqueo cuadrado.
    Protegido contra doble cierre.
    """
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

    closing_notes = str(payload.get("closing_notes") or payload.get("notes") or "").strip() or None

    metrics = recalculate_open_shift_totals(conn, store_id, shift_id)
    expected_cash = metrics["expected_cash"]
    difference_cash = round_money(counted_cash - expected_cash)

    if abs(difference_cash) < 0.01:
        difference_cash = 0.0
        diff_status = "CUADRADO"
    elif difference_cash > 0:
        diff_status = "SOBRANTE"
    else:
        diff_status = "FALTANTE"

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
            closing_notes = ?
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
            shift_id,
            store_id,
        ),
    )

    return format_shift_detail(conn, store_id, shift_id)


def void_sale(conn, current_user: dict, sale_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Anulación atómica y completa de una venta (exclusivo para rol Dueño):
    1. Verifica permisos de Dueño e idempotencia (si ya está ANULADA con el mismo void_operation_id o en reintento, no devuelve stock dos veces).
    2. Exige motivo obligatorio (void_reason).
    3. Reingresa exactamente las cantidades de cada línea a sus lotes originales usando sale_lot_allocations.
    4. Registra un movimiento compensatorio en Kardex ('ENTRADA_ANULACION') con referencia a la venta.
       Si el lote devuelto está vencido a la fecha actual, su stock físico regresa al lote pero enrich_lot_status lo mantiene bloqueado para la venta.
    5. Distingue anulación de venta vs devolución de dinero (refund_issued, refund_method, refund_amount):
       - Si el turno original de la venta sigue ABIERTO, la devolución en efectivo se descuenta del efectivo esperado del turno actual.
       - Si el turno original ya está CERRADO, el arqueo histórico cerrado permanece intacto; si hay devolución en efectivo y existe un nuevo turno abierto, se imputa al turno abierto actual y además se deja registro en post_closure_adjustments para trazabilidad auditable.
    """
    require_role(current_user, {ROLE_DUENO})
    store_id = current_user.get("store_id") or "main_store"

    sale_row = conn.execute(
        "SELECT * FROM sales WHERE id = ? AND store_id = ?",
        (sale_id, store_id),
    ).fetchone()
    if not sale_row:
        raise DomainError("Venta no encontrada en este negocio.", 404)

    void_op_id = str(payload.get("void_operation_id") or payload.get("client_operation_id") or "").strip() or None

    # Idempotencia ante reintentos: si la venta ya fue anulada
    if sale_row["status"] == "ANULADA":
        if void_op_id and sale_row["void_operation_id"] == void_op_id:
            return get_sale_by_id(conn, current_user, sale_id)
        raise DomainError(f"La venta {sale_row['folio']} ya fue anulada previamente. No se puede devolver el stock dos veces.", 409)

    reason = str(payload.get("reason") or payload.get("void_reason") or "").strip()
    if len(reason) < 3:
        raise DomainError("El motivo de anulación es obligatorio (mínimo 3 caracteres).")

    refund_issued = bool(payload.get("refund_issued", True))
    raw_refund_method = str(payload.get("refund_method") or sale_row["payment_method_code"]).strip().lower()
    if raw_refund_method not in {"efectivo", "nequi", "bancolombia", "daviplata"}:
        raw_refund_method = sale_row["payment_method_code"]

    refund_method = raw_refund_method if refund_issued else None
    refund_amount = round_money(sale_row["total"]) if refund_issued else 0.0

    now = now_iso()

    # 1. Revertir asignaciones de lotes exactamente como salieron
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

            # Movimiento compensatorio en Kardex
            conn.execute(
                """
                INSERT INTO inventory_movements (
                    id, store_id, product_id, lot_id, movement_type, quantity,
                    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
                )
                VALUES (?, ?, ?, ?, 'ENTRADA_ANULACION', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id("mov"),
                    store_id,
                    item["product_id"],
                    lot_row["id"],
                    restore_qty,
                    prev_stock,
                    new_stock,
                    round_money(alloc["unit_cost"]),
                    f"Anulación venta {sale_row['folio']} (Lote {alloc['lot_number']}): {reason}",
                    sale_id,
                    current_user["id"],
                    now,
                ),
            )

    # 2. Determinar impacto en turno de caja y trazabilidad post-cierre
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

    # Si hay devolución de dinero, se imputa al turno abierto actual (si existe)
    refund_shift_id = current_open_shift_id if refund_issued else None

    # Si la venta pertenecía a un turno que YA está CERRADO (o no tenía turno abierto),
    # registramos un ajuste post-cierre para conservar intacto el arqueo histórico cerrado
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
                new_id("pca"),
                store_id,
                original_shift_id,
                current_open_shift_id,
                sale_id,
                refund_amount,
                refund_method or "SIN_DEVOLUCION",
                reason,
                current_user["id"],
                now,
            ),
        )

    # 3. Actualizar cabecera de la venta a ANULADA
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
            now,
            current_user["id"],
            reason,
            void_op_id,
            1 if refund_issued else 0,
            refund_method,
            refund_amount,
            refund_shift_id,
            sale_id,
            store_id,
        ),
    )

    # 4. Si hay un turno abierto, recalcular sus totales inmediatamente
    if current_open_shift_id:
        recalculate_open_shift_totals(conn, store_id, current_open_shift_id)

    return get_sale_by_id(conn, current_user, sale_id)

