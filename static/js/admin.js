/* Autenticación, navegación móvil, cuentas de acceso y alta/edición de usuarios */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const ROLES = { admin: 'Administrador', operador: 'Operador' };
  const titulos = {
    panel: ['Inicio', 'Resumen general del sistema'],
    usuarios: ['Usuarios', 'Registro y control de usuarios del servicio'],
    lecturas: ['Lecturas mensuales', 'Registro de lecturas iniciales y consumo mensual'],
    tarifas: ['Tarifas', 'Precios vigentes y tarifa asignada por usuario'],
    facturacion: ['Facturación', 'Generación de facturas de cuota fija y tarifa especial'],
    recibos: ['Cobros y pagos', 'Avisos de cobro, registro de pagos y comprobantes'],
    historial: ['Morosidad', 'Cartera vencida y estado de cuenta mes por mes'],
    suspensiones: ['Suspensión y reconexión', 'Control del estado del servicio de cada usuario'],
    reportes: ['Reportes', 'Resumen general y exportación de datos en CSV'],
    ingresos: ['Ingresos y gastos', 'Seguimiento de pagos recibidos y control financiero'],
    administradores: ['Administración', 'Cuentas de acceso y roles del sistema'],
    configuraciones: ['Configuraciones', 'Apariencia, seguridad e información del sistema']
  };
  let sesion = { auth_activa: false, autenticado: false, admin: null };
  let adminEditandoClave = null;
  let usuarioEditando = null;
  let temporizadorAviso = null;

  async function pedir(url, opciones = {}) {
    const r = await fetch(url, { cache: 'no-store', ...opciones });
    let d = {};
    try { d = await r.json(); } catch (e) { throw Error('Respuesta inválida del servidor'); }
    if (!r.ok) { const err = Error(d.error || ('Error ' + r.status)); err.status = r.status; throw err; }
    return d;
  }
  const cuerpoJSON = (metodo, datos) => ({
    method: metodo,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(datos)
  });
  const esAdmin = () => Boolean(sesion.admin && sesion.admin.rol === 'admin');
  const fechaHora = texto => {
    if (!texto) return 'Nunca';
    const [f, h = ''] = String(texto).split(' ');
    const [a, m, d] = f.split('-');
    return `${d}/${m}/${a}` + (h ? ' ' + h.slice(0, 5) : '');
  };
  function mostrarAviso(texto) {
    const t = $('avisoFlotante');
    if (!t) return;
    t.textContent = texto;
    t.classList.add('visible');
    clearTimeout(temporizadorAviso);
    temporizadorAviso = setTimeout(() => t.classList.remove('visible'), 4500);
  }
  function abrirDialogo(dialogo) {
    if (typeof dialogo.showModal === 'function') dialogo.showModal();
    else dialogo.setAttribute('open', '');
  }
  function cerrarDialogo(dialogo) {
    if (typeof dialogo.close === 'function') dialogo.close();
    else dialogo.removeAttribute('open');
  }

  // ---- Navegación: títulos, menú móvil ----
  function actualizarTitulo(tab) {
    const t = titulos[tab] || titulos.panel;
    $('tituloPagina').textContent = t[0];
    $('subtituloPagina').textContent = t[1];
  }
  function cerrarMenu() {
    $('barraLateral').classList.remove('abierta');
    $('sidebarOverlay').classList.remove('visible');
  }
  document.addEventListener('click', e => {
    const nav = e.target.closest('[data-tab]');
    if (nav) { actualizarTitulo(nav.dataset.tab); cerrarMenu(); }
  });
  $('btnMenu').addEventListener('click', () => {
    $('barraLateral').classList.add('abierta');
    $('sidebarOverlay').classList.add('visible');
  });
  $('sidebarOverlay').addEventListener('click', cerrarMenu);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrarMenu(); });

  // ---- Sesión ----
  function mostrarLogin(mensaje) {
    $('pantallaLogin').classList.remove('hidden');
    document.body.classList.add('auth-pendiente');
    $('loginMensaje').textContent = mensaje || '';
    setTimeout(() => $('loginUsuario').focus(), 60);
  }
  function pintarUsuario() {
    const a = sesion.admin || {};
    $('chipRol').textContent = ROLES[a.rol] || a.rol || 'Administrador';
    $('avatarUsuario').textContent = (a.nombre || a.usuario || 'A').trim().charAt(0).toUpperCase();
    if (sesion.auth_activa && sesion.autenticado) {
      $('nombreUsuario').textContent = a.nombre || a.usuario;
      $('detalleUsuario').textContent = '@' + (a.usuario || '') + ' · sesión activa';
      $('btnSalir').classList.remove('hidden');
    } else {
      $('nombreUsuario').textContent = 'Administrador local';
      $('detalleUsuario').textContent = 'Acceso local sin contraseña';
      $('btnSalir').classList.add('hidden');
    }
  }
  function aplicarPermisos() {
    if (esAdmin()) {
      document.querySelectorAll('[data-solo-admin]').forEach(el => el.classList.remove('hidden'));
      return;
    }
    document.querySelectorAll('[data-solo-admin]').forEach(el => el.classList.add('hidden'));
    const activo = document.querySelector('.tab:not(.hidden)');
    if (activo && ['facturacion', 'administradores'].includes(activo.id)) {
      const nav = document.querySelector('.nav-item[data-tab="panel"]');
      if (nav) nav.click();
    }
  }
  $('formLogin').addEventListener('submit', async e => {
    e.preventDefault();
    const usuario = $('loginUsuario').value.trim();
    const clave = $('loginClave').value;
    if (!usuario || !clave) { $('loginMensaje').textContent = 'Escribe tu usuario y contraseña.'; return; }
    const b = $('loginEntrar');
    b.disabled = true;
    $('loginMensaje').textContent = '';
    try {
      await pedir('/api/auth/login', cuerpoJSON('POST', { usuario, clave }));
      $('loginMensaje').textContent = 'Acceso correcto. Cargando sistema...';
      window.location.reload();
    } catch (err) {
      $('loginMensaje').textContent = err.message;
      $('loginClave').value = '';
      $('loginClave').focus();
    } finally { b.disabled = false; }
  });
  $('btnSalir').addEventListener('click', async () => {
    if (!window.confirm('¿Cerrar la sesión actual?')) return;
    try { await pedir('/api/auth/logout', { method: 'POST' }); } catch (e) { /* sin sesión */ }
    window.location.reload();
  });
  $('cambiarMiClave').addEventListener('click', async () => {
    const actual = $('miClaveActual').value;
    const nueva = $('miClaveNueva').value;
    const nueva2 = $('miClaveNueva2').value;
    const msg = $('mensajeMiClave');
    if (!actual || !nueva) { msg.textContent = 'Completa todos los campos.'; return; }
    if (nueva.length < 8) { msg.textContent = 'La nueva contraseña debe tener al menos 8 caracteres.'; return; }
    if (nueva !== nueva2) { msg.textContent = 'Las contraseñas nuevas no coinciden.'; return; }
    const b = $('cambiarMiClave');
    b.disabled = true;
    try {
      const d = await pedir('/api/auth/cambiar-clave', cuerpoJSON('POST', { actual, nueva }));
      msg.textContent = '✅ ' + d.mensaje;
      ['miClaveActual', 'miClaveNueva', 'miClaveNueva2'].forEach(id => $(id).value = '');
    } catch (err) { msg.textContent = 'Error: ' + err.message; }
    finally { b.disabled = false; }
  });

  // ---- Cuentas de acceso (administradores y operadores) ----
  function pintarAdministradores(lista) {
    const tbody = $('tablaAdministradores');
    tbody.replaceChildren();
    const yo = sesion.admin && sesion.admin.id;
    lista.forEach(a => {
      const tr = document.createElement('tr');
      const esYo = yo != null && a.id === yo;
      [a.usuario + (esYo ? ' (tú)' : ''), a.nombre].forEach(v => {
        const td = document.createElement('td');
        td.textContent = v;
        tr.append(td);
      });
      const tdRol = document.createElement('td');
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', 'Rol de ' + a.usuario);
      Object.entries(ROLES).forEach(([v, t]) => {
        const o = document.createElement('option');
        o.value = v; o.textContent = t; sel.append(o);
      });
      sel.value = a.rol;
      sel.disabled = esYo || !esAdmin();
      sel.addEventListener('change', () => actualizarCuenta(a.id, { rol: sel.value }, `Rol de @${a.usuario} actualizado.`));
      tdRol.append(sel); tr.append(tdRol);
      const tdEstado = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = 'badge ' + (a.activo === 1 ? 'badge-pagado' : 'badge-pendiente');
      badge.textContent = a.activo === 1 ? 'Activa' : 'Desactivada';
      tdEstado.append(badge); tr.append(tdEstado);
      const tdUlt = document.createElement('td');
      tdUlt.textContent = fechaHora(a.ultimo_acceso);
      tr.append(tdUlt);
      const tdAcc = document.createElement('td');
      tdAcc.className = 'acciones';
      const bEstado = document.createElement('button');
      bEstado.type = 'button';
      bEstado.className = 'btnPeque ' + (a.activo === 1 ? 'btnPeligro' : 'secundario');
      bEstado.textContent = a.activo === 1 ? 'Desactivar' : 'Activar';
      bEstado.disabled = esYo;
      if (esYo) bEstado.title = 'No puedes desactivar tu propia cuenta';
      bEstado.addEventListener('click', () => actualizarCuenta(a.id, { activo: a.activo === 1 ? 0 : 1 }, a.activo === 1 ? `Cuenta @${a.usuario} desactivada.` : `Cuenta @${a.usuario} activada.`));
      const bClave = document.createElement('button');
      bClave.type = 'button';
      bClave.className = 'btnPeque secundario';
      bClave.textContent = 'Restablecer clave';
      bClave.addEventListener('click', () => abrirDialogoClave(a));
      tdAcc.append(bEstado, bClave); tr.append(tdAcc);
      tbody.append(tr);
    });
  }
  async function cargarAdministradores() {
    if (!esAdmin()) return;
    try {
      const lista = await pedir('/api/administradores');
      pintarAdministradores(lista);
      $('avisoAuthInactiva').classList.toggle('hidden', sesion.auth_activa);
      const puedeCambiar = Boolean(sesion.auth_activa && sesion.autenticado && sesion.admin && sesion.admin.id);
      $('cardMiClave').classList.toggle('hidden', !puedeCambiar);
    } catch (err) {
      $('mensajeAdmin').textContent = 'Error al cargar cuentas: ' + err.message;
    }
  }
  async function actualizarCuenta(id, datos, mensajeOk) {
    try {
      const d = await pedir('/api/administradores/' + id, cuerpoJSON('PUT', datos));
      $('mensajeAdmin').textContent = '✅ ' + (d.mensaje || mensajeOk);
    } catch (err) {
      $('mensajeAdmin').textContent = 'Error: ' + err.message;
    } finally {
      await cargarAdministradores();
    }
  }
  $('crearAdmin').addEventListener('click', async () => {
    const usuario = $('nuevoAdminUsuario').value.trim();
    const nombre = $('nuevoAdminNombre').value.trim();
    const rol = $('nuevoAdminRol').value;
    const clave = $('nuevoAdminClave').value;
    const clave2 = $('nuevoAdminClave2').value;
    const msg = $('mensajeAdmin');
    if (!usuario || !nombre || !clave) { msg.textContent = 'Completa usuario, nombre y contraseña.'; return; }
    if (clave.length < 8) { msg.textContent = 'La contraseña debe tener al menos 8 caracteres.'; return; }
    if (clave !== clave2) { msg.textContent = 'Las contraseñas no coinciden.'; return; }
    const b = $('crearAdmin');
    b.disabled = true;
    try {
      const d = await pedir('/api/administradores', cuerpoJSON('POST', { usuario, nombre, rol, clave }));
      msg.textContent = '✅ ' + d.mensaje + ': @' + d.administrador.usuario;
      ['nuevoAdminUsuario', 'nuevoAdminNombre', 'nuevoAdminClave', 'nuevoAdminClave2'].forEach(id => $(id).value = '');
      await cargarAdministradores();
    } catch (err) { msg.textContent = 'Error: ' + err.message; }
    finally { b.disabled = false; }
  });
  function abrirDialogoClave(a) {
    adminEditandoClave = a;
    $('dialogoClaveTexto').textContent = `Define una contraseña nueva para ${a.nombre} (@${a.usuario}). Mínimo 8 caracteres.`;
    $('resetClaveNueva').value = '';
    $('resetClaveNueva2').value = '';
    $('resetClaveMensaje').textContent = '';
    const dialogo = $('dialogoClave');
    if (typeof dialogo.showModal === 'function') {
      abrirDialogo(dialogo);
      setTimeout(() => $('resetClaveNueva').focus(), 40);
    } else {
      const nueva = window.prompt('Nueva contraseña (mínimo 8 caracteres) para @' + a.usuario);
      if (nueva) actualizarCuenta(a.id, { clave: nueva }, `Contraseña actualizada para @${a.usuario}.`);
    }
  }
  $('resetClaveCancelar').addEventListener('click', () => cerrarDialogo($('dialogoClave')));
  $('formClaveReset').addEventListener('submit', async e => {
    e.preventDefault();
    if (!adminEditandoClave) return;
    const nueva = $('resetClaveNueva').value;
    const nueva2 = $('resetClaveNueva2').value;
    const msg = $('resetClaveMensaje');
    if (nueva.length < 8) { msg.textContent = 'La contraseña debe tener al menos 8 caracteres.'; return; }
    if (nueva !== nueva2) { msg.textContent = 'Las contraseñas no coinciden.'; return; }
    const b = $('resetClaveGuardar');
    b.disabled = true;
    try {
      await pedir('/api/administradores/' + adminEditandoClave.id, cuerpoJSON('PUT', { clave: nueva }));
      $('mensajeAdmin').textContent = `✅ Contraseña actualizada para @${adminEditandoClave.usuario}.`;
      cerrarDialogo($('dialogoClave'));
      adminEditandoClave = null;
      await cargarAdministradores();
    } catch (err) { msg.textContent = 'Error: ' + err.message; }
    finally { b.disabled = false; }
  });

  // ---- Alta y edición de usuarios del servicio de agua ----
  // ---- Usuarios: formulario inline (registrar / editar) ----
  let lecturaInicialOriginal = null; // {lectura, fecha_lectura} o null

  function mostrarSubtabUsuarios(id) {
    document.querySelectorAll('#usuarios .subtab').forEach(el => el.classList.add('hidden'));
    const el = $(id);
    if (el) el.classList.remove('hidden');
    document.querySelectorAll('#usuarios [data-subtab]').forEach(btn => {
      btn.classList.toggle('activo', btn.dataset.subtab === id);
    });
  }
  window.aguaMostrarSubtabUsuarios = mostrarSubtabUsuarios;
  document.querySelectorAll('#usuarios [data-subtab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.subtab;
      if (tab === 'u-registrar') {
        if (btn.id === 'btnNuevoUsuario') abrirFormularioUsuario(null);
        else mostrarSubtabUsuarios('u-registrar');
      } else {
        mostrarSubtabUsuarios(tab);
        if (tab === 'u-expediente') {
          const sel = $('expedienteUsuario');
          if (sel && sel.value) cargarExpediente(sel.value);
        }
      }
    });
  });

  function toggleCamposMedidor() {
    const tiene = $('nuevoUsuarioMedidor').value === '1';
    $('bloqueMedidor').classList.toggle('hidden', !tiene);
    if ($('infoTieneMedidor')) $('infoTieneMedidor').value = tiene ? 'Sí' : 'No';
  }
  $('nuevoUsuarioTarifa').addEventListener('change', () => {
    $('campoNuevoEspecial').classList.toggle('hidden', $('nuevoUsuarioTarifa').value !== 'especial');
  });
  $('nuevoUsuarioMedidor').addEventListener('change', () => {
    const sinMedidor = $('nuevoUsuarioMedidor').value === '0';
    if (sinMedidor && $('nuevoUsuarioTarifa').value === 'normal') {
      $('nuevoUsuarioTarifa').value = 'minima';
      $('campoNuevoEspecial').classList.add('hidden');
    }
    toggleCamposMedidor();
  });

  async function cargarSiguienteCodigo() {
    if (!esAdmin() || usuarioEditando) return;
    try {
      const d = await pedir('/api/usuarios/siguiente-codigo');
      if (!usuarioEditando && !$('nuevoUsuarioCodigo').value.trim()) $('nuevoUsuarioCodigo').value = d.codigo;
    } catch (e) { /* silencioso */ }
  }

  function limpiarFormularioUsuario() {
    usuarioEditando = null;
    lecturaInicialOriginal = null;
    $('usuarioEditandoCodigo').value = '';
    $('formUsuarioTitulo').textContent = 'Registrar usuario';
    $('formUsuarioSub').textContent = 'Registra un nuevo usuario del servicio. Los campos de medidor se muestran solo cuando aplica.';
    $('nuevoUsuarioCodigo').value = '';
    $('nuevoUsuarioCodigo').readOnly = false;
    $('nuevoUsuarioNombre').value = '';
    $('nuevoUsuarioCedula').value = '';
    $('nuevoUsuarioTelefono').value = '';
    $('nuevoUsuarioDireccion').value = '';
    $('nuevoUsuarioComunidad').value = '';
    $('nuevoUsuarioFechaRegistro').value = '';
    $('nuevoUsuarioTipoServicio').value = 'Doméstico';
    $('nuevoUsuarioEstado').value = 'activo';
    $('nuevoUsuarioFechaConexion').value = '';
    $('nuevoUsuarioMedidor').value = '1';
    $('nuevoUsuarioTarifa').value = 'normal';
    $('nuevoUsuarioEspecial').value = '';
    $('campoNuevoEspecial').classList.add('hidden');
    $('nuevoUsuarioInicio').value = '';
    $('nuevoUsuarioNumeroMedidor').value = '';
    $('nuevoUsuarioFechaInstalacion').value = '';
    $('nuevoUsuarioLecturaInicial').value = '';
    $('nuevoUsuarioFechaLecturaInicial').value = '';
    $('nuevoUsuarioObs').value = '';
    $('mensajeNuevoUsuario').textContent = '';
    if ($('lecturaInicialActual')) $('lecturaInicialActual').value = '';
    if ($('fechaLecturaInicialActual')) $('fechaLecturaInicialActual').value = '';
    if ($('motivoCambioLecturaInicial')) $('motivoCambioLecturaInicial').value = '';
    if ($('bloqueMotivoLecturaInicial')) $('bloqueMotivoLecturaInicial').classList.add('hidden');
    if ($('avisoImpactoLecturaInicial')) $('avisoImpactoLecturaInicial').textContent = '';
    toggleCamposMedidor();
  }

  async function cargarLecturaInicialEnFormulario(codigo) {
    lecturaInicialOriginal = null;
    if ($('lecturaInicialActual')) $('lecturaInicialActual').value = 'Cargando...';
    if ($('fechaLecturaInicialActual')) $('fechaLecturaInicialActual').value = '';
    if ($('avisoImpactoLecturaInicial')) $('avisoImpactoLecturaInicial').textContent = '';
    try {
      const d = await pedir('/api/lecturas/inicial/' + encodeURIComponent(codigo));
      if (d && d.lectura !== null && d.lectura !== undefined) {
        lecturaInicialOriginal = { lectura: d.lectura, fecha_lectura: d.fecha_lectura };
        if ($('lecturaInicialActual')) $('lecturaInicialActual').value = String(d.lectura) + ' m³';
        if ($('fechaLecturaInicialActual')) $('fechaLecturaInicialActual').value = d.fecha_lectura || '';
        if ($('nuevoUsuarioLecturaInicial')) $('nuevoUsuarioLecturaInicial').value = String(d.lectura);
        if ($('nuevoUsuarioFechaLecturaInicial')) $('nuevoUsuarioFechaLecturaInicial').value = d.fecha_lectura || '';
      } else {
        lecturaInicialOriginal = null;
        if ($('lecturaInicialActual')) $('lecturaInicialActual').value = 'Sin registro';
        if ($('fechaLecturaInicialActual')) $('fechaLecturaInicialActual').value = 'Sin registro';
        if ($('nuevoUsuarioLecturaInicial')) $('nuevoUsuarioLecturaInicial').value = '';
        if ($('nuevoUsuarioFechaLecturaInicial')) $('nuevoUsuarioFechaLecturaInicial').value = '';
      }
    } catch (e) {
      if ($('lecturaInicialActual')) $('lecturaInicialActual').value = 'No disponible';
      if ($('fechaLecturaInicialActual')) $('fechaLecturaInicialActual').value = 'No disponible';
    }
    actualizarAvisoLecturaInicial();
  }

  function actualizarAvisoLecturaInicial() {
    const aviso = $('avisoImpactoLecturaInicial');
    const bloqueMotivo = $('bloqueMotivoLecturaInicial');
    if (!aviso) return;
    const val = $('nuevoUsuarioLecturaInicial').value.trim();
    const fec = $('nuevoUsuarioFechaLecturaInicial').value;
    const tieneOriginal = lecturaInicialOriginal && lecturaInicialOriginal.lectura !== null && lecturaInicialOriginal.lectura !== undefined;
    const cambio = tieneOriginal && (String(val) !== String(lecturaInicialOriginal.lectura) || (fec || '') !== (lecturaInicialOriginal.fecha_lectura || ''));
    if (bloqueMotivo) bloqueMotivo.classList.toggle('hidden', !cambio);
    if (cambio) {
      aviso.textContent = '⚠️ Vas a modificar una lectura inicial existente. Si hay lecturas mensuales posteriores, se verificará que no genere consumos negativos. Las facturas ya emitidas NO se recalcularán automáticamente. Debes indicar motivo y confirmar el impacto.';
      aviso.className = 'msg';
      aviso.style.color = '#b45309';
    } else {
      aviso.textContent = tieneOriginal ? 'La lectura inicial ya existe. Cámbiala solo con autorización y motivo.' : 'Si registras lectura inicial, quedará guardada para el cálculo de la primera lectura mensual.';
      aviso.className = 'msg muted';
      aviso.style.color = '';
    }
  }
  ['nuevoUsuarioLecturaInicial','nuevoUsuarioFechaLecturaInicial'].forEach(id => {
    const el = $(id);
    if (el) ['input','change'].forEach(ev => el.addEventListener(ev, actualizarAvisoLecturaInicial));
  });

  function abrirFormularioUsuario(usuario) {
    limpiarFormularioUsuario();
    usuarioEditando = usuario || null;
    const esNuevo = !usuario;
    if (!esNuevo) {
      $('usuarioEditandoCodigo').value = usuario.codigo;
      $('formUsuarioTitulo').textContent = `Editar usuario ${usuario.codigo}`;
      $('formUsuarioSub').textContent = 'Modifica los datos del usuario. El código no cambia. Las lecturas y facturas históricas no se alteran.';
      $('nuevoUsuarioCodigo').value = usuario.codigo;
      $('nuevoUsuarioCodigo').readOnly = true;
      $('nuevoUsuarioNombre').value = usuario.nombre || '';
      $('nuevoUsuarioCedula').value = usuario.cedula || '';
      $('nuevoUsuarioTelefono').value = usuario.telefono || '';
      $('nuevoUsuarioDireccion').value = usuario.direccion || '';
      $('nuevoUsuarioComunidad').value = usuario.comunidad || '';
      $('nuevoUsuarioFechaRegistro').value = usuario.fecha_registro || '';
      $('nuevoUsuarioTipoServicio').value = usuario.tipo_servicio || 'Doméstico';
      $('nuevoUsuarioEstado').value = usuario.estado || 'activo';
      $('nuevoUsuarioFechaConexion').value = usuario.fecha_conexion || '';
      $('nuevoUsuarioMedidor').value = String(Number(usuario.tiene_medidor));
      $('nuevoUsuarioTarifa').value = usuario.tipo_tarifa || 'normal';
      $('nuevoUsuarioEspecial').value = usuario.tipo_tarifa === 'especial' && usuario.tarifa_especial_centavos != null ? (usuario.tarifa_especial_centavos / 100).toFixed(2) : '';
      $('nuevoUsuarioInicio').value = usuario.inicio_cobro || '';
      $('nuevoUsuarioNumeroMedidor').value = usuario.numero_medidor || '';
      $('nuevoUsuarioFechaInstalacion').value = usuario.fecha_instalacion_medidor || '';
      $('nuevoUsuarioObs').value = usuario.observaciones || '';
      $('campoNuevoEspecial').classList.toggle('hidden', $('nuevoUsuarioTarifa').value !== 'especial');
      $('notaLecturaInicial').textContent = 'Para usuarios existentes, la lectura inicial se administra aquí. No se eliminan lecturas mensuales ni facturas pagadas automáticamente.';
      cargarLecturaInicialEnFormulario(usuario.codigo);
    } else {
      $('notaLecturaInicial').textContent = 'La lectura inicial se registra al crear el usuario (si se indica). Para usuarios sin medidor, no es necesaria.';
      if ($('lecturaInicialActual')) $('lecturaInicialActual').value = 'Sin registro (usuario nuevo)';
      if ($('fechaLecturaInicialActual')) $('fechaLecturaInicialActual').value = '';
      cargarSiguienteCodigo();
    }
    toggleCamposMedidor();
    mostrarSubtabUsuarios('u-registrar');
    setTimeout(() => $('nuevoUsuarioNombre').focus(), 60);
  }
  window.aguaAbrirEdicion = codigo => {
    const u = typeof window.aguaUsuario === 'function' ? window.aguaUsuario(codigo) : null;
    if (u) abrirFormularioUsuario(u);
  };
  window.aguaAbrirNuevoUsuario = () => abrirFormularioUsuario(null);

  $('cancelarUsuario').addEventListener('click', () => {
    limpiarFormularioUsuario();
    mostrarSubtabUsuarios('u-lista');
  });

  $('formUsuario').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('mensajeNuevoUsuario');
    msg.textContent = '';
    const esNuevo = !usuarioEditando;
    const codigo = $('nuevoUsuarioCodigo').value.trim();
    const nombre = $('nuevoUsuarioNombre').value.trim();
    const tieneMedidor = Number($('nuevoUsuarioMedidor').value);
    const tipo = $('nuevoUsuarioTarifa').value;
    if (!nombre) { msg.textContent = 'Escribe el nombre completo del usuario.'; return; }
    if (tipo === 'normal' && tieneMedidor !== 1) {
      msg.textContent = 'La tarifa por consumo (normal) requiere medidor. Cambia el medidor a «Sí» o elige otra tarifa.';
      return;
    }
    const datos = {
      nombre,
      cedula: $('nuevoUsuarioCedula').value.trim() || null,
      telefono: $('nuevoUsuarioTelefono').value.trim() || null,
      direccion: $('nuevoUsuarioDireccion').value.trim() || null,
      comunidad: $('nuevoUsuarioComunidad').value.trim() || null,
      fecha_registro: $('nuevoUsuarioFechaRegistro').value || null,
      tipo_servicio: $('nuevoUsuarioTipoServicio').value || 'Doméstico',
      fecha_conexion: $('nuevoUsuarioFechaConexion').value || null,
      tiene_medidor: tieneMedidor,
      numero_medidor: $('nuevoUsuarioNumeroMedidor').value.trim() || null,
      fecha_instalacion_medidor: $('nuevoUsuarioFechaInstalacion').value || null,
      tipo_tarifa: tipo,
      estado: $('nuevoUsuarioEstado').value,
      inicio_cobro: $('nuevoUsuarioInicio').value || null,
      observaciones: $('nuevoUsuarioObs').value.trim() || null
    };
    if (tipo === 'especial') {
      const valor = $('nuevoUsuarioEspecial').value;
      const n = Number(valor);
      if (valor.trim() === '' || !Number.isFinite(n) || n < 0 || !Number.isSafeInteger(Math.round(n * 100))) {
        msg.textContent = 'Escribe un importe válido para la tarifa especial.';
        return;
      }
      datos.tarifa_especial_centavos = Math.round(n * 100);
    }

    const lecturaInicialVal = $('nuevoUsuarioLecturaInicial').value.trim();
    const fechaLecturaInicial = $('nuevoUsuarioFechaLecturaInicial').value;
    let lecturaInicial = null;
    const tieneOriginal = lecturaInicialOriginal && lecturaInicialOriginal.lectura !== null && lecturaInicialOriginal.lectura !== undefined;
    const cambioInicial = tieneOriginal && (String(lecturaInicialVal) !== String(lecturaInicialOriginal.lectura) || (fechaLecturaInicial || '') !== (lecturaInicialOriginal.fecha_lectura || ''));
    const quiereGuardarInicial = tieneMedidor === 1 && lecturaInicialVal !== '';

    if (quiereGuardarInicial) {
      if (!/^\d+$/.test(lecturaInicialVal)) { msg.textContent = 'La lectura inicial debe ser un número entero positivo o cero.'; return; }
      if (!fechaLecturaInicial) { msg.textContent = 'Indica la fecha de la lectura inicial.'; return; }
      lecturaInicial = { lectura: Number(lecturaInicialVal), fecha: fechaLecturaInicial, cambio: cambioInicial, esNueva: !tieneOriginal };
    } else if (tieneMedidor === 1 && (lecturaInicialVal !== '' || fechaLecturaInicial)) {
      msg.textContent = 'Para guardar lectura inicial debes indicar lectura y fecha.'; return;
    }

    if (!esNuevo && cambioInicial) {
      const motivo = ($('motivoCambioLecturaInicial') ? $('motivoCambioLecturaInicial').value.trim() : '');
      if (!motivo) { msg.textContent = 'Debes indicar el motivo del cambio de lectura inicial.'; return; }
      const ok = window.confirm('Vas a modificar una lectura inicial existente. Se verificará que no genere consumos negativos y las facturas ya emitidas NO se recalcularán automáticamente. ¿Deseas continuar?');
      if (!ok) return;
      lecturaInicial.motivo = motivo;
      lecturaInicial.confirmado_impacto = true;
    }

    const b = $('guardarUsuario');
    b.disabled = true;
    try {
      let d;
      if (esNuevo) {
        if (codigo) datos.codigo = codigo;
        d = await pedir('/api/usuarios', cuerpoJSON('POST', datos));
      } else {
        d = await pedir('/api/usuarios/' + encodeURIComponent(usuarioEditando.codigo), cuerpoJSON('PUT', datos));
      }
      const u = d.usuario;

      // lectura inicial (crear o actualizar con autorización)
      if (lecturaInicial && u && u.codigo) {
        try {
          const payload = { codigo: u.codigo, lectura: lecturaInicial.lectura, fecha: lecturaInicial.fecha };
          if (!esNuevo && lecturaInicial.cambio) {
            payload.permitir_actualizar = true;
            payload.motivo = lecturaInicial.motivo;
            payload.confirmado_impacto = true;
          }
          // en edición, solo enviar si es nueva o cambió
          if (esNuevo || lecturaInicial.esNueva || lecturaInicial.cambio) {
            await pedir('/api/lecturas/inicial', cuerpoJSON('POST', payload));
          }
        } catch (errLect) {
          mostrarAviso(`⚠️ Usuario ${u.codigo} guardado, pero la lectura inicial no se guardó: ${errLect.message}`);
        }
      }

      limpiarFormularioUsuario();
      mostrarSubtabUsuarios('u-lista');
      if (typeof window.aguaRecargarTodo === 'function') await window.aguaRecargarTodo();
      else if (typeof window.aguaRecargarUsuarios === 'function') await window.aguaRecargarUsuarios();
      mostrarAviso(`✅ ${esNuevo ? 'Usuario registrado' : 'Usuario actualizado'}: ${u.codigo} · ${u.nombre}` + (esNuevo && u.tipo_tarifa === 'normal' && !lecturaInicial ? '. Puedes registrar su lectura inicial en Editar usuario.' : ''));
    } catch (err) { msg.textContent = 'Error: ' + err.message; }
    finally { b.disabled = false; }
  });

  window.aguaEsAdmin = esAdmin;
  window.aguaSesion = () => sesion;
  window.aguaPintarPerfil = pintarUsuario;
  window.aguaMostrarAviso = mostrarAviso;
  window.aguaSesion = () => sesion;

  // ---- Arranque ----
  async function arrancar() {
    try {
      sesion = await pedir('/api/auth/estado');
    } catch (err) {
      sesion = { auth_activa: false, autenticado: false, admin: { nombre: 'Administrador local', rol: 'admin' } };
    }
    if (sesion.auth_activa && !sesion.autenticado) { mostrarLogin(); return; }
    document.body.classList.remove('auth-pendiente');
    $('pantallaLogin').classList.add('hidden');
    pintarUsuario();
    aplicarPermisos();
    if (typeof window.aguaRefrescarUI === 'function') window.aguaRefrescarUI(sesion);
    if (esAdmin()) await cargarAdministradores();
    if (typeof window.aguaRecargarUsuarios === 'function') {
      window.aguaRecargarUsuarios().catch(() => {});
    }
  }
  arrancar();
})();

