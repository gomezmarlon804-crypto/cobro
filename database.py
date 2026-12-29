"""Base de datos en la nube (Firebase Firestore) del Sistema de Agua Potable El Hatillo."""
import json
import os
import re
import sqlite3
from contextlib import closing
from datetime import date, datetime
from pathlib import Path

import firebase_admin
from firebase_admin import credentials, firestore
from google.cloud.firestore_v1.base_query import FieldFilter
from werkzeug.security import check_password_hash, generate_password_hash

from tarifas import calcular_importe_centavos

BASE = Path(__file__).resolve().parent
DATOS = Path(os.environ.get("AGUA_DATOS", r"C:\SistemaAgua\datos"))
NOMBRE_DB = os.environ.get("AGUA_DB", "agua_hatillo.db")
DB_PATH = Path(NOMBRE_DB) if os.path.isabs(NOMBRE_DB) else DATOS / NOMBRE_DB

if not firebase_admin._apps:
    firebase_creds_env = os.environ.get("FIREBASE_CREDENTIALS")
    if firebase_creds_env:
        cred_dict = json.loads(firebase_creds_env)
        cred = credentials.Certificate(cred_dict)
    else:
        cred_path = BASE / "credenciales.json"
        if not cred_path.exists():
            raise FileNotFoundError(
                f"No se encontró {cred_path} ni la variable FIREBASE_CREDENTIALS."
            )
        cred = credentials.Certificate(str(cred_path))
    firebase_admin.initialize_app(cred)

db = firestore.client()


def _ahora_local_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _siguiente_id(coleccion_nombre):
    contador_ref = db.collection("_contadores").document(coleccion_nombre)

    @firestore.transactional
    def _incrementar(transaction, ref):
        snap = ref.get(transaction=transaction)
        actual = (snap.to_dict() or {}).get("ultimo_id", 0) if snap.exists else 0
        nuevo = actual + 1
        transaction.set(ref, {"ultimo_id": nuevo}, merge=True)
        return nuevo

    transaction = db.transaction()
    return _incrementar(transaction, contador_ref)


def _leer_coleccion(nombre):
    return [doc.to_dict() for doc in db.collection(nombre).stream()]


def inicializar_bd():
    db.collection("_contadores").document("_ping").set({"verificado": _ahora_local_str()}, merge=True)
    return None


def crear_tablas():
    inicializar_bd()


def respaldar_bd():
    return None


def obtener_usuarios():
    usuarios = _leer_coleccion("usuarios")
    usuarios.sort(key=lambda u: u.get("codigo", ""))
    return usuarios


def _obtener_usuario_por_codigo(codigo):
    docs = list(db.collection("usuarios").where(filter=FieldFilter("codigo", "==", codigo)).limit(1).stream())
    if not docs:
        raise ValueError("Usuario no encontrado")
    return docs[0].to_dict()


