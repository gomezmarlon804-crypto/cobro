import hmac
import os
import secrets
from datetime import date, timedelta
from functools import wraps

from flask import (
    Flask,
    Response,
    g,
    jsonify,
    render_template,
    request,
    session,
)

from database import (
    actualizar_administrador,
    actualizar_medidor,
    actualizar_tarifa,
    actualizar_usuario,
    asegurar_admin_inicial,
    calcular_lectura_preview,
    cambiar_clave_admin,
    crear_administrador,
    crear_usuario,
    DATOS,
    generar_facturacion_mensual,
    guardar_lectura_inicial,
    guardar_lectura_mensual,
    inicializar_bd,
    listar_administradores,
    obtener_administrador,
    obtener_historial_usuario,
    obtener_historial_lecturas,
    obtener_lectura_inicial,
    obtener_lecturas_pendientes,
    obtener_pagos_recientes,
    obtener_panel,
    obtener_datos_inicio,
    obtener_preview_facturacion,
    obtener_resumen_deudas,
    obtener_ultima_lectura,
    obtener_usuarios,
    sugerir_codigo_usuario,
    verificar_credenciales_admin,
)
from recibos_api import recibos_bp
from tarifas import CONSUMO_MINIMO, PRECIO_METRO_CENTAVOS

app = Flask(__name__)
app.register_blueprint(recibos_bp)

# Acceso. Con AGUA_AUTH=0 (por defecto) esta PC entra sin contraseña y todas
# las acciones se permiten como administrador local. Con AGUA_AUTH=1 se exige
# sesión iniciada con una cuenta de la tabla "administradores".
USUARIO = os.environ.get("AGUA_USUARIO", "admin")
CLAVE = os.environ.get("AGUA_CLAVE", "hatillo2026")
AUTH_ACTIVA = os.environ.get("AGUA_AUTH", "0") != "0"


def _cargar_clave_sesion():
    """Usa AGUA_SECRET o una clave local persistente para firmar la sesión."""

    valor = os.environ.get("AGUA_SECRET")
    if valor:
        return valor

    ruta = DATOS / ".session_secret"
    try:
        if ruta.exists():
            texto = ruta.read_text(encoding="utf-8").strip()
            if texto:
                return texto

        DATOS.mkdir(parents=True, exist_ok=True)
        texto = secrets.token_hex(32)
        ruta.write_text(texto, encoding="utf-8")
        return texto
    except OSError:
        return secrets.token_hex(32)


app.config.update(
    SECRET_KEY=_cargar_clave_sesion(),
    SESSION_COOKIE_NAME="agua_hatillo_sesion",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
)

ADMIN_LOCAL = {
    "id": None,
    "usuario": USUARIO,
    "nombre": "Administrador local",
    "rol": "admin",
    "activo": 1,
    "creado_en": None,
    "ultimo_acceso": None,
}

RUTAS_PUBLICAS = {
    "/",
    "/api/auth/estado",
    "/api/auth/login",
    "/api/auth/logout",
}


def _credenciales_validas(auth):
    """Comprueba las credenciales básicas heredadas (AGUA_USUARIO/AGUA_CLAVE)."""

    return (
        auth is not None
        and hmac.compare_digest(
            (auth.username or "").encode("utf-8"),
            USUARIO.encode("utf-8"),
        )
        and hmac.compare_digest(
            (auth.password or "").encode("utf-8"),
            CLAVE.encode("utf-8"),
        )
    )


def _resolver_admin():
    """Devuelve la cuenta autenticada (sesión o autenticación básica)."""

    admin_id = session.get("admin_id")
    if admin_id:
        candidato = obtener_administrador(admin_id)
        if candidato and candidato["activo"] == 1:
            return candidato
        session.clear()

    auth = request.authorization
    if auth is not None:
        if _credenciales_validas(auth):
            return dict(ADMIN_LOCAL, nombre="Administrador")
        candidato = verificar_credenciales_admin(auth.username, auth.password)
        if candidato:
            return candidato

    return None


