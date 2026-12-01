"""
Servidor HTTP de Aplicación (API REST JSON + Archivos Estáticos SPA).
Implementado con biblioteca estándar de Python (ThreadingHTTPServer) y SQLite3 ACID.
Endurecido con allowlist estricta de archivos estáticos, cabeceras de seguridad (CSP/HSTS/X-Robots-Tag),
control CSRF, límite de tamaño de payload y rate limiting por IP en endpoints de autenticación.
"""

import collections
import json
import mimetypes
import os
import posixpath
import sys
import threading
import time
import traceback
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Deque, Dict, Optional, Tuple
from urllib.parse import parse_qs, unquote, urlparse

# Asegurar que el directorio raíz esté en sys.path
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.database import get_db_path, readonly_connection, run_migrations, transaction
from backend.security import (
    AuthError,
    get_authenticated_user,
    revoke_session,
)
from backend.services import (
    DomainError,
    ROLE_TENDERO,
    adjust_lot_inventory,
    authenticate_google_user,
    authenticate_user,
    change_own_password,
    close_cash_shift,
    complete_google_store_registration,
    create_category,
    create_lot,
    create_partial_return,
    create_product,
    create_review,
    create_user,
    format_shift_detail,
    get_current_cash_shift,
    get_sale_by_id,
    is_system_initialized,
    list_all_lots,
    list_categories,
    list_inventory_movements,
    list_products,
    list_reviews,
    list_sales,
    list_users,
    migrate_local_data_to_store,
    open_cash_shift,
    register_cash_expense,
    register_sale,
    register_sale_print,
    setup_initial_owner,
    update_product,
    update_store_profile,
    update_user,
    void_sale,
)

COOKIE_NAME = "kairo_session"
MAX_JSON_BODY_BYTES = 2 * 1024 * 1024  # 2 MB máximo por solicitud JSON

ALLOWED_STATIC_ROOT_FILES = frozenset(
    {
        "index.html",
        "manifest.webmanifest",
        "sw.js",
        "robots.txt",
        "sitemap.xml",
        "favicon.ico",
        "favicon.svg",
    }
)
ALLOWED_STATIC_DIRS = frozenset({"app", "css", "js", "assets"})

CSP_HEADER = (
    "default-src 'self'; "
    "script-src 'self' https://accounts.google.com https://unpkg.com; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com data:; "
    "img-src 'self' data: blob: https:; "
    "connect-src 'self' https://accounts.google.com https://oauth2.googleapis.com; "
    "frame-src https://accounts.google.com; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "object-src 'none'; "
    "form-action 'self'"
)

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("application/manifest+json", ".webmanifest")


class AuthRateLimiter:
    """Limitador deslizante en memoria por IP para proteger endpoints de autenticación."""

    def __init__(self, max_requests: int = 30, window_seconds: int = 60):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._buckets: Dict[str, Deque[float]] = {}
        self._lock = threading.Lock()

    def _effective_limit(self) -> int:
        raw = os.environ.get("KAIRO_AUTH_RATE_LIMIT", "").strip()
        if raw.isdigit() and int(raw) > 0:
            return int(raw)
        return self.max_requests

    def check(self, key: str) -> Tuple[bool, int]:
        now = time.monotonic()
        limit = self._effective_limit()
        cutoff = now - self.window_seconds
        with self._lock:
            bucket = self._buckets.setdefault(key, collections.deque())
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                retry_after = max(1, int(self.window_seconds - (now - bucket[0])) + 1)
                return False, retry_after
            bucket.append(now)
            # Limpieza oportunista si hay muchas IPs acumuladas
            if len(self._buckets) > 2000:
                stale_keys = [k for k, q in self._buckets.items() if not q or q[-1] < cutoff]
                for k in stale_keys:
                    self._buckets.pop(k, None)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


AUTH_RATE_LIMITER = AuthRateLimiter(max_requests=30, window_seconds=60)


class KairoRequestHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def _is_secure_request(self) -> bool:
        proto = (self.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        return proto == "https" or os.environ.get("KAIRO_FORCE_SECURE_COOKIE") == "1"

    def _client_ip(self) -> str:
        forwarded = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
        if forwarded:
            return forwarded
        return self.client_address[0] if self.client_address else "unknown"

    def end_headers(self):
        raw_path = getattr(self, "_original_path", getattr(self, "path", ""))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(self), geolocation=(), microphone=()")
        self.send_header("Content-Security-Policy", CSP_HEADER)
        if self._is_secure_request():
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        if raw_path.startswith("/app") or raw_path.startswith("/api/"):
            self.send_header("X-Robots-Tag", "noindex, nofollow")
        if not raw_path.startswith("/api/"):
            if raw_path.startswith(("/css/", "/js/", "/assets/")):
                self.send_header("Cache-Control", "public, max-age=300")
            else:
                self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def list_directory(self, path):
        self._send_json({"error": "Listado de directorio deshabilitado."}, status=403)
        return None

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, format_str, *args):
        sys.stderr.write(f"[KairoHTTP] {self.address_string()} - {format_str % args}\n")

    def _extract_token(self) -> Optional[str]:
        auth_header = self.headers.get("Authorization", "")
        if auth_header.startswith("Bearer "):
            return auth_header[7:].strip()

        cookie_header = self.headers.get("Cookie", "")
        if cookie_header:
            cookie = SimpleCookie()
            try:
                cookie.load(cookie_header)
                if COOKIE_NAME in cookie:
                    return cookie[COOKIE_NAME].value
            except Exception:
                pass
            for part in cookie_header.split(";"):
                chunk = part.strip()
                if chunk.startswith(f"{COOKIE_NAME}="):
                    val = chunk[len(COOKIE_NAME) + 1 :].strip().strip('"')
                    if val:
                        return val
        return None

    def _validate_csrf_and_content_type(self, allow_empty_body: bool = False) -> None:
        origin = (self.headers.get("Origin") or "").strip()
        if origin:
            parsed_origin = urlparse(origin)
            origin_host = (parsed_origin.netloc or "").lower()
            expected_hosts = set()
            req_host = (self.headers.get("Host") or "").strip().lower()
            if req_host:
                expected_hosts.add(req_host)
            fwd_host = (self.headers.get("X-Forwarded-Host") or "").split(",")[0].strip().lower()
            if fwd_host:
                expected_hosts.add(fwd_host)
            if expected_hosts and origin_host not in expected_hosts:
                raise AuthError("Origen de solicitud no autorizado (protección CSRF).", 403)

        raw_len = (self.headers.get("Content-Length") or "0").strip()
        try:
            length = int(raw_len) if raw_len else 0
        except ValueError:
            raise DomainError("Cabecera Content-Length inválida.", 400)

        if length < 0:
            raise DomainError("Cabecera Content-Length inválida.", 400)
        if length == 0 and allow_empty_body:
            return
        if length > 0:
            content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if content_type != "application/json":
                raise DomainError("Se requiere Content-Type: application/json.", 415)

    def _read_json_body(self) -> Dict[str, Any]:
        raw_len = (self.headers.get("Content-Length") or "0").strip()
        try:
            length = int(raw_len) if raw_len else 0
        except ValueError:
            raise DomainError("Cabecera Content-Length inválida.", 400)

        if length < 0:
            raise DomainError("Cabecera Content-Length inválida.", 400)
        if length > MAX_JSON_BODY_BYTES:
            raise DomainError("El cuerpo de la solicitud supera el límite permitido (2 MB).", 413)
        if length == 0:
            return {}

        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise DomainError("El cuerpo JSON debe ser un objeto.", 400)
            return data
        except DomainError:
            raise
        except Exception:
            raise DomainError("Cuerpo JSON malformado.", 400)

    def _send_json(
        self,
        data: Any,
        status: int = 200,
        set_cookie_token: Optional[str] = None,
        clear_cookie: bool = False,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> None:
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")

        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)

        secure_flag = "; Secure" if self._is_secure_request() else ""
        if set_cookie_token:
            cookie_val = (
                f"{COOKIE_NAME}={set_cookie_token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800{secure_flag}"
            )
            self.send_header("Set-Cookie", cookie_val)
        elif clear_cookie:
            cookie_val = f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure_flag}"
            self.send_header("Set-Cookie", cookie_val)

        self.end_headers()
        self.wfile.write(payload)

    def _enforce_auth_rate_limit(self) -> None:
        allowed, retry_after = AUTH_RATE_LIMITER.check(self._client_ip())
        if not allowed:
            self._send_json(
                {
                    "error": f"Demasiados intentos de autenticación. Espera {retry_after} segundos e intenta nuevamente."
                },
                status=429,
                extra_headers={"Retry-After": str(retry_after)},
            )
            raise _RateLimitedAbort()

    def _resolve_static_request(self, raw_path: str) -> Tuple[str, Optional[str]]:
        """
        Valida estrictamente la ruta contra una allowlist de recursos públicos.
        Retorna tupla (accion, ruta_interna):
          - ("REDIRECT", "/app/")
          - ("SERVE", "/ruta/segura")
          - ("FORBIDDEN", None)
          - ("NOT_FOUND", None)
        """
        if "\x00" in raw_path or "\\" in raw_path:
            return ("FORBIDDEN", None)

        decoded = unquote(raw_path)
        if "\x00" in decoded or "\\" in decoded:
            return ("FORBIDDEN", None)

        if decoded == "/app":
            return ("REDIRECT", "/app/")

        # Inspeccionar segmentos originales antes de normalizar para detectar '..' o segmentos ocultos '.' / '.git'
        raw_segments = [seg for seg in decoded.split("/") if seg]
        if any(seg in (".", "..") or seg.startswith(".") for seg in raw_segments):
            return ("FORBIDDEN", None)

        normalized = posixpath.normpath("/" + "/".join(raw_segments))
        if normalized in ("/", ""):
            return ("SERVE", "/index.html")

        segs = [s for s in normalized.split("/") if s]
        if not segs:
            return ("SERVE", "/index.html")

        top = segs[0]

        if top == "app":
            rel_path = Path(*segs)
            resolved = (ROOT_DIR / rel_path).resolve()
            app_root = (ROOT_DIR / "app").resolve()
            if not resolved.is_relative_to(app_root):
                return ("FORBIDDEN", None)
            if resolved.is_file():
                return ("SERVE", "/" + "/".join(segs))
            # SPA dentro de /app/ (solo rutas sin extensión de archivo desconocida)
            if len(segs) == 1 or "." not in segs[-1]:
                return ("SERVE", "/app/index.html")
            return ("NOT_FOUND", None)

        if top in ALLOWED_STATIC_DIRS:
            rel_path = Path(*segs)
            resolved = (ROOT_DIR / rel_path).resolve()
            dir_root = (ROOT_DIR / top).resolve()
            if not resolved.is_relative_to(dir_root):
                return ("FORBIDDEN", None)
            if resolved.is_dir():
                return ("FORBIDDEN", None)
            if resolved.is_file():
                return ("SERVE", "/" + "/".join(segs))
            return ("NOT_FOUND", None)

        if len(segs) == 1 and top in ALLOWED_STATIC_ROOT_FILES:
            resolved = (ROOT_DIR / top).resolve()
            if resolved.parent == ROOT_DIR.resolve() and resolved.is_file():
                return ("SERVE", "/" + top)
            return ("NOT_FOUND", None)

        # Cualquier otra ruta fuera de la allowlist pública queda bloqueada (backend, data, .git, tests, Dockerfile, etc.)
        return ("FORBIDDEN", None)

    def _serve_static(self, head_only: bool = False):
        parsed = urlparse(self.path)
        self._original_path = parsed.path
        action, safe_path = self._resolve_static_request(parsed.path)
        if action == "REDIRECT" and safe_path:
            self.send_response(301)
            self.send_header("Location", safe_path)
            self.end_headers()
            return
        if action == "FORBIDDEN":
            self._send_json({"error": "Acceso restringido."}, status=403)
            return
        if action == "NOT_FOUND" or not safe_path:
            self._send_json({"error": "Recurso no encontrado."}, status=404)
            return

        self.path = safe_path
        if head_only:
            return super().do_HEAD()
        return super().do_GET()

    def do_HEAD(self):
        parsed = urlparse(self.path)
        self._original_path = parsed.path
        if parsed.path.startswith("/api/"):
            self.send_response(405)
            self.end_headers()
            return
        return self._serve_static(head_only=True)

    def do_GET(self):
        parsed = urlparse(self.path)
        self._original_path = parsed.path
        if parsed.path.startswith("/api/"):
            self._handle_api("GET", parsed.path, parse_qs(parsed.query))
            return
        return self._serve_static(head_only=False)

    def do_POST(self):
        parsed = urlparse(self.path)
        self._original_path = parsed.path
        if parsed.path.startswith("/api/"):
            self._handle_api("POST", parsed.path, parse_qs(parsed.query))
        else:
            self._send_json({"error": "Ruta no encontrada."}, status=404)

    def do_PUT(self):
        parsed = urlparse(self.path)
        self._original_path = parsed.path
        if parsed.path.startswith("/api/"):
            self._handle_api("PUT", parsed.path, parse_qs(parsed.query))
        else:
            self._send_json({"error": "Ruta no encontrada."}, status=404)

    def _handle_api(self, method: str, path: str, query: Dict[str, Any]) -> None:
        try:
            if method in ("POST", "PUT"):
                allow_empty = path == "/api/auth/logout" or (
                    path.startswith("/api/sales/") and path.endswith("/print")
                )
                self._validate_csrf_and_content_type(allow_empty_body=allow_empty)

            parts = [unquote(p) for p in path.strip("/").split("/") if p]

            # 0. Healthcheck mínimo (sin exponer rutas internas, recuentos ni metadatos sensibles)
            if method == "GET" and path == "/api/health":
                with readonly_connection() as conn:
                    conn.execute("SELECT 1").fetchone()
                g_client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
                self._send_json(
                    {
                        "status": "ok",
                        "database": "ready",
                        "google_oauth_configured": bool(g_client_id),
                    }
                )
                return

            # 1. Estado de inicialización y sesión actual
            if method == "GET" and path == "/api/auth/status":
                token = self._extract_token()
                with readonly_connection() as conn:
                    initialized = is_system_initialized(conn)
                    user = None
                    if initialized and token:
                        try:
                            user = get_authenticated_user(conn, token)
                        except AuthError:
                            user = None
                g_client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
                self._send_json(
                    {
                        "initialized": initialized,
                        "user": user,
                        "google_client_id": g_client_id,
                        "google_oauth_mode": "google_gis_real" if g_client_id else "simulated_test",
                    }
                )
                return

            # 2. Inicialización segura del primer usuario Dueño
            if method == "POST" and path == "/api/auth/setup":
                self._enforce_auth_rate_limit()
                body = self._read_json_body()
                ip = self._client_ip()
                ua = self.headers.get("User-Agent", "")
                with transaction() as conn:
                    res = setup_initial_owner(conn, body, ip, ua)
                self._send_json(res, status=201, set_cookie_token=res["token"])
                return

            # 3. Inicio de sesión
            if method == "POST" and path == "/api/auth/login":
                self._enforce_auth_rate_limit()
                body = self._read_json_body()
                ip = self._client_ip()
                ua = self.headers.get("User-Agent", "")
                with transaction() as conn:
                    res = authenticate_user(
                        conn,
                        body.get("username", ""),
                        body.get("password", ""),
                        ip,
                        ua,
                    )
                self._send_json(res, status=200, set_cookie_token=res["token"])
                return

            # 3b. Autenticación y registro con Google
            if method == "POST" and path == "/api/auth/google":
                self._enforce_auth_rate_limit()
                body = self._read_json_body()
                ip = self._client_ip()
                ua = self.headers.get("User-Agent", "")
                with transaction() as conn:
                    res = authenticate_google_user(conn, body, ip, ua)
                token = res.get("token")
                self._send_json(res, status=200, set_cookie_token=token if token else None)
                return

            if method == "POST" and path == "/api/auth/google/complete-registration":
                self._enforce_auth_rate_limit()
                body = self._read_json_body()
                ip = self._client_ip()
                ua = self.headers.get("User-Agent", "")
                with transaction() as conn:
                    res = complete_google_store_registration(conn, body, ip, ua)
                self._send_json(res, status=201, set_cookie_token=res["token"])
                return

            # 4. Cierre de sesión
            if method == "POST" and path == "/api/auth/logout":
                token = self._extract_token()
                with transaction() as conn:
                    revoke_session(conn, token)
                self._send_json({"ok": True}, status=200, clear_cookie=True)
                return

            # A partir de aquí, todas las rutas requieren sesión autenticada
            token = self._extract_token()

            if method == "GET" and path == "/api/auth/me":
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                self._send_json({"user": user})
                return

            if method == "POST" and path == "/api/auth/change-password":
                self._enforce_auth_rate_limit()
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    res = change_own_password(conn, user, body)
                self._send_json(res, status=200, set_cookie_token=res["token"])
                return

            # Configuración de tienda (Exclusivo Dueño)
            if method == "PUT" and path == "/api/store":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    store = update_store_profile(conn, user, body)
                self._send_json({"store": store})
                return

            # Migración de datos locales a la base de datos del negocio
            if method == "POST" and path == "/api/sync/migrate-local":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    stats = migrate_local_data_to_store(conn, user, body)
                self._send_json({"ok": True, "stats": stats}, status=200)
                return

            # Categorías
            if method == "GET" and path == "/api/categories":
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    cats = list_categories(conn, user)
                self._send_json({"categories": cats})
                return

            if method == "POST" and path == "/api/categories":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    cat = create_category(conn, user, body)
                self._send_json({"category": cat}, status=201)
                return

            # Productos
            if method == "GET" and path == "/api/products":
                inc_inactive = query.get("include_inactive", ["0"])[0] in ("1", "true")
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    prods = list_products(conn, user, include_inactive=inc_inactive)
                self._send_json({"products": prods})
                return

            if method == "POST" and path == "/api/products":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    prod = create_product(conn, user, body)
                self._send_json({"product": prod}, status=201)
                return

            if method == "PUT" and len(parts) == 3 and parts[1] == "products":
                product_id = parts[2]
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    prod = update_product(conn, user, product_id, body)
                self._send_json({"product": prod})
                return

            # Lotes
            if method == "GET" and path == "/api/lots":
                product_id = query.get("product_id", [None])[0]
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    lots = list_all_lots(conn, user, product_id=product_id)
                self._send_json({"lots": lots})
                return

            if method == "POST" and path == "/api/lots":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    lot = create_lot(conn, user, body)
                self._send_json({"lot": lot}, status=201)
                return

            if method == "POST" and len(parts) == 4 and parts[1] == "lots" and parts[3] == "adjust":
                lot_id = parts[2]
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    lot = adjust_lot_inventory(conn, user, lot_id, body)
                self._send_json({"lot": lot})
                return

            # Movimientos de Inventario (Kardex)
            if method == "GET" and path == "/api/inventory/movements":
                filters = {
                    "product_id": query.get("product_id", [None])[0],
                    "movement_type": query.get("movement_type", [None])[0],
                    "date_from": query.get("date_from", [None])[0],
                    "date_to": query.get("date_to", [None])[0],
                }
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    movs = list_inventory_movements(conn, user, filters)
                self._send_json({"movements": movs})
                return

            # Ventas
            if method == "POST" and path == "/api/sales":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    sale = register_sale(conn, user, body)
                self._send_json({"sale": sale}, status=201)
                return

            if method == "GET" and path == "/api/sales":
                filters = {
                    "date_from": query.get("date_from", [None])[0],
                    "date_to": query.get("date_to", [None])[0],
                    "user_id": query.get("user_id", [None])[0],
                    "product_id": query.get("product_id", [None])[0],
                    "payment_method": query.get("payment_method", [None])[0],
                    "shift_id": query.get("shift_id", [None])[0],
                    "status": query.get("status", [None])[0],
                }
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    res = list_sales(conn, user, filters)
                self._send_json(res)
                return

            if method == "GET" and len(parts) == 3 and parts[1] == "sales":
                sale_id = parts[2]
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    sale = get_sale_by_id(conn, user, sale_id)
                self._send_json({"sale": sale})
                return

            if method == "POST" and len(parts) == 4 and parts[1] == "sales" and parts[3] == "void":
                sale_id = parts[2]
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    sale = void_sale(conn, user, sale_id, body)
                self._send_json({"sale": sale})
                return

            if method == "POST" and len(parts) == 4 and parts[1] == "sales" and parts[3] == "return":
                sale_id = parts[2]
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    sale = create_partial_return(conn, user, sale_id, body)
                self._send_json({"sale": sale}, status=201)
                return

            if method == "POST" and len(parts) == 4 and parts[1] == "sales" and parts[3] == "print":
                sale_id = parts[2]
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    sale = register_sale_print(conn, user, sale_id)
                self._send_json({"sale": sale})
                return

            # Turnos de Caja y Arqueo (Cash Shifts & Expenses)
            if method == "GET" and path in ("/api/cash-shifts", "/api/cash-shifts/current"):
                filters = {
                    "date_from": query.get("date_from", [None])[0],
                    "date_to": query.get("date_to", [None])[0],
                }
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    res = get_current_cash_shift(conn, user, filters)
                self._send_json(res)
                return

            if method == "POST" and path == "/api/cash-shifts/open":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    shift = open_cash_shift(conn, user, body)
                self._send_json({"shift": shift}, status=201)
                return

            if method == "POST" and path == "/api/cash-shifts/expenses":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    res = register_cash_expense(conn, user, body)
                self._send_json(res, status=201)
                return

            if method == "POST" and len(parts) == 4 and parts[1] == "cash-shifts" and parts[3] == "close":
                shift_id = parts[2]
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    shift = close_cash_shift(conn, user, shift_id, body)
                self._send_json({"shift": shift})
                return

            if method == "GET" and len(parts) == 3 and parts[1] == "cash-shifts":
                shift_id = parts[2]
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    store_id = user.get("store_id") or "main_store"
                    shift = format_shift_detail(conn, store_id, shift_id)
                    if user["role"] == ROLE_TENDERO and shift["status"] != "ABIERTO" and shift["opened_by"] != user["id"]:
                        raise AuthError("No tienes permiso para consultar cierres históricos de otros usuarios.", 403)
                self._send_json({"shift": shift})
                return

            # Administración de Usuarios (Exclusivo Dueño)
            if method == "GET" and path == "/api/users":
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    users = list_users(conn, user)
                self._send_json({"users": users})
                return

            if method == "POST" and path == "/api/users":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    created = create_user(conn, user, body)
                self._send_json({"user": created}, status=201)
                return

            if method == "PUT" and len(parts) == 3 and parts[1] == "users":
                target_id = parts[2]
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    updated = update_user(conn, user, target_id, body)
                self._send_json({"user": updated})
                return

            # Muro de reseñas privado por negocio
            if method == "GET" and path == "/api/reviews":
                with readonly_connection() as conn:
                    user = get_authenticated_user(conn, token)
                    reviews = list_reviews(conn, user)
                self._send_json({"reviews": reviews})
                return

            if method == "POST" and path == "/api/reviews":
                body = self._read_json_body()
                with transaction() as conn:
                    user = get_authenticated_user(conn, token)
                    review = create_review(conn, user, body)
                self._send_json({"review": review}, status=201)
                return

            self._send_json({"error": "Endpoint de API no encontrado."}, status=404)

        except _RateLimitedAbort:
            return
        except AuthError as err:
            self._send_json({"error": err.message}, status=err.status_code)
        except DomainError as err:
            self._send_json({"error": err.message}, status=err.status_code)
        except Exception:
            traceback.print_exc()
            self._send_json(
                {"error": "Error interno del servidor. Intenta nuevamente."},
                status=500,
            )


class _RateLimitedAbort(Exception):
    pass


class KairoHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 128


def run_server(host: str = "0.0.0.0", port: int = 8080) -> None:
    run_migrations()
    server = KairoHTTPServer((host, port), KairoRequestHandler)
    print(f"Kairo POS & Inventory Server activo en http://{host}:{port} (DB: {get_db_path()})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    port_arg = int(os.environ.get("PORT", "8080"))
    host_arg = os.environ.get("HOST", "0.0.0.0")
    run_server(host=host_arg, port=port_arg)
