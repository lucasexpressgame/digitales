# Digitales · Express Game

Tarjetas de regalo con QR para entregar juegos digitales.

- `/panel` → panel de Lucas (contraseña `ADMIN_PASS`).
- `/?t=<código>` → página del cliente (pide la clave de la tarjeta). `/t/<código>` redirige ahí.
- `/` → el cliente puede entrar con N° de tarjeta + clave.

## Cómo está hecho
- Cloudflare Worker (`src/index.js`) + base de datos D1 (`DB`). Las tablas se crean solas.
- Páginas en `public/` (`panel.html`, `ver.html`, `eg.css`, `logo.png`, `qr.js`).
- Seguridad: 8 claves mal seguidas bloquean la tarjeta 30 min; `noindex`; panel con cookie firmada.

## Dos direcciones
- Cloudflare (`*.workers.dev`): sirve las páginas y la API.
- GitHub Pages (`digital.expressgame.com.ar`): sirve solo las páginas de `public/` (workflow `pages.yml`, necesita el repo público) y usa la API de Cloudflare (`public/cfg.js`). El dominio solo necesita un CNAME `digital` → `lucasexpressgame.github.io`.

## Puesta en marcha (una sola vez)
1. Cloudflare → Storage & Databases → D1 → Create → nombre `digitales`. Copiar el ID en `wrangler.toml`.
2. Workers & Pages → Create → Import a repository → elegir `digitales` de GitHub.
3. En el Worker → Settings → Variables and Secrets → agregar secreto `ADMIN_PASS`.
4. Subdominio: CNAME `digital` → `lucasexpressgame.github.io` (lo agrega Tienda Nube) y GitHub Pages con dominio `digital.expressgame.com.ar`.

## Probar en la compu
`npm install`, crear `.dev.vars` con `ADMIN_PASS=algo`, y `npm run dev`.