def obtener_historial_usuario(codigo):
    periodo_actual = date.today().strftime("%Y-%m")
    usuario = _obtener_usuario_por_codigo(codigo)
    uid = usuario["id"]

    li_doc = db.collection("lecturas_iniciales").document(str(uid)).get()
    lectura_inicial = li_doc.to_dict() if li_doc.exists else None

    lecturas = [
        d.to_dict()
        for d in db.collection("lecturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
    ]
    lecturas.sort(key=lambda x: (x.get("periodo", ""), x.get("id", 0)), reverse=True)

    facturas_raw = [
        d.to_dict()
        for d in db.collection("facturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
        if d.to_dict().get("concepto") == "servicio"
    ]
    facturas_raw.sort(key=lambda x: x.get("periodo", ""), reverse=True)

    pagos_raw = [
        d.to_dict()
        for d in db.collection("pagos").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
    ]
    pagos_by_id = {p["id"]: p for p in pagos_raw}

    factura_ids = {f["id"] for f in facturas_raw}
    aplicaciones = []
    if factura_ids:
        for doc in db.collection("aplicaciones_pago").stream():
            ap = doc.to_dict()
            if ap.get("factura_id") in factura_ids or ap.get("pago_id") in pagos_by_id:
                aplicaciones.append(ap)

    pagado_por_factura = {}
    fecha_pago_por_factura = {}
    periodos_por_pago = {}
    facturas_by_id = {f["id"]: f for f in facturas_raw}

    for ap in aplicaciones:
        fid = ap["factura_id"]
        pid = ap["pago_id"]
        imp = ap["importe_centavos"]
        pagado_por_factura[fid] = pagado_por_factura.get(fid, 0) + imp
        pago_obj = pagos_by_id.get(pid)
        if pago_obj:
            f_pago = pago_obj.get("fecha_pago")
            if f_pago and (fid not in fecha_pago_por_factura or f_pago > fecha_pago_por_factura[fid]):
                fecha_pago_por_factura[fid] = f_pago
        f_obj = facturas_by_id.get(fid)
        if f_obj:
            periodos_por_pago.setdefault(pid, set()).add(f_obj["periodo"])

    pagos_list = []
    for p in pagos_raw:
        p_copy = dict(p)
        p_copy["periodos"] = ",".join(sorted(periodos_por_pago.get(p["id"], [])))
        pagos_list.append(p_copy)
    pagos_list.sort(key=lambda x: (x.get("fecha_pago", ""), x.get("id", 0)), reverse=True)

    notas = [
        d.to_dict()
        for d in db.collection("notas_historicas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
    ]
    notas.sort(key=lambda x: (x.get("periodo", ""), x.get("id", 0)), reverse=True)

    derecho_doc = db.collection("derechos_agua").document(str(uid)).get()
    derecho_data = derecho_doc.to_dict() if derecho_doc.exists else None

    notas_por_periodo = {}
    for fila in notas:
        notas_por_periodo.setdefault(fila["periodo"], []).append(fila["nota"])

    movimientos = {}
    facturas_detalle = []
    for fila in facturas_raw:
        fid = fila["id"]
        importe = fila["importe_centavos"]
        pagado = pagado_por_factura.get(fid, 0)
        saldo = max(importe - pagado, 0)
        estado = "PAGADO" if saldo == 0 else ("PARCIAL" if pagado > 0 else "PENDIENTE")
        vencida = saldo > 0 and fila["periodo"] < periodo_actual
        mov = {
            "periodo": fila["periodo"],
            "tipo": "servicio",
            "factura_id": fid,
            "importe_centavos": importe,
            "pagado_centavos": pagado,
            "saldo_centavos": saldo,
            "estado": estado,
            "fecha_pago": fecha_pago_por_factura.get(fid),
            "nota": None,
            "vencida": vencida,
        }
        movimientos[fila["periodo"]] = mov
        facturas_detalle.append(mov)

    for periodo, lista_notas in notas_por_periodo.items():
        texto = " · ".join(lista_notas)
        if periodo in movimientos:
            movimientos[periodo]["nota"] = texto
            continue
        movimientos[periodo] = {
            "periodo": periodo,
            "tipo": "nota",
            "factura_id": None,
            "importe_centavos": None,
            "pagado_centavos": 0,
            "saldo_centavos": 0,
            "estado": "NOTA",
            "fecha_pago": None,
            "nota": texto,
            "vencida": False,
        }

    lista_movimientos = sorted(movimientos.values(), key=lambda m: m["periodo"], reverse=True)

    total_facturado = sum(f["importe_centavos"] for f in facturas_raw)
    total_pagado = sum(min(pagado_por_factura.get(f["id"], 0), f["importe_centavos"]) for f in facturas_raw)
    total_pendiente = sum(max(f["importe_centavos"] - pagado_por_factura.get(f["id"], 0), 0) for f in facturas_raw)
    meses_pendientes = sum(1 for f in facturas_raw if f["importe_centavos"] - pagado_por_factura.get(f["id"], 0) > 0)
    meses_pagados = len(facturas_raw) - meses_pendientes
    facturas_vencidas = sum(
        1 for f in facturas_raw
        if (f["importe_centavos"] - pagado_por_factura.get(f["id"], 0) > 0 and f["periodo"] < periodo_actual)
    )

    derecho_resumen = None
    pendiente_derecho = 0
    if derecho_data is not None:
        total_derecho = derecho_data["importe_total_centavos"]
        pagado_derecho = sum(p["importe_centavos"] for p in pagos_raw if p.get("tipo") == "derecho")
        saldo_derecho = max(total_derecho - pagado_derecho, 0)
        pendiente_derecho = saldo_derecho
        estado_derecho = "PAGADO" if saldo_derecho == 0 else ("PARCIAL" if pagado_derecho > 0 else "PENDIENTE")
        derecho_resumen = {
            "total_centavos": total_derecho,
            "pagado_centavos": pagado_derecho,
            "saldo_centavos": saldo_derecho,
            "estado": estado_derecho,
        }

    ultima_lectura = None
    if lecturas:
        u = lecturas[0]
        ultima_lectura = {
            "periodo": u["periodo"],
            "fecha_lectura": u["fecha_lectura"],
            "lectura_actual": u["lectura_actual"],
            "consumo_m3": u["consumo_m3"],
        }

    return {
        "usuario": {
            "id": usuario["id"],
            "codigo": usuario["codigo"],
            "nombre": usuario["nombre"],
            "cedula": usuario.get("cedula"),
            "telefono": usuario.get("telefono"),
            "direccion": usuario.get("direccion"),
            "comunidad": usuario.get("comunidad"),
            "fecha_registro": usuario.get("fecha_registro"),
            "tipo_servicio": usuario.get("tipo_servicio", "Doméstico"),
            "fecha_conexion": usuario.get("fecha_conexion"),
            "tiene_medidor": usuario["tiene_medidor"],
            "medidor_verificado": usuario["medidor_verificado"],
            "numero_medidor": usuario.get("numero_medidor"),
            "fecha_instalacion_medidor": usuario.get("fecha_instalacion_medidor"),
            "estado": usuario["estado"],
            "tipo_tarifa": usuario["tipo_tarifa"],
            "tarifa_especial_centavos": usuario.get("tarifa_especial_centavos"),
            "inicio_cobro": usuario.get("inicio_cobro"),
            "observaciones": usuario.get("observaciones"),
            "lectura_inicial": {"lectura": lectura_inicial["lectura"], "fecha_lectura": lectura_inicial["fecha_lectura"]} if lectura_inicial else None,
            "ultima_lectura": ultima_lectura,
        },
        "resumen": {
            "facturado_centavos": total_facturado,
            "pagado_centavos": total_pagado,
            "pendiente_centavos": total_pendiente,
            "deuda_total_centavos": total_pendiente + pendiente_derecho,
            "meses_pendientes": meses_pendientes,
            "meses_pagados": meses_pagados,
            "facturas_vencidas": facturas_vencidas,
            "notas": len(notas),
        },
        "derecho": derecho_resumen,
        "movimientos": lista_movimientos,
        "facturas": facturas_detalle,
        "pagos": pagos_list,
        "lecturas": lecturas,
        "notas": [{"periodo": n["periodo"], "nota": n["nota"]} for n in notas],
    }


def preparar_clasificacion_medidores():
    inicializar_bd()


def actualizar_medidor(codigo, tiene_medidor):
    if tiene_medidor not in (0, 1):
        raise ValueError("El valor debe ser 0 o 1")
    usuario = _obtener_usuario_por_codigo(codigo)
    db.collection("usuarios").document(str(usuario["id"])).update({
        "tiene_medidor": tiene_medidor,
        "medidor_verificado": 1,
    })


def actualizar_tarifa(codigo, tipo_tarifa, tarifa_especial=None):
    tarifas_validas = ("normal", "minima", "especial", "exento")
    if tipo_tarifa not in tarifas_validas:
        raise ValueError("Tipo de tarifa no válido")
    if tipo_tarifa == "especial":
        if type(tarifa_especial) is not int or tarifa_especial < 0:
            raise ValueError("Tarifa especial no válida")
    else:
        tarifa_especial = None
    usuario = _obtener_usuario_por_codigo(codigo)
    db.collection("usuarios").document(str(usuario["id"])).update({
        "tipo_tarifa": tipo_tarifa,
        "tarifa_especial_centavos": tarifa_especial,
    })


def crear_tabla_lecturas_iniciales():
    inicializar_bd()


def guardar_lectura_inicial(codigo, fecha, lectura, *, permitir_actualizar=False, motivo=None, admin_usuario=None):
    if type(lectura) is not int or lectura < 0:
        raise ValueError("La lectura debe ser un entero positivo o cero")
    if not isinstance(fecha, str) or not fecha:
        raise ValueError("Fecha inválida")
    try:
        date.fromisoformat(fecha)
    except ValueError:
        raise ValueError("Fecha de lectura inicial inválida: usa formato AAAA-MM-DD")

    usuario = _obtener_usuario_por_codigo(codigo)
    if usuario["tiene_medidor"] != 1:
        raise ValueError("El usuario no tiene medidor")

    uid = usuario["id"]
    doc_ref = db.collection("lecturas_iniciales").document(str(uid))
    existente_snap = doc_ref.get()
    existente = existente_snap.to_dict() if existente_snap.exists else None

    if existente and not permitir_actualizar:
        raise ValueError("Este usuario ya tiene una lectura inicial")

    if existente and permitir_actualizar:
        lecturas_user = [
            d.to_dict()
            for d in db.collection("lecturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
        ]
        periodos = sorted([l["periodo"] for l in lecturas_user if l.get("periodo")])
        lectura_ids = {l["id"] for l in lecturas_user}
        facturas_vinc = 0
        if lectura_ids:
            for f_doc in db.collection("facturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream():
                if f_doc.to_dict().get("lectura_id") in lectura_ids:
                    facturas_vinc += 1

        impacto = {
            "lecturas_posteriores": len(lecturas_user),
            "facturas_vinculadas": facturas_vinc,
            "primer_periodo": periodos[0] if periodos else None,
            "ultimo_periodo": periodos[-1] if periodos else None,
        }

        if lecturas_user:
            lecturas_user.sort(key=lambda x: (x.get("fecha_lectura", ""), x.get("periodo", ""), x.get("id", 0)))
            primera_mensual = lecturas_user[0]
            if lectura > primera_mensual["lectura_actual"]:
                raise ValueError(
                    f"No se puede establecer la lectura inicial en {lectura} porque existe una lectura mensual "
                    f"posterior ({primera_mensual['lectura_actual']} en {primera_mensual['periodo']})."
                )

        doc_ref.update({"lectura": lectura, "fecha_lectura": fecha})
        aud_id = _siguiente_id("auditoria_lecturas_iniciales")
        db.collection("auditoria_lecturas_iniciales").document(str(aud_id)).set({
            "id": aud_id,
            "usuario_id": uid,
            "lectura_anterior": existente["lectura"],
            "lectura_nueva": lectura,
            "fecha_anterior": existente["fecha_lectura"],
            "fecha_nueva": fecha,
            "motivo": (motivo or "").strip() or None,
            "usuario_admin": admin_usuario,
            "creado_en": _ahora_local_str(),
        })
        return {"actualizada": True, "impacto": impacto}

    li_id = _siguiente_id("lecturas_iniciales")
    doc_ref.set({
        "id": li_id,
        "usuario_id": uid,
        "fecha_lectura": fecha,
        "lectura": lectura,
    })
    return {"actualizada": False, "impacto": None}


def obtener_lectura_inicial(codigo):
    usuario = _obtener_usuario_por_codigo(codigo)
    li_doc = db.collection("lecturas_iniciales").document(str(usuario["id"])).get()
    li = li_doc.to_dict() if li_doc.exists else {}
    return {
        "codigo": usuario["codigo"],
        "nombre": usuario["nombre"],
        "tiene_medidor": usuario["tiene_medidor"],
        "numero_medidor": usuario.get("numero_medidor"),
        "lectura": li.get("lectura"),
        "fecha_lectura": li.get("fecha_lectura"),
    }


def _validar_medidor(usuario):
    if usuario.get("medidor_verificado") != 1 or usuario.get("tiene_medidor") != 1:
        raise ValueError("El usuario no tiene medidor verificado")


def _ultima_lectura_uid(usuario_id):
    candidatos = []
    for d in db.collection("lecturas").where(filter=FieldFilter("usuario_id", "==", usuario_id)).stream():
        data = d.to_dict()
        candidatos.append({"lectura": data["lectura_actual"], "fecha_lectura": data["fecha_lectura"], "prioridad": 1})
    li_doc = db.collection("lecturas_iniciales").document(str(usuario_id)).get()
    if li_doc.exists:
        data = li_doc.to_dict()
        candidatos.append({"lectura": data["lectura"], "fecha_lectura": data["fecha_lectura"], "prioridad": 0})
    if not candidatos:
        return None
    candidatos.sort(key=lambda x: (x["fecha_lectura"], x["prioridad"]), reverse=True)
    return {"lectura": candidatos[0]["lectura"], "fecha_lectura": candidatos[0]["fecha_lectura"]}


def obtener_ultima_lectura(codigo):
    usuario = _obtener_usuario_por_codigo(codigo)
    return _ultima_lectura_uid(usuario["id"])


def _validar_fecha_periodo(fecha, periodo):
    try:
        fecha_real = date.fromisoformat(fecha)
        anio, mes = map(int, periodo.split("-"))
        if not 1 <= mes <= 12:
            raise ValueError()
        if fecha_real.year != anio or fecha_real.month != mes:
            raise ValueError()
    except (ValueError, AttributeError):
        raise ValueError("Fecha o periodo inválido")


def _preparar_lectura(codigo, periodo, fecha, lectura_actual):
    if type(lectura_actual) is not int or lectura_actual < 0:
        raise ValueError("Lectura inválida")
    _validar_fecha_periodo(fecha, periodo)
    usuario = _obtener_usuario_por_codigo(codigo)
    _validar_medidor(usuario)
    uid = usuario["id"]

    facturas_existentes = [
        d.to_dict()
        for d in db.collection("facturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
        if d.to_dict().get("periodo") == periodo and d.to_dict().get("concepto") == "servicio"
    ]
    if facturas_existentes:
        raise ValueError("Ya existe una factura para este periodo")

    lecturas_usuario = [
        d.to_dict()
        for d in db.collection("lecturas").where(filter=FieldFilter("usuario_id", "==", uid)).stream()
    ]
    if any(l.get("periodo") == periodo for l in lecturas_usuario):
        raise ValueError("Ya existe una lectura registrada para este usuario en ese periodo")

    ultima = _ultima_lectura_uid(uid)
    if ultima is None:
        raise ValueError("Primero registra una lectura inicial")
    if fecha <= ultima["fecha_lectura"]:
        raise ValueError("La nueva fecha debe ser posterior a la última lectura")

    lectura_anterior = ultima["lectura"]
    if lectura_actual < lectura_anterior:
        raise ValueError("La lectura actual no puede ser menor que la anterior")

    consumo = lectura_actual - lectura_anterior
    importe_centavos = calcular_importe_centavos(
        consumo, usuario["tipo_tarifa"], usuario.get("tarifa_especial_centavos")
    )

    advertencia = None
    if lecturas_usuario:
        lecturas_usuario.sort(key=lambda x: x.get("periodo", ""), reverse=True)
        ultimo_periodo = lecturas_usuario[0].get("periodo")
        if ultimo_periodo:
            try:
                a1, m1 = map(int, ultimo_periodo.split("-"))
                a2, m2 = map(int, periodo.split("-"))
                diff = (a2 * 12 + m2) - (a1 * 12 + m1)
                if diff > 1:
                    advertencia = f"Hay {diff - 1} periodo(s) faltante(s) entre {ultimo_periodo} y {periodo}."
            except Exception:
                pass

    return usuario, lectura_anterior, consumo, importe_centavos, advertencia


def calcular_lectura_preview(codigo, periodo, fecha, lectura_actual):
    usuario, lectura_anterior, consumo, importe_centavos, advertencia = _preparar_lectura(
        codigo, periodo, fecha, lectura_actual
    )
    return {
        "codigo": codigo,
        "nombre": usuario["nombre"],
        "comunidad": usuario.get("comunidad"),
        "periodo": periodo,
        "fecha": fecha,
        "lectura_anterior": lectura_anterior,
        "lectura_actual": lectura_actual,
        "consumo": consumo,
        "importe": importe_centavos / 100,
        "importe_centavos": importe_centavos,
        "tarifa": usuario["tipo_tarifa"],
        "advertencia": advertencia,
    }


def guardar_lectura_mensual(codigo, periodo, fecha, lectura_actual, observaciones=None):
    obs = None
    if observaciones is not None:
        if not isinstance(observaciones, str):
            raise ValueError("Observaciones inválidas")
        obs = " ".join(observaciones.strip().split()) or None

    usuario, lectura_anterior, consumo, importe_centavos, advertencia = _preparar_lectura(
        codigo, periodo, fecha, lectura_actual
    )
    lectura_id = _siguiente_id("lecturas")
    factura_id = _siguiente_id("facturas")

    batch = db.batch()
    batch.set(db.collection("lecturas").document(str(lectura_id)), {
        "id": lectura_id,
        "usuario_id": usuario["id"],
        "periodo": periodo,
        "fecha_lectura": fecha,
        "lectura_anterior": lectura_anterior,
        "lectura_actual": lectura_actual,
        "consumo_m3": consumo,
        "observaciones": obs,
    })
    batch.set(db.collection("facturas").document(str(factura_id)), {
        "id": factura_id,
        "usuario_id": usuario["id"],
        "periodo": periodo,
        "lectura_id": lectura_id,
        "importe_centavos": importe_centavos,
        "concepto": "servicio",
    })
    batch.commit()

    return {
        "consumo": consumo,
        "importe": importe_centavos / 100,
        "importe_centavos": importe_centavos,
        "periodo": periodo,
        "advertencia": advertencia,
        "lectura_anterior": lectura_anterior,
        "lectura_actual": lectura_actual,
        "lectura_id": lectura_id,
        "factura_id": factura_id,
    }
def _validar_periodo_facturacion(periodo):
    if (
        not isinstance(periodo, str)
        or len(periodo) != 7
        or periodo[4] != "-"
        or not periodo[:4].isdigit()
        or not periodo[5:].isdigit()
    ):
        raise ValueError("Periodo inválido: usa el formato AAAA-MM")

    mes = int(periodo[5:])
    if not 1 <= mes <= 12:
        raise ValueError("Periodo inválido: usa el formato AAAA-MM")

    if periodo < "2026-12":
        raise ValueError("No se puede facturar un periodo anterior a 2026-12")


def _importe_tarifa_fija(usuario):
    if usuario["tipo_tarifa"] == "minima":
        return calcular_importe_centavos(0, "minima")
    if usuario["tipo_tarifa"] == "especial":
        return calcular_importe_centavos(0, "especial", usuario.get("tarifa_especial_centavos"))
    raise ValueError("El usuario no tiene tarifa fija")


def obtener_preview_facturacion(periodo):
    _validar_periodo_facturacion(periodo)

    usuarios = obtener_usuarios()
    facturas = {
        d.to_dict()["usuario_id"]: d.to_dict()
        for d in db.collection("facturas").where(filter=FieldFilter("periodo", "==", periodo)).stream()
        if d.to_dict().get("concepto") == "servicio"
    }
    con_inicial = {d.to_dict()["usuario_id"] for d in db.collection("lecturas_iniciales").stream()}

    resumen = {
        "por_generar": 0,
        "importe_por_generar_centavos": 0,
        "generadas": 0,
        "pendientes_lectura": 0,
        "sin_lectura_inicial": 0,
        "no_aplican": 0,
        "exentos": 0,
        "suspendidos": 0,
    }
    detalle = []

    for usuario in usuarios:
        existente = facturas.get(usuario["id"])
        tipo = usuario["tipo_tarifa"]
        importe = None

        if usuario["estado"] != "activo":
            accion = "suspendido"
            resumen["suspendidos"] += 1
        elif tipo == "exento":
            accion = "exento"
            resumen["exentos"] += 1
        elif usuario.get("inicio_cobro") and periodo < str(usuario["inicio_cobro"])[:7]:
            accion = "no_aplica"
            resumen["no_aplican"] += 1
        elif existente is not None:
            accion = "generada"
            importe = existente["importe_centavos"]
            resumen["generadas"] += 1
        elif tipo in ("minima", "especial"):
            accion = "por_generar"
            importe = _importe_tarifa_fija(usuario)
            resumen["por_generar"] += 1
            resumen["importe_por_generar_centavos"] += importe
        elif tipo == "normal":
            if usuario["id"] not in con_inicial:
                accion = "sin_lectura_inicial"
                resumen["sin_lectura_inicial"] += 1
            else:
                accion = "pendiente_lectura"
                resumen["pendientes_lectura"] += 1
        else:
            raise ValueError("Tipo de tarifa desconocido")

        detalle.append({
            "codigo": usuario["codigo"],
            "nombre": usuario["nombre"],
            "tipo_tarifa": tipo,
            "estado": usuario["estado"],
            "accion": accion,
            "importe_centavos": importe,
            "factura_id": existente["id"] if accion == "generada" and existente is not None else None,
        })

    return {
        "periodo": periodo,
        "resumen": resumen,
        "usuarios": detalle,
    }


def generar_facturacion_mensual(periodo):
    preview = obtener_preview_facturacion(periodo)
    creadas = []
    total_centavos = 0

    existentes_uid = {
        d.to_dict()["usuario_id"]
        for d in db.collection("facturas").where(filter=FieldFilter("periodo", "==", periodo)).stream()
        if d.to_dict().get("concepto") == "servicio"
    }

    for item in preview["usuarios"]:
        if item["accion"] != "por_generar":
            continue

        usuario = _obtener_usuario_por_codigo(item["codigo"])
        if usuario["estado"] != "activo" or usuario["tipo_tarifa"] not in ("minima", "especial"):
            continue

        inicio = str(usuario["inicio_cobro"])[:7] if usuario.get("inicio_cobro") else ""
        if inicio and periodo < inicio:
            continue

        if usuario["id"] in existentes_uid:
            continue

        importe = _importe_tarifa_fija(usuario)
        factura_id = _siguiente_id("facturas")
        db.collection("facturas").document(str(factura_id)).set({
            "id": factura_id,
            "usuario_id": usuario["id"],
            "periodo": periodo,
            "lectura_id": None,
            "importe_centavos": importe,
            "concepto": "servicio",
        })
        existentes_uid.add(usuario["id"])
        creadas.append(item["codigo"])
        total_centavos += importe

    return {
        "periodo": periodo,
        "generadas": len(creadas),
        "importe_centavos": total_centavos,
        "codigos": creadas,
    }


# --- ADMINISTRADORES ---

ROL_ADMIN_VALIDO = ("admin", "operador")
_USUARIO_ADMIN_RE = re.compile(r"^[A-Za-z0-9._-]{3,30}\$")
_CODIGO_USUARIO_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]{1,14}\$")
_CODIGO_AG_RE = re.compile(r"^AG-(\d+)\$")


def _validar_clave_admin(clave):
    if not isinstance(clave, str) or len(clave) < 8:
        raise ValueError("La contraseña debe tener al menos 8 caracteres")
    return clave


def _normalizar_nombre(valor, campo="Nombre"):
    if not isinstance(valor, str) or not valor.strip():
        raise ValueError(f"{campo} es obligatorio")
    texto = valor.strip()
    if len(texto) > 120:
        raise ValueError(f"{campo} es demasiado largo")
    return texto


def _fila_admin_a_dict(fila):
    return {
        "id": fila["id"],
        "usuario": fila["usuario"],
        "nombre": fila["nombre"],
        "rol": fila["rol"],
        "activo": fila["activo"],
        "creado_en": fila.get("creado_en"),
        "ultimo_acceso": fila.get("ultimo_acceso"),
    }


def listar_administradores():
    admins = _leer_coleccion("administradores")
    admins.sort(key=lambda x: x.get("usuario", "").lower())
    return [_fila_admin_a_dict(a) for a in admins]


def obtener_administrador(id_admin):
    if not id_admin:
        return None
    doc = db.collection("administradores").document(str(id_admin)).get()
    return _fila_admin_a_dict(doc.to_dict()) if doc.exists else None


def crear_administrador(usuario, nombre, clave, rol="operador"):
    if not isinstance(usuario, str) or not _USUARIO_ADMIN_RE.match(usuario.strip()):
        raise ValueError("Usuario inválido: usa de 3 a 30 letras, números, punto, guion o guion bajo")
    usuario = usuario.strip()
    nombre = _normalizar_nombre(nombre)
    if rol not in ROL_ADMIN_VALIDO:
        raise ValueError("Rol inválido")
    clave = _validar_clave_admin(clave)

    todos = _leer_coleccion("administradores")
    if any(a["usuario"].lower() == usuario.lower() for a in todos):
        raise ValueError("Ya existe una cuenta con ese usuario")

    admin_id = _siguiente_id("administradores")
    nuevo = {
        "id": admin_id,
        "usuario": usuario,
        "nombre": nombre,
        "clave_hash": generate_password_hash(clave),
        "rol": rol,
        "activo": 1,
        "creado_en": _ahora_local_str(),
        "ultimo_acceso": None,
    }
    db.collection("administradores").document(str(admin_id)).set(nuevo)
    return _fila_admin_a_dict(nuevo)


def actualizar_administrador(id_admin, datos):
    if not isinstance(datos, dict):
        raise ValueError("Datos inválidos")

    doc_ref = db.collection("administradores").document(str(id_admin))
    snap = doc_ref.get()
    if not snap.exists:
        raise ValueError("Administrador no encontrado")
    actual = snap.to_dict()

    nombre = actual["nombre"]
    rol = actual["rol"]
    activo = actual["activo"]
    clave_hash = actual["clave_hash"]

    if "nombre" in datos:
        nombre = _normalizar_nombre(datos.get("nombre"))
    if "rol" in datos:
        if datos.get("rol") not in ROL_ADMIN_VALIDO:
            raise ValueError("Rol inválido")
        rol = datos["rol"]
    if "activo" in datos:
        if type(datos.get("activo")) is not int or datos.get("activo") not in (0, 1):
            raise ValueError("Estado inválido")
        activo = datos["activo"]
    if datos.get("clave") not in (None, ""):
        clave_hash = generate_password_hash(_validar_clave_admin(datos.get("clave")))

    if not (activo == 1 and rol == "admin"):
        otros = [
            a for a in _leer_coleccion("administradores")
            if a.get("activo") == 1 and a.get("rol") == "admin" and a.get("id") != id_admin
        ]
        if not otros:
            raise ValueError("Debe quedar al menos un administrador activo")

    doc_ref.update({
        "nombre": nombre,
        "rol": rol,
        "activo": activo,
        "clave_hash": clave_hash,
    })
    return _fila_admin_a_dict(doc_ref.get().to_dict())


def verificar_credenciales_admin(usuario, clave):
    if not isinstance(usuario, str) or not isinstance(clave, str):
        return None
    usuario_limpio = usuario.strip().lower()
    todos = _leer_coleccion("administradores")
    fila = next((a for a in todos if a["usuario"].lower() == usuario_limpio), None)

    if fila is None or fila.get("activo") != 1 or not check_password_hash(fila["clave_hash"], clave):
        return None

    ahora = _ahora_local_str()
    db.collection("administradores").document(str(fila["id"])).update({"ultimo_acceso": ahora})
    fila["ultimo_acceso"] = ahora
    return _fila_admin_a_dict(fila)


def cambiar_clave_admin(id_admin, clave_actual, clave_nueva):
    if not isinstance(clave_actual, str) or not isinstance(clave_nueva, str):
        raise ValueError("Datos inválidos")
    clave_nueva = _validar_clave_admin(clave_nueva)

    doc_ref = db.collection("administradores").document(str(id_admin))
    snap = doc_ref.get()
    if not snap.exists:
        raise ValueError("Administrador no encontrado")
    fila = snap.to_dict()

    if not check_password_hash(fila["clave_hash"], clave_actual):
        raise ValueError("La contraseña actual no es correcta")

    doc_ref.update({"clave_hash": generate_password_hash(clave_nueva)})


def asegurar_admin_inicial(clave_por_defecto):
    existentes = list(db.collection("administradores").limit(1).stream())
    if existentes:
        return False

    admin_id = _siguiente_id("administradores")
    db.collection("administradores").document(str(admin_id)).set({
        "id": admin_id,
        "usuario": "admin",
        "nombre": "Administrador",
        "clave_hash": generate_password_hash(clave_por_defecto),
        "rol": "admin",
        "activo": 1,
        "creado_en": _ahora_local_str(),
        "ultimo_acceso": None,
    })
    return True


# --- CREACIÓN Y EDICIÓN DE USUARIOS ---

def sugerir_codigo_usuario():
    usuarios = _leer_coleccion("usuarios")
    maximo = 0
    for u in usuarios:
        coincidencia = _CODIGO_AG_RE.match(u.get("codigo") or "")
        if coincidencia:
            maximo = max(maximo, int(coincidencia.group(1)))
    return f"AG-{maximo + 1:03d}"


def _texto_opcional(valor, campo, max_len=120):
    if valor is None:
        return None
    if not isinstance(valor, str):
        raise ValueError(f"{campo} inválido")
    valor = " ".join(valor.strip().split())
    if not valor:
        return None
    if len(valor) > max_len:
        raise ValueError(f"{campo} es demasiado largo (máximo {max_len} caracteres)")
    return valor


def _fecha_opcional(valor, campo):
    if valor is None:
        return None
    if not isinstance(valor, str):
        raise ValueError(f"{campo} inválida")
    valor = valor.strip()
    if not valor:
        return None
    try:
        return date.fromisoformat(valor).isoformat()
    except ValueError:
        raise ValueError(f"{campo} inválida: usa formato AAAA-MM-DD")


def _telefono_opcional(valor):
    tel = _texto_opcional(valor, "Teléfono", max_len=30)
    if tel is None:
        return None
    permitido = set("+ -()0123456789")
    if any(c not in permitido for c in tel):
        raise ValueError("Teléfono inválido: usa solo números, espacios, +, - o paréntesis")
    digitos = sum(c.isdigit() for c in tel)
    if digitos < 8:
        raise ValueError("Teléfono inválido: debe tener al menos 8 dígitos")
    return tel


def _tipo_servicio_opcional(valor, por_defecto="Doméstico"):
    if valor is None or (isinstance(valor, str) and not valor.strip()):
        return por_defecto
    if not isinstance(valor, str):
        raise ValueError("Tipo de servicio inválido")
    v = " ".join(valor.strip().split())
    permitidos = {"Doméstico", "Comercial", "Institucional", "Público", "Otro"}
    mapa = {p.lower(): p for p in permitidos}
    if v.lower() in mapa:
        return mapa[v.lower()]
    if len(v) > 40:
        raise ValueError("Tipo de servicio demasiado largo")
    return v


def crear_usuario(datos):
    if not isinstance(datos, dict):
        raise ValueError("Datos inválidos")

    codigo = datos.get("codigo")
    if codigo is None or (isinstance(codigo, str) and not codigo.strip()):
        codigo = sugerir_codigo_usuario()
    if not isinstance(codigo, str):
        raise ValueError("Código inválido")
    codigo = codigo.strip().upper()
    if not _CODIGO_USUARIO_RE.match(codigo):
        raise ValueError("Código inválido: usa de 2 a 15 letras, números o guiones (ej.: AG-078)")

    nombre = _normalizar_nombre(datos.get("nombre"))

    tiene_medidor = datos.get("tiene_medidor")
    if type(tiene_medidor) is not int or tiene_medidor not in (0, 1):
        raise ValueError("Indica si el usuario tiene medidor")

    tipo_tarifa = datos.get("tipo_tarifa")
    if tipo_tarifa not in ("normal", "minima", "especial", "exento"):
        raise ValueError("Tipo de tarifa inválido")

    tarifa_especial = datos.get("tarifa_especial_centavos")
    if tipo_tarifa == "especial":
        if type(tarifa_especial) is not int or tarifa_especial < 0:
            raise ValueError("Indica el importe de la tarifa especial")
    else:
        tarifa_especial = None

    if tipo_tarifa == "normal" and tiene_medidor != 1:
        raise ValueError("La tarifa por consumo (normal) requiere medidor")

    estado = datos.get("estado", "activo")
    if estado not in ("activo", "suspendido", "inactivo"):
        raise ValueError("Estado inválido")

    inicio_cobro = datos.get("inicio_cobro")
    if inicio_cobro is not None:
        if not (isinstance(inicio_cobro, str) and len(inicio_cobro) == 7 and inicio_cobro[4] == '-' and inicio_cobro[:4].isdigit() and inicio_cobro[5:].isdigit() and 1 <= int(inicio_cobro[5:]) <= 12):
            raise ValueError("Inicio de cobro inválido: usa formato AAAA-MM")
        if inicio_cobro < "2026-12":
            raise ValueError("Inicio de cobro inválido: debe ser 2026-12 o posterior")

    observaciones = datos.get("observaciones")
    if observaciones is not None:
        if not isinstance(observaciones, str):
            raise ValueError("Observaciones inválidas")
        observaciones = " ".join(observaciones.strip().split()) or None

    cedula = _texto_opcional(datos.get("cedula"), "Cédula", max_len=40)
    telefono = _telefono_opcional(datos.get("telefono"))
    direccion = _texto_opcional(datos.get("direccion"), "Dirección", max_len=200)
    comunidad = _texto_opcional(datos.get("comunidad"), "Comunidad/sector", max_len=80)
    fecha_registro = _fecha_opcional(datos.get("fecha_registro"), "Fecha de registro")
    tipo_servicio = _tipo_servicio_opcional(datos.get("tipo_servicio"))
    fecha_conexion = _fecha_opcional(datos.get("fecha_conexion"), "Fecha de conexión")
    numero_medidor = _texto_opcional(datos.get("numero_medidor"), "Número de medidor", max_len=60)
    fecha_instalacion_medidor = _fecha_opcional(datos.get("fecha_instalacion_medidor"), "Fecha de instalación del medidor")

    existe = list(db.collection("usuarios").where(filter=FieldFilter("codigo", "==", codigo)).limit(1).stream())
    if existe:
        raise ValueError("Ya existe un usuario con ese código")

    uid = _siguiente_id("usuarios")
    creado = {
        "id": uid,
        "codigo": codigo,
        "nombre": nombre,
        "cedula": cedula,
        "telefono": telefono,
        "direccion": direccion,
        "comunidad": comunidad,
        "fecha_registro": fecha_registro,
        "tipo_servicio": tipo_servicio,
        "fecha_conexion": fecha_conexion,
        "tiene_medidor": tiene_medidor,
        "medidor_verificado": 1,
        "numero_medidor": numero_medidor,
        "fecha_instalacion_medidor": fecha_instalacion_medidor,
        "tipo_tarifa": tipo_tarifa,
        "tarifa_especial_centavos": tarifa_especial,
        "estado": estado,
        "inicio_cobro": inicio_cobro,
        "observaciones": observaciones,
    }
    db.collection("usuarios").document(str(uid)).set(creado)
    return creado


def actualizar_usuario(codigo, datos):
    if not isinstance(datos, dict):
        raise ValueError("Datos inválidos")

    actual = _obtener_usuario_por_codigo(codigo)

    nombre = _normalizar_nombre(datos.get("nombre", actual["nombre"]))

    tiene_medidor = datos.get("tiene_medidor", actual["tiene_medidor"])
    if type(tiene_medidor) is not int or tiene_medidor not in (0, 1):
        raise ValueError("Indica si el usuario tiene medidor")

    tipo_tarifa = datos.get("tipo_tarifa", actual["tipo_tarifa"])
    if tipo_tarifa not in ("normal", "minima", "especial", "exento"):
        raise ValueError("Tipo de tarifa inválido")

    tarifa_especial = datos.get("tarifa_especial_centavos", actual.get("tarifa_especial_centavos"))
    if tipo_tarifa == "especial":
        if type(tarifa_especial) is not int or tarifa_especial < 0:
            raise ValueError("Indica el importe de la tarifa especial")
    else:
        tarifa_especial = None

    if tipo_tarifa == "normal" and tiene_medidor != 1:
        raise ValueError("La tarifa por consumo (normal) requiere medidor")

    estado = datos.get("estado", actual["estado"])
    if estado not in ("activo", "suspendido", "inactivo"):
        raise ValueError("Estado inválido")

    inicio_cobro = datos.get("inicio_cobro", actual.get("inicio_cobro"))
    if inicio_cobro is not None:
        if not isinstance(inicio_cobro, str) or not (len(inicio_cobro) == 7 and inicio_cobro[4] == '-' and inicio_cobro[:4].isdigit() and inicio_cobro[5:].isdigit() and 1 <= int(inicio_cobro[5:]) <= 12):
            raise ValueError("Inicio de cobro inválido: usa formato AAAA-MM")
        if inicio_cobro < "2026-12":
            raise ValueError("Inicio de cobro inválido: debe ser 2026-12 o posterior")

    observaciones = datos.get("observaciones", actual.get("observaciones"))
    if observaciones is not None:
        if not isinstance(observaciones, str):
            raise ValueError("Observaciones inválidas")
        observaciones = " ".join(observaciones.strip().split()) or None

    cedula = _texto_opcional(datos.get("cedula", actual.get("cedula")), "Cédula", max_len=40)
    telefono = _telefono_opcional(datos.get("telefono", actual.get("telefono")))
    direccion = _texto_opcional(datos.get("direccion", actual.get("direccion")), "Dirección", max_len=200)
    comunidad = _texto_opcional(datos.get("comunidad", actual.get("comunidad")), "Comunidad/sector", max_len=80)
    fecha_registro = _fecha_opcional(datos.get("fecha_registro", actual.get("fecha_registro")), "Fecha de registro")
    tipo_servicio = _tipo_servicio_opcional(
        datos.get("tipo_servicio", actual.get("tipo_servicio")),
        por_defecto=actual.get("tipo_servicio") or "Doméstico",
    )
    fecha_conexion = _fecha_opcional(datos.get("fecha_conexion", actual.get("fecha_conexion")), "Fecha de conexión")
    numero_medidor = _texto_opcional(datos.get("numero_medidor", actual.get("numero_medidor")), "Número de medidor", max_len=60)
    fecha_instalacion_medidor = _fecha_opcional(
        datos.get("fecha_instalacion_medidor", actual.get("fecha_instalacion_medidor")),
        "Fecha de instalación del medidor",
    )

    campos_actualizados = {
        "nombre": nombre,
        "cedula": cedula,
        "telefono": telefono,
        "direccion": direccion,
        "comunidad": comunidad,
        "fecha_registro": fecha_registro,
        "tipo_servicio": tipo_servicio,
        "fecha_conexion": fecha_conexion,
        "tiene_medidor": tiene_medidor,
        "medidor_verificado": 1,
        "numero_medidor": numero_medidor,
        "fecha_instalacion_medidor": fecha_instalacion_medidor,
        "tipo_tarifa": tipo_tarifa,
        "tarifa_especial_centavos": tarifa_especial,
        "estado": estado,
        "inicio_cobro": inicio_cobro,
        "observaciones": observaciones,
    }
    doc_ref = db.collection("usuarios").document(str(actual["id"]))
    doc_ref.update(campos_actualizados)
    return doc_ref.get().to_dict()


# --- DEUDAS, PANEL Y REPORTES ---

def obtener_resumen_deudas():
    usuarios = obtener_usuarios()
    facturas = _leer_coleccion("facturas")
    aplicaciones = _leer_coleccion("aplicaciones_pago")
    derechos = _leer_coleccion("derechos_agua")
    pagos = _leer_coleccion("pagos")

    pagado_por_factura = {}
    for ap in aplicaciones:
        fid = ap["factura_id"]
        pagado_por_factura[fid] = pagado_por_factura.get(fid, 0) + ap["importe_centavos"]

    deuda_serv_usuario = {}
    meses_pend_usuario = {}
    for f in facturas:
        if f.get("concepto") != "servicio":
            continue
        saldo = max(f["importe_centavos"] - pagado_por_factura.get(f["id"], 0), 0)
        if saldo > 0:
            uid = f["usuario_id"]
            deuda_serv_usuario[uid] = deuda_serv_usuario.get(uid, 0) + saldo
            meses_pend_usuario[uid] = meses_pend_usuario.get(uid, 0) + 1

    pagos_derecho_usuario = {}
    for p in pagos:
        if p.get("tipo") == "derecho":
            uid = p["usuario_id"]
            pagos_derecho_usuario[uid] = pagos_derecho_usuario.get(uid, 0) + p["importe_centavos"]

    deuda_derecho_usuario = {}
    for d in derechos:
        uid = d["usuario_id"]
        saldo = max(d["importe_total_centavos"] - pagos_derecho_usuario.get(uid, 0), 0)
        deuda_derecho_usuario[uid] = saldo

    deudores = []
    for u in usuarios:
        uid = u["id"]
        d_serv = deuda_serv_usuario.get(uid, 0)
        d_der = deuda_derecho_usuario.get(uid, 0)
        total = d_serv + d_der
        if total <= 0:
            continue
        deudores.append({
            "codigo": u["codigo"],
            "nombre": u["nombre"],
            "estado": u["estado"],
            "tipo_tarifa": u["tipo_tarifa"],
            "deuda_servicio_centavos": d_serv,
            "deuda_derecho_centavos": d_der,
            "deuda_total_centavos": total,
            "meses_pendientes": meses_pend_usuario.get(uid, 0),
        })

    deudores.sort(key=lambda item: (-item["deuda_total_centavos"], item["codigo"]))

    return {
        "deudores": deudores,
        "usuarios_con_deuda": len(deudores),
        "deuda_total_centavos": sum(d["deuda_total_centavos"] for d in deudores),
        "deuda_servicio_centavos": sum(d["deuda_servicio_centavos"] for d in deudores),
        "deuda_derecho_centavos": sum(d["deuda_derecho_centavos"] for d in deudores),
    }


def obtener_panel(periodo=None):
    periodo = periodo or date.today().strftime("%Y-%m")

    usuarios = _leer_coleccion("usuarios")
    facturas = _leer_coleccion("facturas")
    aplicaciones = _leer_coleccion("aplicaciones_pago")
    derechos = _leer_coleccion("derechos_agua")
    pagos = _leer_coleccion("pagos")
    lecturas = _leer_coleccion("lecturas")
    lecturas_ini = _leer_coleccion("lecturas_iniciales")
    admins = _leer_coleccion("administradores")

    u_total = len(usuarios)
    u_activos = sum(1 for u in usuarios if u.get("estado") == "activo")
    u_suspendidos = sum(1 for u in usuarios if u.get("estado") == "suspendido")
    u_con_medidor = sum(1 for u in usuarios if u.get("tiene_medidor") == 1 and u.get("medidor_verificado") == 1)

    pagado_por_factura = {}
    for ap in aplicaciones:
        fid = ap["factura_id"]
        pagado_por_factura[fid] = pagado_por_factura.get(fid, 0) + ap["importe_centavos"]

    deuda_servicio = 0
    usuarios_deuda_set = set()
    for f in facturas:
        if f.get("concepto") == "servicio":
            saldo = f["importe_centavos"] - pagado_por_factura.get(f["id"], 0)
            if saldo > 0:
                deuda_servicio += saldo
                usuarios_deuda_set.add(f["usuario_id"])

    pagos_derecho_uid = {}
    for p in pagos:
        if p.get("tipo") == "derecho":
            uid = p["usuario_id"]
            pagos_derecho_uid[uid] = pagos_derecho_uid.get(uid, 0) + p["importe_centavos"]

    deuda_derecho = 0
    for d in derechos:
        uid = d["usuario_id"]
        saldo = d["importe_total_centavos"] - pagos_derecho_uid.get(uid, 0)
        if saldo > 0:
            deuda_derecho += saldo
            usuarios_deuda_set.add(uid)

    pagos_mes_list = [p for p in pagos if str(p.get("fecha_pago", ""))[:7] == periodo]
    facturas_mes_list = [f for f in facturas if f.get("periodo") == periodo and f.get("concepto") == "servicio"]
    lecturas_mes_list = [l for l in lecturas if l.get("periodo") == periodo]

    uids_con_inicial = {li["usuario_id"] for li in lecturas_ini}
    uids_con_lectura_mes = {l["usuario_id"] for l in lecturas_mes_list}

    lecturas_pendientes = 0
    sin_inicial = 0
    for u in usuarios:
        if (
            u.get("tiene_medidor") == 1
            and u.get("medidor_verificado") == 1
            and u.get("estado") == "activo"
            and u.get("tipo_tarifa") == "normal"
        ):
            if u["id"] not in uids_con_inicial:
                sin_inicial += 1
            elif u["id"] not in uids_con_lectura_mes:
                lecturas_pendientes += 1

    cuentas_activas = sum(1 for a in admins if a.get("activo") == 1)
    deuda_total = deuda_servicio + deuda_derecho

    return {
        "periodo": periodo,
        "usuarios_total": u_total,
        "usuarios_activos": u_activos,
        "usuarios_suspendidos": u_suspendidos,
        "usuarios_con_medidor": u_con_medidor,
        "deuda_total_centavos": deuda_total,
        "deuda_servicio_centavos": deuda_servicio,
        "deuda_derecho_centavos": deuda_derecho,
        "usuarios_con_deuda": len(usuarios_deuda_set),
        "pagos_mes_centavos": sum(p["importe_centavos"] for p in pagos_mes_list),
        "pagos_mes_cantidad": len(pagos_mes_list),
        "facturado_mes_centavos": sum(f["importe_centavos"] for f in facturas_mes_list),
        "facturas_mes": len(facturas_mes_list),
        "lecturas_mes": len(lecturas_mes_list),
        "lecturas_pendientes": lecturas_pendientes,
        "sin_lectura_inicial": sin_inicial,
        "cuentas_activas": cuentas_activas,
    }


def obtener_datos_inicio(periodo=None):
    base = obtener_panel(periodo)
    periodo = base["periodo"]

    facturas = [
        f for f in _leer_coleccion("facturas")
        if f.get("periodo") == periodo and f.get("concepto") == "servicio"
    ]
    aplicaciones = _leer_coleccion("aplicaciones_pago")
    pagado_por_factura = {}
    for ap in aplicaciones:
        fid = ap["factura_id"]
        pagado_por_factura[fid] = pagado_por_factura.get(fid, 0) + ap["importe_centavos"]

    pagadas = 0
    pendientes = 0
    parciales = 0
    for f in facturas:
        pagado = pagado_por_factura.get(f["id"], 0)
        saldo = f["importe_centavos"] - pagado
        if saldo <= 0:
            pagadas += 1
        else:
            pendientes += 1
            if pagado > 0:
                parciales += 1

    pagos = _leer_coleccion("pagos")
    ingresos_12 = {}
    for p in pagos:
        mes = str(p.get("fecha_pago", ""))[:7]
        if mes:
            ingresos_12[mes] = ingresos_12.get(mes, 0) + p["importe_centavos"]

    lecturas = _leer_coleccion("lecturas")
    consumo_12 = {}
    for l in lecturas:
        mes = l.get("periodo")
        if mes:
            item = consumo_12.setdefault(mes, {"consumo_m3": 0, "lecturas": 0})
            item["consumo_m3"] += l.get("consumo_m3", 0)
            item["lecturas"] += 1

    def _meses_ventana(hasta, n=12):
        y, m = [int(x) for x in hasta.split("-")]
        out = []
        for i in range(n - 1, -1, -1):
            mm = m - i
            yy = y
            while mm <= 0:
                mm += 12
                yy -= 1
            while mm > 12:
                mm -= 12
                yy += 1
            out.append(f"{yy:04d}-{mm:02d}")
        return out

    meses = _meses_ventana(periodo, 12)
    recaudacion = [{"mes": mes, "total_centavos": ingresos_12.get(mes, 0)} for mes in meses]
    consumo = [
        {
            "mes": mes,
            "consumo_m3": (consumo_12.get(mes) or {}).get("consumo_m3", 0),
            "lecturas": (consumo_12.get(mes) or {}).get("lecturas", 0),
        }
        for mes in meses
    ]
    ingresos_gastos = [
        {"mes": mes, "ingresos_centavos": ingresos_12.get(mes, 0), "gastos_centavos": 0}
        for mes in meses
    ]

    gastos_mes_centavos = 0
    saldo_caja_centavos = base["pagos_mes_centavos"] - gastos_mes_centavos

    base.update({
        "facturas_mes_pagadas": pagadas,
        "facturas_mes_pendientes": pendientes,
        "facturas_mes_parciales": parciales,
        "dinero_pendiente_centavos": base["deuda_total_centavos"],
        "gastos_mes_centavos": gastos_mes_centavos,
        "saldo_caja_centavos": saldo_caja_centavos,
        "tiene_gastos": False,
        "graficos": {
            "recaudacion_12_meses": recaudacion,
            "consumo_12_meses": consumo,
            "ingresos_gastos_12_meses": ingresos_gastos,
            "usuarios_estado": {
                "activos": base["usuarios_activos"],
                "suspendidos": base["usuarios_suspendidos"],
                "inactivos": max(base["usuarios_total"] - base["usuarios_activos"] - base["usuarios_suspendidos"], 0),
            },
        },
    })
    return base


def obtener_lecturas_pendientes(periodo):
    _validar_periodo_facturacion(periodo)

    usuarios = [
        u for u in obtener_usuarios()
        if u.get("tiene_medidor") == 1 and u.get("medidor_verificado") == 1
    ]
    iniciales_map = {li["usuario_id"]: li for li in _leer_coleccion("lecturas_iniciales")}
    todas_lecturas = _leer_coleccion("lecturas")
    lecturas_periodo_map = {l["usuario_id"]: l for l in todas_lecturas if l.get("periodo") == periodo}

    lecturas_por_usuario = {}
    for l in todas_lecturas:
        lecturas_por_usuario.setdefault(l["usuario_id"], []).append(l)

    resultado = []
    for u in usuarios:
        uid = u["id"]
        li = iniciales_map.get(uid)
        le = lecturas_periodo_map.get(uid)

        candidatos = []
        for l in lecturas_por_usuario.get(uid, []):
            candidatos.append({"lectura": l["lectura_actual"], "fecha_lectura": l["fecha_lectura"], "prioridad": 1})
        if li:
            candidatos.append({"lectura": li["lectura"], "fecha_lectura": li["fecha_lectura"], "prioridad": 0})
        candidatos.sort(key=lambda x: (x["fecha_lectura"], x["prioridad"]), reverse=True)
        ultima = candidatos[0] if candidatos else None

        if le is not None:
            estado_lectura = "registrada"
        elif u["estado"] != "activo":
            estado_lectura = "inactivo"
        elif u["tipo_tarifa"] != "normal":
            estado_lectura = "opcional"
        elif li is None:
            estado_lectura = "sin_inicial"
        else:
            estado_lectura = "pendiente"

        resultado.append({
            "codigo": u["codigo"],
            "nombre": u["nombre"],
            "comunidad": u.get("comunidad"),
            "tipo_tarifa": u["tipo_tarifa"],
            "estado": u["estado"],
            "lectura_inicial": li["lectura"] if li else None,
            "fecha_inicial": li["fecha_lectura"] if li else None,
            "lectura_periodo": le["lectura_actual"] if le else None,
            "fecha_periodo": le["fecha_lectura"] if le else None,
            "ultima_lectura": ultima["lectura"] if ultima else None,
            "fecha_ultima": ultima["fecha_lectura"] if ultima else None,
            "estado_lectura": estado_lectura,
        })

    total = len(resultado)
    registradas = sum(1 for x in resultado if x["estado_lectura"] == "registrada")
    pendientes = sum(1 for x in resultado if x["estado_lectura"] == "pendiente")
    resumen = {
        "total": total,
        "registradas": registradas,
        "pendientes": pendientes,
        "sin_inicial": sum(1 for x in resultado if x["estado_lectura"] == "sin_inicial"),
        "opcionales": sum(1 for x in resultado if x["estado_lectura"] == "opcional"),
        "inactivos": sum(1 for x in resultado if x["estado_lectura"] == "inactivo"),
        "porcentaje_avance": round((registradas / total * 100), 1) if total else 0,
    }

    return {"periodo": periodo, "resumen": resumen, "medidores": resultado}


def obtener_historial_lecturas(*, codigo=None, mes=None, anio=None, periodo=None, limite=500):
    limite = max(1, min(int(limite or 500), 2000))
    if periodo:
        _validar_periodo_facturacion(periodo)
    if anio and (not str(anio).isdigit() or len(str(anio)) != 4):
        raise ValueError("Año inválido")
    if mes:
        m = int(mes)
        if not 1 <= m <= 12:
            raise ValueError("Mes inválido")

    usuarios_map = {u["id"]: u for u in _leer_coleccion("usuarios")}
    lecturas = _leer_coleccion("lecturas")

    filtradas = []
    for l in lecturas:
        u = usuarios_map.get(l["usuario_id"])
        if not u:
            continue
        if codigo and u["codigo"] != codigo:
            continue
        p = l.get("periodo", "")
        if periodo and p != periodo:
            continue
        if not periodo:
            if anio and p[:4] != str(anio):
                continue
            if mes and p[5:7] != f"{int(mes):02d}":
                continue

        filtradas.append({
            "id": l["id"],
            "codigo": u["codigo"],
            "nombre": u["nombre"],
            "comunidad": u.get("comunidad"),
            "periodo": p,
            "anio": p[:4],
            "mes": p[5:7],
            "fecha_lectura": l["fecha_lectura"],
            "lectura_anterior": l["lectura_anterior"],
            "lectura_actual": l["lectura_actual"],
            "consumo_m3": l["consumo_m3"],
            "observaciones": l.get("observaciones"),
        })

    filtradas.sort(key=lambda x: (-int(x["periodo"].replace("-", "") or 0), x["codigo"], -x["id"]))
    return filtradas[:limite]


def obtener_pagos_recientes(limite=15):
    try:
        limite = int(limite)
    except (TypeError, ValueError):
        limite = 15
    limite = max(1, min(limite, 100))

    pagos = _leer_coleccion("pagos")
    pagos.sort(key=lambda x: (x.get("fecha_pago", ""), x.get("id", 0)), reverse=True)
    pagos = pagos[:limite]

    if not pagos:
        return []

    usuarios_map = {u["id"]: u for u in _leer_coleccion("usuarios")}
    facturas_map = {f["id"]: f for f in _leer_coleccion("facturas")}
    aplicaciones = _leer_coleccion("aplicaciones_pago")

    periodos_por_pago = {}
    for ap in aplicaciones:
        f = facturas_map.get(ap["factura_id"])
        if f:
            periodos_por_pago.setdefault(ap["pago_id"], set()).add(f["periodo"])

    resultado = []
    for p in pagos:
        u = usuarios_map.get(p["usuario_id"], {})
        periodos = sorted(periodos_por_pago.get(p["id"], []))
        resultado.append({
            "id": p["id"],
            "fecha_pago": p["fecha_pago"],
            "tipo": p["tipo"],
            "importe_centavos": p["importe_centavos"],
            "codigo": u.get("codigo", ""),
            "nombre": u.get("nombre", ""),
            "periodos": ",".join(periodos) if periodos else None,
        })
    return resultado


# --- MIGRACIÓN AUTOMÁTICA DESDE SQLITE LOCAL A FIREBASE ---

def migrar_sqlite_a_firebase():
    """Sube todos los datos existentes de C:\\SistemaAgua\\datos\\agua_hatillo.db a Firestore."""
    if not DB_PATH.exists():
        print(f"No se encontró base local en {DB_PATH}. Nada que migrar.")
        return

    print(f"Leyendo datos locales desde {DB_PATH}...")
    tablas = [
        ("usuarios", "id"),
        ("lecturas_iniciales", "usuario_id"),
        ("lecturas", "id"),
        ("facturas", "id"),
        ("administradores", "id"),
        ("derechos_agua", "usuario_id"),
        ("notas_historicas", "id"),
        ("pagos", "id"),
        ("aplicaciones_pago", "id"),
        ("auditoria_lecturas_iniciales", "id"),
        ("tarifas_config", "clave"),
        ("tarifas_historial", "id"),
        ("auditoria_cobros", "id"),
    ]

    with closing(sqlite3.connect(DB_PATH)) as conn:
        conn.row_factory = sqlite3.Row
        for tabla, pk in tablas:
            existe = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (tabla,)
            ).fetchone()
            if not existe:
                continue

            filas = [dict(r) for r in conn.execute(f"SELECT * FROM {tabla}").fetchall()]
            if not filas:
                print(f"  - {tabla}: 0 registros")
                continue

            batch = db.batch()
            contador = 0
            max_id = 0
            for fila in filas:
                doc_id = str(fila[pk])
                ref = db.collection(tabla).document(doc_id)
                batch.set(ref, fila)
                contador += 1
                if "id" in fila and isinstance(fila["id"], int):
                    max_id = max(max_id, fila["id"])

                if contador % 400 == 0:
                    batch.commit()
                    batch = db.batch()

            batch.commit()
            if max_id > 0:
                db.collection("_contadores").document(tabla).set({"ultimo_id": max_id}, merge=True)
            print(f"  ✓ {tabla}: {contador} registros subidos a Firebase.")

    print("¡Migración completada con éxito!")


if __name__ == "__main__":
    inicializar_bd()
    print("Conexión a Firebase Firestore verificada.")
    migrar_sqlite_a_firebase()


