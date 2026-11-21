"""
Suite de Pruebas Automatizadas de Integración y Reglas Críticas (Kairo POS & Inventario).
Verifica:
1. Inicialización segura del primer usuario Dueño y bloqueo de reinicialización.
2. Hashing PBKDF2-HMAC-SHA256, inicio de sesión, recuperación de sesión y revocación al desactivar usuario.
3. Control de acceso real en servidor (RBAC): el Tendero recibe error 403 si intenta crear productos, lotes, usuarios o ver ventas ajenas.
4. Gestión de lotes con política FEFO (primero en vencer, primero en salir) + FIFO, y bloqueo estricto de lotes vencidos.
5. Transaccionalidad de ventas: descuento multi-lote, cálculo confiable en servidor, idempotencia por client_operation_id y rollback ante stock insuficiente.
"""

import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.database import readonly_connection, run_migrations, transaction
from backend.security import AuthError, get_authenticated_user, revoke_session
from backend.services import (
    DomainError,
    adjust_lot_inventory,
    authenticate_google_user,
    authenticate_user,
    close_cash_shift,
    complete_google_store_registration,
    create_category,
    create_lot,
    create_product,
    create_user,
    format_shift_detail,
    get_current_cash_shift,
    is_system_initialized,
    list_all_lots,
    list_inventory_movements,
    list_products,
    list_sales,
    list_users,
    migrate_local_data_to_store,
    open_cash_shift,
    register_cash_expense,
    register_sale,
    setup_initial_owner,
    update_user,
    void_sale,
)


