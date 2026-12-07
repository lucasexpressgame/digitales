// Express Game - Entregas digitales (Cloudflare Worker + D1)

const ESQUEMA = [
  `CREATE TABLE IF NOT EXISTS tarjetas (
    num INTEGER PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    clave TEXT NOT NULL,
    cat TEXT DEFAULT '',
    juego TEXT DEFAULT '',
    cliente TEXT DEFAULT '',
    mail TEXT DEFAULT '',
    pass TEXT DEFAULT '',
    nota TEXT DEFAULT '',
    portada TEXT DEFAULT '',
    tel TEXT DEFAULT '',
    intentos INTEGER DEFAULT 0,
    bloqueo INTEGER DEFAULT 0,
    creada INTEGER,
    vendida INTEGER,
    cargada INTEGER,
    visto INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS categorias (
    id TEXT PRIMARY KEY,
    nombre TEXT NOT NULL,
    pasos TEXT DEFAULT '',
    video TEXT DEFAULT '',
    tipo TEXT DEFAULT 'cuenta',
    orden INTEGER DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS ajustes (clave TEXT PRIMARY KEY, valor TEXT DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS banners (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    titulo TEXT DEFAULT '',
    sub TEXT DEFAULT '',
    img TEXT DEFAULT '',
    link TEXT DEFAULT '',
    color TEXT DEFAULT '#E51B2A',
    activo INTEGER DEFAULT 1,
    orden INTEGER DEFAULT 0
  )`,
];

const CATS_INICIALES = [
  ['ps3', 'PS3'],
  ['ps4p', 'PS4 primaria'],
  ['ps4s', 'PS4 secundaria'],
  ['ps5p', 'PS5 primaria'],
  ['ps5s', 'PS5 secundaria'],
  ['psnusa', 'Código PSN USA', 'codigo'],
  ['psnar', 'Código PSN Argentina', 'codigo'],
  ['roblox', 'Código Roblox', 'codigo'],
];

const AJUSTES_INICIALES = {
  msg_sinusar: 'Esta tarjeta todavía no tiene un juego asignado. Consultanos por WhatsApp.',
  msg_pendiente: '¡Estamos preparando tu juego! En breve vas a ver acá los datos de tu cuenta. Volvé a escanear la tarjeta en un rato.',
  whatsapp: '',
  wa_texto: 'Hola! Tengo la tarjeta N° {num} de Express Game.',
  pin_emp: '',
  link_claude: '',
  wa_aviso: '¡Hola! Ya está listo {juego} en la tarjeta N° {num} de Express Game 🎮 Ya se puede escanear el QR.',
};
async function leerAjustes(env) {
  const filas = (await env.DB.prepare('SELECT clave, valor FROM ajustes').all()).results;
  const a = { ...AJUSTES_INICIALES };
  for (const f of filas) a[f.clave] = f.valor;
  return a;
}

const MAX_INTENTOS = 8;
const BLOQUEO_MS = 30 * 60 * 1000;
const SESION_MS = 30 * 24 * 60 * 60 * 1000;

let listo = false;
async function iniciar(env) {
  if (listo) return;
  await env.DB.batch(ESQUEMA.map((s) => env.DB.prepare(s)));
  // columnas agregadas después de crear la base
  for (const s of ["ALTER TABLE tarjetas ADD COLUMN portada TEXT DEFAULT ''", "ALTER TABLE tarjetas ADD COLUMN tel TEXT DEFAULT ''"]) {
    try { await env.DB.prepare(s).run(); } catch (e) { /* ya existe */ }
  }
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM categorias').first();
  if (!n) {
    await env.DB.batch(
      CATS_INICIALES.map(([id, nombre, tipo = 'cuenta'], i) =>
        env.DB.prepare('INSERT INTO categorias (id, nombre, pasos, tipo, orden) VALUES (?, ?, ?, ?, ?)').bind(
          id, nombre, 'Escribí acá los pasos, uno por renglón.', tipo, i
        )
      )
    );
  }
  listo = true;
}

