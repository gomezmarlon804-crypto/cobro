"""Migra el historial mensual de pagos del Excel a la base SQLite activa.

Reglas del Excel de El Hatillo:
- Verde: el mes se pagó -> factura de servicio + pago aplicado por el total.
- Rojo: el mes quedó pendiente -> factura de servicio sin pago.
- Amarillo (o texto): caso especial -> nota histórica, sin factura.

Uso:
    python migrar_historial_excel.py --simular
    python migrar_historial_excel.py --aplicar

La migración es idempotente: si una factura del periodo ya existe en la base,
no se modifica ni se duplica; solo se informa como existente.
"""
import argparse
import re
import sqlite3
import sys
import unicodedata
from calendar import monthrange
from contextlib import closing
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path

from openpyxl import load_workbook

from database import DB_PATH, conectar, inicializar_bd

ARCHIVO = Path(__file__).resolve().parent / "listado_usuarios Hatillos.xlsm"
ORIGEN_EXCEL = "excel"
OBSERVACION_PAGO = (
    "Migrado del Excel (histórico; fecha aproximada al cierre del mes)"
)

# Colores de relleno sólido usados por el listado (sin el prefijo alfa).
COLOR_PAGADO = "92D050"
COLOR_PENDIENTE = "C00000"
COLOR_NOTA = "FFFF00"

MESES = {
    "ene": 1,
    "feb": 2,
    "mar": 3,
    "abr": 4,
    "may": 5,
    "jun": 6,
    "jul": 7,
    "ago": 8,
    "sep": 9,
    "oct": 10,
    "nov": 11,
    "dic": 12,
}


def _sin_acentos(texto):
    normalizado = unicodedata.normalize("NFKD", texto)
    return normalizado.encode("ascii", "ignore").decode("ascii")


def _periodo_desde_encabezado(valor):
    if not isinstance(valor, str):
        return None

    texto = _sin_acentos(valor.strip().lower())
    coincidencia = re.fullmatch(r"([a-z]{3})-(\d{4})", texto)

    if not coincidencia or coincidencia.group(1) not in MESES:
        return None

    return f"{coincidencia.group(2)}-{MESES[coincidencia.group(1)]:02d}"


def _numero_entero(valor):
    if isinstance(valor, bool) or not isinstance(valor, (int, float)):
        return None

    if int(valor) != valor:
        return None

    return int(valor)


def _color_celda(celda):
    relleno = celda.fill

    if relleno is None or not relleno.patternType:
        return None

    color = relleno.fgColor

    if color is None or color.type != "rgb" or not isinstance(color.rgb, str):
        return None

    return color.rgb.upper()[-6:]


def _importe_centavos(valor, coordenada):
    try:
        numero = Decimal(str(valor))
    except InvalidOperation:
        raise ValueError(
            f"{coordenada}: importe inválido ({valor!r})"
        ) from None

    if not numero.is_finite() or numero <= 0:
        raise ValueError(
            f"{coordenada}: el importe debe ser mayor que cero ({valor!r})"
        )

    centavos = numero * 100

    if centavos != centavos.to_integral_value():
        raise ValueError(
            f"{coordenada}: el importe tiene más de dos decimales ({valor!r})"
        )

    return int(centavos)


def _fecha_pago(periodo):
    anio, mes = map(int, periodo.split("-"))
    ultimo_dia = monthrange(anio, mes)[1]
    return f"{anio:04d}-{mes:02d}-{ultimo_dia:02d} 00:00:00"


