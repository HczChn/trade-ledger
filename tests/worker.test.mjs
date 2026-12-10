// Node unit tests for the Advanced Mode worker (_worker.js).
// Exercised through the worker's fetch() entrypoint
// (routing + auth + static fallback included).
// Run: node --test tests/worker.test.mjs  (Node >= 22)  or: node tests/worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(import.meta.dirname, '..');

// ---------- Fake D1 (same mock as backend.test.mjs) ----------
function makeDb() {
  const ledger = new Map();
  const chunks = new Map();
  const snapshots = [];
  const snapChunks = new Map();
  let snapSeq = 0;
  const norm = (sql) => sql.replace(/\s+/g, ' ').trim();
  function stmt(sql) {
    const s = norm(sql);
    const bound = (params) => ({
      async first() {
        if (s === 'SELECT rev, book FROM ledger WHERE id = 1') {
          const r = ledger.get(1);
          return r ? { rev: r.rev, book: r.book } : null;
        }
        if (s === 'SELECT rev FROM ledger WHERE id = 1') {
          const r = ledger.get(1);
          return r ? { rev: r.rev } : null;
        }
        if (s === 'SELECT id, book FROM snapshots WHERE id = ?') {
          const [id] = params;
          const r = snapshots.find((x) => x.id === id);
          return r ? { id: r.id, book: r.book } : null;
        }
        throw new Error('unhandled first(): ' + s);
      },
      async all() {
        if (s === 'SELECT part, mime, bytes FROM receipt_chunks WHERE id = ? ORDER BY part ASC') {
          const [id] = params;
          const rows = [...chunks.values()]
            .filter((c) => c.id === id)
            .sort((a, b) => a.part - b.part)
            // Real D1 reads BLOB columns back as plain JS number arrays,
            // NOT ArrayBuffers (live staging 500s, 2026-12-09).
            .map((c) => ({ part: c.part, mime: c.mime, bytes: Array.from(new Uint8Array(c.bytes)) }));
          return { results: rows };
        }
        if (s === 'SELECT id, rev, created_at, projects, entries FROM snapshots ORDER BY id DESC LIMIT 30') {
          return { results: [...snapshots].sort((a, b) => b.id - a.id).map(({ id, rev, created_at, projects, entries }) => ({ id, rev, created_at, projects, entries })) };
        }
        if (s.startsWith('SELECT id, part, mime, bytes FROM receipt_chunks WHERE id IN (')) {
          const rows = [...chunks.values()]
            .filter((c) => params.includes(c.id))
            .sort((a, b) => a.part - b.part)
            .map((c) => ({ id: c.id, part: c.part, mime: c.mime, bytes: Array.from(new Uint8Array(c.bytes)) }));
          return { results: rows };
        }
        if (s === 'SELECT receipt_id, part, mime, bytes FROM snapshot_chunks WHERE snapshot_id = ?') {
          const [sid] = params;
          const rows = [...snapChunks.values()].filter((c) => c.snapshot_id === sid).sort((a, b) => a.part - b.part);
          return { results: rows };
        }
        throw new Error('unhandled all(): ' + s);
      },
      async run() {
        if (s === 'INSERT INTO ledger (id, rev, book) VALUES (1, 1, ?)') {
          ledger.set(1, { rev: 1, book: params[0] });
          return { meta: { changes: 1 } };
        }
        if (s === 'UPDATE ledger SET rev = ?, book = ? WHERE id = 1 AND rev = ?') {
          const [newRev, book, oldRev] = params;
          const cur = ledger.get(1);
          if (cur && cur.rev === oldRev) {
            ledger.set(1, { rev: newRev, book });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        if (s === 'DELETE FROM receipt_chunks WHERE id = ?') {
          const [id] = params;
          let n = 0;
          for (const k of [...chunks.keys()]) {
            if (k.startsWith(id + ':')) { chunks.delete(k); n++; }
          }
          return { meta: { changes: n } };
        }
        if (s === 'INSERT INTO receipt_chunks (id, part, mime, bytes) VALUES (?, ?, ?, ?)') {
          const [id, part, mime, bytes] = params;
          chunks.set(`${id}:${part}`, { id, part, mime, bytes });
          return { meta: { changes: 1 } };
        }
        if (s === 'INSERT OR IGNORE INTO receipt_chunks (id, part, mime, bytes) VALUES (?, ?, ?, ?)') {
          const [id, part, mime, bytes] = params;
          const k = `${id}:${part}`;
          if (!chunks.has(k)) chunks.set(k, { id, part, mime, bytes });
          return { meta: { changes: 1 } };
        }
        if (s.startsWith('CREATE TABLE IF NOT EXISTS snapshots') || s.startsWith('CREATE TABLE IF NOT EXISTS snapshot_chunks')) {
          return { meta: { changes: 0 } };
        }
        if (s === 'INSERT INTO snapshots (rev, created_at, book, projects, entries) VALUES (?, ?, ?, ?, ?)') {
          const [rev, created_at, book, projects, entries] = params;
          const id = ++snapSeq;
          snapshots.push({ id, rev, created_at, book, projects, entries });
          return { meta: { changes: 1, last_row_id: id } };
        }
        if (s === 'INSERT OR IGNORE INTO snapshot_chunks (snapshot_id, receipt_id, part, mime, bytes) VALUES (?, ?, ?, ?, ?)') {
          const [snapshot_id, receipt_id, part, mime, bytes] = params;
          const k = `${snapshot_id}:${receipt_id}:${part}`;
          if (!snapChunks.has(k)) snapChunks.set(k, { snapshot_id, receipt_id, part, mime, bytes });
          return { meta: { changes: 1 } };
        }
        if (s === 'DELETE FROM snapshot_chunks WHERE snapshot_id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT ?)') {
          const [keep] = params;
          const keepIds = new Set([...snapshots].sort((a, b) => b.id - a.id).slice(0, keep).map((x) => x.id));
          let n = 0;
          for (const k of [...snapChunks.keys()]) { if (!keepIds.has(snapChunks.get(k).snapshot_id)) { snapChunks.delete(k); n++; } }
          return { meta: { changes: n } };
        }
        if (s === 'DELETE FROM snapshots WHERE id NOT IN (SELECT id FROM snapshots ORDER BY id DESC LIMIT ?)') {
          const [keep] = params;
          const keepIds = new Set([...snapshots].sort((a, b) => b.id - a.id).slice(0, keep).map((x) => x.id));
          const before = snapshots.length;
          for (let i = snapshots.length - 1; i >= 0; i--) { if (!keepIds.has(snapshots[i].id)) snapshots.splice(i, 1); }
          return { meta: { changes: before - snapshots.length } };
        }
        throw new Error('unhandled run(): ' + s);
      },
    });
    return { bind: (...params) => bound(params), ...bound([]) };
  }
  return {
    prepare: stmt,
    batch: async (stmts) => { for (const st of stmts) await st.run(); },
    _ledger: ledger,
    _chunks: chunks,
    _snapshots: snapshots,
    _snapChunks: snapChunks,
  };
}

// ---------- Fake ASSETS ----------
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'));
function makeAssets() {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return new Response(INDEX_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response('not found', { status: 404 });
    },
  };
}

// ---------- JWT helpers (self-signed, served via mocked JWKS fetch) ----------
const enc = new TextEncoder();
function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function makeToken({ email, aud, expOffsetSec = 3600, kid = 'test-kid-1', signKey }) {
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: 'https://accounts.google.com',
    aud,
    sub: '123456789',
    email,
    email_verified: true,
    iat: now,
    exp: now + expOffsetSec,
  };
  const h = b64url(enc.encode(JSON.stringify(header)));
  const p = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signKey, enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}

