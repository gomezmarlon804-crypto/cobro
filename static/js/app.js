/* Panel, Usuarios, Lecturas, Historial de deudas y Últimos pagos */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const moneda = n => 'C$' + Number(n || 0).toLocaleString('es-NI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const monedaC = n => moneda((n || 0) / 100);
  const verificado = u => Number(u.medidor_verificado) === 1;
  const conMedidor = u => verificado(u) && Number(u.tiene_medidor) === 1;
  const entero = el => el.value.trim() !== '' && Number.isSafeInteger(Number(el.value)) && Number(el.value) >= 0;
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  function fechaLocal() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function fechaBonita(iso) {
    if (!iso) return '—';
    const [a, m, d] = String(iso).slice(0, 10).split('-');
    return `${d}/${m}/${a.slice(-2)}`;
  }
  function selloImpresion() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function nombreMes(periodo) {
    const [a, m] = String(periodo || '').split('-');
    return `${MESES[Number(m) - 1] || ''} ${a}`.trim();
  }
  function llenar(id, lista, textoVacio = 'Seleccione') {
    const el = $(id);
    if (!el) return;
    const anterior = el.value;
    el.replaceChildren();
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = textoVacio;
    el.append(opt);
    lista.forEach(u => {
      const o = document.createElement('option');
      o.value = u.codigo;
      o.textContent = u.codigo + ' - ' + u.nombre;
      el.append(o);
    });
    if (lista.some(u => u.codigo === anterior)) el.value = anterior;
  }
  async function api(url, options) {
    const r = await fetch(url, { cache: 'no-store', ...options });
    let d;
    try { d = await r.json(); } catch (e) { throw Error('Respuesta inválida del servidor'); }
    if (!r.ok) { const err = Error(d.error || ('HTTP ' + r.status)); err.status = r.status; throw err; }
    return d;
  }

  let usuarios = [];
  let deudas = {};
  let resumenDeudas = { deudores: [], deuda_total_centavos: 0, usuarios_con_deuda: 0 };
  let calculo = null, version = 0, preview = null, historialVersion = 0;
  let paginaUsuarios = 1;
  const POR_PAGINA = 15;

  const tarifaTexto = u => u.tipo_tarifa === 'normal' ? 'Por consumo' : u.tipo_tarifa === 'minima' ? 'Cuota fija C$170' : u.tipo_tarifa === 'especial' ? 'Especial ' + monedaC(u.tarifa_especial_centavos || 0) : 'Exento';
  function badgeEstado(e) {
    const s = document.createElement('span');
    s.className = 'badge ' + (e === 'activo' ? 'badge-pagado' : e === 'suspendido' ? 'badge-pendiente' : 'badge-neutro');
    s.textContent = e === 'activo' ? 'Activo' : e === 'suspendido' ? 'Suspendido' : 'Inactivo';
    return s;
  }
  function celdaTexto(valor, clase) {
    const td = document.createElement('td');
    if (clase) td.className = clase;
    td.textContent = valor;
    return td;
  }

  // ------------------------------------------------------------------
  // Usuarios
  // ------------------------------------------------------------------
  function usuariosFiltrados() {
    const q = ($('buscarUsuario').value || '').trim().toLocaleLowerCase('es');
    const estado = $('filtroEstadoUsuarios') ? $('filtroEstadoUsuarios').value : '';
    const comunidad = $('filtroComunidad') ? $('filtroComunidad').value : '';
    const medidor = $('filtroMedidor') ? $('filtroMedidor').value : '';
    const orden = $('ordenUsuarios') ? $('ordenUsuarios').value : 'codigo';
    let lista = usuarios.filter(u => {
      const coincide = (u.codigo + ' ' + u.nombre).toLocaleLowerCase('es').includes(q);
      const okEstado = !estado || (u.estado || 'activo') === estado;
      const okComunidad = !comunidad || (u.comunidad || '') === comunidad;
      const okMedidor = !medidor || String(Number(u.tiene_medidor)) === medidor;
      return coincide && okEstado && okComunidad && okMedidor;
    });
    lista.sort((a,b) => {
      if (orden === 'nombre') return (a.nombre||'').localeCompare(b.nombre||'', 'es') || (a.codigo||'').localeCompare(b.codigo||'', 'es');
      return (a.codigo||'').localeCompare(b.codigo||'', 'es', { numeric: true });
    });
    return lista;
  }

  function poblarFiltroComunidad() {
    const sel = $('filtroComunidad');
    if (!sel) return;
    const actual = sel.value;
    const comunidades = [...new Set(usuarios.map(u => (u.comunidad || '').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'es'));
    sel.replaceChildren();
    const opt0 = document.createElement('option'); opt0.value=''; opt0.textContent='Todas las comunidades'; sel.append(opt0);
    comunidades.forEach(c => { const o=document.createElement('option'); o.value=c; o.textContent=c; sel.append(o); });
    if (comunidades.includes(actual)) sel.value = actual;
  }

  function pintarUsuarios() {
    const lista = usuariosFiltrados();
    const totalPaginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
    if (paginaUsuarios > totalPaginas) paginaUsuarios = totalPaginas;
    if (paginaUsuarios < 1) paginaUsuarios = 1;
    const inicio = (paginaUsuarios - 1) * POR_PAGINA;
    const pagina = lista.slice(inicio, inicio + POR_PAGINA);
    const tbody = $('tablaUsuarios');
    tbody.replaceChildren();
    if (!pagina.length) {
      const tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 8; td.className = 'muted'; td.textContent = 'No hay usuarios que coincidan con los filtros.';
      tr.append(td); tbody.append(tr);
    }
    const puedeEditar = typeof window.aguaEsAdmin === 'function' ? window.aguaEsAdmin() : true;
    pagina.forEach(u => {
      const tr = document.createElement('tr');
      const tdCod = document.createElement('td');
      const spanCod = document.createElement('span');
      spanCod.className = 'etiqueta-codigo'; spanCod.textContent = u.codigo; tdCod.append(spanCod); tr.append(tdCod);
      tr.append(celdaTexto(u.nombre || '—'));
      tr.append(celdaTexto(u.comunidad || '—'));
      tr.append(celdaTexto(u.telefono || '—'));
      tr.append(celdaTexto(u.tipo_servicio || '—'));
      tr.append(celdaTexto(conMedidor(u) ? 'Sí' : 'No'));
      const tdEst = document.createElement('td'); tdEst.append(badgeEstado(u.estado || 'activo')); tr.append(tdEst);
      const tdAcc = document.createElement('td'), cont = document.createElement('div');
      cont.className = 'acciones-fila';
      const bExp = document.createElement('button');
      bExp.type = 'button'; bExp.className = 'btnPeque secundario'; bExp.textContent = 'Ver expediente';
      bExp.addEventListener('click', () => { if (typeof window.aguaAbrirExpediente === 'function') window.aguaAbrirExpediente(u.codigo); });
      cont.append(bExp);
      if (puedeEditar) {
        const bEdit = document.createElement('button');
        bEdit.type = 'button'; bEdit.className = 'btnPeque secundario'; bEdit.textContent = 'Editar';
        bEdit.addEventListener('click', () => { if (typeof window.aguaAbrirEdicion === 'function') window.aguaAbrirEdicion(u.codigo); });
                cont.append(bEdit);
      }
      tdAcc.append(cont); tr.append(tdAcc);
      tbody.append(tr);
    });
    set('estadoLista', `${lista.length} ${lista.length === 1 ? 'usuario encontrado' : 'usuarios encontrados'} de ${usuarios.length} registrados`);
    set('infoPagina', `Página ${paginaUsuarios} de ${totalPaginas} · ${lista.length} ${lista.length === 1 ? 'resultado' : 'resultados'}`);
    $('paginaAnterior').disabled = paginaUsuarios <= 1;
    $('paginaSiguiente').disabled = paginaUsuarios >= totalPaginas;
  }
  async function cargarUsuarios() {
    const [lista, resDeudas] = await Promise.all([api('/api/usuarios'), api('/api/deudas')]);
    usuarios = lista;
    resumenDeudas = resDeudas;
    deudas = {};
    (resDeudas.deudores || []).forEach(d => { deudas[d.codigo] = d.deuda_total_centavos; });
    llenar('usuarioLecturaMensual', usuarios.filter(conMedidor));
    llenar('historialUsuario', usuarios);
    llenar('recUsuario', usuarios, 'Selecciona usuario');
    llenar('expedienteUsuario', usuarios, 'Selecciona usuario');
    llenar('histLecturaUsuario', usuarios, 'Todos los usuarios');
    poblarFiltroComunidad();
    pintarUsuarios();
    pintarDeudores();
  }

  // ------------------------------------------------------------------
  // Panel
  // ------------------------------------------------------------------
  async function cargarPanel() {
    const d = await api('/api/inicio');
    const mesNombre = nombreMes(d.periodo);

    // Fecha
    const ahora = new Date();
    const fechaTxt = ahora.toLocaleDateString('es-NI', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    set('inicioFecha', fechaTxt.charAt(0).toUpperCase() + fechaTxt.slice(1) + ' · Datos en tiempo real desde SQLite');
    set('inicioPeriodoChip', mesNombre);
    set('panelMesNombre', mesNombre);

    // 11 tarjetas
    set('panelUsuariosTotal', String(d.usuarios_total));
    set('panelActivos', String(d.usuarios_activos));
    set('panelActivosSub', `${d.usuarios_activos} de ${d.usuarios_total} usuarios con servicio activo`);
    set('panelSuspendidos', String(d.usuarios_suspendidos));
    set('panelSuspendidosSub', d.usuarios_suspendidos === 1 ? '1 usuario con servicio suspendido' : `${d.usuarios_suspendidos} usuarios con servicio suspendido`);
    set('panelFacturasMes', String(d.facturas_mes));
    set('panelFacturadoSub', `${d.facturas_mes} factura(s) generadas en ${mesNombre.toLowerCase()}`);
    set('panelFacturasPagadas', String(d.facturas_mes_pagadas));
    set('panelFacturasPendientes', String(d.facturas_mes_pendientes));
    set('panelFacturasPendientesSub', d.facturas_mes_parciales > 0 ? `${d.facturas_mes_pendientes} con saldo (incluye abonos parciales)` : 'Con saldo pendiente');
    set('panelFacturado', monedaC(d.facturado_mes_centavos));
    set('panelFacturadoMesSub', `Monto facturado en ${mesNombre.toLowerCase()}`);
    set('panelRecaudado', monedaC(d.pagos_mes_centavos));
    set('panelRecaudadoSub', `${d.pagos_mes_cantidad} pago(s) recibido(s) en el mes`);
    set('panelDeuda', monedaC(d.deuda_total_centavos));
    set('panelDeudaSub', `${d.usuarios_con_deuda} usuarios con saldo pendiente`);
    set('panelGastos', monedaC(d.gastos_mes_centavos || 0));
    set('panelGastosSub', d.tiene_gastos ? 'Gastos registrados en el mes' : 'Sin registros de gastos');
    set('panelSaldoCaja', monedaC(d.saldo_caja_centavos || 0));
    set('panelSaldoCajaSub', d.tiene_gastos ? 'Ingresos − gastos del mes' : 'Ingresos del mes (sin gastos registrados)');
    set('panelCuentas', String(d.cuentas_activas));
    set('panelCuentasSub', 'cuentas de acceso activas');

    // Historial resumen
    set('historialPagosMes', monedaC(d.pagos_mes_centavos));
    set('historialPagosMesSub', `${d.pagos_mes_cantidad} pago(s) en ${mesNombre}`);

    // Lecturas
    const base = d.lecturas_mes + d.lecturas_pendientes + d.sin_lectura_inicial;
    const pct = base ? Math.round(d.lecturas_mes / base * 100) : 0;
    const barra = $('panelProgreso');
    if (barra) barra.style.width = pct + '%';
    set('panelLecturas', String(d.lecturas_pendientes));
    set('panelLecturasSub', `${d.sin_lectura_inicial} sin lectura inicial · ${d.lecturas_mes} registrada(s) este mes`);
    set('panelLecturasTexto', `Periodo ${mesNombre}`);
    set('panelProgresoTexto', `${d.lecturas_mes} de ${base} medidores con lectura registrada en ${mesNombre} (${pct}%)`);

    // Deudores principales
    try {
      const deudasResp = await api('/api/deudas');
      resumenDeudas = deudasResp;
      const top = (deudasResp.deudores || []).slice(0, 6);
      const tb = $('panelDeudores');
      tb.replaceChildren();
      if (!top.length) {
        const tr = document.createElement('tr'), td = document.createElement('td');
        td.colSpan = 4; td.className = 'muted'; td.textContent = 'No hay deudas pendientes.';
        tr.append(td); tb.append(tr);
      }
      top.forEach(x => {
        const tr = document.createElement('tr');
        tr.className = 'row-click'; tr.tabIndex = 0;
        const tdCod = document.createElement('td');
        const sp = document.createElement('span'); sp.className = 'etiqueta-codigo'; sp.textContent = x.codigo; tdCod.append(sp); tr.append(tdCod);
        tr.append(celdaTexto(x.nombre));
        tr.append(celdaTexto(String(x.meses_pendientes)));
        tr.append(celdaTexto(monedaC(x.deuda_total_centavos), 'col-num deuda'));
        const abrir = () => window.aguaAbrirHistorial(x.codigo);
        tr.addEventListener('click', abrir);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } });
        tb.append(tr);
      });
    } catch (e) { /* deudores no críticos */ }

    // Pendientes de lectura
    try {
      const l = await api('/api/lecturas/pendientes?periodo=' + encodeURIComponent(d.periodo));
      const pendientes = l.medidores.filter(x => x.estado_lectura === 'pendiente' || x.estado_lectura === 'sin_inicial');
      const ul = $('panelPendientes');
      ul.replaceChildren();
      if (!pendientes.length) {
        const li = document.createElement('li');
        li.textContent = 'No hay lecturas pendientes en el periodo.';
        ul.append(li);
      }
      pendientes.slice(0, 6).forEach(x => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = `${x.codigo} · ${x.nombre}`;
        b.addEventListener('click', () => window.aguaAbrirLectura(x.codigo));
        const badge = document.createElement('span');
        badge.className = 'badge ' + (x.estado_lectura === 'sin_inicial' ? 'badge-parcial' : 'badge-pendiente');
        badge.textContent = x.estado_lectura === 'sin_inicial' ? 'Falta inicial' : 'Pendiente';
        li.append(b, badge); ul.append(li);
      });
      if (pendientes.length > 6) {
        const li = document.createElement('li');
        li.className = 'texto-pequeno';
        li.textContent = `Y ${pendientes.length - 6} medidor(es) más en la sección Lecturas.`;
        ul.append(li);
      }
    } catch (e) { /* no crítico */ }

    renderGraficosInicio(d.graficos || {});
  }

  function mesCorto(ym) {
    const m = String(ym || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return ym || '';
    const noms = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
    return noms[Number(m[2]) - 1] + ' ' + m[1].slice(2);
  }
  function fmtCordobaCorto(centavos) {
    const n = (centavos || 0) / 100;
    if (n >= 1000000) return 'C$' + (n/1000000).toFixed(1) + 'M';
    if (n >= 1000) return 'C$' + (n/1000).toFixed(n >= 10000 ? 0 : 1) + 'k';
    return 'C$' + n.toFixed(0);
  }
  function graficoVacio(el, msg) {
    if (!el) return;
    el.innerHTML = '<p class="muted grafico-vacio">' + msg + '</p>';
  }
  function renderBarras(el, items, valorFn, color, valorFmt) {
    if (!el) return;
    const vals = items.map(valorFn);
    const max = Math.max(...vals, 1);
    if (!items.length || vals.every(v => v === 0)) { graficoVacio(el, 'Sin registros para mostrar.'); return; }
    const w = 100, h = 260, padL = 13, padR = 2, padT = 10, padB = 28, innerW = w - padL - padR, innerH = h - padT - padB;
    const barW = innerW / items.length;
    let svg = `<svg class="grafico-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Gráfico de barras">`;
    // grid lines
    for (let i = 0; i <= 4; i++) {
      const y = padT + innerH - (innerH * i / 4);
      const val = max * i / 4;
      svg += `<line x1="${padL}" y1="${y}" x2="${w-padR}" y2="${y}" stroke="currentColor" stroke-opacity=".12" stroke-width=".3"/>`;
      svg += `<text x="${padL-1}" y="${y+1.2}" font-size="3.2" text-anchor="end" fill="currentColor" opacity=".55">${valorFmt(val)}</text>`;
    }
    items.forEach((it, i) => {
      const v = valorFn(it);
      const bh = (v / max) * innerH;
      const x = padL + i * barW + barW * 0.15;
      const bw = barW * 0.7;
      const y = padT + innerH - bh;
      svg += `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(bh,0)}" rx="1" fill="${color}" opacity=".88"><title>${mesCorto(it.mes)}: ${valorFmt(v)}</title></rect>`;
      if (items.length <= 12) svg += `<text x="${x + bw/2}" y="${h-6}" font-size="2.8" text-anchor="middle" fill="currentColor" opacity=".7">${mesCorto(it.mes).replace(' ','\n').split('\n')[0]}</text><text x="${x + bw/2}" y="${h-2.5}" font-size="2.5" text-anchor="middle" fill="currentColor" opacity=".55">${(mesCorto(it.mes).split(' ')[1]||'')}</text>`;
    });
    svg += '</svg>';
    el.innerHTML = svg;
  }
  function renderBarrasAgrupadas(el, items, aFn, bFn, aColor, bColor, aFmt) {
    if (!el) return;
    const max = Math.max(...items.map(aFn), ...items.map(bFn), 1);
    if (!items.length || (items.every(i => aFn(i) === 0) && items.every(i => bFn(i) === 0))) { graficoVacio(el, 'Sin registros para comparar.'); return; }
    const w = 100, h = 260, padL = 13, padR = 2, padT = 10, padB = 28, innerW = w - padL - padR, innerH = h - padT - padB;
    const groupW = innerW / items.length;
    let svg = `<svg class="grafico-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Gráfico comparativo">`;
    for (let i = 0; i <= 4; i++) {
      const y = padT + innerH - (innerH * i / 4);
      const val = max * i / 4;
      svg += `<line x1="${padL}" y1="${y}" x2="${w-padR}" y2="${y}" stroke="currentColor" stroke-opacity=".12" stroke-width=".3"/>`;
      svg += `<text x="${padL-1}" y="${y+1.2}" font-size="3.2" text-anchor="end" fill="currentColor" opacity=".55">${aFmt(val)}</text>`;
    }
    items.forEach((it, i) => {
      const av = aFn(it), bv = bFn(it);
      const ah = (av/max)*innerH, bh = (bv/max)*innerH;
      const gx = padL + i*groupW + groupW*0.15;
      const bw = groupW*0.3;
      svg += `<rect x="${gx}" y="${padT+innerH-ah}" width="${bw}" height="${Math.max(ah,0)}" rx="1" fill="${aColor}" opacity=".88"><title>${mesCorto(it.mes)} ingresos: ${aFmt(av)}</title></rect>`;
      svg += `<rect x="${gx+bw+groupW*0.05}" y="${padT+innerH-bh}" width="${bw}" height="${Math.max(bh,0)}" rx="1" fill="${bColor}" opacity=".75"><title>${mesCorto(it.mes)} gastos: ${aFmt(bv)}</title></rect>`;
      svg += `<text x="${gx+bw}" y="${h-6}" font-size="2.7" text-anchor="middle" fill="currentColor" opacity=".7">${mesCorto(it.mes).split(' ')[0]}</text><text x="${gx+bw}" y="${h-2.5}" font-size="2.4" text-anchor="middle" fill="currentColor" opacity=".55">${(mesCorto(it.mes).split(' ')[1]||'')}</text>`;
    });
    svg += '</svg>';
    el.innerHTML = svg;
  }
  function renderDona(el, leyendaEl, datos) {
    if (!el) return;
    const total = datos.reduce((s,d) => s + d.valor, 0);
    if (!total) { graficoVacio(el, 'Sin usuarios registrados.'); if (leyendaEl) leyendaEl.innerHTML=''; return; }
    const cx=50, cy=50, r=34, sw=14;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    let paths = '';
    datos.forEach(d => {
      const frac = d.valor / total;
      const dash = frac * circ;
      paths += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${d.color}" stroke-width="${sw}" stroke-dasharray="${dash} ${circ-dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"><title>${d.label}: ${d.valor}</title></circle>`;
      offset += dash;
    });
    el.innerHTML = `<svg class="grafico-svg" viewBox="0 0 100 100" role="img" aria-label="Distribución de usuarios" style="max-width:260px;margin:0 auto">
      ${paths}
      <text x="${cx}" y="${cy-2}" text-anchor="middle" font-size="10" font-weight="700" fill="currentColor">${total}</text>
      <text x="${cx}" y="${cy+6}" text-anchor="middle" font-size="4.2" fill="currentColor" opacity=".7">usuarios</text>
    </svg>`;
    if (leyendaEl) {
      leyendaEl.innerHTML = datos.map(d => `<span><i class="leyenda-dot" style="background:${d.color}"></i>${d.label}: <strong>${d.valor}</strong></span>`).join('');
    }
  }
  function renderGraficosInicio(g) {
    renderBarras($('graficoRecaudacion'), (g.recaudacion_12_meses||[]), x => (x.total_centavos||0)/100, '#0e7490', v => fmtCordobaCorto(v*100));
    // consumo: valor en m3
    const consumo = g.consumo_12_meses || [];
    const elC = $('graficoConsumo');
    if (!consumo.length || consumo.every(x => !x.consumo_m3)) graficoVacio(elC, 'Sin lecturas registradas para mostrar consumo.');
    else renderBarras(elC, consumo, x => Number(x.consumo_m3||0), '#16a34a', v => (v >= 1000 ? (v/1000).toFixed(1)+'k' : String(Math.round(v))) + ' m³');
    renderBarrasAgrupadas($('graficoIngresosGastos'), (g.ingresos_gastos_12_meses||[]), x => (x.ingresos_centavos||0)/100, x => (x.gastos_centavos||0)/100, '#0e7490', '#94a3b8', v => fmtCordobaCorto(v*100));
    const ue = g.usuarios_estado || {activos:0,suspendidos:0,inactivos:0};
    renderDona($('graficoUsuarios'), $('leyendaUsuarios'), [
      { label: 'Activos', valor: ue.activos||0, color: '#16a34a' },
      { label: 'Suspendidos', valor: ue.suspendidos||0, color: '#dc2626' },
      { label: 'Inactivos', valor: ue.inactivos||0, color: '#94a3b8' },
    ]);
  }

  function pintarDeudores() {
    const q = ($('buscarDeudor')?.value || '').trim().toLowerCase();
    const deudores = (resumenDeudas.deudores || []).filter(d => {
      if (!q) return true;
      return (d.codigo || '').toLowerCase().includes(q) || (d.nombre || '').toLowerCase().includes(q);
    });
    set('historialCartera', monedaC(resumenDeudas.deuda_total_centavos || 0));
    set('historialCarteraSub', `${resumenDeudas.usuarios_con_deuda || 0} usuario(s) con saldo pendiente`);
    set('historialDeudores', String(resumenDeudas.usuarios_con_deuda || 0));
    set('historialDeudoresSub', deudores.length !== (resumenDeudas.deudores || []).length ? `${deudores.length} mostrado(s) por filtro` : 'Con deuda de servicio o derecho');
    const tb = $('tablaDeudores');
    if (!tb) return;
    tb.replaceChildren();
    if (!deudores.length) {
      const tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 6; td.className = 'muted';
      td.textContent = (resumenDeudas.deudores || []).length ? 'No hay resultados para la búsqueda.' : 'No hay usuarios con deuda pendiente.';
      tr.append(td); tb.append(tr);
      return;
    }
    deudores.forEach(d => {
      const tr = document.createElement('tr');
      tr.className = 'row-click'; tr.tabIndex = 0;
      const tdCod = document.createElement('td');
      const sp = document.createElement('span'); sp.className = 'etiqueta-codigo'; sp.textContent = d.codigo; tdCod.append(sp); tr.append(tdCod);
      tr.append(celdaTexto(d.nombre));
      const tdEstado = document.createElement('td');
      const badge = document.createElement('span');
      const estado = (d.estado || '').toLowerCase();
      badge.className = 'badge ' + (estado === 'suspendido' ? 'badge-pendiente' : estado === 'inactivo' ? 'badge-nota' : 'badge-pagado');
      badge.textContent = estado ? estado.charAt(0).toUpperCase() + estado.slice(1) : '—';
      tdEstado.append(badge); tr.append(tdEstado);
      tr.append(celdaTexto(String(d.meses_pendientes)));
      tr.append(celdaTexto(monedaC(d.deuda_total_centavos), 'col-num deuda'));
      const tdAcc = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'secundario btnPeque'; btn.textContent = 'Ver detalle';
      tdAcc.append(btn); tr.append(tdAcc);
      const abrir = () => { if (typeof window.aguaAbrirHistorial === 'function') window.aguaAbrirHistorial(d.codigo); };
      btn.addEventListener('click', e => { e.stopPropagation(); abrir(); });
      tr.addEventListener('click', abrir);
      tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } });
      tb.append(tr);
    });
  }

  async function cargarDeudas() {
    const d = await api('/api/deudas');
    resumenDeudas = d;
    deudas = {};
    (d.deudores || []).forEach(x => { deudas[x.codigo] = x.deuda_total_centavos; });
    pintarDeudores();
    pintarUsuarios();
  }
  function claseEstado(estado) {
    return estado === 'PAGADO' ? 'badge-pagado' : estado === 'PENDIENTE' ? 'badge-pendiente' : estado === 'PARCIAL' ? 'badge-parcial' : 'badge-nota';
  }
  function pintarHistorial(d) {
    const r = d.resumen;
    $('panelHistorial').classList.remove('hidden');
    set('historialTitulo', `${d.usuario.codigo} · ${d.usuario.nombre}`);
    set('historialFacturado', monedaC(r.facturado_centavos));
    set('historialPagado', monedaC(r.pagado_centavos));
    set('historialPendiente', monedaC(r.deuda_total_centavos));
    set('historialMesesPendientes', String(r.meses_pendientes));
    set('historialResumenTexto', `Servicio de agua: ${r.meses_pagados} ${r.meses_pagados === 1 ? 'mes pagado' : 'meses pagados'} y ${r.meses_pendientes} ${r.meses_pendientes === 1 ? 'mes pendiente' : 'meses pendientes'} · Notas históricas: ${r.notas}`);
    const der = $('historialDerecho');
    if (d.derecho) {
      der.classList.remove('hidden');
      der.textContent = `Derecho de agua potable: total ${monedaC(d.derecho.total_centavos)} · pagado ${monedaC(d.derecho.pagado_centavos)} · saldo ${monedaC(d.derecho.saldo_centavos)} (${d.derecho.estado}).`;
    } else {
      der.classList.add('hidden');
      der.textContent = '';
    }
    const tbody = $('tablaHistorial');
    tbody.replaceChildren();
    if (!d.movimientos.length) {
      const tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 8;
      td.textContent = 'Este usuario no tiene movimientos registrados.';
      tr.append(td);
      tbody.append(tr);
    }
    d.movimientos.forEach(m => {
      const tr = document.createElement('tr');
      if (m.tipo === 'nota') tr.className = 'fila-nota';
      const sinFactura = m.tipo === 'nota';
      [m.periodo, sinFactura ? '—' : monedaC(m.importe_centavos), sinFactura ? '—' : monedaC(m.pagado_centavos), sinFactura ? '—' : monedaC(m.saldo_centavos)].forEach(v => {
        const td = document.createElement('td');
        td.textContent = v;
        tr.append(td);
      });
      const tdEstado = document.createElement('td'), span = document.createElement('span');
      span.className = 'badge ' + claseEstado(m.estado);
      span.textContent = m.estado === 'NOTA' ? 'NOTA HISTÓRICA' : m.estado;
      tdEstado.append(span);
      tr.append(tdEstado);
      const tdFecha = document.createElement('td');
      tdFecha.textContent = m.fecha_pago ? fechaBonita(m.fecha_pago.slice(0, 10)) : '—';
      tr.append(tdFecha);
      const tdNota = document.createElement('td');
      tdNota.textContent = m.nota || '—';
      tr.append(tdNota);
      const tdAccion = document.createElement('td');
      if (m.factura_id != null) {
        const acciones = document.createElement('div');
        acciones.className = 'acciones-fila';
        if (m.saldo_centavos > 0) {
          const bPagar = document.createElement('button');
          bPagar.type = 'button';
          bPagar.className = 'btnPeque';
          bPagar.textContent = 'Pagar';
          bPagar.title = `Registrar pago del periodo ${m.periodo}`;
          bPagar.dataset.pagarCodigo = d.usuario.codigo;
          bPagar.dataset.pagarPeriodo = m.periodo;
          acciones.append(bPagar);
        }
        const bAviso = document.createElement('button');
        bAviso.type = 'button';
        bAviso.className = 'btnPeque secundario';
        bAviso.textContent = 'Aviso';
        bAviso.title = `Imprimir aviso de cobro del periodo ${m.periodo}`;
        bAviso.dataset.avisoCodigo = d.usuario.codigo;
        bAviso.dataset.avisoPeriodo = m.periodo;
        acciones.append(bAviso);
        tdAccion.append(acciones);
      } else {
        tdAccion.textContent = '—';
      }
      tr.append(tdAccion);
      tbody.append(tr);
    });
  }
  async function consultarHistorial() {
    const codigo = $('historialUsuario').value, panel = $('panelHistorial'), v = ++historialVersion;
    if (!codigo) {
      panel.classList.add('hidden');
      set('estadoHistorial', 'Selecciona un usuario.');
      return;
    }
    set('estadoHistorial', 'Cargando historial...');
    try {
      const d = await api('/api/usuarios/' + encodeURIComponent(codigo) + '/historial');
      if (v !== historialVersion) return;
      pintarHistorial(d);
      set('estadoHistorial', 'Historial actualizado.');
    } catch (e) {
      if (v !== historialVersion) return;
      panel.classList.add('hidden');
      set('estadoHistorial', 'Error: ' + e.message);
    }
  }

  // ------------------------------------------------------------------
  // Lecturas
  // ------------------------------------------------------------------
  function sincronizarUsuarioLectura() {
    const sel = $('usuarioLecturaMensual');
    const codigo = sel ? sel.value : '';
    const u = usuarios.find(x => x.codigo === codigo);
    if ($('lecturaCodigo')) $('lecturaCodigo').value = u ? u.codigo : '';
    if ($('lecturaNombre')) $('lecturaNombre').value = u ? (u.nombre || '') : '';
    if ($('lecturaComunidad')) $('lecturaComunidad').value = u ? (u.comunidad || '') : '';
  }
  function periodoDesdeMesAnio() {
    const mes = $('lecturaMes') ? $('lecturaMes').value : '';
    const anio = $('lecturaAnio') ? String($('lecturaAnio').value || '').padStart(4,'0') : '';
    return (anio && mes) ? `${anio}-${mes}` : '';
  }
  function syncMesAnioDesdePeriodo(periodo) {
    if (!periodo || periodo.length < 7) return;
    if ($('lecturaAnio')) $('lecturaAnio').value = periodo.slice(0,4);
    if ($('lecturaMes')) $('lecturaMes').value = periodo.slice(5,7);
  }

  function invalidar() {
    version++; calculo = null; preview = null;
    $('guardarLecturaMensual').disabled = true;
    $('imprimirVista').disabled = true;
  }
  async function ultima() {
    const v = ++version;
    calculo = null; preview = null;
    $('guardarLecturaMensual').disabled = true;
    $('imprimirVista').disabled = true;
    $('lecturaAnteriorMensual').value = '';
    if ($('lecturaConsumo')) $('lecturaConsumo').value = '';
    set('resultadoLecturaMensual', '');
    sincronizarUsuarioLectura();
    const codigo = $('usuarioLecturaMensual').value;
    if (!codigo) return;
    try {
      const d = await api('/api/lecturas/ultima/' + encodeURIComponent(codigo));
      if (v !== version) return;
      if (d.lectura === null || d.lectura === undefined) {
        set('resultadoLecturaMensual', 'Este usuario no tiene lectura inicial. Regístrala en Usuarios > Editar usuario.');
        return;
      }
      $('lecturaAnteriorMensual').value = d.lectura;
      set('resultadoLecturaMensual', 'Última lectura: ' + (d.lectura ?? '—') + ' (' + fechaBonita(d.fecha_lectura) + ').');
    } catch (e) {
      if (v === version) set('resultadoLecturaMensual', 'Error: ' + e.message);
    }
  }
  let lecturasPendientesCache = [];

  function mostrarSubtabLecturas(id) {
    document.querySelectorAll('#lecturas .subtab').forEach(el => el.classList.add('hidden'));
    const el = $(id); if (el) el.classList.remove('hidden');
    document.querySelectorAll('#lecturas [data-subtab]').forEach(btn => btn.classList.toggle('activo', btn.dataset.subtab === id));
  }
  document.querySelectorAll('#lecturas [data-subtab]').forEach(btn => {
    btn.addEventListener('click', () => {
      mostrarSubtabLecturas(btn.dataset.subtab);
      if (btn.dataset.subtab === 'l-historial') cargarHistorialLecturas().catch(()=>{});
      if (btn.dataset.subtab === 'l-pendientes') cargarLecturasPendientes().catch(()=>{});
    });
  });

  function poblarFiltroComunidadLectura() {
    const sel = $('filtroComunidadLectura'); if (!sel) return;
    const actual = sel.value;
    const comunidades = [...new Set(lecturasPendientesCache.map(m => (m.comunidad || '').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'es'));
    sel.replaceChildren();
    const o0=document.createElement('option'); o0.value=''; o0.textContent='Todas las comunidades'; sel.append(o0);
    comunidades.forEach(c=>{ const o=document.createElement('option'); o.value=c; o.textContent=c; sel.append(o); });
    if (comunidades.includes(actual)) sel.value = actual;
  }

  function pintarLecturasPendientes() {
    const q = (($('buscarLecturaPendiente')||{}).value || '').trim().toLocaleLowerCase('es');
    const comunidad = (($('filtroComunidadLectura')||{}).value || '');
    const estado = (($('filtroEstadoLectura')||{}).value || '');
    const etiquetas = {
      registrada: ['Registrada', 'badge-pagado'],
      pendiente: ['Pendiente', 'badge-pendiente'],
      sin_inicial: ['Falta lectura inicial', 'badge-parcial'],
      opcional: ['Cobro fijo', 'badge-nota'],
      inactivo: ['Inactivo', 'badge-neutro']
    };
    const lista = lecturasPendientesCache.filter(m => {
      const txt = ((m.codigo||'') + ' ' + (m.nombre||'')).toLocaleLowerCase('es');
      return (!q || txt.includes(q)) && (!comunidad || (m.comunidad||'')===comunidad) && (!estado || m.estado_lectura===estado);
    });
    const tbody = $('tablaLecturasPendientes');
    tbody.replaceChildren();
    if (!lista.length) {
      const tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 8; td.className = 'muted'; td.textContent = 'No hay medidores que coincidan con los filtros.';
      tr.append(td); tbody.append(tr); return;
    }
    lista.forEach(m => {
      const tr = document.createElement('tr');
      const tdCod = document.createElement('td');
      const sp = document.createElement('span'); sp.className = 'etiqueta-codigo'; sp.textContent = m.codigo; tdCod.append(sp); tr.append(tdCod);
      tr.append(celdaTexto(m.nombre));
      tr.append(celdaTexto(m.comunidad || '—'));
      tr.append(celdaTexto(m.ultima_lectura != null ? String(m.ultima_lectura) + ' m³' : '—'));
      tr.append(celdaTexto(fechaBonita(m.fecha_ultima)));
      tr.append(celdaTexto(m.lectura_periodo != null ? String(m.lectura_periodo) + ' m³' : '—'));
      const tdEst = document.createElement('td');
      const et = etiquetas[m.estado_lectura] || [m.estado_lectura, 'badge-neutro'];
      const badge = document.createElement('span'); badge.className = 'badge ' + et[1]; badge.textContent = et[0];
      tdEst.append(badge); tr.append(tdEst);
      const tdAcc = document.createElement('td');
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btnPeque secundario';
      if (m.estado_lectura === 'sin_inicial') b.textContent = 'Ver usuario';
      else if (m.estado_lectura === 'registrada') b.textContent = 'Ver';
      else b.textContent = 'Registrar';
      b.addEventListener('click', () => {
        if (m.estado_lectura === 'sin_inicial') {
          if (typeof window.aguaAbrirEdicion === 'function') { window.aguaAbrirEdicion(m.codigo); }
          else { alert('Registra la lectura inicial en Usuarios > Editar usuario.'); }
        } else {
          mostrarSubtabLecturas('l-registrar');
          if ($('usuarioLecturaMensual')) {
            $('usuarioLecturaMensual').value = m.codigo;
            sincronizarUsuarioLectura();
            ultima().then(() => { const inp = $('lecturaActualMensual'); if (inp) inp.focus(); });
          }
        }
      });
      tdAcc.append(b); tr.append(tdAcc);
      tbody.append(tr);
    });
  }

  async function cargarLecturasPendientes() {
    const periodoEl = $('periodoLecturasTabla');
    const mes = $('lecturaMes') ? $('lecturaMes').value : '';
    const anio = $('lecturaAnio') ? $('lecturaAnio').value : '';
    if (periodoEl && !periodoEl.value) periodoEl.value = (anio && mes) ? (anio + '-' + mes) : fechaLocal().slice(0, 7);
    const periodo = periodoEl ? periodoEl.value : '';
    if (!periodo) return;
    const d = await api('/api/lecturas/pendientes?periodo=' + encodeURIComponent(periodo));
    lecturasPendientesCache = d.medidores || [];
    const r = d.resumen || {};
    set('resumenLecturasTabla', `Periodo ${nombreMes(periodo)}: ${r.total || 0} medidores · ${r.registradas || 0} registradas · ${r.pendientes || 0} pendientes · ${r.sin_inicial || 0} sin lectura inicial · ${r.porcentaje_avance || 0}% de avance`);
    set('lecTotal', String(r.total || 0));
    set('lecRegistradas', String(r.registradas || 0));
    set('lecPendientes', String(r.pendientes || 0));
    set('lecAvance', String((r.porcentaje_avance || 0)) + '%');
    poblarFiltroComunidadLectura();
    pintarLecturasPendientes();
  }

  // ------------------------------------------------------------------
  // Últimos pagos
  // ------------------------------------------------------------------
  async function cargarPagosRecientes() {
    const pagos = await api('/api/recibos/recientes?limite=15');
    const tbody = $('tablaPagosRecientes');
    tbody.replaceChildren();
    if (!pagos.length) {
      const tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 7; td.className = 'muted'; td.textContent = 'Todavía no hay pagos registrados.';
      tr.append(td); tbody.append(tr);
      return;
    }
    pagos.forEach(p => {
      const tr = document.createElement('tr');
      const tdRef = document.createElement('td');
      const sp = document.createElement('span'); sp.className = 'etiqueta-codigo'; sp.textContent = 'PAG-' + p.id; tdRef.append(sp); tr.append(tdRef);
      tr.append(celdaTexto(fechaBonita(p.fecha_pago)));
      tr.append(celdaTexto(p.codigo + ' · ' + p.nombre));
      tr.append(celdaTexto(p.tipo === 'derecho' ? 'Derecho de agua' : 'Servicio mensual'));
      tr.append(celdaTexto(p.periodos || '—'));
      tr.append(celdaTexto(monedaC(p.importe_centavos), 'col-num deuda-cero'));
      const tdAcc = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secundario btnPeque';
      btn.dataset.reciboPago = String(p.id);
      btn.textContent = 'Ver recibo';
      btn.setAttribute('aria-label', `Ver recibo del pago PAG-${p.id}`);
      tdAcc.append(btn);
      tr.append(tdAcc);
      tbody.append(tr);
    });
  }

  // ------------------------------------------------------------------
  // Eventos: usuarios, deudas, lecturas, pagos
  // ------------------------------------------------------------------
  $('buscarUsuario').addEventListener('input', () => { paginaUsuarios = 1; pintarUsuarios(); });
  $('filtroEstadoUsuarios').addEventListener('change', () => { paginaUsuarios = 1; pintarUsuarios(); });
  if ($('filtroComunidad')) $('filtroComunidad').addEventListener('change', () => { paginaUsuarios = 1; pintarUsuarios(); });
  if ($('filtroMedidor')) $('filtroMedidor').addEventListener('change', () => { paginaUsuarios = 1; pintarUsuarios(); });
  if ($('ordenUsuarios')) $('ordenUsuarios').addEventListener('change', () => { paginaUsuarios = 1; pintarUsuarios(); });
  $('paginaAnterior').addEventListener('click', () => { paginaUsuarios--; pintarUsuarios(); });
  $('paginaSiguiente').addEventListener('click', () => { paginaUsuarios++; pintarUsuarios(); });
  $('buscarDeudor').addEventListener('input', pintarDeudores);
  // ------------------------------------------------------------------
  // Expediente del usuario
  // ------------------------------------------------------------------
  function filaDato(label, valor) {
    const div = document.createElement('div');
    div.className = 'ficha-fila';
    const s = document.createElement('span'); s.textContent = label;
    const st = document.createElement('strong'); st.textContent = (valor === null || valor === undefined || valor === '') ? '—' : String(valor);
    div.append(s, st);
    return div;
  }
  function limpiarTabla(id, cols, msg) {
    const tb = $(id); if (!tb) return;
    tb.replaceChildren();
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = cols; td.className = 'muted'; td.textContent = msg; tr.append(td); tb.append(tr);
  }
  async function cargarExpediente(codigo) {
    const sel = $('expedienteUsuario');
    if (!codigo) { $('expedienteContenido').classList.add('hidden'); set('estadoExpediente','Selecciona un usuario para ver su expediente.'); return; }
    if (sel) sel.value = codigo;
    set('estadoExpediente', 'Cargando expediente...');
    try {
      const d = await api('/api/usuarios/' + encodeURIComponent(codigo));
      const u = d.usuario;
      const personal = $('expPersonal'); personal.replaceChildren(
        filaDato('Código', u.codigo),
        filaDato('Nombre completo', u.nombre),
        filaDato('Cédula', u.cedula),
        filaDato('Teléfono', u.telefono),
        filaDato('Dirección', u.direccion),
        filaDato('Comunidad / sector', u.comunidad),
        filaDato('Fecha de registro', fechaBonita(u.fecha_registro))
      );
      const servicio = $('expServicio'); servicio.replaceChildren(
        filaDato('Tipo de servicio', u.tipo_servicio),
        filaDato('Estado del servicio', u.estado),
        filaDato('Fecha de conexión', fechaBonita(u.fecha_conexion)),
        filaDato('Tiene medidor', Number(u.tiene_medidor) === 1 ? 'Sí' : 'No'),
        filaDato('Número de medidor', u.numero_medidor),
        filaDato('Lectura inicial', u.lectura_inicial ? (u.lectura_inicial.lectura + ' m³ (' + fechaBonita(u.lectura_inicial.fecha_lectura) + ')') : null),
        filaDato('Fecha de instalación', fechaBonita(u.fecha_instalacion_medidor)),
        filaDato('Última lectura registrada', u.ultima_lectura ? (u.ultima_lectura.lectura_actual + ' m³ · ' + fechaBonita(u.ultima_lectura.fecha_lectura) + ' (' + u.ultima_lectura.periodo + ', consumo ' + u.ultima_lectura.consumo_m3 + ' m³)') : null),
        filaDato('Tarifa', tarifaTexto(u)),
        filaDato('Inicio de cobro', u.inicio_cobro)
      );

      const tbL = $('expLecturas'); tbL.replaceChildren();
      if (!d.lecturas.length) limpiarTabla('expLecturas', 5, 'Sin lecturas registradas.');
      else d.lecturas.forEach(l => {
        const tr = document.createElement('tr');
        [l.periodo, fechaBonita(l.fecha_lectura), l.lectura_anterior, l.lectura_actual, l.consumo_m3].forEach(v => { const td=document.createElement('td'); td.textContent = v ?? '—'; tr.append(td); });
        tbL.append(tr);
      });

      const tbF = $('expFacturas'); tbF.replaceChildren();
      if (!d.facturas.length) limpiarTabla('expFacturas', 5, 'Sin facturas registradas.');
      else d.facturas.forEach(f => {
        const tr = document.createElement('tr');
        const tdN = document.createElement('td'); tdN.textContent = 'FAC-' + f.factura_id; tr.append(tdN);
        const tdP = document.createElement('td'); tdP.textContent = f.periodo; tr.append(tdP);
        const tdM = document.createElement('td'); tdM.className='col-num'; tdM.textContent = monedaC(f.importe_centavos); tr.append(tdM);
        const tdE = document.createElement('td'); const b = document.createElement('span'); b.className='badge ' + (f.estado==='PAGADO'?'badge-pagado':f.estado==='PARCIAL'?'badge-parcial':'badge-pendiente'); b.textContent=f.estado + (f.vencida?' (vencida)':''); tdE.append(b); tr.append(tdE);
        const tdS = document.createElement('td'); tdS.className='col-num'; tdS.textContent = monedaC(f.saldo_centavos); tr.append(tdS);
        tbF.append(tr);
      });

      const tbP = $('expPagos'); tbP.replaceChildren();
      if (!d.pagos.length) limpiarTabla('expPagos', 4, 'Sin pagos registrados.');
      else d.pagos.forEach(pg => {
        const tr = document.createElement('tr');
        [fechaBonita(pg.fecha_pago), 'PAG-' + pg.id, monedaC(pg.importe_centavos), pg.tipo === 'derecho' ? 'Derecho de agua' : 'Servicio mensual'].forEach((v,i) => { const td=document.createElement('td'); if(i===2) td.className='col-num'; td.textContent = v ?? '—'; tr.append(td); });
        tbP.append(tr);
      });

      set('expTotalFacturado', monedaC(d.resumen.facturado_centavos));
      set('expTotalPagado', monedaC(d.resumen.pagado_centavos));
      set('expSaldoPendiente', monedaC(d.resumen.pendiente_centavos));
      set('expVencidas', String(d.resumen.facturas_vencidas || 0));
      set('expCuentaNota', d.resumen.notas > 0 ? `Notas históricas: ${d.resumen.notas}. Los cálculos consideran abonos parciales.` : 'Los cálculos consideran abonos parciales.');
      $('expedienteContenido').classList.remove('hidden');
      set('estadoExpediente', `Expediente de ${u.codigo} · ${u.nombre}`);
    } catch (e) {
      $('expedienteContenido').classList.add('hidden');
      set('estadoExpediente', 'Error: ' + e.message);
    }
  }
  window.aguaAbrirExpediente = function(codigo) {
    const nav = document.querySelector('.nav-item[data-tab="usuarios"]');
    if (nav) nav.click();
    if (typeof window.aguaMostrarSubtabUsuarios === 'function') window.aguaMostrarSubtabUsuarios('u-expediente');
    cargarExpediente(codigo);
  };
  const selExp = $('expedienteUsuario');
  if (selExp) selExp.addEventListener('change', () => cargarExpediente(selExp.value));
  const btnExpEdit = $('btnAbrirEditarDesdeExpediente');
  if (btnExpEdit) btnExpEdit.addEventListener('click', () => {
    const codigo = $('expedienteUsuario') ? $('expedienteUsuario').value : '';
    const u = typeof window.aguaUsuario === 'function' ? window.aguaUsuario(codigo) : null;
    if (u && typeof window.aguaAbrirEdicion === 'function') window.aguaAbrirEdicion(codigo);
  });

  async function cargarHistorialLecturas() {
    const params = new URLSearchParams();
    const codigo = $('histLecturaUsuario') ? $('histLecturaUsuario').value : '';
    const mes = $('histLecturaMes') ? $('histLecturaMes').value : '';
    const anio = $('histLecturaAnio') ? $('histLecturaAnio').value.trim() : '';
    if (codigo) params.set('codigo', codigo);
    if (mes) params.set('mes', mes);
    if (anio) params.set('anio', anio);
    set('estadoHistLecturas', 'Cargando historial...');
    try {
      const filas = await api('/api/lecturas/historial' + (params.toString() ? '?' + params.toString() : ''));
      const tb = $('tablaHistLecturas'); tb.replaceChildren();
      if (!filas.length) {
        const tr=document.createElement('tr'); const td=document.createElement('td'); td.colSpan=9; td.className='muted'; td.textContent='No hay lecturas registradas para los filtros seleccionados.'; tr.append(td); tb.append(tr);
      } else {
        filas.forEach(f => {
          const tr=document.createElement('tr');
          [f.codigo, f.nombre, f.mes, f.anio, f.lectura_anterior, f.lectura_actual, f.consumo_m3, fechaBonita(f.fecha_lectura), f.observaciones || '—'].forEach(v=>{ const td=document.createElement('td'); td.textContent = (v===null||v===undefined||v==='')?'—':String(v); tr.append(td); });
          tb.append(tr);
        });
      }
      set('estadoHistLecturas', `${filas.length} lectura(s) encontrada(s).`);
    } catch (e) {
      set('estadoHistLecturas', 'Error: ' + e.message);
    }
  }
  if ($('btnHistLecturas')) $('btnHistLecturas').addEventListener('click', () => cargarHistorialLecturas().catch(()=>{}));

  $('historialUsuario').addEventListener('change', consultarHistorial);
  $('historialConsultar').addEventListener('click', consultarHistorial);
  $('actualizarLecturasTabla').addEventListener('click', () => cargarLecturasPendientes().catch(e => set('resumenLecturasTabla', 'Error: ' + e.message)));
  $('periodoLecturasTabla').addEventListener('change', () => cargarLecturasPendientes().catch(e => set('resumenLecturasTabla', 'Error: ' + e.message)));
  $('actualizarPagos').addEventListener('click', () => cargarPagosRecientes().catch(e => set('recEstado', 'Error: ' + e.message)));
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-ir]');
    if (!b) return;
    const nav = document.querySelector(`.nav-item[data-tab="${b.dataset.ir}"]`);
    if (nav) nav.click();
  });

  $('usuarioLecturaMensual').addEventListener('change', () => { sincronizarUsuarioLectura(); ultima(); });
  if ($('fechaLecturaMensual')) $('fechaLecturaMensual').addEventListener('change', () => { const f = $('fechaLecturaMensual').value; if (f) syncMesAnioDesdePeriodo(f.slice(0, 7)); invalidar(); });
  if ($('lecturaMes')) $('lecturaMes').addEventListener('change', invalidar);
  if ($('lecturaAnio')) $('lecturaAnio').addEventListener('change', invalidar);
  ['lecturaActualMensual','lecturaObservaciones'].forEach(id => { const el=$(id); if(el) ['input','change'].forEach(ev=>el.addEventListener(ev, invalidar)); });
  // filtros pendientes
  if ($('buscarLecturaPendiente')) $('buscarLecturaPendiente').addEventListener('input', pintarLecturasPendientes);
  if ($('filtroComunidadLectura')) $('filtroComunidadLectura').addEventListener('change', pintarLecturasPendientes);
  if ($('filtroEstadoLectura')) $('filtroEstadoLectura').addEventListener('change', pintarLecturasPendientes);
  $('calcularLecturaMensual').addEventListener('click', async () => {
    invalidar();
    const c = $('usuarioLecturaMensual').value;
    const p = periodoDesdeMesAnio();
    const f = $('fechaLecturaMensual').value;
    const a = $('lecturaAnteriorMensual');
    const b = $('lecturaActualMensual');
    if (!c || !p || !f) { set('resultadoLecturaMensual', 'Selecciona usuario, mes/año y fecha de lectura.'); return; }
    if (f.slice(0, 7) !== p) { set('resultadoLecturaMensual', 'La fecha debe coincidir con el mes y año seleccionados.'); return; }
    if (!entero(a)) { set('resultadoLecturaMensual', 'No hay lectura anterior válida. Registra la lectura inicial en Usuarios > Editar usuario.'); return; }
    if (!entero(b) || Number(b.value) < Number(a.value)) { set('resultadoLecturaMensual', 'La lectura actual debe ser un número entero mayor o igual que la lectura anterior.'); return; }
    const u = usuarios.find(x => x.codigo === c);
    if (!u) { set('resultadoLecturaMensual', 'Usuario no encontrado'); return; }
    const boton = $('calcularLecturaMensual');
    boton.disabled = true;
    try {
      const d = await api('/api/lecturas/calcular', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ codigo: c, periodo: p, fecha: f, lectura_actual: Number(b.value) }) });
      const obs = $('lecturaObservaciones') ? $('lecturaObservaciones').value.trim() : '';
      calculo = { codigo: c, periodo: p, fecha: f, lectura_actual: Number(b.value), observaciones: obs || null };
      preview = { usuario: u.nombre, codigo: c, periodo: p, fecha: f, anterior: d.lectura_anterior, actual: Number(b.value), consumo: d.consumo, tarifa: tarifaTexto(u), total: d.importe };
      if ($('lecturaConsumo')) $('lecturaConsumo').value = String(d.consumo) + ' m³';
      let msg = `Consumo: ${d.consumo} m³ | Tarifa: ${tarifaTexto(u)} | Total previsto: ${moneda(d.importe)}`;
      if (d.advertencia) msg += `\n⚠️ ${d.advertencia}`;
      set('resultadoLecturaMensual', msg);
      $('guardarLecturaMensual').disabled = false;
      $('imprimirVista').disabled = false;
    } catch (e) { set('resultadoLecturaMensual', 'Error: ' + e.message); }
    finally { boton.disabled = false; }
  });
  $('guardarLecturaMensual').addEventListener('click', async () => {
    if (!calculo) { set('resultadoLecturaMensual', '⚠️ Pulsa Calcular nuevamente.'); return; }
    if (!window.confirm('¿Confirmas la lectura y periodo? Se creará una factura en la base activa.')) return;
    const b = $('guardarLecturaMensual');
    b.disabled = true;
    const datos = { ...calculo };
    // refresh observaciones
    datos.observaciones = $('lecturaObservaciones') ? ($('lecturaObservaciones').value.trim() || null) : datos.observaciones;
    calculo = null;
    try {
      const d = await api('/api/lecturas/mensual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos) });
      await ultima();
      if ($('lecturaActualMensual')) $('lecturaActualMensual').value = '';
      if ($('lecturaConsumo')) $('lecturaConsumo').value = '';
      if ($('lecturaObservaciones')) $('lecturaObservaciones').value = '';
      let msg = `✅ Lectura guardada. Consumo: ${d.datos.consumo} m³. Factura: ${moneda(d.datos.importe)}.`;
      if (d.datos && d.datos.advertencia) msg += `\n⚠️ ${d.datos.advertencia}`;
      set('resultadoLecturaMensual', msg);
      cargarLecturasPendientes().catch(() => {});
  cargarTarifas().catch(() => {});
      cargarPanel().catch(() => {});
    } catch (e) { set('resultadoLecturaMensual', 'Error al guardar: ' + e.message); }
  });
  $('imprimirVista').addEventListener('click', () => {
    if (!preview) return;
    set('printUser', `${preview.codigo} · ${preview.usuario}`);
    set('printPeriodo', `Periodo: ${preview.periodo} | Fecha de lectura: ${fechaBonita(preview.fecha)}`);
    set('printLectura', `Lectura anterior: ${preview.anterior} m³ | Actual: ${preview.actual} m³ | Consumo: ${preview.consumo} m³`);
    set('printTotal', `Tarifa: ${preview.tarifa} | Importe previsto: ${moneda(preview.total)}`);
    set('printTime', 'Fecha y hora de impresión: ' + selloImpresion());
    window.print();
  });
  // Lectura inicial independiente eliminada: se administra en Usuarios > Editar usuario.


  // ------------------------------------------------------------------
  // Suspensión y reconexión
  // ------------------------------------------------------------------
  function pintarSuspensiones() {
    let activos = 0, suspendidos = 0, inactivos = 0;
    usuarios.forEach(u => {
      const est = u.estado || 'activo';
      if (est === 'suspendido') suspendidos++;
      else if (est === 'inactivo') inactivos++;
      else activos++;
    });
    set('suspActivos', String(activos));
    set('suspSuspendidos', String(suspendidos));
    set('suspInactivos', String(inactivos));

    const q = ($('buscarSuspension').value || '').trim().toLocaleLowerCase('es');
    const filtro = $('filtroSuspension').value;
    const lista = usuarios.filter(u => {
      const okTexto = (u.codigo + ' ' + u.nombre).toLocaleLowerCase('es').includes(q);
      const est = u.estado || 'activo';
      return okTexto && (!filtro || est === filtro);
    });

    const tbody = $('tablaSuspensiones');
    tbody.replaceChildren();
    if (!lista.length) {
      const tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 5; td.className = 'muted'; td.textContent = 'No hay usuarios en este estado con la búsqueda actual.';
      tr.append(td); tbody.append(tr);
      return;
    }
    const puedeEditar = typeof window.aguaEsAdmin === 'function' ? window.aguaEsAdmin() : true;
    lista.forEach(u => {
      const est = u.estado || 'activo';
      const tr = document.createElement('tr');
      const tdCod = document.createElement('td');
      const sp = document.createElement('span'); sp.className = 'etiqueta-codigo'; sp.textContent = u.codigo; tdCod.append(sp); tr.append(tdCod);
      tr.append(celdaTexto(u.nombre));
      const tdEst = document.createElement('td'); tdEst.append(badgeEstado(est)); tr.append(tdEst);
      const d = deudas[u.codigo] || 0;
      tr.append(celdaTexto(d > 0 ? monedaC(d) : 'Al día', 'col-num ' + (d > 0 ? 'deuda' : 'deuda-cero')));
      const tdAcc = document.createElement('td');
      if (puedeEditar) {
        const b = document.createElement('button');
        const nuevoEstado = est === 'activo' ? 'suspendido' : 'activo';
        b.type = 'button';
        b.className = 'btnPeque ' + (est === 'activo' ? 'btnPeligro' : 'secundario');
        b.textContent = est === 'activo' ? 'Suspender' : 'Reconectar';
        b.addEventListener('click', () => cambiarEstadoServicio(u, nuevoEstado));
        tdAcc.append(b);
      } else {
        tdAcc.textContent = 'Solo lectura';
        tdAcc.className = 'muted';
      }
      tr.append(tdAcc);
      tbody.append(tr);
    });
  }

  async function cambiarEstadoServicio(u, nuevoEstado) {
    const accion = nuevoEstado === 'suspendido' ? 'suspender' : 'reconectar';
    if (!window.confirm(`¿Confirmas ${accion} el servicio de ${u.codigo} · ${u.nombre}?`)) return;
    set('mensajeSuspension', 'Actualizando estado...');
    try {
      await api('/api/usuarios/' + encodeURIComponent(u.codigo), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estado: nuevoEstado })
      });
      await window.aguaRecargarTodo();
      const texto = nuevoEstado === 'suspendido'
        ? `Servicio suspendido: ${u.codigo} · ${u.nombre}`
        : `Servicio reconectado: ${u.codigo} · ${u.nombre}`;
      set('mensajeSuspension', '✅ ' + texto);
      if (typeof window.aguaMostrarAviso === 'function') window.aguaMostrarAviso('✅ ' + texto);
    } catch (e) {
      set('mensajeSuspension', 'Error: ' + e.message);
    }
  }

  // ------------------------------------------------------------------
  // Reportes y exportación CSV
  // ------------------------------------------------------------------
  function escaparCSV(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function descargarCSV(nombreArchivo, encabezados, filas) {
    const lineas = [encabezados.map(escaparCSV).join(',')];
    filas.forEach(f => lineas.push(f.map(escaparCSV).join(',')));
    const blob = new Blob(['\uFEFF' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombreArchivo;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function cargarReportes() {
    const d = await api('/api/panel');
    set('repUsuarios', String(d.usuarios_total));
    set('repUsuariosSub', `${d.usuarios_activos} activos · ${d.usuarios_suspendidos} suspendidos`);
    set('repDeuda', monedaC(d.deuda_total_centavos));
    set('repDeudaSub', `${d.usuarios_con_deuda} usuario(s) con deuda`);
    set('repRecaudado', monedaC(d.pagos_mes_centavos));
    set('repRecaudadoSub', `${d.pagos_mes_cantidad} pago(s) en ${nombreMes(d.periodo)}`);
  }

  // ------------------------------------------------------------------
  // Ingresos y gastos
  // ------------------------------------------------------------------
  async function cargarIngresos() {
    const [d, pagos] = await Promise.all([api('/api/panel'), api('/api/recibos/recientes?limite=15')]);
    set('ingMesTotal', monedaC(d.pagos_mes_centavos));
    set('ingMesSub', `${d.pagos_mes_cantidad} pago(s) en ${nombreMes(d.periodo)}`);
    set('ingFacturado', monedaC(d.facturado_mes_centavos));
    set('ingFacturadoSub', `${d.facturas_mes} factura(s) del periodo`);
    const tbody = $('tablaIngresosRecientes');
    tbody.replaceChildren();
    if (!pagos.length) {
      const tr = document.createElement('tr'), td = document.createElement('td');
      td.colSpan = 6; td.className = 'muted'; td.textContent = 'Todavía no hay ingresos registrados.';
      tr.append(td); tbody.append(tr);
      return;
    }
    pagos.forEach(p => {
      const tr = document.createElement('tr');
      const tdRef = document.createElement('td');
      const sp = document.createElement('span'); sp.className = 'etiqueta-codigo'; sp.textContent = 'PAG-' + p.id; tdRef.append(sp); tr.append(tdRef);
      tr.append(celdaTexto(fechaBonita(p.fecha_pago)));
      tr.append(celdaTexto(p.codigo + ' · ' + p.nombre));
      tr.append(celdaTexto(p.tipo === 'derecho' ? 'Derecho de agua' : 'Servicio mensual'));
      tr.append(celdaTexto(p.periodos || '—'));
      tr.append(celdaTexto(monedaC(p.importe_centavos), 'col-num deuda-cero'));
      tbody.append(tr);
    });
  }

  // ------------------------------------------------------------------
  // Configuraciones
  // ------------------------------------------------------------------
  function pintarConfiguraciones() {
    const tema = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    set('configTemaActual', tema === 'dark' ? 'Tema actual: modo oscuro.' : 'Tema actual: modo claro.');
    $('btnTemaClaro').classList.toggle('activo', tema === 'light');
    $('btnTemaOscuro').classList.toggle('activo', tema === 'dark');
    const ses = typeof window.aguaSesion === 'function' ? window.aguaSesion() : {};
    const admin = ses.admin || {};
    const fmtAcceso = v => {
      if (!v) return '—';
      const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
      return m ? `${m[3]}/${m[2]}/${m[1]}${m[4] ? ' ' + m[4] + ':' + m[5] : ''}` : String(v);
    };
    set('configAuthEstado', ses.auth_activa ? 'Activado (AGUA_AUTH=1)' : 'Desactivado (acceso local)');
    set('configUsuarioActual', admin.nombre || admin.usuario || 'Administrador local');
    set('configCuentaActual', admin.usuario ? '@' + admin.usuario : 'Administrador local');
    set('configRolActual', admin.rol === 'operador' ? 'Operador' : 'Administrador');
    set('configUltimoAcceso', ses.auth_activa ? fmtAcceso(admin.ultimo_acceso) : 'No aplica (acceso local)');
  }

  if ($('buscarTarifa')) $('buscarTarifa').addEventListener('input', () => { if (typeof pintarTarifas === 'function') pintarTarifas(); });
  if ($('filtroTipoTarifa')) $('filtroTipoTarifa').addEventListener('change', () => { if (typeof pintarTarifas === 'function') pintarTarifas(); });
  $('buscarSuspension').addEventListener('input', pintarSuspensiones);
  $('filtroSuspension').addEventListener('change', pintarSuspensiones);
  $('actualizarIngresos').addEventListener('click', () => cargarIngresos().catch(() => {}));
  $('btnTemaClaro').addEventListener('click', () => {
    if (typeof window.aguaAplicarTema === 'function') window.aguaAplicarTema('light');
    pintarConfiguraciones();
  });
  $('btnTemaOscuro').addEventListener('click', () => {
    if (typeof window.aguaAplicarTema === 'function') window.aguaAplicarTema('dark');
    pintarConfiguraciones();
  });
  document.querySelectorAll('[data-toggle-tema]').forEach(btn => btn.addEventListener('click', () => setTimeout(pintarConfiguraciones, 0)));

  $('btnExportarUsuarios').addEventListener('click', () => {
    const hoyStr = fechaLocal();
    descargarCSV(
      `usuarios_${hoyStr}.csv`,
      ['Código', 'Nombre', 'Medidor', 'Tarifa', 'Estado', 'Inicio de cobro', 'Deuda (C$)'],
      usuarios.map(u => [
        u.codigo,
        u.nombre,
        verificado(u) ? (conMedidor(u) ? 'Sí' : 'No') : 'Pendiente',
        tarifaTexto(u),
        u.estado || 'activo',
        u.inicio_cobro || '',
        ((deudas[u.codigo] || 0) / 100).toFixed(2)
      ])
    );
    set('mensajeReportes', `✅ Reporte usuarios_${hoyStr}.csv descargado (${usuarios.length} usuarios).`);
  });
  $('btnExportarMorosidad').addEventListener('click', () => {
    const hoyStr = fechaLocal();
    const lista = resumenDeudas.deudores || [];
    descargarCSV(
      `morosidad_${hoyStr}.csv`,
      ['Código', 'Nombre', 'Estado', 'Meses pendientes', 'Deuda total (C$)'],
      lista.map(d => [d.codigo, d.nombre, d.estado || 'activo', d.meses_pendientes, (d.deuda_total_centavos / 100).toFixed(2)])
    );
    set('mensajeReportes', `✅ Reporte morosidad_${hoyStr}.csv descargado (${lista.length} usuarios con deuda).`);
  });
  $('btnExportarPagos').addEventListener('click', async () => {
    const hoyStr = fechaLocal();
    try {
      const pagos = await api('/api/recibos/recientes?limite=100');
      descargarCSV(
        `pagos_${hoyStr}.csv`,
        ['Recibo', 'Fecha', 'Código', 'Nombre', 'Concepto', 'Periodo', 'Importe (C$)'],
        pagos.map(p => [
          'PAG-' + p.id,
          p.fecha_pago || '',
          p.codigo,
          p.nombre,
          p.tipo === 'derecho' ? 'Derecho de agua' : 'Servicio mensual',
          p.periodos || '',
          (p.importe_centavos / 100).toFixed(2)
        ])
      );
      set('mensajeReportes', `✅ Reporte pagos_${hoyStr}.csv descargado (${pagos.length} pagos).`);
    } catch (e) {
      set('mensajeReportes', 'Error al exportar pagos: ' + e.message);
    }
  });

  // ------------------------------------------------------------------
  // Navegación
  // ------------------------------------------------------------------
  document.querySelectorAll('.nav-item[data-tab]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(s => s.classList.add('hidden'));
    const seccion = $(b.dataset.tab);
    if (seccion) seccion.classList.remove('hidden');
    document.querySelectorAll('.nav-item[data-tab]').forEach(x => { x.removeAttribute('aria-current'); });
    b.setAttribute('aria-current', 'page');
    window.scrollTo(0, 0);
    const tab = b.dataset.tab;
    if (tab === 'panel') cargarPanel().catch(e => set('panelDeudaSub', 'Error: ' + e.message));
    else if (tab === 'usuarios') cargarUsuarios().catch(e => set('estadoLista', 'Error: ' + e.message));
    else if (tab === 'lecturas') {
      cargarUsuarios().then(ultima).catch(e => set('resultadoLecturaMensual', 'Error: ' + e.message));
      cargarLecturasPendientes().catch(e => set('resumenLecturasTabla', 'Error: ' + e.message));
    } else if (tab === 'tarifas') {
      cargarUsuarios().then(cargarTarifas).catch(e => set('estadoTarifas', 'Error: ' + e.message));
    } else if (tab === 'historial') {
      cargarDeudas().catch(() => {});
      cargarPanel().catch(() => {});
      if ($('historialUsuario').value) consultarHistorial();
    } else if (tab === 'suspensiones') {
      cargarUsuarios().then(pintarSuspensiones).catch(e => set('mensajeSuspension', 'Error: ' + e.message));
    } else if (tab === 'reportes') {
      cargarUsuarios().catch(() => {});
      cargarReportes().catch(e => set('mensajeReportes', 'Error: ' + e.message));
    } else if (tab === 'ingresos') {
      cargarIngresos().catch(() => {});
    } else if (tab === 'recibos') {
      cargarPagosRecientes().catch(e => set('recEstado', 'Error: ' + e.message));
      if (typeof window.aguaRefrescarCobros === 'function') window.aguaRefrescarCobros();
    } else if (tab === 'configuraciones') {
      pintarConfiguraciones();
    }
  }));

  window.aguaAbrirHistorial = codigo => {
    const nav = document.querySelector('.nav-item[data-tab="historial"]');
    if (nav) nav.click();
    $('historialUsuario').value = codigo;
    consultarHistorial().then(() => {
      const panel = $('panelHistorial');
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  // Tarifas
  let tarifasConfig = {};
  function mostrarSubtabTarifas(id) {
    document.querySelectorAll('#tarifas .subtab').forEach(el => el.classList.add('hidden'));
    const el = $(id); if (el) el.classList.remove('hidden');
    document.querySelectorAll('#tarifas [data-subtab]').forEach(btn => btn.classList.toggle('activo', btn.dataset.subtab === id));
  }
  document.querySelectorAll('#tarifas [data-subtab]').forEach(btn => btn.addEventListener('click', () => {
    mostrarSubtabTarifas(btn.dataset.subtab);
    if (btn.dataset.subtab === 't-historial') cargarHistorialTarifas().catch(()=>{});
    if (btn.dataset.subtab === 't-config') cargarTarifas().catch(()=>{});
  }));
  function fmtC(centavos) { return moneda(centavos/100); }
  function pintarTarifas() {
    const con = tarifasConfig.con_medidor || {}; const sin = tarifasConfig.sin_medidor || {};
    set('tPrecioM3', (con.precio_metro_centavos != null ? fmtC(con.precio_metro_centavos) : '—') + ' / m³');
    set('tMinimoM3', `Mínimo: ${con.consumo_minimo_m3 ?? '—'} m³ · Vigencia: ${fechaBonita(con.vigencia_desde)}`);
    set('tSinMedidor', sin.importe_centavos != null ? fmtC(sin.importe_centavos) : '—');
    if ($('tEditPrecioM3')) $('tEditPrecioM3').value = con.precio_metro_centavos != null ? (con.precio_metro_centavos/100).toFixed(2) : '';
    if ($('tEditMinimoM3')) $('tEditMinimoM3').value = con.consumo_minimo_m3 ?? '';
    if ($('tEditVigenciaCon')) $('tEditVigenciaCon').value = con.vigencia_desde || '';
    if ($('tEditSinMedidor')) $('tEditSinMedidor').value = sin.importe_centavos != null ? (sin.importe_centavos/100).toFixed(2) : '';
    if ($('tEditVigenciaSin')) $('tEditVigenciaSin').value = sin.vigencia_desde || '';
  }
  async function cargarTarifas() { const d = await api('/api/tarifas'); tarifasConfig = d.config || {}; pintarTarifas(); }
  function leerConfigCon() {
    const precio = Number($('tEditPrecioM3').value); const minimo = Number($('tEditMinimoM3').value); const vigencia = $('tEditVigenciaCon').value;
    if (!Number.isFinite(precio) || precio < 0) throw new Error('Precio por m³ inválido.');
    if (!Number.isInteger(minimo) || minimo < 0) throw new Error('Consumo mínimo inválido.');
    if (!vigencia) throw new Error('Indica la fecha de vigencia.');
    return { precio_metro_centavos: Math.round(precio*100), consumo_minimo_m3: minimo, vigencia_desde: vigencia };
  }
  function leerConfigSin() {
    const importe = Number($('tEditSinMedidor').value); const vigencia = $('tEditVigenciaSin').value;
    if (!Number.isFinite(importe) || importe < 0) throw new Error('Importe inválido.');
    if (!vigencia) throw new Error('Indica la fecha de vigencia.');
    return { importe_centavos: Math.round(importe*100), vigencia_desde: vigencia };
  }
  if ($('tPreviewCon')) $('tPreviewCon').addEventListener('click', () => { try { const c = leerConfigCon(); set('tMsgCon', `Vista previa: C$${(c.precio_metro_centavos/100).toFixed(2)}/m³, mínimo ${c.consumo_minimo_m3} m³. Vigencia ${c.vigencia_desde}. No afecta facturas emitidas.`); } catch(e){ set('tMsgCon','Error: '+e.message);} });
  if ($('tGuardarCon')) $('tGuardarCon').addEventListener('click', async () => { const msg=$('tMsgCon'); msg.textContent=''; try { const config=leerConfigCon(); const motivo=$('tMotivoCon').value.trim(); if(!motivo){msg.textContent='Indica el motivo del cambio.';return;} if(!window.confirm(`¿Confirmas actualizar la tarifa con medidor?\nNuevo: C$${(config.precio_metro_centavos/100).toFixed(2)}/m³, mínimo ${config.consumo_minimo_m3} m³.\nVigencia: ${config.vigencia_desde}.\nLas facturas históricas NO cambiarán.`)) return; const r=await api('/api/tarifas/con_medidor',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({config,motivo,confirmado:true})}); msg.textContent='✅ '+r.mensaje; $('tMotivoCon').value=''; await cargarTarifas(); } catch(e){ msg.textContent='Error: '+e.message; } });
  if ($('tPreviewSin')) $('tPreviewSin').addEventListener('click', () => { try { const c = leerConfigSin(); set('tMsgSin', `Vista previa: cuota fija C$${(c.importe_centavos/100).toFixed(2)}. Vigencia ${c.vigencia_desde}. No afecta facturas emitidas.`); } catch(e){ set('tMsgSin','Error: '+e.message);} });
  if ($('tGuardarSin')) $('tGuardarSin').addEventListener('click', async () => { const msg=$('tMsgSin'); msg.textContent=''; try { const config=leerConfigSin(); const motivo=$('tMotivoSin').value.trim(); if(!motivo){msg.textContent='Indica el motivo del cambio.';return;} if(!window.confirm(`¿Confirmas actualizar la tarifa sin medidor?\nNuevo: C$${(config.importe_centavos/100).toFixed(2)}.\nVigencia: ${config.vigencia_desde}.\nLas facturas históricas NO cambiarán.`)) return; const r=await api('/api/tarifas/sin_medidor',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({config,motivo,confirmado:true})}); msg.textContent='✅ '+r.mensaje; $('tMotivoSin').value=''; await cargarTarifas(); } catch(e){ msg.textContent='Error: '+e.message; } });
  function toggleSimEspecial(){ const tipo=$('simTipo')?$('simTipo').value:'normal'; if($('simEspecialWrap')) $('simEspecialWrap').classList.toggle('hidden', tipo!=='especial'); if($('simConsumo')) $('simConsumo').disabled=(tipo!=='normal'); }
  if ($('simTipo')) $('simTipo').addEventListener('change', toggleSimEspecial);
  toggleSimEspecial();
  if ($('btnSimular')) $('btnSimular').addEventListener('click', async () => { const out=$('simResultado'); out.replaceChildren(); try { const tipo=$('simTipo').value; const body={tipo_tarifa:tipo,tiene_medidor:tipo==='normal'}; const c=$('simConsumo').value; if(tipo==='normal'){ if(c===''||!Number.isInteger(Number(c))||Number(c)<0) throw new Error('Ingresa un consumo válido (entero >= 0).'); body.consumo_m3=Number(c);} if(tipo==='especial'){ const v=$('simEspecial').value; if(v===''||!Number.isFinite(Number(v))||Number(v)<0) throw new Error('Ingresa un importe especial válido.'); body.tarifa_especial_centavos=Math.round(Number(v)*100); body.tiene_medidor=false; } const r=await api('/api/tarifas/simular',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}); const rows=[['Tarifa aplicada',r.tarifa_aplicada],['Consumo ingresado',r.consumo_m3!=null?(r.consumo_m3+' m³'):'—'],['Consumo cobrado',r.consumo_cobrable_m3!=null?(r.consumo_cobrable_m3+' m³'):'—'],['Importe calculado',moneda(r.importe)],['Vigencia tarifa',fechaBonita(r.vigencia_desde)]]; const dl=document.createElement('div'); dl.className='ficha-datos'; rows.forEach(([k,v])=>{ const d=document.createElement('div'); d.className='ficha-fila'; const s=document.createElement('span'); s.textContent=k; const st=document.createElement('strong'); st.textContent=String(v); d.append(s,st); dl.append(d); }); const p=document.createElement('p'); p.className='muted texto-pequeno'; p.style.marginTop='10px'; p.textContent=r.explicacion||''; out.append(dl,p); } catch(e){ const p=document.createElement('p'); p.className='msg'; p.textContent='Error: '+e.message; out.append(p);} });
  async function cargarHistorialTarifas(){ const clave=$('tHistFiltro')?$('tHistFiltro').value:''; set('tHistEstado','Cargando...'); try { const rows=await api('/api/tarifas/historial'+(clave?'?clave='+encodeURIComponent(clave):'')); const tb=$('tablaTarifasHistorial'); tb.replaceChildren(); if(!rows.length){ const tr=document.createElement('tr'); const td=document.createElement('td'); td.colSpan=7; td.className='muted'; td.textContent='Sin cambios registrados.'; tr.append(td); tb.append(tr);} else rows.forEach(r=>{ const tr=document.createElement('tr'); const fmt=(v)=>{ if(!v) return '—'; if(v.tipo==='por_consumo') return `C$${((v.precio_metro_centavos||0)/100).toFixed(2)}/m³, mín ${v.consumo_minimo_m3 ?? 0} m³`; if(v.tipo==='fija') return `C$${((v.importe_centavos||0)/100).toFixed(2)}`; if(v.tipo==='exento') return 'C$0.00'; if(v.tipo==='especial') return 'Por usuario'; return JSON.stringify(v); }; [fechaBonita(r.creado_en ? r.creado_en.slice(0,10) : ''), r.nombre||r.clave, fmt(r.valor_anterior), fmt(r.valor_nuevo), fechaBonita(r.vigencia_desde), r.usuario_admin||'—', r.motivo||'—'].forEach(v=>{ const td=document.createElement('td'); td.textContent=String(v??'—'); tr.append(td); }); tb.append(tr); }); set('tHistEstado', `${rows.length} cambio(s).`); } catch(e){ set('tHistEstado','Error: '+e.message);} }
  if ($('btnTarifaHistorial')) $('btnTarifaHistorial').addEventListener('click', ()=>cargarHistorialTarifas().catch(()=>{}));
  if ($('tHistFiltro')) $('tHistFiltro').addEventListener('change', ()=>cargarHistorialTarifas().catch(()=>{}));

  window.aguaAbrirLectura = codigo => {
    const nav = document.querySelector('.nav-item[data-tab="lecturas"]');
    if (nav) nav.click();
    if (typeof mostrarSubtabLecturas === 'function') mostrarSubtabLecturas('l-registrar');
    if ($('usuarioLecturaMensual')) {
      $('usuarioLecturaMensual').value = codigo;
      sincronizarUsuarioLectura();
      ultima().then(() => {
        const card = $('cardLecturaMensual');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setTimeout(() => { const inp = $('lecturaActualMensual'); if (inp) inp.focus(); }, 200);
      });
    }
  };
  window.aguaUsuario = codigo => usuarios.find(u => u.codigo === codigo) || null;
  window.aguaListaUsuarios = () => usuarios;
  window.aguaRecargarUsuarios = cargarUsuarios;
  window.aguaRecargarPagos = cargarPagosRecientes;
  window.aguaRecargarTodo = async () => {
    await cargarUsuarios();
    pintarTarifas();
    pintarSuspensiones();
    await Promise.allSettled([cargarPanel(), cargarLecturasPendientes(), cargarPagosRecientes(), cargarReportes(), cargarIngresos()]);
  };

  const hoy = fechaLocal();
  $('fechaLecturaMensual').value = hoy;
  const _hoy = fechaLocal();
  if ($('lecturaAnio')) $('lecturaAnio').value = _hoy.slice(0,4);
  if ($('lecturaMes')) $('lecturaMes').value = _hoy.slice(5,7);
  if ($('fechaLecturaMensual')) $('fechaLecturaMensual').value = _hoy;
  if ($('periodoLecturasTabla')) $('periodoLecturasTabla').value = _hoy.slice(0, 7);
  cargarUsuarios().catch(e => set('estadoLista', 'Error: ' + e.message));
  cargarPanel().catch(() => {});
  cargarLecturasPendientes().catch(() => {});
  cargarPagosRecientes().catch(() => {});
})();