@app.before_request
def proteger():
    g.admin = None

    if not AUTH_ACTIVA:
        g.admin = dict(ADMIN_LOCAL)
        return None

    admin = _resolver_admin()
    g.admin = admin

    if request.path in RUTAS_PUBLICAS or request.path.startswith("/static/"):
        return None

    if admin is not None:
        return None

    if request.path.startswith("/api/"):
        return jsonify({
            "error": "Inicia sesión para continuar",
            "login_requerido": True,
        }), 401

    return Response(
        "Acceso restringido",
        401,
        {"WWW-Authenticate": 'Basic realm="Sistema de Agua El Hatillo"'},
    )


def requiere_admin(funcion):
    """Restringe una ruta a cuentas con rol administrador."""

    @wraps(funcion)
    def envoltura(*args, **kwargs):
        admin = getattr(g, "admin", None)
        if admin is None:
            return jsonify({
                "error": "Inicia sesión para continuar",
                "login_requerido": True,
            }), 401

        if admin.get("rol") != "admin":
            return jsonify({
                "error": "No tienes permiso para esta acción (solo administradores)"
            }), 403

        return funcion(*args, **kwargs)

    return envoltura


# ---------------------------------------------------------------------------
# Protección CSRF (doble cookie + encabezado X-CSRF-Token)
# ---------------------------------------------------------------------------

CSRF_COOKIE = "agua_csrf"
METODOS_SEGUROS = {"GET", "HEAD", "OPTIONS", "TRACE"}


@app.before_request
def preparar_csrf():
    """Genera/lee el token CSRF y lo exige en toda escritura de la API."""

    token = request.cookies.get(CSRF_COOKIE) or ""
    if len(token) < 32:
        token = secrets.token_urlsafe(32)
        g.csrf_nuevo = True
    else:
        g.csrf_nuevo = False
    g.csrf_token = token

    if (
        request.path.startswith("/api/")
        and request.method not in METODOS_SEGUROS
    ):
        enviado = request.headers.get("X-CSRF-Token") or ""
        if not enviado or not hmac.compare_digest(enviado, token):
            return jsonify({
                "error": "Token de seguridad inválido o vencido. Recarga la página e intenta de nuevo."
            }), 403

    return None


@app.after_request
def guardar_csrf(respuesta):
    if getattr(g, "csrf_nuevo", False) and getattr(g, "csrf_token", None):
        respuesta.set_cookie(
            CSRF_COOKIE,
            g.csrf_token,
            max_age=60 * 60 * 24 * 30,
            samesite="Lax",
            httponly=False,
            path="/",
        )
    return respuesta


@app.context_processor
def inyectar_csrf():
    return {"csrf_token": getattr(g, "csrf_token", "")}


inicializar_bd()
asegurar_admin_inicial(CLAVE)


# ---------------------------------------------------------------------------
# Sesión y cuentas de acceso
# ---------------------------------------------------------------------------


@app.route("/api/auth/estado", methods=["GET"])
def estado_auth():
    if not AUTH_ACTIVA:
        return jsonify({
            "auth_activa": False,
            "autenticado": False,
            "admin": g.admin,
        })

    return jsonify({
        "auth_activa": True,
        "autenticado": g.admin is not None,
        "admin": g.admin,
    })


@app.route("/api/auth/login", methods=["POST"])
def iniciar_sesion():
    if not AUTH_ACTIVA:
        return jsonify({
            "error": "El inicio de sesión no está activado (AGUA_AUTH=0)"
        }), 400

    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    usuario = datos.get("usuario")
    clave = datos.get("clave")

    if (
        not isinstance(usuario, str)
        or not isinstance(clave, str)
        or not usuario.strip()
        or not clave
    ):
        return jsonify({"error": "Escribe tu usuario y contraseña"}), 400

    admin = verificar_credenciales_admin(usuario.strip(), clave)
    if admin is None:
        return jsonify({"error": "Usuario o contraseña incorrectos"}), 401

    session.clear()
    session["admin_id"] = admin["id"]
    session.permanent = True

    return jsonify({
        "mensaje": "Sesión iniciada correctamente",
        "admin": admin,
    })