const HDR = { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' };
const ORIGENES = ['https://digital.expressgame.com.ar', 'https://lucasexpressgame.github.io'];
function cors(req) {
  const o = req.headers.get('Origin') || '';
  return ORIGENES.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)
    ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
    : {};
}
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...HDR, ...extra },
  });

function azar(largo, letras) {
  const b = crypto.getRandomValues(new Uint8Array(largo));
  let s = '';
  for (const x of b) s += letras[x % letras.length];
  return s;
}
const nuevoToken = () => azar(10, 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789');
const nuevaClave = () => String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000));

// ---- sesión del panel (cookie firmada con HMAC) ----
async function firmar(env, texto) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.ADMIN_PASS + ':firma'),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(texto));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/[+/=]/g, '');
}
async function esAdmin(req, env) {
  if (!env.ADMIN_PASS) return false;
  const b = (req.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)/);
  const m = b || (req.headers.get('Cookie') || '').match(/(?:^|;\s*)eg=([^;]+)/);
  if (!m) return false;
  const [vence, sig] = decodeURIComponent(m[1]).split('.');
  if (!/^\d+$/.test(vence || '') || Number(vence) < Date.now()) return false;
  return sig === (await firmar(env, vence));
}
// sesión de empleados: "e<vence>.<firma>", firmada aparte para que no sirva en el panel
async function esEmpleado(req, env) {
  if (!env.ADMIN_PASS) return false;
  const b = (req.headers.get('Authorization') || '').match(/^Bearer\s+e(\d+)\.(\S+)$/);
  if (!b || Number(b[1]) < Date.now()) return false;
  return b[2] === (await firmar(env, 'emp:' + b[1]));
}
function iguales(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---- cliente ----
async function ver(req, env) {
  const { t, n, c } = await req.json().catch(() => ({}));
  let fila = null;
  if (t) fila = await env.DB.prepare('SELECT * FROM tarjetas WHERE token = ?').bind(String(t)).first();
  else if (n) fila = await env.DB.prepare('SELECT * FROM tarjetas WHERE num = ?').bind(Number(n)).first();
  if (!fila) return json({ error: 'No encontramos esa tarjeta. Revisá el número.' }, 404);

  const ahora = Date.now();
  if (fila.bloqueo > ahora) {
    return json({ error: 'Demasiados intentos. Probá de nuevo en un rato.' }, 429);
  }
  if (!iguales(String(c || ''), fila.clave)) {
    const intentos = fila.intentos + 1;
    const bloqueo = intentos >= MAX_INTENTOS ? ahora + BLOQUEO_MS : 0;
    await env.DB.prepare('UPDATE tarjetas SET intentos = ?, bloqueo = ? WHERE num = ?')
      .bind(bloqueo ? 0 : intentos, bloqueo, fila.num).run();
    return json({ error: 'Clave incorrecta.' }, 403);
  }
  await env.DB.prepare('UPDATE tarjetas SET intentos = 0, visto = ? WHERE num = ?').bind(ahora, fila.num).run();

  const banners = (await env.DB.prepare(
    'SELECT titulo, sub, img, link, color FROM banners WHERE activo = 1 ORDER BY orden, id'
  ).all()).results;

  const todo = await leerAjustes(env);
  const aj = {};
  for (const k of ['msg_sinusar', 'msg_pendiente', 'whatsapp', 'wa_texto']) aj[k] = todo[k];
  const extra = { num: fila.num, ajustes: aj };
  if (!fila.juego) return json({ estado: 'sinusar', token: fila.token, banners, ...extra });
  const cat = await env.DB.prepare('SELECT nombre, pasos, video, tipo FROM categorias WHERE id = ?').bind(fila.cat).first();
  const base = { token: fila.token, juego: fila.juego, cliente: fila.cliente, portada: fila.portada || '', cat, banners, ...extra };
  if (!fila.cargada) return json({ estado: 'pendiente', ...base });
  if (cat && cat.tipo === 'codigo') return json({ estado: 'lista', ...base, codigo: fila.pass, nota: fila.nota });
  return json({ estado: 'lista', ...base, mail: fila.mail, pass: fila.pass, nota: fila.nota });
}

// ---- panel ----
async function login(req, env) {
  const { pass } = await req.json().catch(() => ({}));
  if (!env.ADMIN_PASS || !iguales(String(pass || ''), env.ADMIN_PASS)) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: 'Contraseña incorrecta.' }, 403);
  }
  const vence = String(Date.now() + SESION_MS);
  const sesion = vence + '.' + (await firmar(env, vence));
  const valor = encodeURIComponent(sesion);
  return json({ ok: true, sesion }, 200, {
    'Set-Cookie': `eg=${valor}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESION_MS / 1000}`,
  });
}

