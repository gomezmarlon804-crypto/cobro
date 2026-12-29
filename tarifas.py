"""Tarifas del Sistema de Agua Potable El Hatillo (conectado a Firebase Firestore).

Fuente de verdad para precios. Los importes se manejan en centavos de córdoba.
"""

from __future__ import annotations

import json
from datetime import date, datetime

from google.cloud.firestore_v1.base_query import FieldFilter

PRECIO_METRO_CENTAVOS = 1700
CONSUMO_MINIMO = 10
TARIFA_SIN_MEDIDOR_CENTAVOS = 17000  # C$170.00 (cuota fija sin medidor / mínima)

DEFAULTS = {
    "con_medidor": {
        "nombre": "Con medidor (consumo)",
        "tipo": "por_consumo",
        "precio_metro_centavos": PRECIO_METRO_CENTAVOS,
        "consumo_minimo_m3": CONSUMO_MINIMO,
        "vigencia_desde": "2026-01-01",
    },
    "sin_medidor": {
        "nombre": "Sin medidor (cuota fija)",
        "tipo": "fija",
        "importe_centavos": TARIFA_SIN_MEDIDOR_CENTAVOS,
        "vigencia_desde": "2026-01-01",
    },
    "especial": {
        "nombre": "Tarifa especial",
        "tipo": "especial",
        "descripcion": "Importe fijo por usuario (se define en el expediente del usuario).",
        "vigencia_desde": "2026-01-01",
    },
    "exento": {
        "nombre": "Exento",
        "tipo": "exento",
        "importe_centavos": 0,
        "vigencia_desde": "2026-01-01",
    },
}


def _db():
    from database import db
    return db


def _siguiente_id_historial():
    from database import _siguiente_id
    return _siguiente_id("tarifas_historial")


def _ahora_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def asegurar_tablas_tarifas(conexion=None):
    db = _db()
    for clave, cfg in DEFAULTS.items():
        ref = db.collection("tarifas_config").document(clave)
        if not ref.get().exists:
            ref.set({
                "clave": clave,
                "nombre": cfg["nombre"],
                "tipo": cfg["tipo"],
                "config_json": json.dumps(cfg, ensure_ascii=False),
                "vigencia_desde": cfg.get("vigencia_desde", "2026-01-01"),
                "activa": 1,
                "actualizado_en": _ahora_str(),
            })


def obtener_config_tarifas():
    db = _db()
    docs = list(db.collection("tarifas_config").stream())
    if not docs:
        asegurar_tablas_tarifas()
        docs = list(db.collection("tarifas_config").stream())

    out = {}
    for d in docs:
        f = d.to_dict()
        cfg = json.loads(f["config_json"])
        cfg.update({
            "clave": f["clave"],
            "nombre": f["nombre"],
            "tipo": f["tipo"],
            "vigencia_desde": f["vigencia_desde"],
            "activa": bool(f.get("activa", 1)),
            "actualizado_en": f.get("actualizado_en"),
        })
        out[f["clave"]] = cfg

    for k, v in DEFAULTS.items():
        out.setdefault(k, {**v, "clave": k, "activa": True})
    return out


def obtener_tarifa(clave):
    cfg = obtener_config_tarifas()
    if clave not in cfg:
        raise ValueError("Tarifa no encontrada")
    return cfg[clave]


def _validar_config(clave, data):
    if clave not in DEFAULTS:
        raise ValueError("Tipo de tarifa no válido")
    if not isinstance(data, dict):
        raise ValueError("Datos inválidos")
    vigencia = data.get("vigencia_desde") or date.today().isoformat()
    if not isinstance(vigencia, str):
        raise ValueError("Fecha de vigencia inválida")
    try:
        date.fromisoformat(vigencia)
    except ValueError:
        raise ValueError("Fecha de vigencia inválida: usa formato AAAA-MM-DD")

    if clave == "con_medidor":
        precio = data.get("precio_metro_centavos")
        minimo = data.get("consumo_minimo_m3")
        if type(precio) is not int or precio < 0:
            raise ValueError("El precio por m³ debe ser un entero en centavos (>= 0)")
        if type(minimo) is not int or minimo < 0:
            raise ValueError("El consumo mínimo debe ser un entero >= 0")
        rangos = data.get("rangos")
        if rangos is not None:
            if not isinstance(rangos, list):
                raise ValueError("Rangos inválidos")
            prev_hasta = -1
            for r in rangos:
                if not isinstance(r, dict):
                    raise ValueError("Rango inválido")
                desde = r.get("desde_m3")
                hasta = r.get("hasta_m3")
                precio_r = r.get("precio_metro_centavos")
                if type(desde) is not int or type(precio_r) is not int or desde < 0 or precio_r < 0:
                    raise ValueError("Rango inválido: valores deben ser enteros >= 0")
                if hasta is not None and (type(hasta) is not int or hasta < desde):
                    raise ValueError("Rango inválido: 'hasta' debe ser >= 'desde'")
                if desde <= prev_hasta:
                    raise ValueError("Rangos inválidos: no deben superponerse")
                prev_hasta = hasta if hasta is not None else 10**9
        limpio = {
            "nombre": DEFAULTS[clave]["nombre"],
            "tipo": "por_consumo",
            "precio_metro_centavos": precio,
            "consumo_minimo_m3": minimo,
            "vigencia_desde": vigencia,
        }
        if data.get("rangos") is not None:
            limpio["rangos"] = data["rangos"]
        return limpio

    if clave == "sin_medidor":
        importe = data.get("importe_centavos")
        if type(importe) is not int or importe < 0:
            raise ValueError("El importe debe ser un entero en centavos (>= 0)")
        return {
            "nombre": DEFAULTS[clave]["nombre"],
            "tipo": "fija",
            "importe_centavos": importe,
            "vigencia_desde": vigencia,
        }

    if clave == "especial":
        return {
            "nombre": DEFAULTS[clave]["nombre"],
            "tipo": "especial",
            "descripcion": "Importe fijo por usuario (se define en el expediente del usuario).",
            "vigencia_desde": vigencia,
        }

    if clave == "exento":
        return {
            "nombre": DEFAULTS[clave]["nombre"],
            "tipo": "exento",
            "importe_centavos": 0,
            "vigencia_desde": vigencia,
        }