@app.route("/api/auth/logout", methods=["POST"])
def cerrar_sesion():
    session.clear()
    return jsonify({"mensaje": "Sesión cerrada"})


@app.route("/api/auth/cambiar-clave", methods=["POST"])
def cambiar_mi_clave():
    admin = getattr(g, "admin", None)
    if admin is None:
        return jsonify({
            "error": "Inicia sesión para continuar",
            "login_requerido": True,
        }), 401

    if not admin.get("id"):
        return jsonify({
            "error": "Esta sesión no usa una cuenta de la base de datos"
        }), 400

    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    try:
        cambiar_clave_admin(
            admin["id"],
            datos.get("actual"),
            datos.get("nueva"),
        )
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    return jsonify({"mensaje": "Contraseña actualizada correctamente"})


@app.route("/api/administradores", methods=["GET"])
@requiere_admin
def api_listar_administradores():
    return jsonify(listar_administradores())


@app.route("/api/administradores", methods=["POST"])
@requiere_admin
def api_crear_administrador():
    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    try:
        admin = crear_administrador(
            datos.get("usuario"),
            datos.get("nombre"),
            datos.get("clave"),
            datos.get("rol") or "operador",
        )
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    return jsonify({
        "mensaje": "Cuenta creada correctamente",
        "administrador": admin,
    }), 201


@app.route("/api/administradores/<int:id_admin>", methods=["PUT"])
@requiere_admin
def api_actualizar_administrador(id_admin):
    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    actual = g.admin
    if actual.get("id") == id_admin:
        if datos.get("activo") == 0:
            return jsonify({
                "error": "No puedes desactivar tu propia cuenta"
            }), 400
        if "rol" in datos and datos.get("rol") != "admin":
            return jsonify({
                "error": "No puedes quitarte a ti mismo el rol de administrador"
            }), 400

    try:
        admin = actualizar_administrador(id_admin, datos)
    except ValueError as error:
        if str(error) == "Administrador no encontrado":
            return jsonify({"error": str(error)}), 404
        return jsonify({"error": str(error)}), 400

    return jsonify({
        "mensaje": "Cuenta actualizada correctamente",
        "administrador": admin,
    })


# ---------------------------------------------------------------------------
# Página principal
# ---------------------------------------------------------------------------


@app.route("/")
def inicio():
    return render_template("index.html")


# ---------------------------------------------------------------------------
# Usuarios
# ---------------------------------------------------------------------------


@app.route("/api/tarifas", methods=["GET"])
def api_tarifas():
    from tarifas import obtener_config_tarifas
    config = obtener_config_tarifas()
    return jsonify({
        "config": config,
        # compatibilidad
        "precio_metro_centavos": PRECIO_METRO_CENTAVOS,
        "consumo_minimo_m3": CONSUMO_MINIMO,
        "cuota_minima_centavos": CONSUMO_MINIMO * PRECIO_METRO_CENTAVOS,
        "minimo_m3": CONSUMO_MINIMO,
        "precio_metro": PRECIO_METRO_CENTAVOS / 100,
        "minimo_cordobas": (CONSUMO_MINIMO * PRECIO_METRO_CENTAVOS) / 100,
    })


@app.route("/api/tarifas/simular", methods=["POST"])
def api_tarifas_simular():
    from tarifas import simular_cobro
    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400
    tiene_medidor = bool(datos.get("tiene_medidor"))
    tipo_tarifa = datos.get("tipo_tarifa")
    consumo = datos.get("consumo_m3")
    if consumo == "" or consumo is None:
        consumo = None
    if consumo is not None:
        if type(consumo) is not int:
            # aceptar string numerico
            if isinstance(consumo, str) and consumo.strip().isdigit():
                consumo = int(consumo.strip())
            else:
                return jsonify({"error": "El consumo debe ser un entero en m³"}), 400
    especial = datos.get("tarifa_especial_centavos")
    if isinstance(especial, str) and especial.strip():
        try:
            especial = int(round(float(especial) * 100))
        except Exception:
            return jsonify({"error": "Importe especial inválido"}), 400
    if especial == "" or especial is None:
        especial = None
    try:
        resultado = simular_cobro(tiene_medidor=tiene_medidor, consumo_m3=consumo, tipo_tarifa=tipo_tarifa, tarifa_especial_centavos=especial)
        return jsonify(resultado)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/tarifas/<clave>", methods=["PUT"])
