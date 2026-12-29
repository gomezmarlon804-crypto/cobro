/* Facturación mensual de cuota fija y tarifa especial */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const monedaC = n => 'C$' + (n / 100).toLocaleString('es-NI', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const etiquetas = {
    por_generar: 'Por generar',
    generada: 'Ya generada',
    pendiente_lectura: 'Pendiente lectura',
    sin_lectura_inicial: 'Falta lectura inicial',
    no_aplica: 'Aún no cobra',
    exento: 'Exento (no se factura)',
    suspendido: 'Suspendido (no se factura)'
  };
  const etiquetasTarifa = {
    normal: 'Normal por consumo',
    minima: 'Cuota fija (mínima)',
    especial: 'Tarifa fija especial',
    exento: 'Exento'
  };
  const claseBadge = {
    por_generar: 'badge badge-parcial',
    generada: 'badge badge-pagado',
    pendiente_lectura: 'badge badge-info',
    sin_lectura_inicial: 'badge badge-parcial',
    no_aplica: 'badge badge-neutro',
    exento: 'badge badge-neutro',
    suspendido: 'badge badge-neutro'
  };
  const filtros = {
    todos: () => true,
    por_generar: u => u.accion === 'por_generar',
    generada: u => u.accion === 'generada',
    pendiente_lectura: u => u.accion === 'pendiente_lectura',
    sin_lectura_inicial: u => u.accion === 'sin_lectura_inicial',
    no_facturables: u => ['no_aplica', 'exento', 'suspendido'].includes(u.accion)
  };
  let datosActuales = null;
  let periodoActual = null;
  let hayPendientes = false;
  let cargando = false;
  let generando = false;

  async function apiFact(url, op) {
    let r;
    try {
      r = await fetch(url, { cache: 'no-store', ...op });
    } catch (e) {
      throw Error('No se pudo conectar con el servidor');
    }
    let d;
    try {
      d = await r.json();
    } catch (e) {
      throw Error('Respuesta inválida del servidor');
    }
    if (!r.ok) {
      if (r.status === 401) throw Error(d.error || 'Inicia sesión para continuar');
      if (r.status === 403) throw Error(d.error || 'No tienes permiso para esta acción (solo administradores)');
      throw Error(d.error || 'Error de servidor');
    }
    return d;
  }

  function actualizarBotones() {
    const ocupado = cargando || generando;
    const preview = $('previewFacturacion');
    const generar = $('generarFacturacion');
    if (preview) preview.disabled = ocupado;
    if (generar) generar.disabled = ocupado || !hayPendientes;
  }

  function pintarStats(r) {
    const stats = $('statsFacturacion');
    stats.replaceChildren();
    [
      ['Por generar', String(r.por_generar)],
      ['Importe por generar', monedaC(r.importe_por_generar_centavos)],
      ['Ya generadas', String(r.generadas)],
      ['Pendientes de lectura', String(r.pendientes_lectura)],
      ['Sin lectura inicial', String(r.sin_lectura_inicial)],
      ['Exentos', String(r.exentos)],
      ['No cobran aún', String(r.no_aplican)],
      ['Suspendidos', String(r.suspendidos)]
    ].forEach(([t, v]) => {
      const div = document.createElement('div');
      div.className = 'stat';
      div.textContent = t;
      const strong = document.createElement('strong');
      strong.textContent = v;
      div.append(strong);
      stats.append(div);
    });
  }

  function pintarTabla() {
    const tbody = $('tablaFacturacion');
    tbody.replaceChildren();
    if (!datosActuales) return;

    const filtro = ($('filtroFacturacion') && $('filtroFacturacion').value) || 'todos';
    const condicion = filtros[filtro] || filtros.todos;
    const filas = datosActuales.usuarios.filter(condicion);

    if (!filas.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'muted';
      td.textContent = 'Sin usuarios para este filtro.';
      tr.append(td);
      tbody.append(tr);
    } else {
      filas.forEach(u => {
        const tr = document.createElement('tr');
        const tdCod = document.createElement('td');
        const sp = document.createElement('span');
        sp.className = 'etiqueta-codigo';
        sp.textContent = u.codigo;
        tdCod.append(sp);
        tr.append(tdCod);

        const tdNombre = document.createElement('td');
        tdNombre.textContent = u.nombre;
        tr.append(tdNombre);

        const tdTarifa = document.createElement('td');
        tdTarifa.textContent = etiquetasTarifa[u.tipo_tarifa] || u.tipo_tarifa;
        tr.append(tdTarifa);

        const tdImporte = document.createElement('td');
        tdImporte.className = 'col-num';
        tdImporte.textContent = u.importe_centavos == null ? '—' : monedaC(u.importe_centavos);
        tr.append(tdImporte);

        const tdEstado = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = claseBadge[u.accion] || 'badge badge-neutro';
        badge.textContent = etiquetas[u.accion] || u.accion;
        tdEstado.append(badge);
        tr.append(tdEstado);

        tbody.append(tr);
      });
    }

    const textoFiltro = filtro === 'todos' ? '' : ` · filtro: ${$('filtroFacturacion').selectedOptions[0].textContent}`;
    $('notaFacturacion').textContent =
      `Periodo ${datosActuales.periodo}: ${datosActuales.usuarios.length} usuarios revisados, mostrando ${filas.length}${textoFiltro}.`;
  }

  function pintarFact(d) {
    datosActuales = d;
    periodoActual = d.periodo;
    pintarStats(d.resumen);
    hayPendientes = d.resumen.por_generar > 0;
    pintarTabla();
    actualizarBotones();
  }

  function limpiarDetalle() {
    datosActuales = null;
    periodoActual = null;
    hayPendientes = false;
    $('statsFacturacion').replaceChildren();
    $('tablaFacturacion').replaceChildren();
    $('notaFacturacion').textContent = 'Elige un periodo y pulsa «Vista previa».';
    actualizarBotones();
  }

  async function vistaPrevia() {
    const periodo = $('periodoFacturacion').value;
    if (!periodo) {
      $('mensajeFacturacion').textContent = 'Selecciona un periodo.';
      return false;
    }
    if (cargando || generando) return false;

    cargando = true;
    hayPendientes = false;
    actualizarBotones();
    $('mensajeFacturacion').textContent = 'Calculando vista previa...';
    try {
      const d = await apiFact('/api/facturacion/preview?periodo=' + encodeURIComponent(periodo));
      pintarFact(d);
      $('mensajeFacturacion').textContent = d.resumen.por_generar
        ? `Se generarán ${d.resumen.por_generar} facturas por ${monedaC(d.resumen.importe_por_generar_centavos)}.`
        : 'No hay facturas de cuota fija pendientes para este periodo.';
      return true;
    } catch (e) {
      datosActuales = null;
      periodoActual = null;
      hayPendientes = false;
      $('statsFacturacion').replaceChildren();
      $('tablaFacturacion').replaceChildren();
      $('notaFacturacion').textContent = 'No se pudo cargar la vista previa.';
      $('mensajeFacturacion').textContent = 'Error: ' + e.message;
      return false;
    } finally {
      cargando = false;
      actualizarBotones();
    }
  }

  $('previewFacturacion').addEventListener('click', vistaPrevia);

  $('periodoFacturacion').addEventListener('change', () => {
    $('mensajeFacturacion').textContent = '';
    limpiarDetalle();
  });

  $('filtroFacturacion').addEventListener('change', pintarTabla);

  $('generarFacturacion').addEventListener('click', async () => {
    if (!hayPendientes || !periodoActual || cargando || generando || !datosActuales) return;
    const periodo = periodoActual;
    const r = datosActuales.resumen;
    if (!window.confirm(
      `¿Generar ${r.por_generar} facturas de cuota fija del periodo ${periodo} por ${monedaC(r.importe_por_generar_centavos)}? Se crearán facturas en la base activa.`
    )) return;

    generando = true;
    actualizarBotones();
    $('mensajeFacturacion').textContent = 'Generando facturas...';
    try {
      const d = await apiFact('/api/facturacion/generar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ periodo })
      });
      generando = false;
      await vistaPrevia();
      $('mensajeFacturacion').textContent =
        `✅ ${d.datos.generadas} facturas generadas por ${monedaC(d.datos.importe_centavos)} en el periodo ${periodo}.`;
    } catch (e) {
      generando = false;
      $('mensajeFacturacion').textContent = 'Error: ' + e.message;
    } finally {
      generando = false;
      actualizarBotones();
    }
  });

  const hoyFact = new Date();
  const pf = n => String(n).padStart(2, '0');
  $('periodoFacturacion').value = `${hoyFact.getFullYear()}-${pf(hoyFact.getMonth() + 1)}`;
  const navFact = document.querySelector('[data-tab="facturacion"]');
  if (navFact) navFact.addEventListener('click', () => { vistaPrevia(); });
})();
