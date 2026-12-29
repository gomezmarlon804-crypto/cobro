/* Envía el token CSRF en todas las escrituras fetch del sistema. */
(() => {
  'use strict';
  const meta = document.querySelector('meta[name="csrf-token"]');
  const token = meta ? meta.getAttribute('content') || '' : '';
  window.aguaCSRF = token;
  const fetchOriginal = window.fetch.bind(window);
  const seguros = new Set(['GET', 'HEAD', 'OPTIONS']);

  window.fetch = (entrada, opciones = {}) => {
    const op = { ...(opciones || {}) };
    const metodo = String(
      op.method || (entrada && entrada.method) || 'GET'
    ).toUpperCase();
    if (!seguros.has(metodo) && token) {
      const cabeceras = new Headers(
        op.headers || (entrada && entrada.headers) || {}
      );
      if (!cabeceras.has('X-CSRF-Token')) {
        cabeceras.set('X-CSRF-Token', token);
      }
      op.headers = cabeceras;
    }
    return fetchOriginal(entrada, op);
  };
})();
