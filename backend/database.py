"""
Módulo de conexión a base de datos SQLite3, ejecución atómica de migraciones,
zonas horarias de Colombia (America/Bogota, UTC-5) y manejo de transacciones ACID.
"""

import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Tuple

BASE_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = BASE_DIR / "data" / "kairo_pos.sqlite3"
MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"
COLOMBIA_TZ = timezone(timedelta(hours=-5))


def get_db_path() -> Path:
    custom = os.environ.get("KAIRO_DB_PATH")
    if custom:
        p = Path(custom)
        p.parent.mkdir(parents=True, exist_ok=True)
        return p
    DEFAULT_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    return DEFAULT_DB_PATH


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def today_iso() -> str:
    """Retorna la fecha actual YYYY-MM-DD en la zona horaria oficial de Colombia (America/Bogota, UTC-5)."""
    return datetime.now(COLOMBIA_TZ).strftime("%Y-%m-%d")


def colombia_date_bounds_utc(date_str: str) -> Tuple[str, str]:
    """
    Convierte una fecha local de Colombia (YYYY-MM-DD, UTC-5) en el rango exacto
    [start_utc_iso, end_exclusive_utc_iso) para filtrar timestamps UTC correctamente
    sin atribuir ventas de 19:00–23:59 COT al día siguiente.
    """
    clean = str(date_str).strip()[:10]
    local_day = datetime.strptime(clean, "%Y-%m-%d").replace(tzinfo=COLOMBIA_TZ)
    start_utc = local_day.astimezone(timezone.utc).replace(microsecond=0).isoformat()
    end_utc = (local_day + timedelta(days=1)).astimezone(timezone.utc).replace(microsecond=0).isoformat()
    return start_utc, end_utc


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def create_connection() -> sqlite3.Connection:
    db_path = get_db_path()
    conn = sqlite3.connect(str(db_path), timeout=15.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA busy_timeout = 15000;")
    return conn


@contextmanager
def transaction():
    """
    Context manager para transacciones explícitas BEGIN IMMEDIATE ... COMMIT / ROLLBACK.
    Garantiza aislamiento e integridad en ventas y descuentos de lotes concurrentes.
    """
    conn = create_connection()
    try:
        conn.execute("BEGIN IMMEDIATE;")
        yield conn
        conn.execute("COMMIT;")
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK;")
        raise
    finally:
        conn.close()


@contextmanager
def readonly_connection():
    """
    Conexión estrictamente de solo lectura (PRAGMA query_only = ON) para endpoints GET.
    Impide que consultas de lectura muten accidentalmente la base de datos o generen bloqueos WAL.
    """
    conn = create_connection()
    try:
        conn.execute("PRAGMA query_only = ON;")
        yield conn
    finally:
        conn.close()


def _split_sql_statements(script: str):
    """Divide un script SQL en sentencias individuales completas usando sqlite3.complete_statement."""
    buffer = []
    for raw_line in script.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("--"):
            continue
        if stripped.upper().startswith("PRAGMA FOREIGN_KEYS"):
            continue
        buffer.append(raw_line)
        candidate = "\n".join(buffer)
        if sqlite3.complete_statement(candidate):
            stmt = candidate.strip()
            if stmt:
                yield stmt
            buffer = []
    leftover = "\n".join(buffer).strip()
    if leftover:
        yield leftover


def run_migrations() -> None:
    conn = create_connection()
    try:
        # Configurar WAL una sola vez al iniciar/migrar, no en cada request
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at TEXT NOT NULL
            );
            """
        )
        applied = {
            row["version"]
            for row in conn.execute("SELECT version FROM schema_migrations").fetchall()
        }

        sql_files = sorted(MIGRATIONS_DIR.glob("*.sql"))
        for sql_file in sql_files:
            version = sql_file.name
            if version in applied:
                continue
            script = sql_file.read_text(encoding="utf-8")
            needs_fk_off = (
                "REQUIRES_FK_OFF" in script
                or "PRAGMA foreign_keys = OFF" in script
                or "PRAGMA FOREIGN_KEYS = OFF" in script
            )
            if needs_fk_off:
                conn.execute("PRAGMA foreign_keys = OFF;")
            try:
                conn.execute("BEGIN IMMEDIATE;")
                for stmt in _split_sql_statements(script):
                    conn.execute(stmt)
                conn.execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
                    (version, now_iso()),
                )
                conn.execute("COMMIT;")
            except Exception:
                if conn.in_transaction:
                    conn.execute("ROLLBACK;")
                raise
            finally:
                conn.execute("PRAGMA foreign_keys = ON;")

            # Verificar integridad referencial tras migraciones con reconstrucción de tablas
            fk_issues = conn.execute("PRAGMA foreign_key_check;").fetchall()
            if fk_issues:
                raise RuntimeError(
                    f"Fallo de integridad referencial tras aplicar migración {version}: {len(fk_issues)} filas"
                )
    finally:
        conn.close()