@requiere_admin
def api_tarifas_actualizar(clave):
    from tarifas import guardar_config_tarifa
    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400
    motivo = datos.get("motivo")
    confirmado = bool(datos.get("confirmado"))
    if not confirmado:
        return jsonify({"error": "Debes confirmar la actualización de la tarifa"}), 400
    config = datos.get("config") or datos
    try:
        cfg = guardar_config_tarifa(clave, config, motivo=motivo, usuario_admin=session.get("usuario"))
        return jsonify({"mensaje": "Tarifa actualizada correctamente", "tarifa": cfg})
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/tarifas/historial", methods=["GET"])
@requiere_admin
def api_tarifas_historial():
    from tarifas import listar_historial_tarifas
    clave = request.args.get("clave") or None
    return jsonify(listar_historial_tarifas(clave=clave))


@app.route("/api/usuarios", methods=["GET"])
def listar_usuarios():
    usuarios = obtener_usuarios()
    return jsonify(usuarios)


@app.route("/api/panel", methods=["GET"])
def api_panel():
    periodo = request.args.get("periodo") or None
    try:
        return jsonify(obtener_panel(periodo))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

@app.route("/api/inicio", methods=["GET"])
def api_inicio():
    periodo = request.args.get("periodo") or None
    try:
        return jsonify(obtener_datos_inicio(periodo))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400


@app.route("/api/deudas", methods=["GET"])
def api_resumen_deudas():
    return jsonify(obtener_resumen_deudas())


@app.route("/api/recibos/recientes", methods=["GET"])
def api_pagos_recientes():
    return jsonify(obtener_pagos_recientes(request.args.get("limite", 15)))


@app.route("/api/usuarios/<codigo>", methods=["PUT"])
@requiere_admin
def editar_usuario(codigo):
    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    try:
        usuario = actualizar_usuario(codigo, datos)
    except ValueError as error:
        if str(error) == "Usuario no encontrado":
            return jsonify({"error": str(error)}), 404
        return jsonify({"error": str(error)}), 400

    return jsonify({
        "mensaje": "Usuario actualizado correctamente",
        "usuario": usuario,
    })


@app.route("/api/usuarios", methods=["POST"])
@requiere_admin
def registrar_usuario():
    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    try:
        usuario = crear_usuario(datos)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    return jsonify({
        "mensaje": "Usuario creado correctamente",
        "usuario": usuario,
    }), 201


@app.route("/api/usuarios/siguiente-codigo", methods=["GET"])
@requiere_admin
def siguiente_codigo_usuario():
    return jsonify({"codigo": sugerir_codigo_usuario()})


@app.route("/api/usuarios/<codigo>/historial", methods=["GET"])
def historial_usuario(codigo):
    try:
        historial = obtener_historial_usuario(codigo)
    except ValueError as error:
        return jsonify({"error": str(error)}), 404

    return jsonify(historial)

@app.route("/api/usuarios/<codigo>", methods=["GET"])
def obtener_usuario(codigo):
    """Expediente individual del usuario."""
    try:
        historial = obtener_historial_usuario(codigo)
    except ValueError as error:
        return jsonify({"error": str(error)}), 404
    return jsonify(historial)


# Actualizar medidor
@app.route("/api/usuarios/<codigo>/medidor", methods=["PUT"])
@requiere_admin
def editar_medidor(codigo):
    datos = request.get_json(silent=True)

    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    tiene_medidor = datos.get("tiene_medidor")

    if type(tiene_medidor) is not int or tiene_medidor not in (0, 1):
        return jsonify({"error": "Valor inválido"}), 400

    try:
        actualizar_medidor(codigo, tiene_medidor)
    except ValueError as error:
        return jsonify({"error": str(error)}), 404

    return jsonify({
        "mensaje": "Medidor actualizado correctamente"
    })