const CLIENT_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';

let worker;
let keyPair, publicJwk;

async function setup() {
  if (worker) return;
  keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify']
  );
  publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  publicJwk.kid = 'test-kid-1';
  publicJwk.use = 'sig';
  publicJwk.alg = 'RS256';
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://www.googleapis.com/oauth2/v3/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    throw new Error('unexpected fetch: ' + url);
  };
  worker = (await import(pathToFileURL(path.join(ROOT, '_worker.js')).href)).default;
}

function req(path, { method = 'GET', headers = {}, body = null } = {}) {
  return new Request('https://test.local' + path, { method, headers, body });
}

async function token(email = 'you@example.com', opts = {}) {
  return makeToken({ email, aud: CLIENT_ID, signKey: keyPair.privateKey, ...opts });
}

test('setup', async () => { await setup(); });

test('auth: no token -> 401 {}', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  const res = await worker.fetch(req('/api/book'), env);
  assert.equal(res.status, 401);
  assert.equal(await res.text(), '{}');
});

test('auth: garbage token -> 401', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  const res = await worker.fetch(req('/api/book', { headers: { Authorization: 'Bearer garbage' } }), env);
  assert.equal(res.status, 401);
});

test('auth: wrong email -> 401; expired -> 401; owner -> 200', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  const bad = await token('someone.else@gmail.com');
  let res = await worker.fetch(req('/api/book', { headers: { Authorization: 'Bearer ' + bad } }), env);
  assert.equal(res.status, 401);
  const expired = await token('you@example.com', { expOffsetSec: -60 });
  res = await worker.fetch(req('/api/book', { headers: { Authorization: 'Bearer ' + expired } }), env);
  assert.equal(res.status, 401);
  const good = await token();
  res = await worker.fetch(req('/api/book', { headers: { Authorization: 'Bearer ' + good } }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { book: { p: [], e: [] }, rev: 0 });
});

