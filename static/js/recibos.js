/* Cobros, avisos de cobro y recibos de pago (impresión térmica 58 mm / 80 mm) */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');
  const money = c => 'C$' + (Number(c || 0) / 100).toFixed(2);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));

  function ahoraTexto() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function fechaHora(valor) {
    if (!valor) return '—';
    if (valor instanceof Date) {
      return `${pad(valor.getDate())}/${pad(valor.getMonth() + 1)}/${String(valor.getFullYear()).slice(-2)} ${pad(valor.getHours())}:${pad(valor.getMinutes())}`;
    }
    const s = String(valor).trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
    if (m) {
      return `${m[3]}/${m[2]}/${m[1].slice(-2)}${m[4] !== undefined ? ' ' + m[4] + ':' + m[5] : ''}`;
    }
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    return s;
  }

  function hoyISO() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function fechaParaPeriodo(periodo) {
    const partes = String(periodo || '').split('-').map(Number);
    const anio = partes[0], mes = partes[1];
    if (!anio || !mes) return hoyISO();
    const hoy = new Date();
    if (hoy.getFullYear() === anio && hoy.getMonth() + 1 === mes) return `${periodo}-${pad(hoy.getDate())}`;
    const ultimo = new Date(anio, mes, 0).getDate();
    return `${periodo}-${pad(ultimo)}`;
  }

  async function apiRec(url, op) {
    const r = await fetch(url, { cache: 'no-store', ...(op || {}) });
    let d;
    try { d = await r.json(); } catch { throw Error('Respuesta inválida del servidor'); }
    if (!r.ok) {
      const e = Error(d.error || ('HTTP ' + r.status));
      e.status = r.status;
      throw e;
    }
    return d;
  }

  function setEstado(texto) {
    const el = $('recEstado');
    if (el) el.textContent = texto;
  }

  const estado = {
    usuario: null,
    periodo: null,
    datos: null,
    calculo: null,
    factura: null,
    aviso: null,
    pago: null,
    recibo: null,
    seleccion: null,
    clavePago: null,
  };

  function linea(etiqueta, valor) {
    return `<div class="doc-linea"><span>${esc(etiqueta)}</span><span>${esc(valor)}</span></div>`;
  }

  function renderAvisoHTML(d) {
    const impreso = ahoraTexto();
    const lecturas = d.anterior == null
      ? '<p class="doc-nota">Cargo histórico migrado (sin lectura de medidor registrada).</p>'
      : [
        linea('Lectura anterior', `${d.anterior} m³`),
        linea('Lectura actual', `${d.actual} m³`),
        linea('Consumo', `${d.consumo} m³`),
      ].join('');
    return `
      <div class="doc-cabecera">
        <h2>AGUA POTABLE<br>EL HATILLO</h2>
        <h3>AVISO DE COBRO</h3>
      </div>
      ${linea('Referencia', d.referencia || ('FAC-' + d.numero))}
      ${linea('Usuario', `${d.codigo} · ${d.nombre}`)}
      ${linea('Periodo', d.periodo || '—')}
      ${linea('Fecha de emisión', fechaHora(d.fecha_emision))}
      ${d.fecha_lectura ? linea('Fecha de lectura', fechaHora(d.fecha_lectura)) : ''}
      <div class="doc-bloque">${lecturas}</div>
      <div class="doc-bloque">
        ${linea('Total factura', money(d.importe_centavos))}
        ${linea('Pagado', money(d.pagado_centavos))}
      </div>
      <div class="doc-total">SALDO A PAGAR<br>${esc(money(d.saldo_centavos))}</div>
      ${linea('Estado', d.estado || '—')}
      <div class="doc-pie">
        <p class="doc-sello">Impreso: ${esc(fechaHora(impreso))}</p>
        <p>Este aviso no acredita pago.</p>
      </div>`;
  }

  function renderReciboHTML(d) {
    const impreso = ahoraTexto();
    const concepto = d.concepto || (d.tipo === 'derecho' ? 'Derecho de agua' : 'Servicio mensual');
    return `
      <div class="doc-cabecera">
        <h2>AGUA POTABLE<br>EL HATILLO</h2>
        <h3>COMPROBANTE DE PAGO</h3>
        <p class="doc-nota">${esc(concepto)}</p>
      </div>
      ${linea('Referencia', d.referencia || ('PAG-' + d.numero))}
      ${linea('Usuario', `${d.codigo} · ${d.nombre}`)}
      ${linea('Periodo', d.periodo || '—')}
      ${linea('Fecha de pago', fechaHora(d.fecha_pago))}
      ${linea('Fecha de emisión', fechaHora(d.fecha_emision || d.fecha_pago))}
      <div class="doc-bloque">
        ${linea('Total factura', money(d.total_centavos))}
        ${linea('Saldo anterior', money(d.saldo_anterior_centavos))}
      </div>
      <div class="doc-total">ABONO RECIBIDO<br>${esc(money(d.importe_centavos))}</div>
      <div class="doc-bloque">
        ${linea('Saldo pendiente', money(d.saldo_centavos))}
        ${linea('Estado', d.estado || '—')}
      </div>
      <div class="doc-pie">
        <p class="doc-sello">Impreso: ${esc(fechaHora(impreso))}</p>
        <p>Pago registrado en el sistema.</p>
      </div>`;
  }

  function aplicarAnchoPreview() {
    const ancho = ($('cobAnchoImpresion') && $('cobAnchoImpresion').value === '58') ? '58' : '80';
    [$('cobPreviewAviso'), $('cobPreviewRecibo')].forEach(el => {
      if (!el) return;
      el.classList.remove('ancho-58', 'ancho-80');
      el.classList.add('ancho-' + ancho);
    });
  }

  function resetPreview(el, texto) {
    if (!el) return;
    el.classList.add('muted');
    el.classList.remove('ancho-58', 'ancho-80');
    el.textContent = texto;
    aplicarAnchoPreview();
  }

  function pintarPreview(contenedor, html) {
    if (!contenedor) return;
    contenedor.classList.remove('muted');
    contenedor.innerHTML = `<div class="doc-thermal">${html}</div>`;
    aplicarAnchoPreview();
  }

  function actualizarControles() {
    const factura = estado.factura;
    const aviso = estado.aviso;
    const recibo = estado.recibo;
    const reciboValido = !!(recibo && recibo.numero && recibo.referencia);

    if ($('cobVerAviso')) $('cobVerAviso').disabled = !factura;
    if ($('cobVerRecibo')) $('cobVerRecibo').disabled = !reciboValido;

    if (estado.seleccion === 'aviso' && !aviso) estado.seleccion = null;
    if (estado.seleccion === 'recibo' && !reciboValido) estado.seleccion = null;

    if ($('cobSelAviso')) {
      $('cobSelAviso').disabled = !aviso;
      $('cobSelAviso').checked = estado.seleccion === 'aviso';
      if ($('cobSelAvisoTexto')) {
        $('cobSelAvisoTexto').textContent = aviso
          ? `(${aviso.referencia || ('FAC-' + aviso.numero)} · ${money(aviso.saldo_centavos)})`
          : '(sin factura)';
      }
    }
    if ($('cobSelRecibo')) {
      $('cobSelRecibo').disabled = !reciboValido;
      $('cobSelRecibo').checked = estado.seleccion === 'recibo';
      if ($('cobSelReciboTexto')) {
        $('cobSelReciboTexto').textContent = reciboValido
          ? `(${recibo.referencia} · ${money(recibo.importe_centavos)})`
          : '(sin pago registrado)';
      }
    }

    const imprimir = $('cobImprimir');
    if (imprimir) imprimir.disabled = !estado.seleccion;

    const ayuda = $('cobImprimirAyuda');
    if (ayuda) {
      if (!estado.seleccion) {
        ayuda.textContent = 'Selecciona un aviso o un recibo de pago válido para habilitar la impresión.';
      } else if (estado.seleccion === 'aviso') {
        ayuda.textContent = 'Se imprimirá únicamente el aviso de cobro seleccionado. No se registrará ningún pago.';
      } else {
        ayuda.textContent = `Se imprimirá únicamente el recibo de pago ${recibo.referencia}. No se registrará ningún pago.`;
      }
    }

    const ayudaRecibo = $('cobReciboAyuda');
    if (ayudaRecibo) {
      if (estado.seleccion === 'recibo') {
        ayudaRecibo.textContent = `Recibo de pago ${recibo.referencia} seleccionado. Se imprimirá solo este comprobante.`;
      } else if (estado.seleccion === 'aviso') {
        ayudaRecibo.textContent = 'Aviso de cobro seleccionado. El recibo de pago está deshabilitado hasta registrar o seleccionar un pago.';
      } else {
        ayudaRecibo.textContent = 'El recibo de pago se habilita solo cuando hay un pago válido registrado o seleccionado.';
      }
    }
  }

  function motivoNoFacturable(d) {
    const u = d.usuario || {};
    if (d.factura) {
      return `Este periodo ya tiene la factura ${d.factura.numero} por ${money(d.factura.importe_centavos)}. Puedes registrar el pago en el paso 8.`;
    }
    if (u.estado !== 'activo') return 'El usuario no está activo; no se puede generar una factura nueva.';
    if (u.tipo_tarifa !== 'normal') return 'La tarifa del usuario no es por consumo. Genera su factura en Facturación o revisa su tarifa en Usuarios.';
    if (!d.tiene_medidor_verificado) return 'El usuario no tiene medidor verificado.';
    if (!d.lectura_anterior) return 'No hay lectura inicial registrada. Regístrala en Usuarios → Editar usuario.';
    return 'No se puede generar factura para este periodo.';
  }

  function pintarInfoUsuario(d) {
    const u = d.usuario;
    const medidor = Number(u.medidor_verificado) === 1 && Number(u.tiene_medidor) === 1
      ? `Sí · ${u.numero_medidor || 'sin número'} (verificado)`
      : (Number(u.tiene_medidor) === 1 ? 'Sí (no verificado)' : 'No');
    const tarifa = u.tipo_tarifa === 'normal'
      ? 'Por consumo (normal)'
      : u.tipo_tarifa === 'minima'
        ? 'Cuota fija'
        : u.tipo_tarifa === 'especial'
          ? `Especial ${money(u.tarifa_especial_centavos)}`
          : 'Exento';
    const el = $('cobInfoUsuario');
    el.classList.remove('muted');
    el.innerHTML = `
      <div class="ficha-fila"><span>Código</span><strong>${esc(u.codigo)}</strong></div>
      <div class="ficha-fila"><span>Nombre</span><strong>${esc(u.nombre)}</strong></div>
      <div class="ficha-fila"><span>Comunidad / dirección</span><strong>${esc([u.comunidad, u.direccion].filter(Boolean).join(' · ') || '—')}</strong></div>
      <div class="ficha-fila"><span>Teléfono / cédula</span><strong>${esc([u.telefono, u.cedula].filter(Boolean).join(' · ') || '—')}</strong></div>
      <div class="ficha-fila"><span>Servicio / estado</span><strong>${esc((u.tipo_servicio || '—') + ' · ' + (u.estado || '—'))}</strong></div>
      <div class="ficha-fila"><span>Medidor</span><strong>${esc(medidor)}</strong></div>
      <div class="ficha-fila"><span>Tarifa</span><strong>${esc(tarifa)}</strong></div>
      <div class="ficha-fila"><span>Periodo consultado</span><strong>${esc(d.periodo)}</strong></div>`;
  }

  function pintarLecturaAnterior(d) {
    const el = $('cobLecturaAnterior');
    const l = d.lectura_anterior;
    if (!l) {
      el.classList.add('muted');
      el.textContent = d.tiene_medidor_verificado
        ? 'Sin lectura anterior registrada. Registra la lectura inicial en Usuarios → Editar usuario.'
        : 'El usuario no tiene medidor verificado.';
      return;
    }
    el.classList.remove('muted');
    el.innerHTML = `
      <div class="ficha-fila"><span>Última lectura</span><strong>${esc(l.lectura)} m³</strong></div>
      <div class="ficha-fila"><span>Fecha</span><strong>${esc(fechaHora(l.fecha_lectura))}</strong></div>
      <div class="ficha-fila"><span>Origen</span><strong>${esc(l.origen === 'inicial' ? 'Lectura inicial' : ('Lectura mensual' + (l.periodo ? ' ' + l.periodo : '')))}</strong></div>`;
  }

  function pintarFacturaEstado(d) {
    const el = $('cobFacturaEstado');
    if (d.factura) {
      el.textContent = `Factura ${d.factura.numero} ya guardada: total ${money(d.factura.importe_centavos)}, pagado ${money(d.factura.pagado_centavos)}, saldo ${money(d.factura.saldo_centavos)} (${d.factura.estado}).`;
    } else if (d.puede_facturar) {
      el.textContent = 'Calcula el consumo y el importe para habilitar el guardado de la lectura y la factura.';
    } else {
      el.textContent = motivoNoFacturable(d);
    }
    $('cobFacturaMsg').textContent = '';
  }

  function actualizarImportePago() {
    const sel = $('cobFacturaPago');
    const opt = sel.options[sel.selectedIndex];
    const importe = $('cobImportePago');
    if (!opt || !opt.value) { importe.value = ''; importe.disabled = true; return; }
    const saldo = Number(opt.dataset.saldo || 0) / 100;
    importe.disabled = false;
    importe.max = saldo.toFixed(2);
    importe.value = saldo.toFixed(2);
    estado.clavePago = null;
  }

  function pintarPagoPosible(d, mantenerPago) {
    const sel = $('cobFacturaPago');
    const importe = $('cobImportePago');
    const btn = $('cobRegistrarPago');
    const info = $('cobFacturaInfo');
    const opciones = [];
    (d.pendientes || []).forEach(f => opciones.push({
      valor: `servicio|${f.periodo}`,
      texto: `${f.periodo} · ${f.numero} · saldo ${money(f.saldo_centavos)}`,
      saldo: f.saldo_centavos,
      tipo: 'servicio',
      periodo: f.periodo,
    }));
    if (d.derecho && d.derecho.saldo_centavos > 0) {
      opciones.push({
        valor: 'derecho|',
        texto: `Derecho de agua · saldo ${money(d.derecho.saldo_centavos)}`,
        saldo: d.derecho.saldo_centavos,
        tipo: 'derecho',
        periodo: '',
      });
    }

    const anterior = sel.value;
    sel.replaceChildren();
    if (!opciones.length) {
      sel.append(new Option('Sin facturas pendientes', ''));
      sel.disabled = true;
      importe.disabled = true;
      importe.value = '';
      btn.disabled = true;
      info.classList.add('muted');
      info.textContent = d.factura
        ? `La factura ${d.factura.numero} no tiene saldo pendiente.`
        : 'No hay facturas pendientes para este usuario.';
      $('cobPagoMsg').textContent = '';
      return;
    }

    opciones.forEach(o => {
      const opt = new Option(o.texto, o.valor);
      opt.dataset.saldo = String(o.saldo);
      opt.dataset.tipo = o.tipo;
      opt.dataset.periodo = o.periodo;
      sel.append(opt);
    });
    const actual = `servicio|${d.periodo}`;
    if (mantenerPago && opciones.some(o => o.valor === anterior)) sel.value = anterior;
    else if (opciones.some(o => o.valor === actual)) sel.value = actual;
    else sel.value = opciones[0].valor;

    sel.disabled = false;
    importe.disabled = false;
    btn.disabled = false;
    info.classList.remove('muted');
    const totalPend = opciones.reduce((s, o) => s + o.saldo, 0);
    info.textContent = `Saldo pendiente del usuario: ${money(totalPend)} en ${opciones.length} concepto(s). Puedes registrar pago completo o abono parcial.`;
    actualizarImportePago();
    $('cobPagoMsg').textContent = '';
  }

  function pintarPagosUsuario(d) {
    const sel = $('cobPagoUsuario');
    const btn = $('cobVerPagoUsuario');
    const pagos = d.pagos || [];
    sel.replaceChildren();
    if (!pagos.length) {
      sel.append(new Option('Sin pagos registrados', ''));
      sel.disabled = true;
      btn.disabled = true;
      return;
    }
    pagos.forEach(p => {
      const extra = p.periodos ? ' · ' + p.periodos : (p.tipo === 'derecho' ? ' · Derecho' : '');
      sel.append(new Option(`${p.fecha_pago ? fechaHora(p.fecha_pago) : '—'} · PAG-${p.id} · ${money(p.importe_centavos)}${extra}`, String(p.id)));
    });
    sel.disabled = false;
    btn.disabled = false;
  }

  async function prepararAviso(autoSeleccionar = true) {
    if (!estado.usuario || !estado.periodo) throw Error('Consulta primero un usuario y un periodo');
    const d = await apiRec(`/api/recibos/aviso/${encodeURIComponent(estado.usuario.codigo)}/${encodeURIComponent(estado.periodo)}`);
    estado.aviso = d;
    pintarPreview($('cobPreviewAviso'), renderAvisoHTML(d));
    if (autoSeleccionar) estado.seleccion = 'aviso';
    actualizarControles();
    return d;
  }

  function prepararRecibo(datos, autoSeleccionar = true) {
    if (!datos || !datos.numero || !datos.referencia) throw Error('No hay un pago válido para mostrar');
    estado.pago = datos;
    estado.recibo = datos;
    pintarPreview($('cobPreviewRecibo'), renderReciboHTML(datos));
    if (autoSeleccionar) estado.seleccion = 'recibo';
    actualizarControles();
  }

  async function consultarUsuario(mantenerPago = null) {
    const codigo = $('recUsuario').value;
    const periodo = $('recPeriodo').value;
    if (!codigo) throw Error('Selecciona un usuario');
    if (!periodo) throw Error('Selecciona el periodo del servicio');
    setEstado('Consultando usuario...');
    const d = await apiRec(`/api/cobros/usuario/${encodeURIComponent(codigo)}?periodo=${encodeURIComponent(periodo)}`);

    estado.datos = d;
    estado.usuario = d.usuario;
    estado.periodo = d.periodo;
    estado.factura = d.factura || null;
    estado.calculo = null;
    estado.aviso = null;
    estado.clavePago = null;
    if (!mantenerPago) {
      estado.pago = null;
      estado.recibo = null;
      estado.seleccion = null;
      resetPreview($('cobPreviewAviso'), 'Sin aviso para mostrar.');
      resetPreview($('cobPreviewRecibo'), 'Sin pago registrado para mostrar.');
    }

    pintarInfoUsuario(d);
    pintarLecturaAnterior(d);

    const puede = !!d.puede_facturar;
    $('cobLecturaActual').disabled = !puede;
    $('cobFechaLectura').disabled = !puede;
    $('cobObservaciones').disabled = !puede;
    $('cobCalcular').disabled = !puede;
    if (puede) {
      $('cobLecturaActual').value = '';
      $('cobFechaLectura').value = fechaParaPeriodo(periodo);
      $('cobObservaciones').value = '';
      $('cobLecturaActual').min = d.lectura_anterior ? String(d.lectura_anterior.lectura) : '0';
      $('cobLecturaMsg').textContent = d.lectura_anterior
        ? `Lectura anterior: ${d.lectura_anterior.lectura} m³. Escribe la lectura actual y pulsa «Calcular consumo e importe».`
        : '';
    } else {
      $('cobLecturaMsg').textContent = motivoNoFacturable(d);
    }

    $('cobConsumo').textContent = '—';
    $('cobImporte').textContent = '—';
    $('cobGuardarFactura').disabled = true;
    pintarFacturaEstado(d);
    pintarPagoPosible(d, !!mantenerPago);
    pintarPagosUsuario(d);

    if (d.factura) {
      await prepararAviso(!mantenerPago);
    } else {
      $('cobVerAviso').disabled = true;
      resetPreview(
        $('cobPreviewAviso'),
        d.puede_facturar
          ? 'Guarda la factura para preparar el aviso de cobro.'
          : 'No hay factura guardada para este periodo.'
      );
    }

    if (mantenerPago) {
      prepararRecibo(mantenerPago, true);
    }

    actualizarControles();
    setEstado('Usuario consultado. Factura del periodo: ' + (d.factura ? d.factura.numero : 'pendiente de generar') + '.');
    return d;
  }

  async function calcular() {
    if (!estado.usuario) throw Error('Consulta primero un usuario');
    const periodo = estado.periodo;
    const fecha = $('cobFechaLectura').value;
    const raw = $('cobLecturaActual').value.trim();
    if (!fecha) throw Error('Indica la fecha de lectura');
    if (!/^\d+$/.test(raw)) throw Error('La lectura actual debe ser un número entero mayor o igual que cero');
    const lectura = Number(raw);
    if (!Number.isSafeInteger(lectura) || lectura < 0) throw Error('Lectura actual inválida');
    const anterior = estado.datos && estado.datos.lectura_anterior ? estado.datos.lectura_anterior.lectura : null;
    if (anterior != null && lectura < anterior) {
      throw Error(`La lectura actual no puede ser menor que la anterior (${anterior} m³)`);
    }
    if (fecha.slice(0, 7) !== periodo) throw Error('La fecha de lectura debe pertenecer al periodo seleccionado');

    const boton = $('cobCalcular');
    boton.disabled = true;
    try {
      const d = await apiRec('/api/lecturas/calcular', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codigo: estado.usuario.codigo, periodo, fecha, lectura_actual: lectura }),
      });
      estado.calculo = {
        codigo: estado.usuario.codigo,
        periodo,
        fecha,
        lectura_actual: lectura,
        observaciones: $('cobObservaciones').value.trim() || null,
      };
      $('cobConsumo').textContent = `${d.consumo} m³`;
      $('cobImporte').textContent = `${money(d.importe_centavos)} · ${d.tarifa === 'normal' ? 'por consumo' : d.tarifa}`;
      let msg = `Consumo: ${d.consumo} m³ · Importe: ${money(d.importe_centavos)}.`;
      if (d.advertencia) msg += ` ⚠️ ${d.advertencia}`;
      $('cobLecturaMsg').textContent = msg;
      $('cobFacturaEstado').textContent = `Listo para guardar. Se creará una factura por ${money(d.importe_centavos)}.`;
      $('cobGuardarFactura').disabled = false;
    } finally {
      boton.disabled = !(estado.datos && estado.datos.puede_facturar);
    }
  }

  async function guardarFactura() {
    if (!estado.calculo) throw Error('Calcula primero el consumo y el importe');
    const datos = { ...estado.calculo, observaciones: $('cobObservaciones').value.trim() || null };
    if (!window.confirm(`¿Guardar la lectura ${datos.lectura_actual} m³ del periodo ${datos.periodo} y generar la factura?`)) return;
    const btn = $('cobGuardarFactura');
    btn.disabled = true;
    estado.calculo = null;
    try {
      const r = await apiRec('/api/lecturas/mensual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos),
      });
      if (typeof window.aguaRecargarTodo === 'function') window.aguaRecargarTodo().catch(() => {});
      await consultarUsuario();
      $('cobConsumo').textContent = `${r.datos.consumo} m³`;
      $('cobImporte').textContent = money(r.datos.importe_centavos);
      $('cobFacturaMsg').textContent = `Factura generada correctamente: ${money(r.datos.importe_centavos)}.`;
      setEstado('Lectura guardada y factura generada. Puedes registrar el pago en el paso 8.');
    } catch (e) {
      $('cobFacturaMsg').textContent = 'Error: ' + e.message;
      if (/ya existe/i.test(e.message)) {
        try { await consultarUsuario(); } catch { /* conservar mensaje original */ }
        $('cobFacturaMsg').textContent = 'Error: ' + e.message;
      }
    }
  }

  async function registrarPago() {
    if (!estado.usuario) throw Error('Consulta primero un usuario');
    const sel = $('cobFacturaPago');
    const opt = sel.options[sel.selectedIndex];
    if (!opt || !opt.value) throw Error('No hay una factura pendiente seleccionada');
    const partes = opt.value.split('|');
    const tipo = partes[0];
    const periodo = partes[1] || '';
    const saldo = Number(opt.dataset.saldo || 0);
    const raw = $('cobImportePago').value.trim();
    if (!raw || !(Number(raw) > 0)) throw Error('Indica un importe recibido mayor que cero');
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw Error('Usa como máximo dos decimales');
    const centavos = Math.round(Number(raw) * 100);
    if (centavos <= 0) throw Error('Importe inválido');
    if (centavos > saldo) throw Error(`El importe supera el saldo pendiente (${money(saldo)})`);

    const concepto = tipo === 'servicio' ? `periodo ${periodo}` : 'derecho de agua';
    if (!window.confirm(`¿Registrar un pago de ${money(centavos)} para ${estado.usuario.codigo} · ${estado.usuario.nombre} (${concepto})? Esta acción guarda el pago en la base de datos.`)) return;

    if (!estado.clavePago) {
      estado.clavePago = (window.crypto && typeof window.crypto.randomUUID === 'function')
        ? window.crypto.randomUUID()
        : 'pago-' + Date.now() + '-' + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
    }
    const body = {
      codigo: estado.usuario.codigo,
      tipo,
      importe: raw,
      clave_idempotencia: estado.clavePago,
    };
    if (tipo === 'servicio') body.periodo = periodo;

    const btn = $('cobRegistrarPago');
    btn.disabled = true;
    try {
      const d = await apiRec('/api/recibos/pago', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      estado.clavePago = null;
      const msgPago = d.duplicado
        ? `Este pago ya estaba registrado (${d.referencia}); no se duplicó.`
        : `Pago registrado: ${d.referencia} por ${money(d.importe_centavos)}. Saldo pendiente: ${money(d.saldo_centavos)} (${d.estado}).`;
      if (typeof window.aguaRecargarTodo === 'function') window.aguaRecargarTodo().catch(() => {});
      await consultarUsuario(d);
      $('cobPagoMsg').textContent = msgPago;
      setEstado(d.duplicado ? msgPago : 'Pago registrado. Recibo de pago listo para vista previa o impresión.');
    } catch (e) {
      $('cobPagoMsg').textContent = 'Error: ' + e.message;
      btn.disabled = !(opt && opt.value);
      throw e;
    }
  }

  async function cargarPagoUsuario() {
    const id = $('cobPagoUsuario').value;
    if (!id) throw Error('Selecciona un pago registrado del usuario');
    const d = await apiRec(`/api/recibos/pago/${encodeURIComponent(id)}`);
    prepararRecibo(d, true);
    setEstado(`Recibo ${d.referencia} listo para vista previa o reimpresión.`);
  }

  async function verPagoPorId(id) {
    if (!id) return;
    setEstado('Consultando comprobante existente...');
    const d = await apiRec(`/api/recibos/pago/${encodeURIComponent(id)}`);
    if (!estado.usuario || estado.usuario.codigo !== d.codigo) {
      estado.aviso = null;
      resetPreview($('cobPreviewAviso'), 'Sin aviso para mostrar.');
    }
    prepararRecibo(d, true);
    setEstado(`Recibo ${d.referencia} listo. Pulsa IMPRIMIR para reimprimir sin registrar otro pago.`);
    const paso10 = $('pasoCobro10');
    if (paso10) paso10.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function prepararZonaImpresion() {
    const docAviso = $('docAviso');
    const docRecibo = $('docRecibo');
    if (docAviso) docAviso.innerHTML = estado.aviso ? renderAvisoHTML(estado.aviso) : '';
    if (docRecibo) docRecibo.innerHTML = estado.recibo ? renderReciboHTML(estado.recibo) : '';
  }

  function imprimirSeleccion(seleccionForzada) {
    const sel = seleccionForzada || estado.seleccion;
    if (!sel) {
      setEstado('Selecciona un aviso o un recibo de pago válido antes de imprimir.');
      return;
    }
    if (sel === 'recibo' && !(estado.recibo && estado.recibo.numero && estado.recibo.referencia)) {
      setEstado('No hay un pago válido registrado. El recibo de pago está deshabilitado.');
      return;
    }
    if (sel === 'aviso' && !estado.aviso) {
      setEstado('No hay aviso de cobro preparado.');
      return;
    }

    prepararZonaImpresion();
    const ancho = ($('cobAnchoImpresion') && $('cobAnchoImpresion').value === '58') ? '58' : '80';
    const body = document.body;
    body.classList.remove('imprimiendo', 'imprimiendo-aviso', 'imprimiendo-recibo', 'ancho-58', 'ancho-80');
    body.classList.add('imprimiendo', sel === 'aviso' ? 'imprimiendo-aviso' : 'imprimiendo-recibo', 'ancho-' + ancho);

    let style = $('estiloPaginaImpresion');
    if (!style) {
      style = document.createElement('style');
      style.id = 'estiloPaginaImpresion';
      document.head.append(style);
    }
    style.textContent = `@page { size: ${ancho}mm auto; margin: ${ancho === '58' ? '2mm' : '4mm'}; }`;

    let temporizador = null;
    const limpiar = () => {
      clearTimeout(temporizador);
      body.classList.remove('imprimiendo', 'imprimiendo-aviso', 'imprimiendo-recibo', 'ancho-58', 'ancho-80');
      if (style) style.textContent = '';
    };
    window.addEventListener('afterprint', limpiar, { once: true });
    try {
      window.print();
    } finally {
      temporizador = setTimeout(limpiar, 30000);
    }
    setEstado(sel === 'aviso'
      ? 'Aviso de cobro enviado a impresión (no registra pagos).'
      : `Recibo ${estado.recibo.referencia} enviado a impresión (no registra pagos).`);
  }

  async function imprimirAvisoExterno(codigo, periodo, elEstado) {
    try {
      if (elEstado) elEstado.textContent = 'Preparando aviso...';
      const d = await apiRec(`/api/recibos/aviso/${encodeURIComponent(codigo)}/${encodeURIComponent(periodo)}`);
      estado.aviso = d;
      estado.pago = null;
      estado.recibo = null;
      estado.seleccion = 'aviso';
      pintarPreview($('cobPreviewAviso'), renderAvisoHTML(d));
      resetPreview($('cobPreviewRecibo'), 'Sin pago registrado para mostrar.');
      actualizarControles();
      imprimirSeleccion('aviso');
      if (elEstado) elEstado.textContent = 'Aviso listo.';
    } catch (e) {
      if (elEstado) elEstado.textContent = 'Error: ' + e.message;
    }
  }

  function filtrarUsuarios() {
    const sel = $('recUsuario');
    if (!sel) return;
    const q = ($('cobBuscarUsuario').value || '').trim().toLocaleLowerCase('es');
    const actual = sel.value;
    const fuente = (typeof window.aguaListaUsuarios === 'function' && window.aguaListaUsuarios().length)
      ? window.aguaListaUsuarios().map(u => ({ codigo: u.codigo, texto: u.codigo + ' - ' + u.nombre }))
      : Array.from(sel.options).filter(o => o.value).map(o => ({ codigo: o.value, texto: o.textContent }));
    const filtrada = q
      ? fuente.filter(u => u.texto.toLocaleLowerCase('es').includes(q))
      : fuente;
    sel.replaceChildren(new Option('Selecciona usuario', ''));
    filtrada.forEach(u => sel.append(new Option(u.texto, u.codigo)));
    if (filtrada.some(u => u.codigo === actual)) sel.value = actual;
  }

  async function accion(fn) {
    try {
      setEstado('Procesando...');
      await fn();
    } catch (e) {
      setEstado('Error: ' + e.message);
    }
  }

  function iniciar() {
    if (!$('recPeriodo')) return;
    if (!$('recPeriodo').value) {
      const d = new Date();
      $('recPeriodo').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    }
    if ($('cobFechaLectura') && !$('cobFechaLectura').value) {
      $('cobFechaLectura').value = fechaParaPeriodo($('recPeriodo').value);
    }
    aplicarAnchoPreview();
    actualizarControles();
  }

  if ($('recPeriodo')) {
    $('recPeriodo').addEventListener('change', () => {
      if ($('cobFechaLectura') && !$('cobFechaLectura').disabled) {
        $('cobFechaLectura').value = fechaParaPeriodo($('recPeriodo').value);
      }
      estado.calculo = null;
      $('cobGuardarFactura').disabled = true;
      $('cobConsumo').textContent = '—';
      $('cobImporte').textContent = '—';
      $('cobLecturaMsg').textContent = '';
    });
    $('cobBuscarUsuario').addEventListener('input', filtrarUsuarios);
    $('cobBuscarUsuario').addEventListener('focus', () => { if ($('cobBuscarUsuario').value.trim()) filtrarUsuarios(); });
    $('cobConsultar').addEventListener('click', () => accion(() => consultarUsuario()));
    $('cobCalcular').addEventListener('click', () => accion(calcular));
    $('cobGuardarFactura').addEventListener('click', () => accion(guardarFactura));
    $('cobFacturaPago').addEventListener('change', () => {
      actualizarImportePago();
      $('cobPagoMsg').textContent = '';
    });
    $('cobImportePago').addEventListener('input', () => { estado.clavePago = null; });
    $('cobRegistrarPago').addEventListener('click', () => accion(registrarPago));
    $('cobVerAviso').addEventListener('click', () => accion(async () => {
      await prepararAviso(true);
      setEstado('Aviso de cobro listo para vista previa.');
    }));
    $('cobVerPagoUsuario').addEventListener('click', () => accion(cargarPagoUsuario));
    $('cobVerRecibo').addEventListener('click', () => accion(async () => {
      if (!estado.recibo) throw Error('No hay un pago válido registrado para mostrar');
      prepararRecibo(estado.recibo, true);
      setEstado(`Recibo ${estado.recibo.referencia} listo para vista previa o impresión.`);
    }));
    $('cobSelAviso').addEventListener('change', e => {
      if (e.target.checked) { estado.seleccion = 'aviso'; actualizarControles(); }
    });
    $('cobSelRecibo').addEventListener('change', e => {
      if (e.target.checked) { estado.seleccion = 'recibo'; actualizarControles(); }
    });
    $('cobImprimir').addEventListener('click', () => accion(async () => { imprimirSeleccion(); }));
    $('cobAnchoImpresion').addEventListener('change', aplicarAnchoPreview);
  }

  async function prepararPagoDesdeHistorial(codigo, periodo) {
    if (!codigo || !periodo) throw Error('Falta el usuario o el periodo a pagar');
    const selUsuario = $('recUsuario');
    const selPeriodo = $('recPeriodo');
    const selFactura = $('cobFacturaPago');
    if (!selUsuario || !selPeriodo || !selFactura) throw Error('No está disponible la pantalla de cobros');

    const buscador = $('cobBuscarUsuario');
    if (buscador && buscador.value) {
      buscador.value = '';
      filtrarUsuarios();
    }
    if (!Array.from(selUsuario.options).some(o => o.value === codigo)) {
      if (typeof window.aguaRecargarUsuarios === 'function') {
        await window.aguaRecargarUsuarios();
      }
      if (buscador && buscador.value) {
        buscador.value = '';
        filtrarUsuarios();
      }
    }
    if (!Array.from(selUsuario.options).some(o => o.value === codigo)) {
      throw Error(`No se encontró el usuario ${codigo} en la lista de cobros`);
    }

    selUsuario.value = codigo;
    selPeriodo.value = periodo;
    selPeriodo.dispatchEvent(new Event('change', { bubbles: true }));
    await consultarUsuario();

    const esperado = `servicio|${periodo}`;
    if (!Array.from(selFactura.options).some(o => o.value === esperado)) {
      throw Error(`El periodo ${periodo} ya no tiene saldo pendiente. Actualiza el historial.`);
    }
    selFactura.value = esperado;
    actualizarImportePago();
    const opt = selFactura.options[selFactura.selectedIndex];
    const saldo = opt ? Number(opt.dataset.saldo || 0) : 0;
    const msg = `Periodo ${periodo} seleccionado para pago. Saldo pendiente: ${money(saldo)}. Revisa el importe y pulsa «Registrar pago».`;
    $('cobPagoMsg').textContent = msg;
    setEstado(`Pago preparado para ${codigo} · periodo ${periodo}. No se ha registrado ningún pago.`);

    const paso8 = $('pasoCobro8');
    if (paso8) paso8.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const importe = $('cobImportePago');
    if (importe) {
      try { importe.focus({ preventScroll: true }); importe.select(); } catch (e) { /* foco opcional */ }
    }
  }

  document.addEventListener('click', e => {
    const btnPago = e.target.closest('[data-recibo-pago]');
    if (btnPago) {
      accion(() => verPagoPorId(btnPago.dataset.reciboPago));
      return;
    }
    const btnPagar = e.target.closest('[data-pagar-codigo]');
    if (btnPagar) {
      const codigo = btnPagar.dataset.pagarCodigo;
      const periodo = btnPagar.dataset.pagarPeriodo;
      const nav = document.querySelector('.nav-item[data-tab="recibos"]');
      if (nav) nav.click();
      accion(() => prepararPagoDesdeHistorial(codigo, periodo));
      return;
    }
    const btnAviso = e.target.closest('[data-aviso-codigo]');
    if (btnAviso) {
      imprimirAvisoExterno(
        btnAviso.dataset.avisoCodigo,
        btnAviso.dataset.avisoPeriodo,
        $('estadoHistorial')
      );
    }
  });

  window.aguaRefrescarCobros = iniciar;
  iniciar();
})();