# Actualizar tarifa
@app.route("/api/usuarios/<codigo>/tarifa", methods=["PUT"])
@requiere_admin
def editar_tarifa(codigo):
    datos = request.get_json(silent=True)

    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    tipo_tarifa = datos.get("tipo_tarifa")
    tarifa_especial = datos.get("tarifa_especial_centavos")

    if tipo_tarifa not in ("normal", "minima", "especial", "exento"):
        return jsonify({"error": "Tipo de tarifa inválido"}), 400

    if tipo_tarifa == "especial" and (type(tarifa_especial) is not int or tarifa_especial < 0):
        return jsonify({
            "error": "Indica una tarifa especial válida en centavos"
        }), 400

    try:
        actualizar_tarifa(
            codigo,
            tipo_tarifa,
            tarifa_especial
        )
    except ValueError as error:
        if str(error) == "Usuario no encontrado":
            return jsonify({"error": str(error)}), 404

        return jsonify({"error": str(error)}), 400

    return jsonify({
        "mensaje": "Tarifa actualizada correctamente"
    })


# ---------------------------------------------------------------------------
# Lecturas
# ---------------------------------------------------------------------------


@app.route("/api/lecturas/inicial", methods=["POST"])
@requiere_admin
def registrar_lectura_inicial():
    datos = request.get_json(silent=True)

    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    codigo = datos.get("codigo")
    fecha = datos.get("fecha")
    lectura = datos.get("lectura")
    permitir_actualizar = bool(datos.get("permitir_actualizar"))
    motivo = datos.get("motivo")
    confirmado_impacto = bool(datos.get("confirmado_impacto"))

    if not isinstance(codigo, str) or not codigo.strip():
        return jsonify({"error": "Usuario inválido"}), 400

    if not isinstance(fecha, str) or not fecha:
        return jsonify({"error": "Fecha inválida"}), 400

    if type(lectura) is not int or lectura < 0:
        return jsonify({"error": "Lectura inválida"}), 400

    if permitir_actualizar:
        if not isinstance(motivo, str) or not motivo.strip():
            return jsonify({"error": "Indica el motivo del cambio de lectura inicial"}), 400
        if not confirmado_impacto:
            return jsonify({"error": "Debes confirmar que revisaste el impacto antes de cambiar la lectura inicial"}), 400

    try:
        resultado = guardar_lectura_inicial(
            codigo, fecha, lectura,
            permitir_actualizar=permitir_actualizar,
            motivo=motivo,
            admin_usuario=session.get("usuario"),
        )
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    mensaje = "Lectura inicial actualizada correctamente" if resultado.get("actualizada") else "Lectura inicial guardada correctamente"
    return jsonify({"mensaje": mensaje, "resultado": resultado}), 201


@app.route("/api/lecturas/inicial/<codigo>", methods=["GET"])
@requiere_admin
def obtener_lectura_inicial_api(codigo):
    try:
        return jsonify(obtener_lectura_inicial(codigo))
    except ValueError as error:
        return jsonify({"error": str(error)}), 404


@app.route("/api/lecturas/pendientes", methods=["GET"])
def lecturas_pendientes():
    periodo = request.args.get("periodo") or date.today().strftime("%Y-%m")

    try:
        return jsonify(obtener_lecturas_pendientes(periodo))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400


@app.route("/api/lecturas/historial", methods=["GET"])
def historial_lecturas():
    try:
        datos = obtener_historial_lecturas(
            codigo=request.args.get("codigo") or None,
            mes=request.args.get("mes") or None,
            anio=request.args.get("anio") or None,
            periodo=request.args.get("periodo") or None,
            limite=request.args.get("limite") or 500,
        )
        return jsonify(datos)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400


