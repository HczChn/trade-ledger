// TradeLedger — Advanced Mode Pages Worker (_worker.js).
//
// Single self-contained file (NO imports). Reason: raw-API direct uploads cannot
// compile a functions/ directory — Cloudflare docs say only Wrangler compiles it
// ("Drag and drop deployments ... do not currently support compiling a `functions`
// folder ... To deploy a `functions` folder, you must use Wrangler"), while a
// root-level `_worker.js` IS supported by drag-and-drop/direct-upload deploys.
// This was confirmed live 2026-12-09: three staging deployments shipping
// functions/api/*.js served them as static files and never routed /api/*, while
// the production deployment (which routes /api/book -> 401) behaves like a Worker
// (X-Frame-Options: DENY, Cache-Control: no-store, '{}' bodies).
//
// Routes:
//   GET /api/book, PUT /api/book — whole-book JSON in D1 `ledger` (id=1), rev/409
//   GET /api/receipts/:id, PUT /api/receipts/:id — :id must be 64-hex SHA-256,
//     chunked (256 KiB parts) in D1 `receipt_chunks`, 8 MB cap (413), 415 bad type
//   anything else — static asset via env.ASSETS; unknown path -> 404 '{}'
// Auth: Google ID token (RS256 vs Google JWKS, aud = our OAuth client id,
// email must match ALLOWED_EMAIL, email_verified). Failures -> 401 '{}', matching
// the observed production contract. Auth runs only on matched /api/* routes; a
// malformed receipts id never matches the route and falls through to 404 '{}'.

// 配置来自环境变量（见 wrangler.toml 与 README）：
//   GOOGLE_CLIENT_ID — Google OAuth 客户端 ID（ID token 的 aud）
//   ALLOWED_EMAIL — 唯一允许登录的邮箱
// 任一未配置时拒绝所有登录，并在日志里说明（见 verifyIdToken）。
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

let jwksCache = null;
let jwksFetchedAt = 0;

function b64urlDecode(str) {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
  const bin = atob(b64 + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function jsonResponse(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' },
  });
}

async function getJwk(kid) {
  const now = Date.now();
  if (!jwksCache || now - jwksFetchedAt > 3600_000) {
    const res = await fetch(JWKS_URL, { cf: { cacheTtl: 3600 } });
    if (!res.ok) throw new Error('jwks fetch failed');
    jwksCache = await res.json();
    jwksFetchedAt = now;
  }
  const key = (jwksCache.keys || []).find((k) => k.kid === kid);
  if (!key) throw new Error('unknown kid');
  return key;
}

async function verifyIdToken(token, env) {
  const clientId = env.GOOGLE_CLIENT_ID || '';
  const ownerEmail = env.ALLOWED_EMAIL || '';
  if (!clientId || !ownerEmail) {
    console.warn('TradeLedger: GOOGLE_CLIENT_ID or ALLOWED_EMAIL is not configured; denying login');
    throw new Error('login not configured');
  }
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch {
    throw new Error('malformed token');
  }
  if (header.alg !== 'RS256') throw new Error('bad alg');
  if (payload.aud !== clientId) throw new Error('bad aud');
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('bad iss');
  }
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
    throw new Error('expired');
  }
  if (payload.email !== ownerEmail) throw new Error('not owner');
  if (payload.email_verified !== true && payload.email_verified !== 'true') {
    throw new Error('email not verified');
  }
  const jwk = await getJwk(header.kid);
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const data = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]), data);
  if (!ok) throw new Error('bad signature');
  return payload.email;
}

// Returns null when authorized, otherwise the 401 response to return.
async function authorize(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/);
  if (!m) return new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });
  try {
    await verifyIdToken(m[1].trim(), env);
  } catch {
    return new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });
  }
  return null;
}

// ---------- /api/book ----------
async function bookGet(env) {
  const row = await env.DB.prepare('SELECT rev, book FROM ledger WHERE id = 1').first();
  if (!row) return jsonResponse(200, { book: { p: [], e: [] }, rev: 0 });
  let book;
  try {
    book = JSON.parse(row.book);
  } catch {
    return jsonResponse(500, { error: 'stored book is corrupt' });
  }
  return jsonResponse(200, { book, rev: row.rev });
}

async function bookPut(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: 'bad request' });
  }
  const { rev, book } = body || {};
  if (typeof rev !== 'number' || !book || !Array.isArray(book.p) || !Array.isArray(book.e)) {
    return jsonResponse(400, { error: 'bad request' });
  }
  const bookStr = JSON.stringify(book);
  if (bookStr.length > 5_000_000) return jsonResponse(413, { error: 'book too large' });

  const cur = await env.DB.prepare('SELECT rev FROM ledger WHERE id = 1').first();
  if (!cur) {
    if (rev !== 0) return jsonResponse(409, { error: 'conflict' });
    await env.DB.prepare('INSERT INTO ledger (id, rev, book) VALUES (1, 1, ?)').bind(bookStr).run();
    await createSnapshot(env, book, 1);
    return jsonResponse(200, { rev: 1 });
  }
  if (cur.rev !== rev) return jsonResponse(409, { error: 'conflict' });
  const res = await env.DB.prepare('UPDATE ledger SET rev = ?, book = ? WHERE id = 1 AND rev = ?')
    .bind(rev + 1, bookStr, rev)
    .run();
  if (res.meta.changes !== 1) return jsonResponse(409, { error: 'conflict' });
  await createSnapshot(env, book, rev + 1);
  return jsonResponse(200, { rev: rev + 1 });
}