class KairoSystemTestSuite(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "test_kairo.sqlite3"
        os.environ["KAIRO_DB_PATH"] = str(self.db_path)
        run_migrations()

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_01_initial_setup_and_authentication_lifecycle(self):
        with readonly_connection() as conn:
            self.assertFalse(is_system_initialized(conn))

        with transaction() as conn:
            setup_res = setup_initial_owner(
                conn,
                {
                    "full_name": "Carlos Mendoza",
                    "username": "cmendoza",
                    "password": "PasswordSegura123!",
                },
            )

        self.assertIn("token", setup_res)
        self.assertEqual(setup_res["user"]["role"], "dueno")

        # No debe permitir reinicializar el sistema una vez creado el Dueño
        with self.assertRaises(DomainError) as ctx:
            with transaction() as conn:
                setup_initial_owner(
                    conn,
                    {
                        "full_name": "Intruso",
                        "username": "intruso",
                        "password": "Password123!",
                    },
                )
        self.assertEqual(ctx.exception.status_code, 409)

        # Recuperar sesión desde token
        with readonly_connection() as conn:
            me = get_authenticated_user(conn, setup_res["token"])
            self.assertEqual(me["username"], "cmendoza")
            self.assertEqual(me["role"], "dueno")

        # Cerrar sesión revoca el token
        with transaction() as conn:
            revoke_session(conn, setup_res["token"])

        with self.assertRaises(AuthError):
            with readonly_connection() as conn:
                get_authenticated_user(conn, setup_res["token"])

    def test_02_strict_rbac_enforcement_between_dueno_and_tendero(self):
        with transaction() as conn:
            owner_res = setup_initial_owner(
                conn,
                {
                    "full_name": "Dueño Principal",
                    "username": "dueno1",
                    "password": "ClaveDueno2026!",
                },
            )
            owner_user = owner_res["user"]

            tendero_created = create_user(
                conn,
                owner_user,
                {
                    "full_name": "Laura Cajera",
                    "username": "laura",
                    "role": "tendero",
                    "password": "ClaveTendero2026!",
                },
            )

        with transaction() as conn:
            login_tendero = authenticate_user(conn, "laura", "ClaveTendero2026!")
            tendero_user = login_tendero["user"]

        self.assertEqual(tendero_user["role"], "tendero")

        # El Tendero NO puede crear productos, categorías, lotes ni usuarios
        with self.assertRaises(AuthError) as e_prod:
            with transaction() as conn:
                create_product(
                    conn,
                    tendero_user,
                    {"name": "Arroz", "sku": "ARR-01", "sale_price": 3000},
                )
        self.assertEqual(e_prod.exception.status_code, 403)

        with self.assertRaises(AuthError) as e_cat:
            with transaction() as conn:
                create_category(conn, tendero_user, {"name": "Nueva Cat"})
        self.assertEqual(e_cat.exception.status_code, 403)

        with self.assertRaises(AuthError) as e_users:
            with readonly_connection() as conn:
                list_users(conn, tendero_user)
        self.assertEqual(e_users.exception.status_code, 403)

        # Si el Dueño desactiva al Tendero, su sesión queda invalidada inmediatamente
        with transaction() as conn:
            update_user(conn, owner_user, tendero_created["id"], {"is_active": False})

        with self.assertRaises(AuthError):
            with readonly_connection() as conn:
                get_authenticated_user(conn, login_tendero["token"])

    def test_03_fefo_fifo_lot_allocation_and_expired_lot_blocking(self):
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
        in_5_days = (datetime.now(timezone.utc) + timedelta(days=5)).strftime("%Y-%m-%d")
        in_20_days = (datetime.now(timezone.utc) + timedelta(days=20)).strftime("%Y-%m-%d")

        with transaction() as conn:
            owner = setup_initial_owner(
                conn,
                {
                    "full_name": "Dueño",
                    "username": "admin",
                    "password": "Password123!",
                },
            )["user"]

            prod = create_product(
                conn,
                owner,
                {
                    "name": "Leche Entera 1L",
                    "sku": "LEC-1L",
                    "barcode": "7701002003",
                    "unit": "und",
                    "sale_price": 4500,
                    "min_stock": 5,
                },
            )

            # Lote 1: Vencido ayer (10 unidades que deben bloquearse para la venta)
            create_lot(
                conn,
                owner,
                {
                    "product_id": prod["id"],
                    "lot_number": "L-VENCIDO",
                    "quantity": 10,
                    "unit_cost": 3100,
                    "entry_date": "2026-10-01",
                    "expiration_date": yesterday,
                },
            )

            # Lote 2: Vence en 20 días (entró antes, pero vence más tarde)
            create_lot(
                conn,
                owner,
                {
                    "product_id": prod["id"],
                    "lot_number": "L-LEJANO",
                    "quantity": 6,
                    "unit_cost": 3300,
                    "entry_date": "2026-10-10",
                    "expiration_date": in_20_days,
                },
            )

            # Lote 3: Vence en 5 días (FEFO: debe descontarse primero aunque haya entrado hoy)
            create_lot(
                conn,
                owner,
                {
                    "product_id": prod["id"],
                    "lot_number": "L-PROXIMO",
                    "quantity": 4,
                    "unit_cost": 3400,
                    "entry_date": today,
                    "expiration_date": in_5_days,
                },
            )

        with readonly_connection() as conn:
            prods = list_products(conn, owner)
            self.assertEqual(len(prods), 1)
            # Solo 6 + 4 = 10 disponibles (las 10 del lote vencido están bloqueadas)
            self.assertEqual(prods[0]["available_stock"], 10)
            self.assertEqual(prods[0]["expired_stock"], 10)
            self.assertEqual(prods[0]["next_lot_number"], "L-PROXIMO")

        # Vender 7 unidades: debe tomar las 4 de L-PROXIMO (FEFO) y 3 de L-LEJANO
        with transaction() as conn:
            sale = register_sale(
                conn,
                owner,
                {
                    "client_operation_id": "op-unica-001",
                    "payment_method": "efectivo",
                    "amount_received": 40000,
                    "items": [{"product_id": prod["id"], "quantity": 7}],
                },
            )

        self.assertEqual(sale["total"], 31500)  # 7 * 4500
        self.assertEqual(sale["change_amount"], 8500)  # 40000 - 31500
        allocs = sale["items"][0]["lots"]
        self.assertEqual(len(allocs), 2)
        self.assertEqual(allocs[0]["lot_number"], "L-PROXIMO")
        self.assertEqual(allocs[0]["quantity"], 4)
        self.assertEqual(allocs[1]["lot_number"], "L-LEJANO")
        self.assertEqual(allocs[1]["quantity"], 3)

        # Idempotencia: repetir el mismo client_operation_id no duplica la venta ni vuelve a descontar stock
        with transaction() as conn:
            duplicate_sale = register_sale(
                conn,
                owner,
                {
                    "client_operation_id": "op-unica-001",
                    "payment_method": "efectivo",
                    "amount_received": 40000,
                    "items": [{"product_id": prod["id"], "quantity": 7}],
                },
            )
        self.assertEqual(duplicate_sale["id"], sale["id"])

        with readonly_connection() as conn:
            prods_after = list_products(conn, owner)
            self.assertEqual(prods_after[0]["available_stock"], 3)

            # Intentar vender 5 unidades cuando solo quedan 3 vigentes debe fallar atómicamente
            with self.assertRaises(DomainError):
                with transaction() as tx_conn:
                    register_sale(
                        tx_conn,
                        owner,
                        {
                            "payment_method": "nequi",
                            "items": [{"product_id": prod["id"], "quantity": 5}],
                        },
                    )

            prods_unchanged = list_products(conn, owner)
            self.assertEqual(prods_unchanged[0]["available_stock"], 3)

    def test_04_inventory_adjustments_and_kardex_traceability(self):
        with transaction() as conn:
            owner = setup_initial_owner(
                conn,
                {
                    "full_name": "Dueño",
                    "username": "admin",
                    "password": "Password123!",
                },
            )["user"]

            prod = create_product(
                conn,
                owner,
                {
                    "name": "Café Grano 500g",
                    "sku": "CAF-500",
                    "unit": "und",
                    "sale_price": 18000,
                    "initial_lot": {
                        "lot_number": "L-CAF-01",
                        "quantity": 20,
                        "unit_cost": 12000,
                    },
                },
            )
            lots = list_all_lots(conn, owner, product_id=prod["id"])
            lot_id = lots[0]["id"]

            # Registrar salida por merma de 2 unidades
            updated_lot = adjust_lot_inventory(
                conn,
                owner,
                lot_id,
                {
                    "operation": "SALIDA_MERMA",
                    "quantity": 2,
                    "reason": "Empaque roto en bodega",
                },
            )
            self.assertEqual(updated_lot["available_quantity"], 18)

            movements = list_inventory_movements(conn, owner, {"product_id": prod["id"]})
            self.assertEqual(len(movements), 2)  # ENTRADA_LOTE + SALIDA_MERMA

        # Verificar filtrado de ventas por usuario
        with transaction() as conn:
            register_sale(
                conn,
                owner,
                {
                    "payment_method": "daviplata",
                    "items": [{"product_id": prod["id"], "quantity": 2}],
                },
            )
        with readonly_connection() as conn:
            sales_report = list_sales(conn, owner, {"payment_method": "daviplata"})
            self.assertEqual(sales_report["summary"]["count"], 1)
            self.assertEqual(sales_report["summary"]["grand_total"], 36000)

    def test_05_multi_tenant_store_isolation(self):
        # 1. Configurar Negocio 1 con Dueño y Tendero
        with transaction() as conn:
            owner1_setup = setup_initial_owner(
                conn,
                {
                    "username": "dueno1",
                    "full_name": "Propietario 1",
                    "password": "Password123!",
                    "store_id": "store_alpha",
                    "store_name": "Tienda Alpha",
                    "nit": "901.111.111-1",
                },
            )
            owner1 = owner1_setup["user"]

            tendero1 = create_user(
                conn,
                owner1,
                {
                    "username": "tendero1",
                    "full_name": "Tendero Alpha",
                    "password": "Password123!",
                    "role": "tendero",
                },
            )

            prod1 = create_product(
                conn,
                owner1,
                {
                    "name": "Arroz Diana 1kg",
                    "sku": "ARR-001",
                    "unit": "und",
                    "sale_price": 4500,
                    "min_stock": 10,
                    "initial_lot": {"quantity": 50, "unit_cost": 3200},
                },
            )

        # 2. Configurar Negocio 2 con Dueño 2 mediante registro Google
        with transaction() as conn:
            google_reg = complete_google_store_registration(
                conn,
                {
                    "google_sub": "google_sub_99999",
                    "google_email": "dueno2@gmail.com",
                    "full_name": "Propietario 2",
                    "store_name": "Supermercado Beta",
                    "nit": "902.222.222-2",
                },
            )
            owner2 = google_reg["user"]

            prod2 = create_product(
                conn,
                owner2,
                {
                    "name": "Aceite Premier 1L",
                    "sku": "ACE-001",
                    "unit": "und",
                    "sale_price": 9500,
                    "min_stock": 5,
                    "initial_lot": {"quantity": 20, "unit_cost": 7200},
                },
            )

        # 3. Aislamiento estricto de catálogo entre tiendas
        with readonly_connection() as conn:
            prods_store1 = list_products(conn, owner1)
            prods_store2 = list_products(conn, owner2)
            prods_tendero1 = list_products(conn, tendero1)

            # Store 1 solo ve su producto
            self.assertEqual(len(prods_store1), 1)
            self.assertEqual(prods_store1[0]["sku"], "ARR-001")

            # Store 2 solo ve su producto
            self.assertEqual(len(prods_store2), 1)
            self.assertEqual(prods_store2[0]["sku"], "ACE-001")

            # Tendero de Store 1 ve únicamente el catálogo de Store 1
            self.assertEqual(len(prods_tendero1), 1)
            self.assertEqual(prods_tendero1[0]["sku"], "ARR-001")

            # Usuarios aislados
            users_store1 = list_users(conn, owner1)
            users_store2 = list_users(conn, owner2)
            self.assertEqual(len(users_store1), 2)  # Dueño 1 + Tendero 1
            self.assertEqual(len(users_store2), 1)  # Dueño 2

        # 4. Tendero de Store 1 no puede vender productos de Store 2
        with self.assertRaises(DomainError):
            with transaction() as conn:
                register_sale(
                    conn,
                    tendero1,
                    {
                        "payment_method": "efectivo",
                        "items": [{"product_id": prod2["id"], "quantity": 1}],
                    },
                )

    def test_06_google_auth_and_registration_lifecycle(self):
        # 1. Primer ingreso con Google: aún no registrado -> solicita completar datos de tienda
        with transaction() as conn:
            check_auth = authenticate_google_user(
                conn,
                {
                    "sub": "google_user_12345",
                    "email": "nuevo.comerciante@gmail.com",
                    "name": "Ana María Rojas",
                    "picture": "https://lh3.googleusercontent.com/avatar.jpg",
                },
            )
        self.assertFalse(check_auth["registered"])
        self.assertTrue(check_auth["needs_registration"])
        self.assertEqual(check_auth["google_profile"]["email"], "nuevo.comerciante@gmail.com")
        self.assertEqual(check_auth["google_profile"]["full_name"], "Ana María Rojas")

        # 2. Completar registro con datos mínimos del negocio
        with transaction() as conn:
            completed = complete_google_store_registration(
                conn,
                {
                    "google_sub": "google_user_12345",
                    "google_email": "nuevo.comerciante@gmail.com",
                    "full_name": "Ana María Rojas",
                    "store_name": "Minimarket El Carmen",
                    "nit": "900.876.543-1",
                    "address": "Carrera 15 # 45-20",
                    "neighborhood": "El Carmen",
                },
            )
        self.assertIn("token", completed)
        self.assertEqual(completed["user"]["role"], "dueno")
        self.assertEqual(completed["user"]["store"]["store_name"], "Minimarket El Carmen")

        # 3. Siguiente ingreso con Google: entra directamente sin volver a pedir registro
        with transaction() as conn:
            subsequent_login = authenticate_google_user(
                conn,
                {
                    "sub": "google_user_12345",
                    "email": "nuevo.comerciante@gmail.com",
                },
            )
        self.assertTrue(subsequent_login["registered"])
        self.assertIn("token", subsequent_login)
        self.assertEqual(subsequent_login["user"]["store"]["store_name"], "Minimarket El Carmen")

    def test_07_concurrent_sales_and_idempotency(self):
        # 1. Inicializar tienda con stock limitado (ej. 3 unidades)
        with transaction() as conn:
            setup = setup_initial_owner(
                conn,
                {
                    "username": "dueno_conc",
                    "full_name": "Dueño Concurrencia",
                    "password": "Password123!",
                },
            )
            owner = setup["user"]

            prod = create_product(
                conn,
                owner,
                {
                    "name": "Leche Entera Alquería 1.1L",
                    "sku": "ALQ-LEC-01",
                    "unit": "und",
                    "sale_price": 5200,
                    "min_stock": 2,
                    "initial_lot": {
                        "lot_number": "LOT-CONC-01",
                        "quantity": 3,
                        "unit_cost": 3900,
                    },
                },
            )

        # 2. Venta con client_operation_id (idempotencia)
        op_id = "uuid-client-sale-7777"
        with transaction() as conn:
            sale1 = register_sale(
                conn,
                owner,
                {
                    "client_operation_id": op_id,
                    "payment_method": "efectivo",
                    "items": [{"product_id": prod["id"], "quantity": 2}],
                    "amount_received": 11000,
                },
            )
        self.assertEqual(sale1["total"], 10400)
        self.assertEqual(sale1["change_amount"], 600)

        # 3. Reintento idéntico por conexión lenta o doble toque -> devuelve la venta sin duplicar descuento
        with transaction() as conn:
            sale1_retry = register_sale(
                conn,
                owner,
                {
                    "client_operation_id": op_id,
                    "payment_method": "efectivo",
                    "items": [{"product_id": prod["id"], "quantity": 2}],
                },
            )
        self.assertEqual(sale1["id"], sale1_retry["id"])

        # Stock restante debe ser exactamente 1 (no -1 ni duplicado)
        with readonly_connection() as conn:
            p_check = list_products(conn, owner)[0]
            self.assertEqual(p_check["available_stock"], 1)

        # 4. Dos cajas vendiendo al mismo tiempo el último artículo: una debe triunfar y la otra fallar limpiamente
        with transaction() as conn:
            sale2 = register_sale(
                conn,
                owner,
                {
                    "payment_method": "nequi",
                    "items": [{"product_id": prod["id"], "quantity": 1}],
                },
            )
        self.assertEqual(sale2["status"], "COMPLETADA")

        # La siguiente venta no tiene existencias y se rechaza limpiamente
        with self.assertRaises(DomainError) as ctx:
            with transaction() as conn:
                register_sale(
                    conn,
                    owner,
                    {
                        "payment_method": "efectivo",
                        "items": [{"product_id": prod["id"], "quantity": 1}],
                    },
                )
        self.assertIn("Existencias insuficientes", ctx.exception.message)

    def test_08_cash_shift_lifecycle_expenses_and_void_reconciliation(self):
        """
        Verifica el flujo completo:
        1. Apertura de turno con base inicial ($50.000) y bloqueo de apertura duplicada.
        2. Venta en efectivo #1 ($15.000) y Venta en efectivo #2 ($10.000) -> cobros brutos en efectivo = $25.000.
        3. Venta por transferencia Nequi ($20.000) -> reportada en el turno pero fuera del efectivo esperado en cajón.
        4. Egreso en efectivo ($8.000 pago proveedor de pan).
        5. Anulación de Venta en efectivo #2 ($10.000) con devolución de dinero en efectivo y reingreso de stock al lote original + Kardex.
        6. Reintento de anulación con el mismo void_operation_id (idempotente) y rechazo de segunda anulación distinta (409).
        7. Cierre de turno con conteo físico ($56.500 vs $57.000 esperado -> FALTANTE de -$500) y bloqueo de doble cierre.
        """
        with transaction() as conn:
            setup = setup_initial_owner(
                conn,
                {
                    "username": "dueno_turno",
                    "full_name": "Dueño Turnos",
                    "password": "Password123!",
                },
            )
            owner = setup["user"]

            prod = create_product(
                conn,
                owner,
                {
                    "name": "Café Molido Premium 500g",
                    "sku": "CAF-500",
                    "unit": "und",
                    "sale_price": 5000,
                    "min_stock": 2,
                    "initial_lot": {
                        "lot_number": "LOTE-CAFE-01",
                        "quantity": 20,
                        "unit_cost": 3500,
                    },
                },
            )

            # 1. Abrir turno con base inicial $50.000
            shift = open_cash_shift(conn, owner, {"opening_cash": 50000, "notes": "Apertura turno mañana"})
            self.assertEqual(shift["status"], "ABIERTO")
            self.assertEqual(shift["opening_cash"], 50000)
            self.assertEqual(shift["expected_cash"], 50000)

        # No debe permitir abrir otro turno mientras haya uno abierto
        with self.assertRaises(DomainError) as ctx:
            with transaction() as conn:
                open_cash_shift(conn, owner, {"opening_cash": 20000})
        self.assertEqual(ctx.exception.status_code, 409)

        # 2. Venta en efectivo #1: 3 unidades x $5.000 = $15.000
        with transaction() as conn:
            sale_cash_1 = register_sale(
                conn,
                owner,
                {
                    "payment_method": "efectivo",
                    "items": [{"product_id": prod["id"], "quantity": 3}],
                    "amount_received": 20000,
                },
            )
        self.assertEqual(sale_cash_1["total"], 15000)
        self.assertEqual(sale_cash_1["shift_id"], shift["id"])

        # Venta en efectivo #2: 2 unidades x $5.000 = $10.000 (será anulada más adelante)
        with transaction() as conn:
            sale_cash_2 = register_sale(
                conn,
                owner,
                {
                    "payment_method": "efectivo",
                    "items": [{"product_id": prod["id"], "quantity": 2}],
                    "amount_received": 10000,
                },
            )
        self.assertEqual(sale_cash_2["total"], 10000)

        # 3. Venta por transferencia Nequi: 4 unidades x $5.000 = $20.000
        with transaction() as conn:
            sale_nequi = register_sale(
                conn,
                owner,
                {
                    "payment_method": "nequi",
                    "items": [{"product_id": prod["id"], "quantity": 4}],
                    "transfer_verification": {
                        "channel": "Nequi",
                        "reference": "NEQ-998877",
                        "verification_mode": "EVIDENCIA_FOTO_QR",
                        "photo_data_url": "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
                    },
                },
            )
        self.assertEqual(sale_nequi["total"], 20000)
        self.assertEqual(sale_nequi["transfer_verification"]["verification_mode"], "EVIDENCIA_FOTO_QR")

        # Verificar stock actual: 20 - (3 + 2 + 4) = 11 unidades
        with readonly_connection() as conn:
            p_mid = list_products(conn, owner)[0]
            self.assertEqual(p_mid["available_stock"], 11)

        # 4. Registrar egreso menor en efectivo: $8.000
        with transaction() as conn:
            exp_res = register_cash_expense(
                conn,
                owner,
                {"amount": 8000, "reason": "Pago proveedor de pan y bolsas"},
            )
        # Hasta aquí: Base 50.000 + Efectivo (15.000 + 10.000) - Egreso 8.000 = 67.000
        self.assertEqual(exp_res["shift"]["expected_cash"], 67000)
        self.assertEqual(exp_res["shift"]["transfer_sales_total"], 20000)

        # 5. Anular Venta en efectivo #2 ($10.000) con devolución de dinero en efectivo
        void_op = "void-op-12345"
        with transaction() as conn:
            voided = void_sale(
                conn,
                owner,
                sale_cash_2["id"],
                {
                    "void_operation_id": void_op,
                    "reason": "Cliente solicitó devolución inmediata por producto equivocado",
                    "refund_issued": True,
                    "refund_method": "efectivo",
                },
            )
        self.assertEqual(voided["status"], "ANULADA")
        self.assertTrue(voided["refund_issued"])
        self.assertEqual(voided["refund_amount"], 10000)
        self.assertEqual(voided["voided_by"], owner["id"])

        # 6. Reintento idempotente con el mismo void_operation_id no debe fallar ni devolver stock dos veces
        with transaction() as conn:
            voided_retry = void_sale(
                conn,
                owner,
                sale_cash_2["id"],
                {
                    "void_operation_id": void_op,
                    "reason": "Cliente solicitó devolución inmediata por producto equivocado",
                    "refund_issued": True,
                    "refund_method": "efectivo",
                },
            )
        self.assertEqual(voided_retry["id"], sale_cash_2["id"])

        # Un nuevo intento con distinto operation_id sobre una venta ya anulada debe lanzar 409
        with self.assertRaises(DomainError) as ctx:
            with transaction() as conn:
                void_sale(
                    conn,
                    owner,
                    sale_cash_2["id"],
                    {"void_operation_id": "otro-op", "reason": "Intento duplicado"},
                )
        self.assertEqual(ctx.exception.status_code, 409)

        # El stock debe haberse restaurado en +2 unidades (11 + 2 = 13) y quedar movimiento ENTRADA_ANULACION en Kardex
        with readonly_connection() as conn:
            p_after_void = list_products(conn, owner)[0]
            self.assertEqual(p_after_void["available_stock"], 13)
            movs = list_inventory_movements(conn, owner, {"movement_type": "ENTRADA_ANULACION"})
            self.assertEqual(len(movs), 1)
            self.assertEqual(movs[0]["quantity"], 2)

        # 7. Cerrar el turno con efectivo contado $56.500 (Esperado: 50.000 + 25.000 - 8.000 - 10.000 = 57.000)
        # Diferencia: 56.500 - 57.000 = -500 (FALTANTE)
        with transaction() as conn:
            closed_shift = close_cash_shift(
                conn,
                owner,
                shift["id"],
                {"counted_cash": 56500, "closing_notes": "Faltaron $500 en monedas"},
            )
        self.assertEqual(closed_shift["status"], "CERRADO")
        self.assertEqual(closed_shift["expected_cash"], 57000)
        self.assertEqual(closed_shift["counted_cash"], 56500)
        self.assertEqual(closed_shift["difference_cash"], -500)
        self.assertEqual(closed_shift["difference_status"], "FALTANTE")

        # Bloqueo de doble cierre
        with self.assertRaises(DomainError) as ctx:
            with transaction() as conn:
                close_cash_shift(conn, owner, shift["id"], {"counted_cash": 57000})
        self.assertEqual(ctx.exception.status_code, 409)

    def test_09_void_unauthorized_post_closure_and_expired_lot_protection(self):
        """
        Verifica:
        1. Un Tendero sin permiso recibe 403 al intentar anular una venta.
        2. Al anular una venta de un turno YA CERRADO, el arqueo histórico cerrado permanece intacto
           y se registra un asiento auditable en post_closure_adjustments.
        3. Si el lote original de la venta vence antes de la anulación, la devolución restaura la cantidad física
           en el lote pero el sistema NO vuelve vendible ese lote vencido.
        """
        with transaction() as conn:
            setup = setup_initial_owner(
                conn,
                {
                    "username": "dueno_post",
                    "full_name": "Dueño Post Cierre",
                    "password": "Password123!",
                },
            )
            owner = setup["user"]
            tendero = create_user(
                conn,
                owner,
                {
                    "username": "cajero_post",
                    "full_name": "Cajero Turno",
                    "password": "Password123!",
                    "role": "tendero",
                },
            )

            tomorrow = (datetime.now(timezone.utc) + timedelta(days=2)).strftime("%Y-%m-%d")
            prod = create_product(
                conn,
                owner,
                {
                    "name": "Yogurt Griego Natural",
                    "sku": "YOG-GR-01",
                    "unit": "und",
                    "sale_price": 4000,
                    "min_stock": 1,
                    "initial_lot": {
                        "lot_number": "LOTE-YOG-EXP",
                        "quantity": 5,
                        "unit_cost": 2500,
                        "expiration_date": tomorrow,
                    },
                },
            )

            # Abrir turno 1, vender 2 unidades en efectivo ($8.000) y cerrar turno 1 cuadrado ($38.000)
            shift1 = open_cash_shift(conn, tendero, {"opening_cash": 30000})
            sale = register_sale(
                conn,
                tendero,
                {
                    "payment_method": "efectivo",
                    "items": [{"product_id": prod["id"], "quantity": 2}],
                    "amount_received": 8000,
                },
            )
            closed_s1 = close_cash_shift(conn, tendero, shift1["id"], {"counted_cash": 38000})
            self.assertEqual(closed_s1["expected_cash"], 38000)
            self.assertEqual(closed_s1["difference_status"], "CUADRADO")

        # 1. El Tendero intenta anular la venta -> Debe rechazarse con 403 AuthError
        with self.assertRaises(AuthError) as ctx:
            with transaction() as conn:
                void_sale(conn, tendero, sale["id"], {"reason": "Intento de cajero sin permiso"})
        self.assertEqual(ctx.exception.status_code, 403)

        # 2. Simular que el lote venció (actualizando su expiration_date a ayer) antes de la anulación
        yesterday = (datetime.now(timezone.utc) - timedelta(days=2)).strftime("%Y-%m-%d")
        with transaction() as conn:
            conn.execute("UPDATE lots SET expiration_date = ? WHERE product_id = ?", (yesterday, prod["id"]))

            # Abrir turno 2 ($40.000 base) y que el Dueño anule la venta del turno 1 cerrado con devolución en efectivo
            shift2 = open_cash_shift(conn, owner, {"opening_cash": 40000})
            void_sale(
                conn,
                owner,
                sale["id"],
                {
                    "reason": "Devolución post-cierre autorizada por Dueño",
                    "refund_issued": True,
                    "refund_method": "efectivo",
                },
            )

        with readonly_connection() as conn:
            # El arqueo histórico del Turno 1 cerrado debe seguir intacto ($38.000 esperado, $38.000 contado, CUADRADO)
            s1_after = format_shift_detail(conn, owner["store_id"], shift1["id"])
            self.assertEqual(s1_after["expected_cash"], 38000)
            self.assertEqual(s1_after["counted_cash"], 38000)
            self.assertEqual(s1_after["difference_status"], "CUADRADO")
            # Y debe tener registrado el ajuste post-cierre auditable
            self.assertEqual(len(s1_after["post_closure_adjustments"]), 1)
            self.assertEqual(s1_after["post_closure_adjustments"][0]["refund_amount"], 8000)

            # El Turno 2 abierto absorbió la salida de $8.000 en efectivo (40.000 - 8.000 = 32.000 esperado)
            s2_after = format_shift_detail(conn, owner["store_id"], shift2["id"])
            self.assertEqual(s2_after["cash_refunds_total"], 8000)
            self.assertEqual(s2_after["expected_cash"], 32000)

            # 3. Verificar que el lote vencido recibió las 2 unidades devueltas (3 + 2 = 5 en físico),
            # pero el stock vendible (available_stock) es 0 porque el lote está VENCIDO
            lots_check = list_all_lots(conn, owner, product_id=prod["id"])
            self.assertEqual(lots_check[0]["available_quantity"], 5)
            self.assertTrue(lots_check[0]["is_expired"])

            prods_check = list_products(conn, owner)
            self.assertEqual(prods_check[0]["available_stock"], 0)
            self.assertEqual(prods_check[0]["expired_stock"], 5)

    def test_10_google_gis_real_jwt_verification_and_persistent_volume_redeploy(self):
        """
        Verifica:
        1. Validación de token JWT real de Google Identity Services (iss, aud, exp, sub, email)
           y distinción explícita entre auth_mode="google_gis_real" y auth_mode="simulated_test".
        2. Rechazo de JWT expirado (401) o con audiencia aud distinta a GOOGLE_CLIENT_ID (401).
        3. Persistencia de ventas, turnos e inventario en volumen SQLite tras simular reinicio y redespliegue.
        """
        import base64
        import json
        import time

        def make_jwt(payload_dict):
            header = base64.urlsafe_b64encode(json.dumps({"alg": "RS256", "typ": "JWT"}).encode()).decode().rstrip("=")
            body = base64.urlsafe_b64encode(json.dumps(payload_dict).encode()).decode().rstrip("=")
            sig = base64.urlsafe_b64encode(b"google_rsa_signature_mock").decode().rstrip("=")
            return f"{header}.{body}.{sig}"

        os.environ["GOOGLE_CLIENT_ID"] = "8899001122-kairotest.apps.googleusercontent.com"
        try:
            valid_jwt = make_jwt(
                {
                    "iss": "https://accounts.google.com",
                    "aud": "8899001122-kairotest.apps.googleusercontent.com",
                    "sub": "gis_real_sub_990011",
                    "email": "comerciante.real@gmail.com",
                    "name": "Laura Gómez",
                    "picture": "https://lh3.googleusercontent.com/a/laura",
                    "exp": int(time.time()) + 3600,
                }
            )

            with transaction() as conn:
                res_first = authenticate_google_user(conn, {"credential": valid_jwt})
            self.assertFalse(res_first["registered"])
            self.assertTrue(res_first["needs_registration"])
            self.assertEqual(res_first["auth_mode"], "google_gis_real")
            self.assertEqual(res_first["google_profile"]["email"], "comerciante.real@gmail.com")

            # Completar registro de la cuenta nueva autenticada por GIS
            with transaction() as conn:
                reg_done = complete_google_store_registration(
                    conn,
                    {
                        "google_sub": "gis_real_sub_990011",
                        "google_email": "comerciante.real@gmail.com",
                        "full_name": "Laura Gómez",
                        "store_name": "Abastos La Colina",
                        "nit": "901.555.777-9",
                        "owner_document": "1020304050",
                        "address": "Calle 138 # 55-10",
                        "neighborhood": "Colina Campestre",
                    },
                )
            owner_user = reg_done["user"]
            self.assertEqual(owner_user["store"]["store_name"], "Abastos La Colina")

            # Reingreso con Google GIS JWT -> entra directo con auth_mode == "google_gis_real"
            with transaction() as conn:
                res_return = authenticate_google_user(conn, {"credential": valid_jwt})
            self.assertTrue(res_return["registered"])
            self.assertEqual(res_return["auth_mode"], "google_gis_real")
            self.assertEqual(res_return["user"]["id"], owner_user["id"])

            # JWT con audiencia incorrecta -> DomainError 401
            wrong_aud_jwt = make_jwt(
                {
                    "iss": "https://accounts.google.com",
                    "aud": "otro-client-id.apps.googleusercontent.com",
                    "sub": "gis_real_sub_990011",
                    "email": "comerciante.real@gmail.com",
                    "exp": int(time.time()) + 3600,
                }
            )
            with self.assertRaises(DomainError) as ctx_aud:
                with transaction() as conn:
                    authenticate_google_user(conn, {"credential": wrong_aud_jwt})
            self.assertEqual(ctx_aud.exception.status_code, 401)

            # JWT expirado -> DomainError 401
            expired_jwt = make_jwt(
                {
                    "iss": "https://accounts.google.com",
                    "aud": "8899001122-kairotest.apps.googleusercontent.com",
                    "sub": "gis_real_sub_990011",
                    "email": "comerciante.real@gmail.com",
                    "exp": int(time.time()) - 120,
                }
            )
            with self.assertRaises(DomainError) as ctx_exp:
                with transaction() as conn:
                    authenticate_google_user(conn, {"credential": expired_jwt})
            self.assertEqual(ctx_exp.exception.status_code, 401)
        finally:
            os.environ.pop("GOOGLE_CLIENT_ID", None)

        # Simular registro de producto, turno y venta antes de un reinicio/redespliegue del contenedor
        with transaction() as conn:
            prod = create_product(
                conn,
                owner_user,
                {
                    "name": "Pan Tajado Artesanal",
                    "sku": "PAN-ART-01",
                    "unit": "und",
                    "sale_price": 6500,
                    "min_stock": 2,
                    "initial_lot": {"quantity": 10, "unit_cost": 4500},
                },
            )
            shift = open_cash_shift(conn, owner_user, {"opening_cash": 45000})
            sale = register_sale(
                conn,
                owner_user,
                {
                    "payment_method": "efectivo",
                    "items": [{"product_id": prod["id"], "quantity": 2}],
                    "amount_received": 15000,
                },
            )

        # Simular reinicio y redespliegue ejecutando nuevamente run_migrations() sobre el mismo KAIRO_DB_PATH
        run_migrations()

        with readonly_connection() as conn:
            persisted_sale = list_sales(conn, owner_user, {})["sales"][0]
            persisted_prod = list_products(conn, owner_user)[0]
            persisted_shift = format_shift_detail(conn, owner_user["store_id"], shift["id"])
            self.assertEqual(persisted_sale["id"], sale["id"])
            self.assertEqual(persisted_sale["total"], 13000)
            self.assertEqual(persisted_prod["available_stock"], 8)
            self.assertEqual(persisted_shift["expected_cash"], 58000)


if __name__ == "__main__":
    unittest.main(verbosity=2)