test('auth: missing GOOGLE_CLIENT_ID / ALLOWED_EMAIL -> 401 even with valid token', async () => {
  await setup();
  const good = await token();
  let env = { DB: makeDb(), ASSETS: makeAssets() };
  let res = await worker.fetch(req('/api/book', { headers: { Authorization: 'Bearer ' + good } }), env);
  assert.equal(res.status, 401);
  env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID };
  res = await worker.fetch(req('/api/book', { headers: { Authorization: 'Bearer ' + good } }), env);
  assert.equal(res.status, 401);
});

test('book: PUT/GET round-trip, stale 409, bad shape 400', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  const auth = { Authorization: 'Bearer ' + (await token()) };
  const sample = { p: [{ id: 'p1', name: 'PI-TEST', client: 'Test', quote: 'V1' }], e: [{ id: 'e1', p: 'p1', n: 10000, c: 'USD', s: '已收款', date: '2026-12-08', t: '模具费' }] };

  let res = await worker.fetch(req('/api/book', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: 0, book: sample }) }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { rev: 1 });

  res = await worker.fetch(req('/api/book', { headers: auth }), env);
  assert.equal(res.status, 200);
  const got = await res.json();
  assert.equal(got.rev, 1);
  assert.deepEqual(got.book, sample);

  res = await worker.fetch(req('/api/book', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: 0, book: sample }) }), env);
  assert.equal(res.status, 409);

  res = await worker.fetch(req('/api/book', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: 1, book: { p: [] } }) }), env);
  assert.equal(res.status, 400);

  // POST -> 405
  res = await worker.fetch(req('/api/book', { method: 'POST', headers: auth, body: '{}' }), env);
  assert.equal(res.status, 405);
});