// ---------- /api/receipts/:id ----------
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf']);
const MAX_BYTES = 8 * 1024 * 1024;
const CHUNK = 256 * 1024;

// Real D1 reads BLOB columns back as plain JS number arrays, NOT
// ArrayBuffers (live staging: authenticated GET /api/receipts/:id -> 500,
// 2026-12-09: `b.byteLength` was undefined, total became NaN, the
// zero-length buffer then threw `RangeError: offset is out of bounds` on
// buf.set). Normalize every chunk so reassembly works with ArrayBuffer,
// Uint8Array, or number[] alike.
function toBytes(v) {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (Array.isArray(v)) return new Uint8Array(v);
  throw new Error('unsupported blob value');
}

async function receiptGet(id, env) {
  if (!/^[a-f0-9]{64}$/.test(id)) return new Response('bad id', { status: 400 });
  const rows = await env.DB.prepare(
    'SELECT part, mime, bytes FROM receipt_chunks WHERE id = ? ORDER BY part ASC'
  )
    .bind(id)
    .all();
  if (!rows.results.length) return new Response('not found', { status: 404 });
  const mime = rows.results[0].mime;
  const parts = rows.results.map((r) => toBytes(r.bytes));
  const total = parts.reduce((a, b) => a + b.byteLength, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    buf.set(p, off);
    off += p.byteLength;
  }
  return new Response(buf, {
    headers: { 'Content-Type': mime, 'Cache-Control': 'private, max-age=3600', 'X-Frame-Options': 'DENY' },
  });
}

async function receiptPut(id, request, env) {
  if (!/^[a-f0-9]{64}$/.test(id)) return new Response('bad id', { status: 400 });
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED.has(type)) return new Response('unsupported media type', { status: 415 });
  const data = await request.arrayBuffer();
  if (data.byteLength === 0 || data.byteLength > MAX_BYTES) {
    return new Response('file too large', { status: 413 });
  }
  const stmts = [env.DB.prepare('DELETE FROM receipt_chunks WHERE id = ?').bind(id)];
  for (let i = 0, part = 0; i < data.byteLength; i += CHUNK, part++) {
    stmts.push(
      env.DB.prepare('INSERT INTO receipt_chunks (id, part, mime, bytes) VALUES (?, ?, ?, ?)').bind(
        id,
        part,
        type,
        data.slice(i, i + CHUNK)
      )
    );
  }
  await env.DB.batch(stmts);
  return jsonResponse(200, { ok: true });
}

// ---------- /api/snapshots ----------
// Automatic backups: every successful book PUT snapshots the whole book
// (JSON) plus the receipt bytes it references into D1, keeping the latest
// 30. Snapshots never break a save: every step is best-effort (try/catch).
// A snapshot's receipt bytes live in snapshot_chunks; live receipts in
// receipt_chunks are content-addressed (SHA-256 id) and never deleted, so
// restore only re-inserts bytes that are missing.
const SNAPSHOT_KEEP = 30;

async function ensureSnapshotTables(env) {
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, rev INTEGER NOT NULL, created_at TEXT NOT NULL, book TEXT NOT NULL, projects INTEGER NOT NULL, entries INTEGER NOT NULL)'
  ).run();
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS snapshot_chunks (snapshot_id INTEGER NOT NULL, receipt_id TEXT NOT NULL, part INTEGER NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(snapshot_id, receipt_id, part))'
  ).run();
}

async function createSnapshot(env, book, rev) {
  try {
    await ensureSnapshotTables(env);
    const bookStr = JSON.stringify(book);
    const receiptIds = [...new Set((book.e || []).flatMap((e) => (e.receipts || []).map((r) => r.id)))];
    const ins = await env.DB.prepare(
      'INSERT INTO snapshots (rev, created_at, book, projects, entries) VALUES (?, ?, ?, ?, ?)'
    ).bind(rev, new Date().toISOString(), bookStr, (book.p || []).length, (book.e || []).length).run();
    const snapId = ins.meta.last_row_id;
    if (receiptIds.length && snapId) {
      const placeholders = receiptIds.map(() => '?').join(',');
      const rows = await env.DB.prepare(
        `SELECT id, part, mime, bytes FROM receipt_chunks WHERE id IN (${placeholders})`
      ).bind(...receiptIds).all();
      const stmts = (rows.results || []).map((r) =>
        env.DB.prepare('INSERT OR IGNORE INTO snapshot_chunks (snapshot_id, receipt_id, part, mime, bytes) VALUES (?, ?, ?, ?, ?)').bind(snapId, r.id, r.part, r.mime, r.bytes)
      );
      if (stmts.length) await env.DB.batch(stmts);
    }
    await env.DB.prepare('DELETE FROM snapshot_chunks WHERE snapshot_id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT ?)').bind(SNAPSHOT_KEEP).run();
    await env.DB.prepare('DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT ?)').bind(SNAPSHOT_KEEP).run();
    return snapId;
  } catch {
    return null;
  }
}

