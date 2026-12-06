// Dónde está la base de datos (Cloudflare). Si la página se abre desde Cloudflare, usa la misma dirección.
window.API = location.hostname.endsWith('workers.dev') || location.hostname === 'localhost' || location.hostname === '127.0.0.1'
  ? '' : 'https://digitales.lucassebastianalmeyra.workers.dev';