def guardar_config_tarifa(clave, data, *, motivo=None, usuario_admin=None):
    nueva = _validar_config(clave, data)
    if not isinstance(motivo, str) or not motivo.strip():
        raise ValueError("Debes indicar el motivo del cambio de tarifa")

    db = _db()
    ref = db.collection("tarifas_config").document(clave)
    snap = ref.get()
    actual = snap.to_dict() if snap.exists else None
    anterior_json = actual["config_json"] if actual else None
    nombre = actual["nombre"] if actual else DEFAULTS[clave]["nombre"]

    ref.set({
        "clave": clave,
        "nombre": nueva["nombre"],
        "tipo": nueva["tipo"],
        "config_json": json.dumps(nueva, ensure_ascii=False),
        "vigencia_desde": nueva["vigencia_desde"],
        "activa": 1,
        "actualizado_en": _ahora_str(),
    })

    hist_id = _siguiente_id_historial()
    db.collection("tarifas_historial").document(str(hist_id)).set({
        "id": hist_id,
        "clave": clave,
        "nombre": nombre,
        "valor_anterior_json": anterior_json,
        "valor_nuevo_json": json.dumps(nueva, ensure_ascii=False),
        "vigencia_desde": nueva["vigencia_desde"],
        "motivo": motivo.strip(),
        "usuario_admin": usuario_admin,
        "creado_en": _ahora_str(),
    })
    return obtener_tarifa(clave)


def listar_historial_tarifas(clave=None, limite=200):
    limite = max(1, min(int(limite or 200), 1000))
    db = _db()
    if clave:
        docs = db.collection("tarifas_historial").where(filter=FieldFilter("clave", "==", clave)).stream()
    else:
        docs = db.collection("tarifas_historial").stream()

    filas = [d.to_dict() for d in docs]
    filas.sort(key=lambda x: x.get("id", 0), reverse=True)
    filas = filas[:limite]

    out = []
    for f in filas:
        out.append({
            "id": f["id"],
            "clave": f["clave"],
            "nombre": f["nombre"],
            "valor_anterior": json.loads(f["valor_anterior_json"]) if f.get("valor_anterior_json") else None,
            "valor_nuevo": json.loads(f["valor_nuevo_json"]),
            "vigencia_desde": f["vigencia_desde"],
            "motivo": f["motivo"],
            "usuario_admin": f["usuario_admin"],
            "creado_en": f["creado_en"],
        })
    return out


def _importe_por_consumo(consumo, cfg):
    precio = int(cfg.get("precio_metro_centavos", PRECIO_METRO_CENTAVOS))
    minimo = int(cfg.get("consumo_minimo_m3", CONSUMO_MINIMO))
    rangos = cfg.get("rangos")
    consumo_cobrable = max(consumo, minimo)
    if isinstance(rangos, list) and rangos:
        for r in rangos:
            desde = r.get("desde_m3", 0)
            hasta = r.get("hasta_m3")
            if consumo_cobrable >= desde and (hasta is None or consumo_cobrable <= hasta):
                precio = int(r.get("precio_metro_centavos", precio))
                break
    return consumo_cobrable * precio, consumo_cobrable, precio