async function snapshotsList(env) {
  try {
    await ensureSnapshotTables(env);
    const rows = await env.DB.prepare('SELECT id, rev, created_at, projects, entries FROM snapshots ORDER BY id DESC LIMIT 30').all();
    return jsonResponse(200, { snapshots: rows.results || [] });
  } catch {
    return jsonResponse(200, { snapshots: [] });
  }
}

async function snapshotNow(env) {
  const row = await env.DB.prepare('SELECT rev, book FROM ledger WHERE id = 1').first();
  if (!row) return jsonResponse(404, { error: 'no book' });
  let book;
  try { book = JSON.parse(row.book); } catch { return jsonResponse(500, { error: 'stored book is corrupt' }); }
  const id = await createSnapshot(env, book, row.rev);
  if (!id) return jsonResponse(500, { error: 'snapshot failed' });
  return jsonResponse(200, { ok: true, id });
}

async function snapshotRestore(id, env) {
  const snap = await env.DB.prepare('SELECT id, book FROM snapshots WHERE id = ?').bind(id).first();
  if (!snap) return jsonResponse(404, { error: 'snapshot not found' });
  let book;
  try { book = JSON.parse(snap.book); } catch { return jsonResponse(500, { error: 'snapshot corrupt' }); }
  if (!Array.isArray(book.p) || !Array.isArray(book.e)) return jsonResponse(500, { error: 'snapshot corrupt' });
  const cur = await env.DB.prepare('SELECT rev, book FROM ledger WHERE id = 1').first();
  if (!cur) return jsonResponse(404, { error: 'no book' });
  // Safety: snapshot the current book before overwriting it.
  try { await createSnapshot(env, JSON.parse(cur.book), cur.rev); } catch { /* best-effort */ }
  // Restore any receipt bytes the snapshot references that are missing now.
  try {
    const rows = await env.DB.prepare('SELECT receipt_id, part, mime, bytes FROM snapshot_chunks WHERE snapshot_id = ?').bind(id).all();
    const stmts = (rows.results || []).map((r) =>
      env.DB.prepare('INSERT OR IGNORE INTO receipt_chunks (id, part, mime, bytes) VALUES (?, ?, ?, ?)').bind(r.receipt_id, r.part, r.mime, r.bytes)
    );
    if (stmts.length) await env.DB.batch(stmts);
  } catch { /* best-effort; receipts are immutable and rarely missing */ }
  const res = await env.DB.prepare('UPDATE ledger SET rev = ?, book = ? WHERE id = 1 AND rev = ?').bind(cur.rev + 1, JSON.stringify(book), cur.rev).run();
  if (res.meta.changes !== 1) return jsonResponse(409, { error: 'conflict' });
  return jsonResponse(200, { rev: cur.rev + 1 });
}

// ---------- Router ----------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/book') {
      const denied = await authorize(request, env);
      if (denied) return denied;
      if (request.method === 'GET') return bookGet(env);
      if (request.method === 'PUT') return bookPut(request, env);
      return new Response('{}', { status: 405, headers: { 'Content-Type': 'application/json' } });
    }

    const rm = path.match(/^\/api\/receipts\/([a-f0-9]{64})$/);
    if (rm) {
      const denied = await authorize(request, env);
      if (denied) return denied;
      if (request.method === 'GET') return receiptGet(rm[1], env);
      if (request.method === 'PUT') return receiptPut(rm[1], request, env);
      return new Response('{}', { status: 405, headers: { 'Content-Type': 'application/json' } });
    }

    if (path === '/api/snapshots') {
      const denied = await authorize(request, env);
      if (denied) return denied;
      if (request.method === 'GET') return snapshotsList(env);
      if (request.method === 'POST') return snapshotNow(env);
      return new Response('{}', { status: 405, headers: { 'Content-Type': 'application/json' } });
    }

    const sm = path.match(/^\/api\/snapshots\/(\d+)\/restore$/);
    if (sm) {
      const denied = await authorize(request, env);
      if (denied) return denied;
      if (request.method === 'POST') return snapshotRestore(Number(sm[1]), env);
      return new Response('{}', { status: 405, headers: { 'Content-Type': 'application/json' } });
    }

    // Static assets: only the app shell is served (this is a single-file app).
    // Every other unmatched path -> 404 '{}', matching the observed production
    // behaviour (the ASSETS binding itself would SPA-fallback to index.html).
    if (path === '/' || path === '/index.html') {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status === 404) {
        return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });
      }
      const headers = new Headers(asset.headers);
      headers.set('X-Frame-Options', 'DENY');
      headers.set('Cache-Control', 'no-store');
      return new Response(asset.body, { status: asset.status, headers });
    }
    return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });
  },
};
