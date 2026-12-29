/* Selector de tema claro / oscuro con persistencia local */
(() => {
  'use strict';

  // Evita registrar dos veces los listeners si el script se incluye por error
  // más de una vez en la página (un clic alternaría dos veces y no cambiaría nada).
  if (window.__aguaTemaInicializado) return;
  window.__aguaTemaInicializado = true;

  const CLAVE = 'agua_hatillo_tema';
  const raiz = document.documentElement;

  function temaPreferido() {
    try {
      const guardado = localStorage.getItem(CLAVE);
      if (guardado === 'light' || guardado === 'dark') return guardado;
    } catch (e) { /* almacenamiento no disponible */ }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }

  function actualizarBotones(tema) {
    const esOscuro = tema === 'dark';
    const texto = esOscuro ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
    document.querySelectorAll('[data-toggle-tema]').forEach(btn => {
      btn.setAttribute('aria-label', texto);
      btn.setAttribute('aria-pressed', String(esOscuro));
      btn.title = texto;
    });
  }

  function aplicarTema(tema, guardar) {
    const limpio = tema === 'dark' ? 'dark' : 'light';
    raiz.dataset.theme = limpio;
    if (guardar) {
      try { localStorage.setItem(CLAVE, limpio); } catch (e) { /* ignorar */ }
    }
    actualizarBotones(limpio);
  }

  function alternarTema() {
    aplicarTema(raiz.dataset.theme === 'dark' ? 'light' : 'dark', true);
  }

  aplicarTema(temaPreferido(), false);

  document.addEventListener('DOMContentLoaded', () => {
    actualizarBotones(raiz.dataset.theme || 'light');
    document.querySelectorAll('[data-toggle-tema]').forEach(btn => {
      btn.addEventListener('click', alternarTema);
    });
  });

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = e => {
      let guardado = null;
      try { guardado = localStorage.getItem(CLAVE); } catch (err) { /* ignorar */ }
      if (!guardado) aplicarTema(e.matches ? 'dark' : 'light', false);
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
  }

  window.aguaAlternarTema = alternarTema;
  window.aguaAplicarTema = tema => aplicarTema(tema, true);
})();

