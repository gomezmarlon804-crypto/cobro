"""Cobros, avisos y comprobantes de pago para El Hatillo (Firebase Firestore).

Reglas de esta capa:
- Las consultas de avisos y recibos son de solo lectura.
- Solo POST /api/recibos/pago escribe un pago.
- La impresión/reimpresión se hace con GET y nunca crea pagos.
- Los importes se manejan en centavos de córdoba.
"""
from datetime import datetime
from decimal import Decimal, InvalidOperation
import json
import re

from flask import Blueprint, g, jsonify, request, session
from google.cloud.firestore_v1.base_query import FieldFilter

from database import _siguiente_id, db

recibos_bp = Blueprint("recibos_bp", __name__)

_PERIODO_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _admin_actual():
    admin = getattr(g, "admin", None) or {}
    return session.get("usuario") or admin.get("usuario") or "local"


def _ahora():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _validar_periodo(periodo):
    if not isinstance(periodo, str) or not _PERIODO_RE.match(periodo):
        raise ValueError("Periodo inválido: usa el formato AAAA-MM")
    return periodo


def _usuario(codigo):
    if not isinstance(codigo, str) or not codigo.strip():
        raise ValueError("Usuario inválido")
    docs = list(db.collection("usuarios").where(filter=FieldFilter("codigo", "==", codigo.strip())).limit(1).stream())
    if not docs:
        raise ValueError("Usuario no encontrado")
    return docs[0].to_dict()


def dinero(valor):
    try:
        d = Decimal(str(valor))
        if not d.is_finite() or d <= 0 or d.as_tuple().exponent < -2:
            raise ValueError()
        c = d * 100
        if c != c.to_integral_value() or c > 1000000000:
            raise ValueError()
        return int(c)
    except (InvalidOperation, ValueError, TypeError):
        raise ValueError("Importe inválido: indica un importe positivo con máximo dos decimales")


def _estado_documento(saldo):
    return "CANCELADO" if saldo <= 0 else "ABONO PARCIAL"


def _estado_aviso(saldo, pagado):
    if saldo <= 0:
        return "PAGADO"
    if pagado > 0:
        return "ABONO PARCIAL"
    return "PENDIENTE"


