# -*- coding: utf-8 -*-
"""Aplica las decisiones de tarifas tomadas el 20/12/2026.

Lee decisiones_revision_usuarios.json, respalda la base activa y actualiza
la tabla usuarios. Es idempotente: puede ejecutarse mas de una vez.
"""
import json
import sqlite3
import sys
from contextlib import closing
from datetime import datetime
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

BASE = Path(__file__).resolve().parent
DB = Path(r"C:\SistemaAgua\datos\agua_hatillo.db")
RESPALDOS = DB.parent / "respaldos"
DECISIONES = BASE / "decisiones_revision_usuarios.json"


def respaldar():
    RESPALDOS.mkdir(parents=True, exist_ok=True)
    sello = datetime.now().strftime("%Y%m%d_%H%M%S")
    destino = RESPALDOS / f"{DB.stem}_{sello}_antes_de_aplicar_tarifas.db"
    with closing(sqlite3.connect(DB)) as origen, closing(sqlite3.connect(destino)) as copia:
        origen.backup(copia)
    return destino


def main():
    decisiones = json.loads(DECISIONES.read_text(encoding="utf-8"))
    respaldo = respaldar()
    print("Respaldo previo:", respaldo)

    aplicadas = 0
    with closing(sqlite3.connect(DB)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")

        with db:
            for codigo, info in sorted(decisiones.items()):
                usuario = db.execute(
                    "SELECT id, observaciones FROM usuarios WHERE codigo = ?",
                    (codigo,),
                ).fetchone()
                if usuario is None:
                    raise SystemExit(f"Usuario no encontrado: {codigo}")

                decision = info["decision"]
                obs = usuario["observaciones"] or ""

                if decision == "consumo":
                    db.execute(
                        """
                        UPDATE usuarios
                        SET tipo_tarifa = 'normal',
                            tarifa_especial_centavos = NULL,
                            estado = 'activo',
                            tiene_medidor = 1,
                            medidor_verificado = 1
                        WHERE codigo = ?
                        """,
                        (codigo,),
                    )
                elif decision == "fija_170":
                    db.execute(
                        """
                        UPDATE usuarios
                        SET tipo_tarifa = 'minima',
                            tarifa_especial_centavos = NULL,
                            estado = 'activo'
                        WHERE codigo = ?
                        """,
                        (codigo,),
                    )
                elif decision in ("especial_fija", "fija_255", "fija_100"):
                    db.execute(
                        """
                        UPDATE usuarios
                        SET tipo_tarifa = 'especial',
                            tarifa_especial_centavos = ?,
                            estado = 'activo'
                        WHERE codigo = ?
                        """,
                        (info["monto_centavos"], codigo),
                    )
                elif decision == "exento":
                    db.execute(
                        """
                        UPDATE usuarios
                        SET tipo_tarifa = 'exento',
                            tarifa_especial_centavos = NULL,
                            estado = 'activo'
                        WHERE codigo = ?
                        """,
                        (codigo,),
                    )
                elif decision == "suspendido":
                    db.execute(
                        "UPDATE usuarios SET estado = 'suspendido' WHERE codigo = ?",
                        (codigo,),
                    )
                    nota = "Cortado/suspendido: no generar facturas nuevas; conserva deuda historica."
                    if "Cortado/suspendido" not in obs:
                        db.execute(
                            "UPDATE usuarios SET observaciones = ? WHERE codigo = ?",
                            (nota if not obs else obs + " | " + nota, codigo),
                        )
                elif decision == "cobrar_desde":
                    desde = info.get("desde", "2026-12")
                    db.execute(
                        """
                        UPDATE usuarios
                        SET tipo_tarifa = 'minima',
                            tarifa_especial_centavos = NULL,
                            estado = 'activo',
                            inicio_cobro = ?
                        WHERE codigo = ?
                        """,
                        (desde, codigo),
                    )
                    nota = f"Cobra desde {desde} (usuario nuevo)."
                    if "Cobra desde" not in obs:
                        db.execute(
                            "UPDATE usuarios SET observaciones = ? WHERE codigo = ?",
                            (nota if not obs else obs + " | " + nota, codigo),
                        )
                else:
                    raise SystemExit(f"Decision desconocida para {codigo}: {decision}")

                info["aplicada"] = True
                aplicadas += 1

        # Verificacion
        print("Usuarios actualizados:", aplicadas)
        print("\nConfiguracion final:")
        for fila in db.execute(
            """
            SELECT tipo_tarifa, estado, tiene_medidor, COUNT(*) AS n,
                   GROUP_CONCAT(codigo, ', ') AS codigos
            FROM (SELECT codigo, tipo_tarifa, estado, tiene_medidor FROM usuarios ORDER BY codigo)
            GROUP BY tipo_tarifa, estado, tiene_medidor
            ORDER BY tipo_tarifa, estado, tiene_medidor
            """
        ):
            print(
                f"  {fila['tipo_tarifa']:<8} | {fila['estado']:<10} | medidor={fila['tiene_medidor']} | {fila['n']:>2} :: {fila['codigos']}"
            )
        print("\nTarifas especiales:")
        for fila in db.execute(
            """
            SELECT codigo, nombre, tarifa_especial_centavos
            FROM usuarios WHERE tipo_tarifa = 'especial' ORDER BY codigo
            """
        ):
            print(f"  {fila['codigo']} {fila['nombre']}: C${fila['tarifa_especial_centavos']/100:,.2f}")

    DECISIONES.write_text(
        json.dumps(decisiones, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print("\nDecisiones guardadas en:", DECISIONES)


if __name__ == "__main__":
    main()