def calcular_importe_centavos(consumo, tipo_tarifa="normal", tarifa_especial_centavos=None):
    if type(consumo) is not int or consumo < 0:
        raise ValueError("El consumo no puede ser negativo")

    try:
        cfgs = obtener_config_tarifas()
    except Exception:
        cfgs = {}

    if tipo_tarifa == "exento":
        return 0

    if tipo_tarifa == "especial":
        if type(tarifa_especial_centavos) is not int or tarifa_especial_centavos < 0:
            raise ValueError("Debes indicar una tarifa especial válida")
        return tarifa_especial_centavos

    if tipo_tarifa == "minima":
        cfg = cfgs.get("sin_medidor", DEFAULTS["sin_medidor"])
        return int(cfg.get("importe_centavos", TARIFA_SIN_MEDIDOR_CENTAVOS))

    if tipo_tarifa == "normal":
        cfg = cfgs.get("con_medidor", DEFAULTS["con_medidor"])
        importe, _, _ = _importe_por_consumo(consumo, cfg)
        return importe

    raise ValueError("Tipo de tarifa desconocido")


def simular_cobro(*, tiene_medidor: bool, consumo_m3=None, tipo_tarifa=None, tarifa_especial_centavos=None):
    cfgs = obtener_config_tarifas()
    if tipo_tarifa is None:
        tipo_tarifa = "normal" if tiene_medidor else "minima"

    if tipo_tarifa == "normal":
        if not tiene_medidor:
            raise ValueError("La tarifa por consumo requiere medidor")
        if type(consumo_m3) is not int or consumo_m3 < 0:
            raise ValueError("El consumo debe ser un entero >= 0")
        cfg = cfgs.get("con_medidor", DEFAULTS["con_medidor"])
        importe, consumo_cobrable, precio = _importe_por_consumo(consumo_m3, cfg)
        minimo = int(cfg.get("consumo_minimo_m3", CONSUMO_MINIMO))
        explicacion = (
            f"Consumo ingresado: {consumo_m3} m³. Mínimo aplicable: {minimo} m³. "
            f"Consumo cobrado: {consumo_cobrable} m³ x C${precio/100:.2f}/m³ = C${importe/100:.2f}."
        )
        return {
            "tipo_tarifa": tipo_tarifa,
            "tiene_medidor": True,
            "consumo_m3": consumo_m3,
            "consumo_cobrable_m3": consumo_cobrable,
            "precio_metro_centavos": precio,
            "importe_centavos": importe,
            "importe": importe / 100,
            "tarifa_aplicada": "Con medidor (consumo)",
            "explicacion": explicacion,
            "vigencia_desde": cfg.get("vigencia_desde"),
        }

    if tipo_tarifa == "minima":
        cfg = cfgs.get("sin_medidor", DEFAULTS["sin_medidor"])
        importe = int(cfg.get("importe_centavos", TARIFA_SIN_MEDIDOR_CENTAVOS))
        return {
            "tipo_tarifa": tipo_tarifa,
            "tiene_medidor": bool(tiene_medidor),
            "consumo_m3": consumo_m3,
            "importe_centavos": importe,
            "importe": importe / 100,
            "tarifa_aplicada": "Sin medidor (cuota fija)",
            "explicacion": f"Cuota fija sin medidor: C${importe/100:.2f}. No depende de lectura.",
            "vigencia_desde": cfg.get("vigencia_desde"),
        }

    if tipo_tarifa == "especial":
        if type(tarifa_especial_centavos) is not int or tarifa_especial_centavos < 0:
            raise ValueError("Indica el importe de la tarifa especial")
        return {
            "tipo_tarifa": tipo_tarifa,
            "tiene_medidor": bool(tiene_medidor),
            "consumo_m3": consumo_m3,
            "importe_centavos": tarifa_especial_centavos,
            "importe": tarifa_especial_centavos / 100,
            "tarifa_aplicada": "Tarifa especial",
            "explicacion": f"Tarifa especial fija acordada: C${tarifa_especial_centavos/100:.2f}.",
            "vigencia_desde": cfgs.get("especial", {}).get("vigencia_desde"),
        }

    if tipo_tarifa == "exento":
        return {
            "tipo_tarifa": tipo_tarifa,
            "tiene_medidor": bool(tiene_medidor),
            "consumo_m3": consumo_m3,
            "importe_centavos": 0,
            "importe": 0.0,
            "tarifa_aplicada": "Exento",
            "explicacion": "Usuario exento: no se genera cobro (C$0.00).",
            "vigencia_desde": cfgs.get("exento", {}).get("vigencia_desde"),
        }

    raise ValueError("Tipo de tarifa inválido")


def calcular_tarifa(consumo, tipo_tarifa="normal", tarifa_especial=None):
    especial_centavos = None
    if tarifa_especial is not None:
        especial_centavos = int(round(float(tarifa_especial) * 100))
    return calcular_importe_centavos(consumo, tipo_tarifa, especial_centavos) / 100
