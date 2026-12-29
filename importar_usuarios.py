from contextlib import closing
from pathlib import Path

from openpyxl import load_workbook

from database import conectar, crear_tablas

ARCHIVO = Path(__file__).resolve().parent / "listado_usuarios Hatillos.xlsm"


def importar_usuarios():
    if not ARCHIVO.exists():
        print("No se encontró el archivo Excel.")
        return

    libro = load_workbook(
        ARCHIVO,
        read_only=True,
        data_only=True
    )

    hoja = libro.active

    # Buscar los encabezados del listado
    encabezados = None

    for fila in hoja.iter_rows():
        valores = [str(c.value or "").strip().lower() for c in fila]

        if "no." in valores and "nombres y apellidos" in valores:
            encabezados = (
                fila[0].row,
                valores.index("no."),
                valores.index("nombres y apellidos")
            )
            break

    if encabezados is None:
        print("No se encontraron los encabezados del Excel.")
        libro.close()
        return

    fila_inicio, col_codigo, col_nombre = encabezados

    crear_tablas()

    importados = 0

    with closing(conectar()) as conexion, conexion:
        for fila in hoja.iter_rows(min_row=fila_inicio + 1):
            codigo = fila[col_codigo].value
            nombre = fila[col_nombre].value

            if codigo is None or nombre is None:
                continue

            if not isinstance(codigo, (int, float)):
                continue

            if int(codigo) != codigo:
                continue

            codigo = int(codigo)

            if codigo < 1 or codigo > 77:
                continue

            nombre = str(nombre).strip()

            if not nombre:
                continue

            cursor = conexion.execute(
                """
                INSERT OR IGNORE INTO usuarios
                (codigo, nombre, tiene_medidor, tipo_tarifa)
                VALUES (?, ?, ?, ?)
                """,
                (f"AG-{codigo:03d}", nombre, 0, "minima")
            )

            importados += cursor.rowcount

    libro.close()

    print(f"Usuarios nuevos importados: {importados}")
    print("Importación finalizada.")


if __name__ == "__main__":
    importar_usuarios()