def leer_historial(archivo=ARCHIVO):
    """Lee el Excel y devuelve facturas/pagos y notas sin tocar la base."""

    if not archivo.exists():
        raise FileNotFoundError(f"No se encontró el archivo Excel: {archivo}")

    libro = load_workbook(archivo, data_only=True)

    try:
        hoja = libro.active
        columnas = {}

        for celda in hoja[1]:
            periodo = _periodo_desde_encabezado(celda.value)

            if periodo and celda.column not in (1, 2):
                columnas[celda.column] = periodo

        if not columnas:
            raise ValueError(
                "No se encontraron encabezados de meses (ej.: ene-2026) "
                "en la fila 1 del Excel."
            )

        facturas = []
        notas = []
        avisos = []
        filas_leidas = 0

        for fila in range(2, hoja.max_row + 1):
            numero = _numero_entero(hoja.cell(fila, 1).value)
            nombre = hoja.cell(fila, 2).value

            if (
                numero is None
                or not isinstance(nombre, str)
                or not nombre.strip()
            ):
                continue

            codigo = f"AG-{numero:03d}"
            nombre = nombre.strip()
            filas_leidas += 1

            for columna, periodo in columnas.items():
                celda = hoja.cell(fila, columna)
                valor = celda.value

                if valor is None:
                    continue

                if isinstance(valor, str):
                    valor = valor.strip()

                    if not valor:
                        continue

                color = _color_celda(celda)
                coordenada = celda.coordinate

                if isinstance(valor, str):
                    if color == COLOR_PAGADO:
                        avisos.append(
                            f"{coordenada} ({codigo} {periodo}): celda verde "
                            f"con texto {valor!r} sin importe; se guarda como "
                            "nota histórica, no como pago."
                        )
                    elif color == COLOR_PENDIENTE:
                        avisos.append(
                            f"{coordenada} ({codigo} {periodo}): celda roja "
                            f"con texto {valor!r} sin importe; se guarda como "
                            "nota histórica, no como deuda."
                        )
                    elif color != COLOR_NOTA:
                        avisos.append(
                            f"{coordenada} ({codigo} {periodo}): texto con "
                            f"color inesperado ({color!r}); se guarda como "
                            "nota histórica."
                        )

                    notas.append({
                        "codigo": codigo,
                        "nombre": nombre,
                        "periodo": periodo,
                        "nota": valor,
                        "celda": coordenada,
                    })
                    continue

                if color not in (COLOR_PAGADO, COLOR_PENDIENTE):
                    raise ValueError(
                        f"{coordenada} ({codigo} {periodo}): importe con color "
                        f"no reconocido ({color!r}). Solo se aceptan celdas "
                        "verdes (pagado) o rojas (pendiente)."
                    )

                facturas.append({
                    "codigo": codigo,
                    "nombre": nombre,
                    "periodo": periodo,
                    "importe_centavos": _importe_centavos(valor, coordenada),
                    "pagado": color == COLOR_PAGADO,
                    "celda": coordenada,
                })

        return {
            "filas": filas_leidas,
            "facturas": facturas,
            "notas": notas,
            "avisos": avisos,
        }

    finally:
        libro.close()


def _respaldar_antes_de_migrar():
    carpeta = DB_PATH.parent / "respaldos"
    carpeta.mkdir(parents=True, exist_ok=True)

    momento = datetime.now().strftime("%Y%m%d_%H%M%S")
    destino = carpeta / (
        f"{DB_PATH.stem}_{momento}_antes_de_migracion_excel.db"
    )

    with closing(conectar()) as origen, closing(sqlite3.connect(destino)) as copia:
        origen.backup(copia)

    return destino


def aplicar_migracion(datos):
    """Inserta facturas, pagos aplicados y notas en una sola transacción."""

    resumen = {
        "facturas_nuevas": 0,
        "facturas_existentes": 0,
        "pagos_nuevos": 0,
        "notas_nuevas": 0,
        "notas_existentes": 0,
        "discrepancias": [],
    }

    with closing(conectar()) as db, db:
        db.execute("BEGIN IMMEDIATE")

        usuarios = {
            fila["codigo"]: dict(fila)
            for fila in db.execute("SELECT id, codigo, nombre FROM usuarios")
        }

        faltantes = sorted({
            registro["codigo"]
            for registro in datos["facturas"] + datos["notas"]
            if registro["codigo"] not in usuarios
        })

        if faltantes:
            raise ValueError(
                "Faltan usuarios en la base: "
                + ", ".join(faltantes)
                + ". Ejecuta primero importar_usuarios.py."
            )

        for registro in datos["facturas"]:
            usuario = usuarios[registro["codigo"]]
            existente = db.execute(
                """
                SELECT id, importe_centavos
                FROM facturas
                WHERE usuario_id = ?
                  AND periodo = ?
                  AND concepto = 'servicio'
                """,
                (usuario["id"], registro["periodo"]),
            ).fetchone()

            if existente:
                resumen["facturas_existentes"] += 1
                pagado = db.execute(
                    """
                    SELECT COALESCE(SUM(importe_centavos), 0)
                    FROM aplicaciones_pago
                    WHERE factura_id = ?
                    """,
                    (existente["id"],),
                ).fetchone()[0]
                saldo = existente["importe_centavos"] - pagado
                saldo_esperado = (
                    0 if registro["pagado"] else registro["importe_centavos"]
                )

                if (
                    existente["importe_centavos"]
                    != registro["importe_centavos"]
                    or saldo != saldo_esperado
                ):
                    resumen["discrepancias"].append(
                        f"{registro['codigo']} {registro['periodo']}: la "
                        "factura existente no coincide con el Excel; no se "
                        "modificó."
                    )
                continue

            cursor = db.execute(
                """
                INSERT INTO facturas (
                    usuario_id, periodo, importe_centavos, concepto
                )
                VALUES (?, ?, ?, 'servicio')
                """,
                (
                    usuario["id"],
                    registro["periodo"],
                    registro["importe_centavos"],
                ),
            )
            factura_id = cursor.lastrowid
            resumen["facturas_nuevas"] += 1

            if registro["pagado"]:
                cursor = db.execute(
                    """
                    INSERT INTO pagos (
                        usuario_id, fecha_pago, importe_centavos, tipo,
                        observaciones
                    )
                    VALUES (?, ?, ?, 'servicio', ?)
                    """,
                    (
                        usuario["id"],
                        _fecha_pago(registro["periodo"]),
                        registro["importe_centavos"],
                        OBSERVACION_PAGO,
                    ),
                )
                pago_id = cursor.lastrowid

                db.execute(
                    """
                    INSERT INTO aplicaciones_pago (
                        pago_id, factura_id, importe_centavos
                    )
                    VALUES (?, ?, ?)
                    """,
                    (pago_id, factura_id, registro["importe_centavos"]),
                )
                resumen["pagos_nuevos"] += 1

        for registro in datos["notas"]:
            usuario = usuarios[registro["codigo"]]
            cursor = db.execute(
                """
                INSERT OR IGNORE INTO notas_historicas (
                    usuario_id, periodo, nota, origen
                )
                VALUES (?, ?, ?, ?)
                """,
                (
                    usuario["id"],
                    registro["periodo"],
                    registro["nota"],
                    ORIGEN_EXCEL,
                ),
            )

            if cursor.rowcount:
                resumen["notas_nuevas"] += 1
            else:
                resumen["notas_existentes"] += 1

    return resumen