// 合成演示账本（与旧生产备份同结构、同金额，仅实体名虚构）：1 个项目
// PI-DEMO2026001（Acme Trading S.R.L.），5 笔流水，USD 125000 / CNY 546000。
function sampleBook() {
  return {
    p: [{ id: '69dd5310-37f5-471f-ad0a-a0319da7dc12', name: 'PI-DEMO2026001', client: 'Acme Trading S.R.L.', model: '', qty: '', quote: '', stage: '询价报价', mold: '否', sent: '否' }],
    e: [
      { id: '9c33e59c-2055-484b-9301-b23a7a933fff', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-12-08', s: '已付款', t: '寄样运费', c: 'CNY', party: '示例快递公司', use: '给 Acme 寄喷雾器样品', ref: '寄样', note: '演示数据', ok: '已核对', n: 23000 },
      { id: 'f6819e7d-5912-4d9d-b0a3-f48ac0548545', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-11-09', s: '已付款', t: '寄样运费', c: 'CNY', party: '示例快递公司', use: '给 Acme 寄玻璃瓶样品', ref: '寄样', note: '演示数据', ok: '已核对', n: 23000 },
      { id: 'de626518-8f18-42b8-aca9-da7e2578c0d2', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-11-23', s: '已收款', t: '模具费', c: 'USD', party: 'Acme Trading S.R.L.', use: '收取玻璃瓶模具费', ref: '开模打样', note: '演示数据', ok: '已核对', n: 90000 },
      { id: '1a406d53-cc93-4441-a8ed-014276daa301', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-11-23', s: '已收款', t: '样品费', c: 'USD', party: 'Acme Trading S.R.L.', use: '收取玻璃瓶打样费', ref: '开模打样', note: '演示数据', ok: '已核对', n: 35000 },
      { id: '75f473b2-f6bf-4ab8-aad9-eeb6803a4558', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-12-04', s: '已付款', t: '玻璃厂付款', c: 'CNY', party: '示例玻璃厂', use: '预付玻璃瓶模具费', ref: '开模打样', note: '演示数据', ok: '已核对', n: 500000 },
    ],
  };
}

test('book: sample book round-trips (rev 18, 5 entries, USD 125000 / CNY 546000)', async () => {
  await setup();
  const book = sampleBook();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  env.DB._ledger.set(1, { rev: 18, book: JSON.stringify(book) });
  const auth = { Authorization: 'Bearer ' + (await token()) };
  const res = await worker.fetch(req('/api/book', { headers: auth }), env);
  const got = await res.json();
  assert.equal(res.status, 200);
  assert.equal(got.rev, 18);
  assert.equal(got.book.e.length, 5);
  assert.equal(got.book.p[0].name, 'PI-DEMO2026001');
  assert.equal(got.book.e.filter((e) => e.c === 'USD').reduce((a, e) => a + e.n, 0), 125000);
  assert.equal(got.book.e.filter((e) => e.c === 'CNY').reduce((a, e) => a + e.n, 0), 546000);
});

test('book: settlement fx fields persist through PUT/GET', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  const book = sampleBook();
  const mould = book.e.find((e) => e.t === '模具费');
  const sample = book.e.find((e) => e.t === '样品费');
  // Primary row of the wire carries the amounts; the second row references it.
  mould.fx = { status: '已结汇', rmb: 810209, date: '2026-12-02', received: 122500, wireId: mould.id };
  sample.fx = { status: '已结汇', wireId: mould.id };
  env.DB._ledger.set(1, { rev: 18, book: JSON.stringify(book) });
  const auth = { Authorization: 'Bearer ' + (await token()) };
  let res = await worker.fetch(req('/api/book', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: 18, book }) }), env);
  assert.equal(res.status, 200);
  res = await worker.fetch(req('/api/book', { headers: auth }), env);
  const got = await res.json();
  assert.equal(got.rev, 19);
  const gotMould = got.book.e.find((e) => e.t === '模具费');
  const gotSample = got.book.e.find((e) => e.t === '样品费');
  assert.deepEqual(gotMould.fx, { status: '已结汇', rmb: 810209, date: '2026-12-02', received: 122500, wireId: mould.id });
  assert.deepEqual(gotSample.fx, { status: '已结汇', wireId: mould.id });
  // Non-USD rows carry no fx.
  assert.equal(got.book.e.find((e) => e.t === '玻璃厂付款').fx, undefined);
});

test('receipts: auth first, round-trip, chunking, 415/413/404', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  const auth = { Authorization: 'Bearer ' + (await token()) };
  const id = 'a'.repeat(64);

  // no token -> 401 even for a missing receipt
  let res = await worker.fetch(req('/api/receipts/' + id), env);
  assert.equal(res.status, 401);

  // GET missing -> 404
  res = await worker.fetch(req('/api/receipts/' + id, { headers: auth }), env);
  assert.equal(res.status, 404);

  // malformed id never matches the route -> 404 '{}' (observed production behaviour)
  res = await worker.fetch(req('/api/receipts/xyz', { headers: auth }), env);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), '{}');

  // PUT unsupported type -> 415
  res = await worker.fetch(req('/api/receipts/' + id, { method: 'PUT', headers: { ...auth, 'Content-Type': 'text/plain' }, body: 'hello' }), env);
  assert.equal(res.status, 415);

  // PUT small PDF -> 200, GET returns identical bytes + mime
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
  res = await worker.fetch(req('/api/receipts/' + id, { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/pdf' }, body: pdf }), env);
  assert.equal(res.status, 200);
  assert.equal(env.DB._chunks.size, 1);
  res = await worker.fetch(req('/api/receipts/' + id, { headers: auth }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'application/pdf');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), pdf);

  // PUT 600 KiB JPEG -> 3 chunks (256 KiB), GET reassembles exactly
  const big = new Uint8Array(600 * 1024);
  for (let i = 0; i < big.length; i++) big[i] = i % 251;
  const id2 = 'b'.repeat(64);
  res = await worker.fetch(req('/api/receipts/' + id2, { method: 'PUT', headers: { ...auth, 'Content-Type': 'image/jpeg' }, body: big }), env);
  assert.equal(res.status, 200);
  assert.equal([...env.DB._chunks.keys()].filter((k) => k.startsWith(id2 + ':')).length, 3);
  res = await worker.fetch(req('/api/receipts/' + id2, { headers: auth }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), big);

  // PUT over 8 MB -> 413
  const huge = new Uint8Array(8 * 1024 * 1024 + 1);
  const id3 = 'c'.repeat(64);
  res = await worker.fetch(req('/api/receipts/' + id3, { method: 'PUT', headers: { ...auth, 'Content-Type': 'image/png' }, body: huge }), env);
  assert.equal(res.status, 413);
});

