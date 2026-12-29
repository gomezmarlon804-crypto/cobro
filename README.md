# Sistema de Agua Potable El Hatillo

Aplicación web local (Flask + SQLite) para controlar usuarios, medidores, tarifas, lecturas, facturación, pagos y recibos térmicos de 80 mm.

## Requisitos

- Windows con Python 3.14 (el entorno virtual `.venv` ya está creado).
- Las dependencias están en `requirements.txt`.

## Instalación

```powershell
cd C:\Users\Admin\OneDrive\Documentos\Sistema_Agua_Hatillo
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

## Arranque

```powershell
.\.venv\Scripts\python.exe app.py
```

Luego abrir <http://127.0.0.1:5000>.

Por defecto la app **no pide contraseña** porque solo escucha en `127.0.0.1` (esta PC). Si se va a abrir a la red, activa el acceso con `AGUA_AUTH=1`:

| Variable | Valor por defecto | Descripción |
|---|---|---|
| `AGUA_AUTH` | `0` | Poner `1` para exigir usuario y contraseña |
| `AGUA_USUARIO` | `admin` | Usuario de acceso (cuando `AGUA_AUTH=1`) |
| `AGUA_CLAVE` | `hatillo2026` | Contraseña de acceso (cuando `AGUA_AUTH=1`) |

> **Importante:** si activas `AGUA_AUTH=1`, cambia `AGUA_CLAVE` antes de usar el sistema en red. Ejemplo en PowerShell:
>
> ```powershell
> $env:AGUA_AUTH = "1"
> $env:AGUA_CLAVE = "una-clave-larga"
> .\.venv\Scripts\python.exe app.py
> ```

La app escucha solo en `127.0.0.1` (esta PC). Para usarla desde otros equipos hay que cambiar `host` en `app.py` y hacerlo por una red de confianza.

Para detenerla si quedó en segundo plano:

```powershell
Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -match 'Sistema_Agua_Hatillo' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

## Base de datos