@app.route("/api/lecturas/ultima/<codigo>", methods=["GET"])
def consultar_ultima_lectura(codigo):
    try:
        lectura = obtener_ultima_lectura(codigo)
    except ValueError as error:
        return jsonify({
            "error": str(error)
        }), 404

    if lectura is None:
        return jsonify({
            "mensaje": "Este usuario no tiene lecturas registradas",
            "lectura": None
        })

    return jsonify(lectura)


@app.route("/api/lecturas/calcular", methods=["POST"])
def calcular_lectura():
    datos = request.get_json(silent=True)

    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    codigo = datos.get("codigo")
    periodo = datos.get("periodo")
    fecha = datos.get("fecha")
    lectura_actual = datos.get("lectura_actual")

    if not isinstance(codigo, str) or not codigo.strip():
        return jsonify({"error": "Usuario inválido"}), 400

    if not isinstance(periodo, str):
        return jsonify({"error": "Periodo inválido"}), 400

    if not isinstance(fecha, str):
        return jsonify({"error": "Fecha inválida"}), 400

    if type(lectura_actual) is not int or lectura_actual < 0:
        return jsonify({"error": "Lectura inválida"}), 400

    try:
        resultado = calcular_lectura_preview(
            codigo,
            periodo,
            fecha,
            lectura_actual,
        )
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    return jsonify(resultado)


@app.route("/api/lecturas/mensual", methods=["POST"])
@requiere_admin
def registrar_lectura_mensual():
    datos = request.get_json(silent=True)

    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    codigo = datos.get("codigo")
    periodo = datos.get("periodo")
    fecha = datos.get("fecha")
    lectura_actual = datos.get("lectura_actual")
    observaciones = datos.get("observaciones")

    if not isinstance(codigo, str) or not codigo.strip():
        return jsonify({"error": "Usuario inválido"}), 400

    if not isinstance(periodo, str):
        return jsonify({"error": "Periodo inválido"}), 400

    if not isinstance(fecha, str):
        return jsonify({"error": "Fecha inválida"}), 400

    if type(lectura_actual) is not int or lectura_actual < 0:
        return jsonify({"error": "Lectura inválida"}), 400

    try:
        resultado = guardar_lectura_mensual(
            codigo,
            periodo,
            fecha,
            lectura_actual,
            observaciones=observaciones,
        )

        return jsonify({
            "mensaje": "Lectura mensual guardada correctamente",
            "datos": resultado
        }), 201

    except ValueError as error:
        return jsonify({"error": str(error)}), 400


# ---------------------------------------------------------------------------
# Facturación mensual
# ---------------------------------------------------------------------------


@app.route("/api/facturacion/preview", methods=["GET"])
@requiere_admin
def preview_facturacion():
    periodo = request.args.get("periodo", "")

    try:
        resultado = obtener_preview_facturacion(periodo)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception:
        app.logger.exception("Error al consultar la vista previa de facturación %s", periodo)
        return jsonify({"error": "No se pudo consultar la facturación. Intenta de nuevo."}), 500

    return jsonify(resultado)


@app.route("/api/facturacion/generar", methods=["POST"])
@requiere_admin
def generar_facturacion():
    datos = request.get_json(silent=True)

    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400

    periodo = datos.get("periodo")

    try:
        resultado = generar_facturacion_mensual(periodo)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception:
        app.logger.exception("Error al generar la facturación %s", periodo)
        return jsonify({"error": "No se pudo generar la facturación. No se guardaron cambios."}), 500

    return jsonify({
        "mensaje": "Facturación mensual generada correctamente",
        "datos": resultado,
    })


if __name__ == "__main__":
    if AUTH_ACTIVA and CLAVE == "hatillo2026":
        print(
            "AVISO: se está usando la clave por defecto para el acceso básico. "
            "Define AGUA_CLAVE o cambia la contraseña de las cuentas."
        )

    puerto = int(os.environ.get("PORT", 5000))
    host = "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1"
    app.run(host=host, port=puerto, debug=False)