def _pesos(centavos):
    return f"C${centavos / 100:,.2f}"


def imprimir_resumen(datos, resumen=None, respaldo=None):
    print(f"Archivo Excel: {ARCHIVO}")
    print(f"Base activa: {DB_PATH}")
    print(f"Usuarios leídos: {datos['filas']}")
    print()

    periodos = sorted(
        {r["periodo"] for r in datos["facturas"]}
        | {n["periodo"] for n in datos["notas"]}
    )

    print(
        f"{'Periodo':<9} {'Facturas':>9} {'Pagado':>15} "
        f"{'Pendiente':>15} {'Total':>15} {'Notas':>6}"
    )

    total_facturas = total_pagado = total_pendiente = total_notas = 0

    for periodo in periodos:
        facturas = [
            r for r in datos["facturas"] if r["periodo"] == periodo
        ]
        pagado = sum(
            r["importe_centavos"] for r in facturas if r["pagado"]
        )
        pendiente = sum(
            r["importe_centavos"] for r in facturas if not r["pagado"]
        )
        notas = sum(1 for n in datos["notas"] if n["periodo"] == periodo)

        total_facturas += len(facturas)
        total_pagado += pagado
        total_pendiente += pendiente
        total_notas += notas

        print(
            f"{periodo:<9} {len(facturas):>9} {_pesos(pagado):>15} "
            f"{_pesos(pendiente):>15} {_pesos(pagado + pendiente):>15} "
            f"{notas:>6}"
        )

    print(
        f"{'TOTAL':<9} {total_facturas:>9} {_pesos(total_pagado):>15} "
        f"{_pesos(total_pendiente):>15} "
        f"{_pesos(total_pagado + total_pendiente):>15} {total_notas:>6}"
    )
    print()

    if datos["avisos"]:
        print("Avisos de lectura:")
        for aviso in datos["avisos"]:
            print(f"  - {aviso}")
        print()

    if resumen is None:
        print(
            "SIMULACIÓN: no se escribió nada en la base. "
            "Ejecuta con --aplicar para migrar."
        )
        return

    print(f"Respaldo previo: {respaldo}")
    print(f"Facturas nuevas: {resumen['facturas_nuevas']}")
    print(f"Facturas ya existentes (no se tocaron): {resumen['facturas_existentes']}")
    print(f"Pagos nuevos aplicados: {resumen['pagos_nuevos']}")
    print(
        f"Notas históricas nuevas: {resumen['notas_nuevas']} "
        f"(ya existentes: {resumen['notas_existentes']})"
    )

    if resumen["discrepancias"]:
        print("Discrepancias con facturas existentes:")
        for discrepancia in resumen["discrepancias"]:
            print(f"  - {discrepancia}")
    else:
        print("Discrepancias: ninguna")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(
        description=(
            "Migra el historial mensual de pagos del Excel de El Hatillo "
            "a la base SQLite activa."
        )
    )
    modo = parser.add_mutually_exclusive_group()
    modo.add_argument(
        "--simular",
        action="store_true",
        help="Solo muestra la simulación sin escribir en la base (opción por defecto).",
    )
    modo.add_argument(
        "--aplicar",
        action="store_true",
        help="Guarda los cambios en la base activa.",
    )
    parser.add_argument(
        "--archivo",
        type=Path,
        default=ARCHIVO,
        help="Ruta del Excel a migrar (por defecto, el del proyecto).",
    )
    args = parser.parse_args()

    try:
        datos = leer_historial(args.archivo)
    except (FileNotFoundError, ValueError) as error:
        print(f"ERROR: {error}")
        return 1

    if not datos["facturas"] and not datos["notas"]:
        print("No se encontraron datos para migrar.")
        return 1

    if not args.aplicar:
        imprimir_resumen(datos)
        return 0

    try:
        inicializar_bd()
        respaldo = _respaldar_antes_de_migrar()
        resumen = aplicar_migracion(datos)
    except (ValueError, sqlite3.Error, OSError) as error:
        print(f"ERROR: no se aplicó la migración: {error}")
        return 1

    imprimir_resumen(datos, resumen, respaldo)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