- La base activa está en `C:\SistemaAgua\datos\agua_hatillo.db` (fuera de OneDrive).
- Se puede cambiar con `AGUA_DATOS` (carpeta) o `AGUA_DB` (archivo o ruta absoluta).
- Al arrancar, `database.py` crea/actualiza el esquema y genera un respaldo diario en `C:\SistemaAgua\datos\respaldos\` (conserva los últimos 30).
- La base que estaba en OneDrive se movió a `respaldos\agua_hatillo_20261219_antes_de_traslado.db`.
- Se eliminó de la base activa la factura/lectura de prueba con fecha futura `2026-12-31`.

Para inicializar la base manualmente:

```powershell
.\.venv\Scripts\python.exe database.py
```

## Importar usuarios

```powershell
.\.venv\Scripts\python.exe importar_usuarios.py
```

Lee `listado_usuarios Hatillos.xlsm`. Solo importa códigos y nombres. Para el historial de pagos usa el script de migración.

## Migrar historial de pagos del Excel

El Excel `listado_usuarios Hatillos.xlsm` trae los montos mensuales por usuario (ene-2026 a nov-2026). El color indica el estado: verde = pagó, rojo = no pagó, amarillo = caso especial (no se cobra).

Primero simula (no escribe en la base):

```powershell
.\.venv\Scripts\python.exe migrar_historial_excel.py --simular
```

Si los totales cuadran, aplica la migración:

```powershell
.\.venv\Scripts\python.exe migrar_historial_excel.py --aplicar
```

- Antes de escribir crea un respaldo con marca de tiempo en `C:\SistemaAgua\datos\respaldos\..._antes_de_migracion_excel.db`.
- Verde: crea factura de servicio y pago aplicado por el total (fecha aproximada al cierre del mes).
- Rojo: crea factura de servicio pendiente, sin pago.
- Amarillo o texto: se guarda como nota en `notas_historicas`, sin crear factura.
- Es idempotente: si la factura del usuario y periodo ya existe, no se duplica ni se modifica; las diferencias se informan.
- Migra el detalle celda por celda, no las filas de totales del Excel (esas fórmulas tienen desfases: marzo omite al AG-001 y los totales generales omiten enero).
- Las facturas migradas ya funcionan con `GET /api/recibos/aviso/<codigo>/<periodo>` y `POST /api/recibos/pago`.

## Historial de deudas

En la pestaña **Historial de deudas** de la app se elige un usuario y se muestra:

- Total facturado, pagado, deuda pendiente y meses pendientes.
- Detalle mes por mes: periodo, importe, pagado, saldo, estado, último pago y nota histórica.
- Botón **Aviso** para imprimir el estado de cuenta del mes seleccionado.
- Si el usuario tiene derecho de agua configurado, se muestra aparte y su saldo se suma a la deuda pendiente.

El mismo dato está disponible en `GET /api/usuarios/<codigo>/historial`.

## Facturación mensual

En la pestaña **Facturación mensual**:

- Se elige el periodo (formato `AAAA-MM`, desde `2026-12`) y se pulsa **Vista previa**.
- La vista previa **no escribe** en la base: muestra por usuario si la factura ya existe, si está por generar (tarifas de cuota fija `minima` o `especial`), si está pendiente de lectura (tarifa `normal`), si le falta lectura inicial, o si está exento/suspendido.
- **Generar facturas** crea solo las facturas faltantes de cuota fija y tarifa especial de usuarios activos. Es idempotente: si la factura del usuario y periodo ya existe, no la duplica.
- Los usuarios con medidor (`normal`) se facturan al registrar su lectura mensual en la pestaña **Lecturas**.
- No se factura a usuarios `exento` ni con estado `suspendido`. Si un usuario tiene `inicio_cobro`, no se le genera factura en periodos anteriores (por ejemplo, AG-056 empieza en `2026-12`).
- Rutas: `GET /api/facturacion/preview?periodo=AAAA-MM` y `POST /api/facturacion/generar` con `{"periodo": "AAAA-MM"}`.

## Decisiones de tarifas del 20/12/2026

Las decisiones por usuario quedaron en `decisiones_revision_usuarios.json` y se aplican con:

```powershell
.\.venv\Scripts\python.exe aplicar_decisiones_tarifas.py
```

Resumen de la configuración vigente:

- **41 usuarios por consumo** (`normal`): C$17 por m³, mínimo 10 m³ (C$170).
- **27 usuarios sin medidor con cuota fija C$170** (`minima`) y **AG-077** (con medidor, pero cuota fija C$170).
- **5 tarifas fijas especiales**: AG-015 C$300, AG-028 C$340, AG-031 C$255, AG-032 C$255, AG-060 C$100.
- **AG-049** exento (no se factura).
- **AG-068 y AG-071** suspendidos/cortados (no se les generan facturas nuevas; conservan su deuda histórica).
- **AG-056** usuario nuevo: cuota fija C$170 desde diciembre 2026 (`inicio_cobro = 2026-12`).
- **AG-019** pasó a figurar con medidor y cobra por consumo.

## Lecturas iniciales pendientes

Los usuarios con medidor que cobran por consumo necesitan una lectura inicial antes de registrar su primer mes. El 29/11/2026 se capturaron las lecturas iniciales de 39 de los 43 usuarios con medidor (esa es la fecha registrada de la lectura inicial). El archivo `lecturas_iniciales_pendientes_20261221.csv` (y su `.xlsx`) lista a los usuarios que aún no la tienen: AG-013 y AG-019 (cobran por consumo, la necesitan para facturar) y AG-015 y AG-077 (pagan tarifa fija; la lectura es opcional).

## Prueba manual de lecturas

```powershell
.\.venv\Scripts\python.exe probar_lecturas.py
```

Usa `agua_hatillo_prueba.db` (no toca la base activa).

## Tarifas

Los precios están en un solo lugar: `tarifas.py`.

- `PRECIO_METRO_CENTAVOS = 1700` (C$17,00 por m³)
- `CONSUMO_MINIMO = 10` (m³)
- Normal: `max(consumo, 10) * 1700` centavos.
- Mínima: `10 * 1700` centavos.
- Especial: importe fijo del usuario.
- Exento: 0.

El cálculo previo de la interfaz se hace en el backend (`POST /api/lecturas/calcular`).

## Alcance y decisiones de cierre (21/12/2026)

- **Derechos de agua: fuera de alcance por ahora.** La tabla `derechos_agua` está vacía; `GET /api/recibos/derecho/<codigo>` devuelve 404 y no se aceptan pagos de derecho hasta cargar los importes correspondientes.
- **Acceso: solo esta PC.** La app escucha en `127.0.0.1:5000` y por defecto no pide contraseña (`AGUA_AUTH=0`). Las cuentas de acceso (administradores y operadores) ya se gestionan desde la interfaz; para exigir inicio de sesión hay que iniciar la app con `AGUA_AUTH=1` (ver sección siguiente) y, para usarla desde otros equipos, cambiar el `host` en `app.py` y abrir el puerto solo en una red de confianza.
- **Plantilla única:** la única plantilla activa es `templates/index.html`. La copia duplicada `index_hatillo_integrado.html` y el instalador antiguo se archivaron en `respaldos\residuales_20261221\`.
- **Limpieza con respaldo:** archivos residuales (ZIP de recibos, PDFs de prueba, respaldos viejos, `.venv-1`, instalador ajeno en `templates`) se movieron a `respaldos\residuales_20261221\`; no se eliminó nada.
- **Diciembre 2026:** se generaron las 33 facturas de cuota fija/especial (C$6,010.00, 21/12/2026). Quedan pendientes las lecturas de consumo de los 39 usuarios con medidor y las lecturas iniciales de AG-013 y AG-019.
- **Respaldo previo a la facturación:** `C:\SistemaAgua\datos\respaldos\agua_hatillo_20261221_002007_antes_de_facturacion_diciembre.db`.
- **Respaldo previo al rediseño y cuentas (21/12/2026):** `C:\SistemaAgua\datos\respaldos\agua_hatillo_20261221_003416_antes_de_admin_ui.db` y copia de la plantilla/código anterior en `respaldos\respaldo_ui_20261221\`.

## Interfaz, cuentas de acceso y alta de usuarios (21/12/2026)

### Navegación

- La interfaz usa una **barra lateral fija** con las secciones: **Panel**, Usuarios, Lecturas, Historial de deudas, Facturación mensual, Recibos y pagos y Administradores.
- Barra superior con título de la sección, rol, nombre de la persona conectada y botón **Salir** (cuando hay sesión iniciada).
- En pantallas angostas la barra lateral se convierte en un menú desplegable (botón ☰).
- **Recibos y pagos** es una sección propia: contiene el módulo real de avisos/pagos, la tabla de **últimos pagos registrados** y, plegado en «Simulador de abonos», una herramienta de cálculo que no registra dinero. El aviso de que los pagos se guardan en la base activa solo se muestra en esta sección.

### Cuentas de acceso (tabla `administradores`)

- La tabla `administradores` guarda `usuario` (único, sin distinguir mayúsculas), `nombre`, `clave_hash` (PBKDF2/scrypt de Werkzeug; nunca se guarda ni se expone la clave), `rol`, `activo`, `creado_en` y `ultimo_acceso`.
- Al iniciar la app por primera vez se crea la cuenta inicial **`admin` / `hatillo2026`** (rol administrador). Cámbiala desde **Administradores → Cambiar mi contraseña** cuando actives el inicio de sesión.
- Roles:
  - **Administrador (`admin`)**: todo (usuarios, medidores, tarifas, lecturas, facturación, recibos/pagos y cuentas de acceso).
  - **Operador (`operador`)**: lecturas (inicial, cálculo y mensual), historial de deudas, recibos/avisos y registro de pagos; consulta de usuarios. **No** puede dar de alta/editar usuarios, generar facturación ni gestionar cuentas (la API responde `403`).
- Desde **Administradores** se pueden crear cuentas, cambiar el rol, activar/desactivar cuentas y restablecer contraseñas. El sistema impide desactivar la propia cuenta, quitarse el propio rol de administrador o dejar el sistema sin al menos un administrador activo.
- **Inicio de sesión opcional:** con `AGUA_AUTH=0` (valor por defecto) esta PC entra sin contraseña como “Administrador local” y todas las funciones quedan disponibles; las cuentas creadas se guardan para cuando se active el login. Con `AGUA_AUTH=1` se exige sesión iniciada (cookie `agua_hatillo_sesion`, HttpOnly, SameSite=Lax, 12 horas) y se muestra la pantalla de inicio de sesión.
- La sesión se firma con `AGUA_SECRET` si está definida; si no, se genera una clave persistente en `C:\SistemaAgua\datos\.session_secret`.
- Se conserva la autenticación básica heredada (`AGUA_USUARIO`/`AGUA_CLAVE`, por defecto `admin`/`hatillo2026`) para llamadas de API; las cuentas de la base también funcionan con autenticación básica.
- Si se desactiva una cuenta con la sesión abierta, su sesión queda inválida en la siguiente petición.

Para activar el inicio de sesión en PowerShell:

```powershell
$env:AGUA_AUTH = "1"
.\.venv\Scripts\python.exe app.py
```

Rutas nuevas:

- `GET /api/auth/estado` → `{auth_activa, autenticado, admin}`.
- `POST /api/auth/login` → `{usuario, clave}`; inicia sesión.
- `POST /api/auth/logout` → cierra la sesión.
- `POST /api/auth/cambiar-clave` → `{actual, nueva}` para la cuenta conectada.
- `GET /api/administradores`, `POST /api/administradores` (`{usuario, nombre, clave, rol}`) y `PUT /api/administradores/<id>` (`nombre`, `rol`, `activo`, `clave`, todos opcionales).
- `POST /api/usuarios` → crea un usuario del servicio de agua (`codigo` opcional; si falta se propone el siguiente `AG-###`).
- `PUT /api/usuarios/<codigo>` → edita un usuario existente (solo administrador): `nombre`, `tiene_medidor`, `tipo_tarifa`, `tarifa_especial_centavos`, `estado`, `inicio_cobro`, `observaciones`; el código no cambia. Rechaza `normal` sin medidor y `especial` sin importe.
- `GET /api/usuarios/siguiente-codigo` → devuelve el siguiente código disponible (`AG-078` al momento de este cambio).

