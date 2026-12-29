(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const on = (el, ev, fn) => { if (el) el.addEventListener(ev, fn); };
  const texto = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const mostrar = (el, si) => { if (el) el.classList.toggle('hidden', !si); };

  function fechaHora(v) {
    if (!v) return '—';
    const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
    if (!m) return String(v);
    return `${m[3]}/${m[2]}/${m[1]}${m[4] ? ' ' + m[4] + ':' + m[5] : ''}`;
  }

  function nombreMes(periodo) {
    const meses = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
    const m = String(periodo || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return 'Diciembre 2026';
    return meses[Number(m[2]) - 1].replace(/^\w/, c => c.toUpperCase()) + ' ' + m[1];
  }

  function cerrarMenus() {
    mostrar($('menuPerfil'), false);
    mostrar($('menuNotif'), false);
    const bp = $('btnPerfil'); if (bp) bp.setAttribute('aria-expanded', 'false');
    const bn = $('btnNotif'); if (bn) bn.setAttribute('aria-expanded', 'false');
  }
  function toggleMenu(menuId, btnId) {
    const menu = $(menuId);
    const btn = $(btnId);
    if (!menu) return;
    const abrir = menu.classList.contains('hidden');
    cerrarMenus();
    mostrar(menu, abrir);
    if (btn) btn.setAttribute('aria-expanded', String(abrir));
  }

  function irATab(tab) {
    const nav = document.querySelector(`.nav-item[data-tab="${tab}"]`);
    if (nav) nav.click();
  }

  // Menús
  on($('btnPerfil'), 'click', e => { e.stopPropagation(); toggleMenu('menuPerfil', 'btnPerfil'); });
  on($('btnNotif'), 'click', e => { e.stopPropagation(); toggleMenu('menuNotif', 'btnNotif'); cargarNotificaciones(); });
  on($('menuPerfil'), 'click', e => e.stopPropagation());
  on($('menuNotif'), 'click', e => e.stopPropagation());
  document.addEventListener('click', cerrarMenus);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrarMenus(); });

  on($('menuIrAdmin'), 'click', () => {
    cerrarMenus();
    const admin = typeof window.aguaEsAdmin === 'function' && window.aguaEsAdmin();
    if (admin) {
      irATab('administradores');
    } else {
      irATab('configuraciones');
    }
  });

  // Búsqueda global -> Usuarios
  const busqueda = $('busquedaGlobal');
  function aplicarBusquedaGlobal() {
    if (!busqueda) return;
    const q = busqueda.value.trim();
    const filtro = $('buscarUsuario');
    if (filtro) {
      filtro.value = q;
      filtro.dispatchEvent(new Event('input', { bubbles: true }));
    }
    irATab('usuarios');
    if (filtro) filtro.focus({ preventScroll: true });
  }
  on(busqueda, 'keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); aplicarBusquedaGlobal(); }
  });
  on(busqueda, 'input', () => {
    const filtro = $('buscarUsuario');
    const activo = document.querySelector('.tab:not(.hidden)');
    if (filtro && activo && activo.id === 'usuarios') {
      filtro.value = busqueda.value;
      filtro.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  // Perfil
  function refrescarPerfil(sesion) {
    const s = sesion || (typeof window.aguaSesion === 'function' ? window.aguaSesion() : {}) || {};
    const a = s.admin || {};
    const nombre = a.nombre || a.usuario || 'Administrador local';
    const usuario = a.usuario ? '@' + a.usuario : (s.auth_activa ? '' : 'sin sesión');
    const rol = a.rol === 'operador' ? 'Operador' : 'Administrador';
    const acceso = s.auth_activa ? fechaHora(a.ultimo_acceso) : '—';
    const estadoSesion = s.auth_activa ? (s.autenticado ? 'Sesión iniciada' : 'Sin iniciar sesión') : 'Acceso local (AGUA_AUTH=0)';
    texto('menuPerfilNombre', nombre);
    texto('menuPerfilUsuario', usuario || 'acceso local');
    texto('menuPerfilRol', rol);
    texto('menuPerfilAcceso', acceso);
    texto('menuPerfilSesion', estadoSesion);
    const irAdmin = $('menuIrAdmin');
    if (irAdmin) irAdmin.textContent = (typeof window.aguaEsAdmin === 'function' && window.aguaEsAdmin()) ? 'Cuentas y contraseñas' : 'Ver configuración';
  }
  function aplicarPermisosInicio(sesion) {
    const admin = !!(sesion && sesion.admin && sesion.admin.rol === 'admin');
    document.querySelectorAll('.acceso-btn[data-ir="facturacion"]').forEach(b => {
      b.classList.toggle('hidden', !admin);
    });
  }
  window.aguaRefrescarUI = function (sesion) {
    refrescarPerfil(sesion);
    aplicarPermisosInicio(sesion);
    cargarNotificaciones();
  };

  // Notificaciones reales
  let notifCache = null;
  async function cargarNotificaciones() {
    const lista = $('notifLista');
    const resumen = $('notifResumen');
    const dot = $('notifDot');
    try {
      const r = await fetch('/api/panel?periodo=2026-12', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const p = await r.json();
      notifCache = p;
      texto('chipPeriodo', nombreMes(p.periodo));
      const items = [];
      if (p.lecturas_pendientes > 0) items.push({ tipo: 'Lecturas', texto: `${p.lecturas_pendientes} lecturas pendientes en ${nombreMes(p.periodo)}.`, tab: 'lecturas' });
      if (p.sin_lectura_inicial > 0) items.push({ tipo: 'Lecturas', texto: `${p.sin_lectura_inicial} medidor(es) sin lectura inicial.`, tab: 'lecturas' });
      if (p.usuarios_con_deuda > 0) items.push({ tipo: 'Cobranza', texto: `${p.usuarios_con_deuda} usuarios con deuda (C$${(p.deuda_total_centavos/100).toLocaleString('es-NI',{minimumFractionDigits:2,maximumFractionDigits:2})}).`, tab: 'historial' });
      if (p.facturas_mes === 0) items.push({ tipo: 'Facturación', texto: `No hay facturas generadas para ${nombreMes(p.periodo)}.`, tab: 'facturacion' });
      if (p.usuarios_suspendidos > 0) items.push({ tipo: 'Servicio', texto: `${p.usuarios_suspendidos} servicio(s) suspendido(s).`, tab: 'suspensiones' });
      if (lista) {
        lista.replaceChildren();
        if (!items.length) {
          const li = document.createElement('li');
          li.className = 'notif-vacio';
          li.textContent = 'No hay avisos pendientes.';
          lista.append(li);
        } else {
          items.forEach(it => {
            const li = document.createElement('li');
            const tipo = document.createElement('span');
            tipo.className = 'notif-tipo';
            tipo.textContent = it.tipo;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'notif-link';
            btn.textContent = it.texto;
            btn.addEventListener('click', () => { cerrarMenus(); irATab(it.tab); });
            li.append(tipo, btn);
            lista.append(li);
          });
        }
      }
      if (resumen) resumen.textContent = items.length ? `${items.length} aviso(s)` : 'Sin avisos pendientes';
      mostrar(dot, items.length > 0);
      // actualizar chip periodo también en panel si existe
      const pm = $('panelMesNombre'); if (pm) pm.textContent = nombreMes(p.periodo).toLowerCase();
    } catch (e) {
      if (resumen) resumen.textContent = 'No se pudieron cargar';
    }
  }

  // Exponer para que otros scripts puedan refrescar
  window.aguaCargarNotificaciones = cargarNotificaciones;

  // Arranque diferido (espera a que admin.js defina sesión)
  let intentos = 0;
  const timer = setInterval(() => {
    intentos++;
    const ses = typeof window.aguaSesion === 'function' ? window.aguaSesion() : null;
    if (ses && ses.admin) {
      refrescarPerfil(ses);
      clearInterval(timer);
    } else if (intentos > 40) {
      refrescarPerfil(null);
      clearInterval(timer);
    }
  }, 250);
  // primera carga de notificaciones
  setTimeout(cargarNotificaciones, 1200);
  // Acceso rápido: nuevo usuario
  on($('accesoNuevoUsuario'), 'click', () => {
    irATab('usuarios');
    const btn = $('btnNuevoUsuario');
    if (btn && !btn.classList.contains('hidden')) {
      if (typeof window.aguaAbrirNuevoUsuario === 'function') window.aguaAbrirNuevoUsuario();
      else setTimeout(() => btn.click(), 120);
    } else {
      const nota = $('accesoRapidoNota');
      if (nota) { nota.textContent = 'Solo un administrador puede registrar nuevos usuarios.'; setTimeout(()=>nota.textContent='', 4000); }
    }
  });
})();