def _deuda_servicio(uid, periodo):
    facturas = [
        d.to_dict()
        for d in db.collection("facturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
        if d.to_dict().get("periodo") == periodo and d.to_dict().get("concepto") == "servicio"
    ]
    if not facturas:
        raise ValueError("No existe factura de servicio para ese periodo")
    f = facturas[0]
    aps = [
        d.to_dict()
        for d in db.collection("aplicaciones_pago").where(filter=FieldFilter("factura_id", "==", f["id"])).stream()
    ]
    pagado = sum(a["importe_centavos"] for a in aps)
    saldo = max(f["importe_centavos"] - pagado, 0)
    return f, pagado, saldo


def _deuda_derecho(uid):
    d_doc = db.collection("derechos_agua").document(str(uid)).get()
    if not d_doc.exists:
        raise ValueError("No hay derecho de agua configurado para este usuario")
    d = d_doc.to_dict()
    pagos = [
        p.to_dict()
        for p in db.collection("pagos").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
        if p.to_dict().get("tipo") == "derecho"
    ]
    pagado = sum(p["importe_centavos"] for p in pagos)
    saldo = max(d["importe_total_centavos"] - pagado, 0)
    return d["importe_total_centavos"], pagado, saldo


def _ultima_lectura(usuario):
    uid = usuario["id"]
    candidatos = []
    for d in db.collection("lecturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream():
        data = d.to_dict()
        candidatos.append({
            "lectura": data["lectura_actual"],
            "fecha_lectura": data["fecha_lectura"],
            "origen": "mensual",
            "periodo": data["periodo"],
            "prioridad": 1,
        })
    li_doc = db.collection("lecturas_iniciales").document(str(uid)).get()
    if li_doc.exists:
        data = li_doc.to_dict()
        candidatos.append({
            "lectura": data["lectura"],
            "fecha_lectura": data["fecha_lectura"],
            "origen": "inicial",
            "periodo": None,
            "prioridad": 0,
        })
    if not candidatos:
        return None
    candidatos.sort(key=lambda x: (x["fecha_lectura"], x["prioridad"]), reverse=True)
    top = candidatos[0]
    return {
        "lectura": top["lectura"],
        "fecha_lectura": top["fecha_lectura"],
        "origen": top["origen"],
        "periodo": top["periodo"],
    }


def _factura_detalle(usuario_id, periodo):
    facturas = [
        d.to_dict()
        for d in db.collection("facturas").where(filter=FieldFilter("usuario_id", "==", usuario_id)).stream()
        if d.to_dict().get("periodo") == periodo and d.to_dict().get("concepto") == "servicio"
    ]
    if not facturas:
        return None
    fila = facturas[0]

    lectura = None
    if fila.get("lectura_id"):
        l_doc = db.collection("lecturas").document(str(fila["lectura_id"])).get()
        if l_doc.exists:
            lectura = l_doc.to_dict()

    aps = [
        d.to_dict()
        for d in db.collection("aplicaciones_pago").where(filter=FieldFilter("factura_id", "==", fila["id"])).stream()
    ]
    pagado = sum(a["importe_centavos"] for a in aps)
    saldo = max(fila["importe_centavos"] - pagado, 0)

    return {
        "id": fila["id"],
        "numero": f"FAC-{fila['id']}",
        "periodo": fila["periodo"],
        "importe_centavos": fila["importe_centavos"],
        "pagado_centavos": pagado,
        "saldo_centavos": saldo,
        "estado": _estado_aviso(saldo, pagado),
        "lectura_id": fila.get("lectura_id"),
        "fecha_lectura": lectura["fecha_lectura"] if lectura else None,
        "lectura_anterior": lectura["lectura_anterior"] if lectura else None,
        "lectura_actual": lectura["lectura_actual"] if lectura else None,
        "consumo_m3": lectura["consumo_m3"] if lectura else None,
    }


def _pagos_usuario(usuario_id, limite=20):
    limite = max(1, min(int(limite), 100))
    pagos = [
        d.to_dict()
        for d in db.collection("pagos").where(filter=FieldFilter("usuario_id", "==", usuario_id)).stream()
    ]
    pagos.sort(key=lambda x: (x.get("fecha_pago", ""), x.get("id", 0)), reverse=True)
    pagos = pagos[:limite]
    if not pagos:
        return []

    facturas_map = {
        d.to_dict()["id"]: d.to_dict()
        for d in db.collection("facturas").where(filter=FieldFilter("usuario_id", "==", usuario_id)).stream()
    }

    resultado = []
    for p in pagos:
        aps = [
            d.to_dict()
            for d in db.collection("aplicaciones_pago").where(filter=FieldFilter("pago_id", "==", p["id"])).stream()
        ]
        periodos = sorted({
            facturas_map[a["factura_id"]]["periodo"]
            for a in aps
            if a["factura_id"] in facturas_map
        })
        resultado.append({
            "id": p["id"],
            "fecha_pago": p["fecha_pago"],
            "tipo": p["tipo"],
            "importe_centavos": p["importe_centavos"],
            "periodos": ",".join(periodos) if periodos else None,
        })
    return resultado


def _recibo_pago(pago_id):
    p_doc = db.collection("pagos").document(str(pago_id)).get()
    if not p_doc.exists:
        raise ValueError("Pago no encontrado")
    pago = p_doc.to_dict()

    u_doc = db.collection("usuarios").document(str(pago["usuario_id"])).get()
    if not u_doc.exists:
        raise ValueError("Usuario no encontrado")
    u = u_doc.to_dict()

    if pago["tipo"] == "servicio":
        aps = [
            d.to_dict()
            for d in db.collection("aplicaciones_pago").where(filter=FieldFilter("pago_id", "==", pago["id"])).stream()
        ]
        if not aps:
            raise ValueError("El pago no tiene una factura asociada")

        apps_detalladas = []
        for a in aps:
            f_doc = db.collection("facturas").document(str(a["factura_id"])).get()
            if f_doc.exists:
                f = f_doc.to_dict()
                apps_detalladas.append({
                    "factura_id": a["factura_id"],
                    "aplicado_centavos": a["importe_centavos"],
                    "periodo": f["periodo"],
                    "factura_centavos": f["importe_centavos"],
                })
        apps_detalladas.sort(key=lambda x: x["periodo"])

        total = 0
        saldo_anterior = 0
        saldo_despues = 0
        periodos = []
        factura_principal = apps_detalladas[0]["factura_id"]

        for app in apps_detalladas:
            total += app["factura_centavos"]
            todas_aps_factura = [
                d.to_dict()
                for d in db.collection("aplicaciones_pago").where(filter=FieldFilter("factura_id", "==", app["factura_id"])).stream()
            ]
            pagado_hasta = sum(
                x["importe_centavos"]
                for x in todas_aps_factura
                if x["pago_id"] <= pago["id"]
            )
            saldo_factura_despues = max(app["factura_centavos"] - pagado_hasta, 0)
            saldo_factura_antes = saldo_factura_despues + app["aplicado_centavos"]
            saldo_despues += saldo_factura_despues
            saldo_anterior += saldo_factura_antes
            periodos.append(app["periodo"])

        concepto = "Servicio mensual"
        periodo = ", ".join(periodos)
        factura_id = factura_principal
    else:
        d_doc = db.collection("derechos_agua").document(str(pago["usuario_id"])).get()
        if not d_doc.exists:
            raise ValueError("El usuario no tiene derecho de agua configurado")
        derecho = d_doc.to_dict()
        total = derecho["importe_total_centavos"]

        pagos_derecho = [
            d.to_dict()
            for d in db.collection("pagos").where(filter=FieldFilter("usuario_id", "==", pago["usuario_id"])).stream()
            if d.to_dict().get("tipo") == "derecho" and d.to_dict().get("id", 0) <= pago["id"]
        ]
        pagado_hasta = sum(x["importe_centavos"] for x in pagos_derecho)
        saldo_despues = max(total - pagado_hasta, 0)
        saldo_anterior = saldo_despues + pago["importe_centavos"]
        concepto = "Derecho de agua"
        periodo = None
        periodos = []
        factura_id = None

    return {
        "tipo": pago["tipo"],
        "concepto": concepto,
        "numero": pago["id"],
        "referencia": f"PAG-{pago['id']}",
        "codigo": u["codigo"],
        "nombre": u["nombre"],
        "periodo": periodo,
        "periodos": periodos,
        "fecha_pago": pago["fecha_pago"],
        "fecha_emision": pago["fecha_pago"],
        "importe_centavos": pago["importe_centavos"],
        "total_centavos": total,
        "saldo_anterior_centavos": saldo_anterior,
        "saldo_centavos": saldo_despues,
        "estado": _estado_documento(saldo_despues),
        "factura_id": factura_id,
        "observaciones": pago.get("observaciones"),
    }


@recibos_bp.get("/api/cobros/usuario/<codigo>")
def consultar_cobro_usuario(codigo):
    periodo = request.args.get("periodo") or datetime.now().strftime("%Y-%m")
    try:
        _validar_periodo(periodo)
        u = _usuario(codigo)
        uid = u["id"]
        ultima = _ultima_lectura(u)

        li_doc = db.collection("lecturas_iniciales").document(str(uid)).get()
        inicial = li_doc.to_dict() if li_doc.exists else None

        factura = _factura_detalle(uid, periodo)
        pagos = _pagos_usuario(uid, 20)

        derecho_doc = db.collection("derechos_agua").document(str(uid)).get()
        derecho_detalle = None
        if derecho_doc.exists:
            total, pagado, saldo = _deuda_derecho(uid)
            derecho_detalle = {
                "total_centavos": total,
                "pagado_centavos": pagado,
                "saldo_centavos": saldo,
            }

        facturas_usuario = [
            d.to_dict()
            for d in db.collection("facturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
            if d.to_dict().get("concepto") == "servicio"
        ]
        facturas_usuario.sort(key=lambda x: x.get("periodo", ""), reverse=True)

        factura_periodo = next((f for f in facturas_usuario if f.get("periodo") == periodo), None)

        pendientes = []
        for fila in facturas_usuario:
            aps = [
                d.to_dict()
                for d in db.collection("aplicaciones_pago").where(filter=FieldFilter("factura_id", "==", fila["id"])).stream()
            ]
            pagado_fila = sum(a["importe_centavos"] for a in aps)
            saldo_fila = max(fila["importe_centavos"] - pagado_fila, 0)
            if saldo_fila > 0:
                pendientes.append({
                    "factura_id": fila["id"],
                    "numero": f"FAC-{fila['id']}",
                    "periodo": fila["periodo"],
                    "importe_centavos": fila["importe_centavos"],
                    "pagado_centavos": pagado_fila,
                    "saldo_centavos": saldo_fila,
                })

        tiene_medidor = bool(u.get("medidor_verificado") == 1 and u.get("tiene_medidor") == 1)
        puede_facturar = bool(
            u.get("estado") == "activo"
            and u.get("tipo_tarifa") == "normal"
            and tiene_medidor
            and ultima is not None
            and factura_periodo is None
        )

        return jsonify({
            "periodo": periodo,
            "usuario": {
                "id": u["id"],
                "codigo": u["codigo"],
                "nombre": u["nombre"],
                "cedula": u.get("cedula"),
                "telefono": u.get("telefono"),
                "direccion": u.get("direccion"),
                "comunidad": u.get("comunidad"),
                "tipo_servicio": u.get("tipo_servicio"),
                "estado": u["estado"],
                "tiene_medidor": u["tiene_medidor"],
                "medidor_verificado": u["medidor_verificado"],
                "numero_medidor": u.get("numero_medidor"),
                "tipo_tarifa": u["tipo_tarifa"],
                "tarifa_especial_centavos": u.get("tarifa_especial_centavos"),
                "inicio_cobro": u.get("inicio_cobro"),
            },
            "lectura_anterior": ultima,
            "lectura_inicial": {"lectura": inicial["lectura"], "fecha_lectura": inicial["fecha_lectura"]} if inicial else None,
            "factura": factura,
            "pendientes": pendientes,
            "pagos": pagos,
            "derecho": derecho_detalle,
            "puede_facturar": puede_facturar,
            "tiene_medidor_verificado": tiene_medidor,
            "fecha_emision": _ahora(),
        })
    except ValueError as e:
        return jsonify({"error": str(e)}), 404 if str(e) == "Usuario no encontrado" else 400
    except Exception:
        return jsonify({"error": "No se pudo consultar la información del usuario"}), 500


@recibos_bp.get("/api/recibos/aviso/<codigo>/<periodo>")
def aviso(codigo, periodo):
    try:
        _validar_periodo(periodo)
        u = _usuario(codigo)
        f = _factura_detalle(u["id"], periodo)
        if not f:
            return jsonify({"error": "No existe factura guardada para este periodo"}), 404
        return jsonify({
            "tipo": "aviso",
            "codigo": u["codigo"],
            "nombre": u["nombre"],
            "comunidad": u.get("comunidad"),
            "tipo_servicio": u.get("tipo_servicio"),
            "periodo": periodo,
            "numero": f["id"],
            "referencia": f"FAC-{f['id']}",
            "importe_centavos": f["importe_centavos"],
            "pagado_centavos": f["pagado_centavos"],
            "saldo_centavos": f["saldo_centavos"],
            "total_centavos": f["importe_centavos"],
            "estado": f["estado"],
            "fecha_lectura": f["fecha_lectura"],
            "anterior": f["lectura_anterior"],
            "actual": f["lectura_actual"],
            "consumo": f["consumo_m3"],
            "tarifa": u["tipo_tarifa"],
            "fecha_emision": _ahora(),
        })
    except ValueError as e:
        return jsonify({"error": str(e)}), 404 if str(e) == "Usuario no encontrado" else 400
    except Exception:
        return jsonify({"error": "No se pudo preparar el aviso de cobro"}), 500


@recibos_bp.get("/api/recibos/derecho/<codigo>")
def consultar_derecho(codigo):
    try:
        u = _usuario(codigo)
        total, pagado, saldo = _deuda_derecho(u["id"])
        return jsonify({
            "codigo": u["codigo"],
            "nombre": u["nombre"],
            "total_centavos": total,
            "pagado_centavos": pagado,
            "saldo_centavos": saldo,
            "estado": _estado_aviso(saldo, pagado),
            "fecha_emision": _ahora(),
        })
    except ValueError as e:
        return jsonify({"error": str(e)}), 404 if str(e) in ("Usuario no encontrado", "No hay derecho de agua configurado para este usuario") else 400
    except Exception:
        return jsonify({"error": "No se pudo consultar el derecho de agua"}), 500


@recibos_bp.get("/api/recibos/pagos")
def listar_pagos():
    codigo = request.args.get("codigo")
    try:
        limite = int(request.args.get("limite", 20))
    except (TypeError, ValueError):
        limite = 20
    limite = max(1, min(limite, 100))
    try:
        if codigo:
            u = _usuario(codigo)
            pagos = _pagos_usuario(u["id"], limite)
        else:
            from database import obtener_pagos_recientes
            pagos = obtener_pagos_recientes(limite)
        return jsonify(pagos)
    except ValueError as e:
        return jsonify({"error": str(e)}), 404 if str(e) == "Usuario no encontrado" else 400
    except Exception:
        return jsonify({"error": "No se pudieron consultar los pagos"}), 500


@recibos_bp.get("/api/recibos/pago/<int:pago_id>")
def obtener_recibo_pago(pago_id):
    try:
        return jsonify(_recibo_pago(pago_id))
    except ValueError as e:
        return jsonify({"error": str(e)}), 404
    except Exception:
        return jsonify({"error": "No se pudo consultar el comprobante de pago"}), 500


@recibos_bp.post("/api/recibos/pago")
def pagar():
    datos = request.get_json(silent=True)
    if not isinstance(datos, dict):
        return jsonify({"error": "Datos inválidos"}), 400
    codigo = datos.get("codigo")
    tipo = datos.get("tipo")
    periodo = datos.get("periodo")
    clave = datos.get("clave_idempotencia")
    if not isinstance(codigo, str) or not codigo.strip():
        return jsonify({"error": "Usuario inválido"}), 400
    if tipo not in ("servicio", "derecho"):
        return jsonify({"error": "Tipo de pago inválido"}), 400
    if tipo == "servicio":
        try:
            _validar_periodo(periodo)
        except ValueError as e:
            return jsonify({"error": str(e)}), 400
    if not isinstance(clave, str) or not (8 <= len(clave.strip()) <= 100):
        return jsonify({"error": "Falta la clave de idempotencia del pago"}), 400
    clave = clave.strip()
    try:
        centavos = dinero(datos.get("importe"))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400

    try:
        existentes = list(
            db.collection("pagos").where(filter=FieldFilter("clave_idempotencia", "==", clave)).limit(1).stream()
        )
        if existentes:
            recibo = _recibo_pago(existentes[0].to_dict()["id"])
            recibo["duplicado"] = True
            return jsonify(recibo), 200

        u = _usuario(codigo)
        fecha = _ahora()

        if tipo == "servicio":
            f, pagado, saldo = _deuda_servicio(u["id"], periodo)
            if saldo <= 0:
                raise ValueError("La factura de servicio ya está pagada")
            if centavos > saldo:
                raise ValueError("El pago supera el saldo pendiente")
            saldo_anterior = saldo
            pago_id = _siguiente_id("pagos")
            ap_id = _siguiente_id("aplicaciones_pago")
            aud_id = _siguiente_id("auditoria_cobros")
            factura_id = f["id"]

            batch = db.batch()
            batch.set(db.collection("pagos").document(str(pago_id)), {
                "id": pago_id,
                "usuario_id": u["id"],
                "fecha_pago": fecha,
                "importe_centavos": centavos,
                "tipo": "servicio",
                "observaciones": "Registrado desde Cobros y pagos",
                "clave_idempotencia": clave,
            })
            batch.set(db.collection("aplicaciones_pago").document(str(ap_id)), {
                "id": ap_id,
                "pago_id": pago_id,
                "factura_id": factura_id,
                "importe_centavos": centavos,
            })
        else:
            total, pagado, saldo = _deuda_derecho(u["id"])
            if saldo <= 0:
                raise ValueError("El derecho de agua ya está pagado")
            if centavos > saldo:
                raise ValueError("El pago supera el saldo pendiente")
            saldo_anterior = saldo
            pago_id = _siguiente_id("pagos")
            aud_id = _siguiente_id("auditoria_cobros")
            factura_id = None

            batch = db.batch()
            batch.set(db.collection("pagos").document(str(pago_id)), {
                "id": pago_id,
                "usuario_id": u["id"],
                "fecha_pago": fecha,
                "importe_centavos": centavos,
                "tipo": "derecho",
                "observaciones": "Registrado desde Cobros y pagos",
                "clave_idempotencia": clave,
            })

        saldo_nuevo = saldo_anterior - centavos
        batch.set(db.collection("auditoria_cobros").document(str(aud_id)), {
            "id": aud_id,
            "accion": "registrar_pago",
            "pago_id": pago_id,
            "factura_id": factura_id,
            "usuario_admin": _admin_actual(),
            "detalle": json.dumps(
                {
                    "codigo": u["codigo"],
                    "tipo": tipo,
                    "periodo": periodo if tipo == "servicio" else None,
                    "importe_centavos": centavos,
                    "saldo_anterior_centavos": saldo_anterior,
                    "saldo_nuevo_centavos": saldo_nuevo,
                    "clave_idempotencia": clave,
                },
                ensure_ascii=False,
            ),
            "creado_en": fecha,
        })
        batch.commit()

        recibo = _recibo_pago(pago_id)
        recibo["duplicado"] = False
        return jsonify(recibo), 201
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    except Exception:
        return jsonify({"error": "No se pudo registrar el pago en la base de datos"}), 500