### Reorganización de la interfaz (segunda revisión del 21/12/2026)

- **Panel (inicio):** indicadores de deuda total pendiente, recaudado en el mes, facturado en el mes, usuarios activos, lecturas pendientes y cuentas de acceso activas; tabla de **deudores principales** (clic en una fila abre su historial) y resumen de **lecturas del mes** con barra de avance y accesos directos para registrar la lectura de cada medidor pendiente.
- **Usuarios:** barra de herramientas con buscador (código o nombre), filtro por estado y botón **+ Nuevo usuario**; tabla con Código, Nombre, Medidor, Tarifa, Estado, Inicio de cobro, **Deuda** y **Acciones** (Historial, Lectura y Editar), paginada de 15 en 15. El alta y la edición se hacen en una ventana modal (`dialogoUsuario`); al guardar se refrescan la tabla, el panel y el historial.
- **Lecturas:** los formularios de lectura mensual y lectura inicial quedan arriba y debajo la tabla **Medidores del periodo** (43 medidores) con última lectura, fecha, lectura del mes, estado (Registrada, Pendiente, Falta lectura inicial, Cobro fijo o Inactivo) y botón **Registrar** que selecciona al usuario en el formulario correspondiente. La tabla muestra el resumen del periodo elegido.
- **Historial de deudas:** estadísticas de cartera, tabla **Usuarios con deuda** con buscador (clic en una fila carga el estado de cuenta mes por mes) y el selector **Consultar usuario** para cualquier suscriptor. Se conserva el detalle y el botón «Aviso» por mes.
- **Recibos y pagos:** formularios de aviso y registro de pago, tabla **Últimos pagos registrados** (15 más recientes, se actualiza al registrar un pago) y simulador de abonos plegado.
- **Impresión:** la fecha y hora del comprobante de lectura se generan solo al pulsar Imprimir; los avisos y comprobantes de pago usan el ticket real (`#ticketReal`) y ocultan la interfaz al imprimir.
- Respaldo de la plantilla anterior a esta reorganización: `respaldos\respaldo_ui_20261221\templates__index_antes_reorganizacion.html`.
- Rutas nuevas de apoyo: `GET /api/panel?periodo=AAAA-MM`, `GET /api/deudas`, `GET /api/lecturas/pendientes?periodo=AAAA-MM`, `GET /api/recibos/recientes?limite=N`.

