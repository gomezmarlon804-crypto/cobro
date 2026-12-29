import database

# Utilizar exclusivamente la base de datos de prueba
database.DB_PATH = database.BASE / "agua_hatillo_prueba.db"


from contextlib import closing


from database import conectar, guardar_lectura_mensual


def probar():

    with closing(conectar()) as conexion:

        usuario = conexion.execute(
            """
            SELECT u.codigo, l.lectura, l.fecha_lectura
            FROM lecturas_iniciales l
            JOIN usuarios u ON u.id = l.usuario_id
            LIMIT 1
            """
        ).fetchone()

    if usuario is None:
        print("No hay lecturas iniciales para realizar la prueba.")
        return

    codigo = usuario["codigo"]
    lectura_anterior = usuario["lectura"]

    print("Usuario:", codigo)
    print("Lectura anterior:", lectura_anterior)

    resultado = guardar_lectura_mensual(
        codigo=codigo,
        periodo="2026-12",
        fecha="2026-12-29",
        lectura_actual=lectura_anterior + 5
    )

    print("Resultado:", resultado)


if __name__ == "__main__":
    probar()