test('snapshots: PUT auto-snapshots (with receipt bytes), list, restore, retention 30', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  const auth = { Authorization: 'Bearer ' + (await token()) };
  const sample = { p: [{ id: 'p1', name: 'PI-TEST', client: 'Test', quote: 'V1' }], e: [{ id: 'e1', p: 'p1', n: 10000, c: 'USD', s: '已收款', date: '2026-12-08', t: '模具费', receipts: [{ id: 'a'.repeat(64), name: 'r.pdf' }] }] };

  // no token -> 401 on snapshots routes
  let res = await worker.fetch(req('/api/snapshots'), env);
  assert.equal(res.status, 401);

  // seed a receipt, then PUT the book -> auto-snapshot #1 (with receipt bytes)
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
  res = await worker.fetch(req('/api/receipts/' + 'a'.repeat(64), { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/pdf' }, body: pdf }), env);
  assert.equal(res.status, 200);
  res = await worker.fetch(req('/api/book', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: 0, book: sample }) }), env);
  assert.equal(res.status, 200);

  res = await worker.fetch(req('/api/snapshots', { headers: auth }), env);
  assert.equal(res.status, 200);
  let list = await res.json();
  assert.equal(list.snapshots.length, 1);
  assert.equal(list.snapshots[0].rev, 1);
  assert.equal(list.snapshots[0].entries, 1);
  assert.equal(env.DB._snapChunks.size, 1, 'snapshot holds the receipt bytes');

  // PUT again -> snapshot #2; manual POST -> #3
  const sample2 = JSON.parse(JSON.stringify(sample));
  sample2.e.push({ id: 'e2', p: 'p1', n: 5000, c: 'CNY', s: '已付款', date: '2026-12-09', t: '寄样运费' });
  res = await worker.fetch(req('/api/book', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: 1, book: sample2 }) }), env);
  assert.equal(res.status, 200);
  res = await worker.fetch(req('/api/snapshots', { method: 'POST', headers: auth }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);

  res = await worker.fetch(req('/api/snapshots', { headers: auth }), env);
  list = await res.json();
  assert.equal(list.snapshots.length, 3);

  // restore the oldest snapshot -> book back to 1 entry, rev 2 -> 3
  const firstId = list.snapshots[list.snapshots.length - 1].id;
  res = await worker.fetch(req('/api/snapshots/' + firstId + '/restore', { method: 'POST', headers: auth }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).rev, 3);
  res = await worker.fetch(req('/api/book', { headers: auth }), env);
  const got = await res.json();
  assert.equal(got.rev, 3);
  assert.equal(got.book.e.length, 1);
  // restore safety-snapshotted the pre-restore book first -> 4 snapshots now
  res = await worker.fetch(req('/api/snapshots', { headers: auth }), env);
  assert.equal((await res.json()).snapshots.length, 4);

  // restore a missing snapshot -> 404
  res = await worker.fetch(req('/api/snapshots/999999/restore', { method: 'POST', headers: auth }), env);
  assert.equal(res.status, 404);

  // retention: 32 more manual snapshots -> only the latest 30 remain
  for (let i = 0; i < 32; i++) {
    res = await worker.fetch(req('/api/snapshots', { method: 'POST', headers: auth }), env);
    assert.equal(res.status, 200);
  }
  res = await worker.fetch(req('/api/snapshots', { headers: auth }), env);
  list = await res.json();
  assert.equal(list.snapshots.length, 30);
  assert.ok(!list.snapshots.some((s) => s.id === firstId), 'oldest snapshot pruned');
});

test('static: / serves index.html; unknown path -> 404 {}', async () => {
  await setup();
  const env = { DB: makeDb(), ASSETS: makeAssets(), GOOGLE_CLIENT_ID: CLIENT_ID, ALLOWED_EMAIL: 'you@example.com' };
  let res = await worker.fetch(req('/'), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/html/);
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  const text = await res.text();
  assert.ok(text.includes('结汇') && text.includes('回收站'));

  res = await worker.fetch(req('/nonexistent-xyz'), env);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), '{}');

  res = await worker.fetch(req('/api/nonexistent'), env);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), '{}');
});