async function loginEmp(req, env) {
  const { pin } = await req.json().catch(() => ({}));
  const aj = await leerAjustes(env);
  const ahora = Date.now();
  const set = (k, v) => env.DB.prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').bind(k, String(v));
  if (Number(aj.emp_bloqueo || 0) > ahora) return json({ error: 'Demasiados intentos. Probá en 15 minutos.' }, 429);
  if (!aj.pin_emp || !iguales(String(pin || '').trim(), aj.pin_emp)) {
    const f = Number(aj.emp_fallos || 0) + 1;
    await env.DB.batch(f >= 10 ? [set('emp_fallos', 0), set('emp_bloqueo', ahora + 15 * 60 * 1000)] : [set('emp_fallos', f)]);
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: aj.pin_emp ? 'Clave incorrecta.' : 'Todavía no hay clave de empleados. Pedile a Lucas que la ponga en el panel.' }, 403);
  }
  await set('emp_fallos', 0).run();
  const vence = String(ahora + SESION_MS);
  return json({ ok: true, sesion: 'e' + vence + '.' + (await firmar(env, 'emp:' + vence)) });
}

// ---- empleados: solo registrar ventas y ver si se envió, sin ver cuentas ----
async function empleado(req, env, ruta) {
  const db = env.DB;
  const url = new URL(req.url);
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  const buscar = () => body.t
    ? db.prepare('SELECT * FROM tarjetas WHERE token = ?').bind(String(body.t)).first()
    : db.prepare('SELECT * FROM tarjetas WHERE num = ?').bind(Number(body.n) || 0).first();

  if (ruta === 'categorias') {
    return json((await db.prepare("SELECT id, nombre FROM categorias ORDER BY orden, nombre").all()).results);
  }
  if (ruta === 'tarjeta') {
    const f = await buscar();
    if (!f) return json({ error: 'No encontramos esa tarjeta.' }, 404);
    return json({ num: f.num, juego: f.juego, cat: f.cat, cliente: f.cliente, tel: f.tel, lista: !!f.cargada });
  }
  if (ruta === 'vender') {
    const f = await buscar();
    if (!f) return json({ error: 'No encontramos esa tarjeta.' }, 404);
    if (f.cargada) return json({ error: 'Esta tarjeta ya se envió. Para cambiarla, avisale a Lucas.' }, 409);
    const juego = String(body.juego || '').trim();
    if (!juego) return json({ error: 'Falta el juego.' }, 400);
    await db.prepare('UPDATE tarjetas SET cat = ?, juego = ?, cliente = ?, tel = ?, vendida = ? WHERE num = ?').bind(
      String(body.cat || ''), juego, String(body.cliente || '').trim(), String(body.tel || '').trim(), f.vendida || Date.now(), f.num
    ).run();
    return json({ ok: true, num: f.num });
  }
  if (ruta === 'ventas') {
    const q = String(url.searchParams.get('q') || '').trim();
    let sql = "SELECT num, juego, cat, cliente, tel, vendida, cargada IS NOT NULL AS lista FROM tarjetas WHERE juego != ''";
    const args = [];
    if (q) {
      if (/^\d{1,5}$/.test(q)) { sql += ' AND num = ?'; args.push(Number(q)); }
      else { sql += ' AND (juego LIKE ? OR cliente LIKE ? OR tel LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    }
    sql += ' ORDER BY vendida DESC LIMIT 40';
    return json((await db.prepare(sql).bind(...args).all()).results);
  }
  return json({ error: 'No existe' }, 404);
}

async function admin(req, env, ruta) {
  const db = env.DB;
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  const url = new URL(req.url);

  if (ruta === 'tarjetas') {
    const q = (url.searchParams.get('q') || '').trim();
    const filtro = url.searchParams.get('f') || '';
    let sql = "SELECT num, token, clave, cat, juego, cliente, tel, mail, pass, nota, vendida, cargada, visto, portada != '' AS conportada FROM tarjetas";
    const w = [], args = [];
    if (q) {
      if (/^\d+$/.test(q)) { w.push('num = ?'); args.push(Number(q)); }
      else { w.push('(juego LIKE ? OR cliente LIKE ? OR mail LIKE ? OR tel LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
    }
    if (filtro === 'pendientes') w.push("juego != '' AND cargada IS NULL");
    if (filtro === 'libres') w.push("juego = ''");
    if (filtro === 'listas') w.push('cargada IS NOT NULL');
    if (w.length) sql += ' WHERE ' + w.join(' AND ');
    sql += ' ORDER BY num DESC LIMIT 200';
    return json((await db.prepare(sql).bind(...args).all()).results);
  }

  if (ruta === 'tarjeta') {
    return json(await db.prepare('SELECT * FROM tarjetas WHERE num = ?').bind(Number(url.searchParams.get('num'))).first());
  }

  if (ruta === 'guardar') {
    const num = Number(body.num);
    const f = await db.prepare('SELECT * FROM tarjetas WHERE num = ?').bind(num).first();
    if (!f) return json({ error: 'No existe esa tarjeta' }, 404);
    const v = (k) => String(body[k] ?? f[k] ?? '').trim();
    const ahora = Date.now();
    const juego = v('juego'), mail = v('mail'), pass = v('pass');
    const cat = await db.prepare('SELECT tipo FROM categorias WHERE id = ?').bind(v('cat')).first();
    const completa = juego && pass && (mail || (cat && cat.tipo === 'codigo'));
    await db.prepare(
      'UPDATE tarjetas SET cat = ?, juego = ?, cliente = ?, tel = ?, mail = ?, pass = ?, nota = ?, portada = ?, vendida = ?, cargada = ? WHERE num = ?'
    ).bind(
      v('cat'), juego, v('cliente'), v('tel'), mail, pass, v('nota'), String(body.portada ?? f.portada ?? ''),
      juego ? (f.vendida || ahora) : null,
      completa ? (f.cargada || ahora) : null,
      num
    ).run();
    return json({ ok: true });
  }

  if (ruta === 'liberar') {
    await db.prepare(
      "UPDATE tarjetas SET cat='', juego='', cliente='', tel='', mail='', pass='', nota='', portada='', vendida=NULL, cargada=NULL, visto=NULL WHERE num = ?"
    ).bind(Number(body.num)).run();
    return json({ ok: true });
  }

  if (ruta === 'lote') {
    const cant = Math.min(Math.max(Number(body.cantidad) || 4, 1), 200);
    const { m } = await db.prepare('SELECT COALESCE(MAX(num), 0) AS m FROM tarjetas').first();
    const ahora = Date.now();
    const stmts = [];
    for (let i = 1; i <= cant; i++) {
      stmts.push(db.prepare('INSERT INTO tarjetas (num, token, clave, creada) VALUES (?, ?, ?, ?)')
        .bind(m + i, nuevoToken(), nuevaClave(), ahora));
    }
    await db.batch(stmts);
    return json({ desde: m + 1, hasta: m + cant });
  }

  if (ruta === 'imprimir') {
    const desde = Number(url.searchParams.get('desde')), hasta = Number(url.searchParams.get('hasta'));
    return json((await db.prepare('SELECT num, token, clave, juego, cat, cliente, portada FROM tarjetas WHERE num BETWEEN ? AND ? ORDER BY num')
      .bind(desde, hasta).all()).results);
  }

  if (ruta === 'categorias') {
    if (req.method === 'POST') {
      const id = String(body.id || '').trim() || nuevoToken().toLowerCase();
      await db.prepare(
        'INSERT INTO categorias (id, nombre, pasos, video, tipo, orden) VALUES (?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, pasos = excluded.pasos, video = excluded.video, tipo = excluded.tipo, orden = excluded.orden'
      ).bind(id, String(body.nombre || 'Nueva'), String(body.pasos || ''), String(body.video || ''),
        body.tipo === 'codigo' ? 'codigo' : 'cuenta', Number(body.orden) || 0).run();
      return json({ ok: true });
    }
    return json((await db.prepare('SELECT * FROM categorias ORDER BY orden, nombre').all()).results);
  }

  if (ruta === 'ajustes') {
    if (req.method === 'POST') {
      if (body.pin_emp && String(body.pin_emp).trim().length < 6) return json({ error: 'La clave de empleados tiene que tener al menos 6 caracteres' }, 400);
      const stmts = Object.keys(AJUSTES_INICIALES).filter((k) => k in body).map((k) =>
        db.prepare('INSERT INTO ajustes (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor')
          .bind(k, String(body[k] ?? '').trim()));
      if (stmts.length) await db.batch(stmts);
      return json({ ok: true });
    }
    return json(await leerAjustes(env));
  }

  if (ruta === 'banners') {
    if (req.method === 'POST') {
      if (body.borrar) {
        await db.prepare('DELETE FROM banners WHERE id = ?').bind(Number(body.id)).run();
        return json({ ok: true });
      }
      const vals = [String(body.titulo || ''), String(body.sub || ''), String(body.img || ''), String(body.link || ''),
        String(body.color || '#E51B2A'), body.activo === false ? 0 : 1, Number(body.orden) || 0];
      if (body.id) {
        await db.prepare('UPDATE banners SET titulo=?, sub=?, img=?, link=?, color=?, activo=?, orden=? WHERE id=?')
          .bind(...vals, Number(body.id)).run();
      } else {
        await db.prepare('INSERT INTO banners (titulo, sub, img, link, color, activo, orden) VALUES (?,?,?,?,?,?,?)')
          .bind(...vals).run();
      }
      return json({ ok: true });
    }
    return json((await db.prepare('SELECT * FROM banners ORDER BY orden, id').all()).results);
  }

  return json({ error: 'No existe' }, 404);
}

async function pagina(env, req, archivo) {
  const r = await env.ASSETS.fetch(new URL('/' + archivo, req.url));
  const res = new Response(r.body, r);
  for (const [k, v] of Object.entries(HDR)) res.headers.set(k, v);
  return res;
}

async function api(req, env, p) {
  await iniciar(env);
  if (p === '/api/ver' && req.method === 'POST') return ver(req, env);
  if (p === '/api/login' && req.method === 'POST') return login(req, env);
  if (p === '/api/salir') return json({ ok: true }, 200, { 'Set-Cookie': 'eg=; Path=/; Max-Age=0' });
  if (p === '/api/elogin' && req.method === 'POST') return loginEmp(req, env);
  if (p.startsWith('/api/e/')) {
    if (!(await esEmpleado(req, env)) && !(await esAdmin(req, env))) return json({ error: 'login' }, 401);
    return empleado(req, env, p.slice(7));
  }
  if (p.startsWith('/api/a/')) {
    if (!(await esAdmin(req, env))) return json({ error: 'login' }, 401);
    return admin(req, env, p.slice(7));
  }
  return json({ error: 'No existe' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
      if (p.startsWith('/api/')) {
        const ch = cors(req);
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: ch });
        const res = await api(req, env, p);
        for (const [k, v] of Object.entries(ch)) res.headers.set(k, v);
        return res;
      }
      const t = p.match(/^\/t\/([A-Za-z0-9]+)\/?$/);
      if (t) return Response.redirect(url.origin + '/?t=' + t[1], 302);
      if (p === '/') return pagina(env, req, 'ver');
      if (p === '/panel' || p === '/panel/') return pagina(env, req, 'panel');
      if (p === '/ventas' || p === '/ventas/') return pagina(env, req, 'ventas');
      return env.ASSETS.fetch(req);
    } catch (e) {
      return json({ error: 'Error del servidor', detalle: String(e && e.message || e) }, 500);
    }
  },
};