### Alta y edición de usuarios del servicio de agua

En **Usuarios → + Nuevo usuario** (solo administradores) se capturan: código (propuesto automáticamente), nombre completo, si tiene medidor, tarifa (`normal` por consumo, `minima` cuota fija C$170, `especial` con importe, `exento`), estado (`activo`, `suspendido`, `inactivo`), inicio de cobro opcional (`AAAA-MM`, desde `2026-12`) y observaciones. Con **Editar** en la fila del usuario se abre la misma ventana con los datos cargados; el código queda bloqueado.

- La tarifa `normal` exige medidor.
- Si la tarifa es `especial`, el importe se indica en córdobas y se guarda en centavos.
- Los usuarios nuevos quedan con `medidor_verificado = 1`.
- Si el usuario nuevo cobra por consumo (`normal`), hay que registrarle su **lectura inicial** en **Lecturas → Lectura inicial** antes de facturarle.
- El listado de usuarios muestra medidor (Sí/No/Pendiente), tarifa legible, estado con distintivo (Activo/Suspendido/Inactivo), inicio de cobro, deuda del usuario y acciones por fila (Historial, Lectura y Editar).

Pruebas realizadas en copia temporal (sin tocar la base activa): 43 verificaciones sin auth, 47 con auth activa (roles, permisos 403, bloqueo de sesión al desactivar, cambio de clave, auth básica), regresión de lecturas, facturación, recibos, pagos e historial, pruebas del backend nuevo (panel, deudas, lecturas pendientes, últimos pagos y edición de usuarios) y **prueba E2E de navegador con 60 comprobaciones** (login/logout, panel, búsqueda/filtro/paginación de usuarios, alta y edición en diálogo, lectura de AG-001 con factura, historial, aviso y pago en recibos, creación de operador y permisos restringidos), sin errores JavaScript en consola; integridad SQLite `ok` en la base activa.
