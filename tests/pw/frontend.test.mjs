// Headless-browser tests for the rebuilt frontend (index.html).
// Loads the page from disk, injects a synthetic demo book, and exercises
// the features in the real DOM. Run: node frontend.test.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
// 合成演示账本（与旧生产备份同结构、同金额，仅实体名虚构）：1 个项目
// PI-DEMO2026001（Acme Trading S.R.L.），5 笔流水，USD 125000 / CNY 546000。
const SEED_BOOK = {
  p: [
    { id: '69dd5310-37f5-471f-ad0a-a0319da7dc12', name: 'PI-DEMO2026001', client: 'Acme Trading S.R.L.', model: '', qty: '', quote: '', stage: '询价报价', mold: '否', sent: '否' },
  ],
  e: [
    { id: '9c33e59c-2055-484b-9301-b23a7a933fff', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-12-08', s: '已付款', t: '寄样运费', c: 'CNY', party: '示例快递公司', use: '给 Acme 寄喷雾器样品', ref: '寄样', note: '演示数据', ok: '已核对', n: 23000, receipts: [{ id: '1111111111111111111111111111111111111111111111111111111111111111', name: '2026_11.pdf' }] },
    { id: 'f6819e7d-5912-4d9d-b0a3-f48ac0548545', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-11-09', s: '已付款', t: '寄样运费', c: 'CNY', party: '示例快递公司', use: '给 Acme 寄玻璃瓶样品', ref: '寄样', note: '演示数据', ok: '已核对', n: 23000, receipts: [{ id: '2222222222222222222222222222222222222222222222222222222222222222', name: '2026_10.pdf' }] },
    { id: 'de626518-8f18-42b8-aca9-da7e2578c0d2', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-11-23', s: '已收款', t: '模具费', c: 'USD', party: 'Acme Trading S.R.L.', use: '收取玻璃瓶模具费', ref: '开模打样', note: '演示数据', ok: '已核对', n: 90000, receipts: [{ id: '3333333333333333333333333333333333333333333333333333333333333333', name: 'receipt-2026-11-23.jpg' }] },
    { id: '1a406d53-cc93-4441-a8ed-014276daa301', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-11-23', s: '已收款', t: '样品费', c: 'USD', party: 'Acme Trading S.R.L.', use: '收取玻璃瓶打样费', ref: '开模打样', note: '演示数据', ok: '已核对', n: 35000, receipts: [{ id: '3333333333333333333333333333333333333333333333333333333333333333', name: 'receipt-2026-11-23.jpg' }] },
    { id: '75f473b2-f6bf-4ab8-aad9-eeb6803a4558', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-12-04', s: '已付款', t: '玻璃厂付款', c: 'CNY', party: '示例玻璃厂', use: '预付玻璃瓶模具费', ref: '开模打样', note: '演示数据', ok: '已核对', n: 500000, receipts: [{ id: '4444444444444444444444444444444444444444444444444444444444444444', name: 'upload.pdf' }] },
  ],
};

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  — ' + detail : ''));
}

const browser = await chromium.launch({
  executablePath: path.join(process.env.HOME, '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
  args: ['--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const dialogs = [];
page.on('dialog', async (d) => { dialogs.push(d.message()); await d.accept(); });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto('file://' + path.join(ROOT, 'index.html'));
await page.waitForTimeout(1500); // GSI script may fail to load in sandbox; login screen handles it.

// 0. Page loads without JS errors (GSI script is blocked by the sandbox proxy; the login screen handles that).
const gsiNoise = (s) => s.includes('accounts.google.com') || s.includes('ERR_TUNNEL_CONNECTION_FAILED') || s.includes('gsi/client');
check('page loads without JS errors', errors.filter((e) => !gsiNoise(e)).length === 0, errors.filter((e) => !gsiNoise(e)).join(' | ').slice(0, 300));
check('login screen visible', await page.isVisible('#login'));

// Stub /api/book in-page so save() succeeds and render() runs (as it does live).
// Inject the production backup book and render the app UI.
await page.evaluate((book) => {
  window.__store = { rev: 18, book };
  const origFetch = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith('/api/book')) {
      const method = (opts && opts.method) || 'GET';
      if (method === 'GET') return new Response(JSON.stringify({ book: window.__store.book, rev: window.__store.rev }), { status: 200 });
      const body = JSON.parse(opts.body);
      if (window.__delayPut) await new Promise((r) => setTimeout(r, 600));
      if (body.rev !== window.__store.rev) return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
      window.__store.book = body.book;
      window.__store.rev += 1;
      return new Response(JSON.stringify({ rev: window.__store.rev }), { status: 200 });
    }
    if (u.startsWith('/api/snapshots')) {
      window.__snaps = window.__snaps || [];
      const method = (opts && opts.method) || 'GET';
      if (method === 'GET') return new Response(JSON.stringify({ snapshots: window.__snaps }), { status: 200 });
      if (u.includes('/restore')) return new Response(JSON.stringify({ rev: window.__store.rev + 1 }), { status: 200 });
      const s = { id: (window.__snaps[0] ? window.__snaps[0].id : 0) + 1, rev: window.__store.rev, created_at: new Date().toISOString(), projects: window.__store.book.p.length, entries: window.__store.book.e.length };
      window.__snaps.unshift(s);
      return new Response(JSON.stringify({ ok: true, id: s.id }), { status: 200 });
    }
    if (u.startsWith('/api/receipts/')) return new Response('not found', { status: 404 });
    return origFetch(url, opts);
  };
  db = book;
  db.audit = [];
  OWNER_EMAIL = 'you@example.com'; // 演示账本的操作人（真实部署里取自登录凭证）
  revision = 18;
  lastBook = JSON.stringify(db);
  document.getElementById('login').hidden = true;
  document.querySelector('main').hidden = false;
  render();
}, SEED_BOOK);

// 1. CNY band before settlement migration: unsettled USD not converted.
{
  const band = await page.textContent('#cnyband');
  check('CNY band: received 0.00 before settlement', band.includes('¥0.00'), band.replace(/\s+/g, ' ').slice(0, 200));
  check('CNY band: paid 5,460.00', band.includes('¥5,460.00'));
  check('CNY band: balance -5,460.00', band.includes('-5,460.00'));
  check('CNY band: pending USD 1,250.00', band.includes('USD 1,250.00'));
  const data = await page.textContent('#data');
  check('table: USD rows show 待结汇 badge', (data.match(/待结汇/g) || []).length >= 2, data.slice(0, 200));
  check('table: has 结汇 column', data.includes('结汇'));
  const summary = await page.textContent('#summary');
  check('summary: CNY 本位币合计 row present', summary.includes('CNY 本位币合计'));
}

// 2. Apply the settlement migration in-page (mould row primary, sample row shared wire).
await page.evaluate(() => {
  const mould = db.e.find((e) => e.t === '模具费');
  const sample = db.e.find((e) => e.t === '样品费');
  mould.fx = { status: '已结汇', rmb: 810209, date: '2026-12-02', received: 122500, wireId: mould.id };
  sample.fx = { status: '已结汇', wireId: mould.id };
  render();
});
{
  const band = await page.textContent('#cnyband');
  check('CNY band after settlement: received 8,102.09', band.includes('¥8,102.09'), band.replace(/\s+/g, ' ').slice(0, 200));
  check('CNY band after settlement: balance 2,642.09', band.includes('¥2,642.09'));
  check('CNY band after settlement: pending USD 0.00', band.includes('USD 0.00'));
  const data = await page.textContent('#data');
  check('table: mould row shows 已结汇 + 整笔', data.includes('已结汇') && data.includes('（整笔）'));
  check('table: sample row shows 同笔汇款', data.includes('同笔汇款'));
  check('table: wire subtotal line present', data.includes('整笔汇款 USD 1,250.00，实收 1,225.00'));
  const summary = await page.textContent('#summary');
  check('summary CNY row: 8,102.09 / 5,460.00 / 2,642.09',
    summary.includes('8,102.09') && summary.includes('5,460.00') && summary.includes('2,642.09'));
}

// 3. Verified-row lock: locked rows show lock text, edit is blocked, unlock audits.
{
  const data = await page.textContent('#data');
  check('locked rows show 已核对 · 已锁定', (data.match(/已核对 · 已锁定/g) || []).length === 5);
  dialogs.length = 0;
  await page.evaluate(() => { entryForm(db.e[0].id); });
  const lockVisible = await page.isVisible('#dlg');
  check('entryForm on locked row alerts and does not open dialog', dialogs.length === 1 && dialogs[0].includes('锁定') && !lockVisible, 'dialogs=' + JSON.stringify(dialogs) + ' dlgVisible=' + lockVisible);
  dialogs.length = 0;
  await page.evaluate(() => { unlockEntry(db.e[0].id); });
  await page.waitForTimeout(300);
  check('unlockEntry sets 未核对 + writes audit', await page.evaluate(() => db.e[0].ok === '未核对' && db.audit.length === 1 && db.audit[0].action === '取消核对'));
  const auditLog = await page.textContent('#auditLog');
  check('audit log section renders the unlock record', auditLog.includes('取消核对') && auditLog.includes('you@example.com'));
}

// 4. Soft delete + recycle bin + restore.
{
  dialogs.length = 0;
  await page.evaluate(() => { removeEntry(db.e[0].id); });
  await page.waitForTimeout(300);
  check('removeEntry soft-deletes (row gone from table, still in db)', await page.evaluate(() => db.e[0].deleted === true && db.e.length === 5));
  const data = await page.textContent('#data');
  check('deleted row no longer in table', !data.includes('2026-12-08'));
  await page.evaluate(() => { tab = 3; render(); });
  const bin = await page.textContent('#data');
  check('recycle bin tab lists the deleted row with 恢复', bin.includes('恢复') && bin.includes('2026-12-08'));
  await page.evaluate(() => { restoreEntry(db.e[0].id); });
  await page.waitForTimeout(300);
  check('restoreEntry brings the row back', await page.evaluate(() => db.e[0].deleted === false));
  await page.evaluate(() => { tab = 0; render(); });
}

// 5. Quote version: auto-increment + datalist.
{
  const next = await page.evaluate(() => { db.p[0].quote = 'V2'; return nextQuoteVersion(); });
  check('nextQuoteVersion after V2 is V3', next === 'V3', next);
  await page.evaluate(() => { projectForm(false); });
  const hasList = await page.evaluate(() => {
    const q = document.querySelector('#fields input[name="quote"]');
    return q && q.getAttribute('list') === 'quoteVersions' && !!document.getElementById('quoteVersions') && q.value === 'V3';
  });
  check('new project form: quote input has datalist + defaults to V3', hasList);
  await page.evaluate(() => { document.getElementById('dlg').close(); });
}

// 6. Detail CSV export: capture the blob and check contents.
{
  const csv = await page.evaluate(async () => {
    let href = '';
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { href = this.href; };
    downloadDetails();
    HTMLAnchorElement.prototype.click = orig;
    return await (await fetch(href)).text();
  });
  check('detail CSV: header has 17 columns incl. 结汇 fields', csv.split('\r\n')[0].includes('结汇状态') && csv.split('\r\n')[0].includes('银行手续费'));
  check('detail CSV: 5 data rows', csv.split('\r\n').length === 6, 'lines=' + csv.split('\r\n').length);
  check('detail CSV: mould row carries settlement', csv.includes('已结汇') && csv.includes('8102.09') && csv.includes('2026-12-02') && csv.includes('1225.00'));
  check('detail CSV: sample row marked 同笔汇款', csv.includes('同笔汇款'));
}

// 7. Paste import: missing-field validation responds (the old bug: button did nothing).
{
  await page.evaluate(() => {
    // No 收/付 keyword: status and party cannot be determined -> validation must catch it.
    drafts = parseLedgerText('PI-DEMO2026001，12月4日样品费250美元', db.p, 2026);
    paintDrafts();
    openPaste();
  });
  const warn = await page.textContent('#pasteRows .duplicate');
  check('paste draft: parsed 1 row', await page.evaluate(() => drafts.length === 1));
  dialogs.length = 0;
  await page.evaluate(() => { document.getElementById('postDrafts').click(); });
  await page.waitForTimeout(300);
  check('paste confirm with missing fields alerts instead of hanging', dialogs.length >= 1 && dialogs[0].includes('缺少'), dialogs[0] || '');
  await page.evaluate(() => { document.getElementById('pasteDialog').close(); });
}

// 8. Entry form FX box: visible for USD 已收款, fee/rate auto-calculated.
{
  await page.evaluate(() => {
    const old = db.e.find((e) => e.t === '模具费');
    old.ok = '未核对';
    entryForm(old.id);
  });
  const fxVisible = await page.evaluate(() => document.getElementById('fxbox').style.display !== 'none');
  check('FX box visible for USD 已收款 entry', fxVisible);
  const fee = await page.evaluate(() => document.querySelector('input[name="fxFee"]').value);
  const rate = await page.evaluate(() => document.querySelector('input[name="fxRate"]').value);
  check('FX box: fee auto-calculated USD 25.00', fee === 'USD 25.00', fee);
  check('FX box: rate auto-calculated 6.6140', rate === '6.6140', rate);
  await page.evaluate(() => { document.getElementById('dlg').close(); });
}

// 9. New features (this round): inject a richer test book and verify.
const EXTRA = {
  projects: [
    { id: 'p-test', name: '测试订单', client: '测试客户', model: '', qty: '', quote: 'V1', stage: '询价报价', mold: '否', sent: '否', status: '进行中', orderTotal: 3000000, orderCurr: 'USD', buyTotal: 20000000, buyCurr: 'CNY' },
    { id: 'p-done', name: '已完结项目', client: '测试客户', model: '', qty: '', quote: 'V1', stage: '已交付', mold: '是', sent: '是', status: '已完结' },
  ],
  entries: [
    { id: 'e-recv5k', p: 'p-test', date: '2026-12-09', s: '已收款', t: '客户货款', c: 'USD', party: '测试客户', use: '预付款', ref: '', note: '', ok: '未核对', n: 500000 },
    { id: 'e-paypal', p: 'p-done', date: '2026-10-17', s: '已收款', t: '样品费', c: 'USD', party: 'Demo Buyer Ltd', use: '样品费', ref: '', note: 'PayPal', ok: '未核对', n: 4775, gross: 5000, fee: 225, fx: { status: '不结汇', wireId: 'e-paypal' } },
    { id: 'e-aged', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-10-01', s: '已收款', t: '客户货款', c: 'USD', party: 'Acme Trading S.R.L.', use: '货款', ref: '', note: '', ok: '未核对', n: 100000 },
    { id: 'e-noreceipt', p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-12-08', s: '已付款', t: '寄样运费', c: 'CNY', party: '示例快递公司', use: '寄样', ref: '', note: '', ok: '未核对', n: 19000 },
  ],
};
await page.evaluate((extra) => {
  db.p.push(...extra.projects);
  db.e.push(...extra.entries);
  render();
}, EXTRA);
{
  // 9a. Pending recv/pay: 30,000 - 5,000 = 25,000; purchase 200,000 CNY unpaid.
  const band = await page.textContent('#pendingband');
  check('pending band: 待收款 USD 25,000.00', band.includes('USD 25,000.00'), band.replace(/\s+/g, ' ').slice(0, 200));
  check('pending band: 待付款 CNY 200,000.00', band.includes('CNY 200,000.00'));
  const projects = await page.textContent('#projects');
  check('sidebar: 测试订单 shows 待收款 USD 25,000.00', projects.includes('待收款 USD 25,000.00'));
  check('sidebar: Acme project (no totals) shows no 待收款', !projects.split('PI-DEMO2026001')[1].split('测试订单')[0].includes('待收款'));
  // 9b. 不结汇 status + reference FX (pending = 5,000 + aged 1,000).
  const cny = await page.textContent('#cnyband');
  check('CNY band: 持有未结汇 USD 47.75', cny.includes('持有未结汇') && cny.includes('USD 47.75'));
  check('CNY band: pending USD 6,000.00', cny.includes('USD 6,000.00'));
  check('CNY band: overdue 1,000.00 over 30 days', cny.includes('超 30 天') && cny.includes('USD 1,000.00'));
  await page.evaluate(() => { fxRate = 6.6744; fxRateDate = '2026-12-09'; render(); });
  const cny2 = await page.textContent('#cnyband');
  check('CNY band: reference CNY shown with rate + date', cny2.includes('参考价') && cny2.includes('6.6744') && cny2.includes('2026-12-09'));
  const data = await page.textContent('#data');
  check('table: 不结汇 badge present', data.includes('不结汇'));
  check('table: 超 30 天 badge present', data.includes('超 30 天'));
  check('table: gross sub-line 实付 USD 50.00 · 手续费 USD 2.25', data.includes('实付 USD 50.00') && data.includes('手续费 USD 2.25'));
  // 9c. Per-project P&L.
  const pl = await page.textContent('#plSummary');
  check('project P&L: 测试订单 row with 待结汇 USD 5,000.00', pl.includes('测试订单') && pl.includes('USD 5,000.00'));
  check('project P&L: totals row present', pl.includes('合计'));
  // 9d. Client summary tab.
  await page.evaluate(() => { tab = 4; render(); });
  const clients = await page.textContent('#data');
  check('clients tab: 测试客户 with 待收款 25,000.00', clients.includes('测试客户') && clients.includes('25,000.00'));
  // 9e. Missing-receipts tab.
  await page.evaluate(() => { tab = 5; render(); });
  const missing = await page.textContent('#data');
  check('missing tab: lists no-receipt entry with 补传凭证', missing.includes('补传凭证') && missing.includes('190.00'));
  // 9f. Settlement history tab.
  await page.evaluate(() => { tab = 6; render(); });
  const stl = await page.textContent('#data');
  check('settlements tab: 2026-12-02 wire with 8,102.09 + 6.6140', stl.includes('2026-12-02') && stl.includes('8,102.09') && stl.includes('6.6140'));
  // 9g. Project status filter.
  await page.evaluate(() => { statusFilter = '已完结'; tab = 0; render(); });
  const filtered = await page.textContent('#projects');
  check('status filter: 已完结 shows 已完结项目, hides 测试订单', filtered.includes('已完结项目') && !filtered.includes('测试订单'));
  await page.evaluate(() => { statusFilter = ''; render(); });
  // 9h. Gross/fee box in entry form.
  await page.evaluate(() => { entryForm('e-paypal'); });
  const grossVal = await page.evaluate(() => document.querySelector('input[name="gross"]').value);
  const feeVal = await page.evaluate(() => document.querySelector('input[name="fee"]').value);
  check('entry form: 客户实付 50 + 手续费 USD 2.25', grossVal === '50' && feeVal === 'USD 2.25', 'gross=' + grossVal + ' fee=' + feeVal);
  await page.evaluate(() => { document.getElementById('dlg').close(); });
}

// 10. Two-step confirm: first click arms, second executes (no native dialog).
{
  await page.evaluate(() => { tab = 0; navPage = 1; render(); });
  const btn = page.locator('#data button', { hasText: '取消核对' }).first();
  await btn.click();
  check('two-step: first click arms the button', await btn.evaluate((b) => b.textContent === '确认取消核对？' && b.classList.contains('armed')));
  await btn.click();
  await page.waitForTimeout(400);
  check('two-step: second click unlocks the row', await page.evaluate(() => db.e.find((e) => e.date === '2026-12-04').ok === '未核对'));
}

// 11. Paste import: duplicates blocked by default; allowDup + in-page confirm imports them.
{
  await page.evaluate(() => {
    drafts = [{ p: '69dd5310-37f5-471f-ad0a-a0319da7dc12', date: '2026-12-08', s: '已付款', t: '寄样运费', amount: '230', c: 'CNY', party: '示例快递公司', use: '给 Acme 寄喷雾器样品', ref: '寄样', note: '', source: 'test' }];
    paintDrafts();
    openPaste();
  });
  const before = await page.evaluate(() => db.e.length);
  dialogs.length = 0;
  await page.evaluate(() => { document.getElementById('postDrafts').click(); });
  await page.waitForTimeout(300);
  check('paste: duplicate blocked with alert, no new entry', dialogs.length >= 1 && dialogs[0].includes('拦截') && (await page.evaluate(() => db.e.length)) === before, dialogs[0] || '');
  await page.evaluate(() => { document.getElementById('allowDup').checked = true; document.getElementById('postDrafts').click(); });
  await page.waitForTimeout(300);
  check('paste: allowDup opens in-page confirm (no native dialog)', await page.isVisible('#confirmDlg'));
  await page.evaluate(() => { document.getElementById('confirmYes').click(); });
  await page.waitForTimeout(400);
  check('paste: confirmed duplicate imports', (await page.evaluate(() => db.e.length)) === before + 1);
  await page.evaluate(() => { document.getElementById('pasteDialog').close(); });
}

// 12. PayPal CSV import: 1 matched (skipped), 1 unmatched (imported with gross/fee).
{
  const csvPath = path.join(ROOT, 'tests', 'paypal-test.csv');
  fs.writeFileSync(csvPath, 'Date,Time,Time Zone,Name,Type,Status,Currency,Gross,Fee,Net,Transaction ID\n12/08/2026,10:00:00,PST,Test Sender,Payment Sent,Completed,CNY,-230.00,0.00,-230.00,TXN-OLD\n12/09/2026,11:00:00,PST,Demo Buyer Ltd,Payment Received,Completed,USD,50.00,-2.25,47.75,TXN-NEW\n12/09/2026,12:00:00,PST,Someone,Payment Received,Pending,USD,10.00,0.00,10.00,TXN-PEND\n');
  await page.evaluate(() => { openPaypal(); });
  await page.setInputFiles('#paypalFile', csvPath);
  await page.waitForTimeout(300);
  const preview = await page.textContent('#paypalPreview');
  check('paypal: 1 matched + 1 unmatched (pending excluded)', preview.includes('已匹配 1 笔') && preview.includes('未匹配 1 笔'), preview.replace(/\s+/g, ' ').slice(0, 200));
  await page.evaluate(() => { document.getElementById('paypalImport').click(); });
  await page.waitForTimeout(400);
  check('paypal: imports unmatched with gross 5000 / fee 225', await page.evaluate(() => { const e = db.e.find((x) => x.ref === 'TXN-NEW'); return !!e && e.n === 4775 && e.gross === 5000 && e.fee === 225 && e.s === '已收款'; }));
  await page.evaluate(() => { document.getElementById('paypalDialog').close(); });
}

// 13. Snapshots UI: manual snapshot appears; restore opens in-page confirm and completes.
{
  await page.evaluate(async () => { await snapshotNow(); });
  await page.waitForTimeout(300);
  const snapList = await page.textContent('#snapList');
  check('snapshots: manual snapshot listed', snapList.includes('rev'), snapList.slice(0, 200));
  await page.evaluate(() => { document.querySelector('#snapList button').click(); });
  await page.waitForTimeout(300);
  check('snapshots: restore opens in-page confirm', await page.isVisible('#confirmDlg'));
  await page.evaluate(() => { document.getElementById('confirmYes').click(); });
  await page.waitForTimeout(400);
  check('snapshots: restore completes', await page.evaluate(() => document.getElementById('notice').textContent.includes('已恢复')));
}

// 15. Summary CSV vs CNY band with fx data (regression for the 2026-12-10
//     live incident: exported CSV showed CNY 0.00 while the band showed
//     8,102.09). The CSV must always equal the band, under every filter.
const captureSummaryCsv = async () => page.evaluate(async () => {
  let href = '';
  const orig = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { href = this.href; };
  download();
  HTMLAnchorElement.prototype.click = orig;
  return await (await fetch(href)).text();
});
const bandNums = async () => page.evaluate(() => {
  const t = document.getElementById('cnyband').textContent.replace(/\s+/g, ' ');
  const num = (re) => (re.exec(t) || [])[1] || '';
  return { recv: num(/已收折合\s*¥(-?[\d,]+\.\d{2})/), paid: num(/已付\s*¥(-?[\d,]+\.\d{2})/), bal: num(/项目结余（CNY 口径）\s*¥(-?[\d,]+\.\d{2})/) };
});
const parseSummaryCsv = (csv) => {
  const lines = csv.split('\r\n');
  const scope = lines[0].replace(/^"|"$/g, '');
  const rows = {};
  for (const l of lines.slice(1)) {
    const cells = l.split('","').map((x) => x.replace(/^"|"$/g, ''));
    if (cells.length >= 7) rows[cells[0]] = cells.slice(1);
  }
  return { scope, rows };
};
const checkCsvVsBand = async (label) => {
  const csv = await captureSummaryCsv();
  const { scope, rows } = parseSummaryCsv(csv);
  const band = await bandNums();
  const cny = rows['CNY 本位币合计'] || [];
  const ok = cny[0] === band.recv && cny[1] === band.paid && cny[4] === band.bal;
  check('CSV==band: ' + label, ok, 'csv CNY=[' + cny.join('/') + '] band=[' + band.recv + '/' + band.paid + '/' + band.bal + '] scope=' + scope);
  check('CSV scope line: ' + label, scope.startsWith('筛选范围：'), scope);
  return { csv, scope, rows };
};
const fxIntact = async () => page.evaluate(() => {
  const m = db.e.find((e) => e.t === '模具费');
  const s = db.e.find((e) => e.t === '样品费');
  return !!(m && m.fx && m.fx.status === '已结汇' && m.fx.rmb === 810209 && s && s.fx && s.fx.status === '已结汇' && s.fx.wireId === m.id);
});
{
  await page.evaluate(() => { pid = ''; f = {}; tab = 0; render(); });
  await checkCsvVsBand('all projects, no filter');
  await page.evaluate(() => { pid = db.p[0].id; f = {}; render(); });
  const acme = await checkCsvVsBand('Acme selected');
  check('CSV Acme: CNY row 8,102.09 / 5,880.00 / 2,222.09', acme.rows['CNY 本位币合计'].join('|') === '8,102.09|5,880.00|0.00|0.00|2,222.09|2,222.09', (acme.rows['CNY 本位币合计'] || []).join('|'));
  check('CSV Acme: scope names the project', acme.scope.includes('项目=PI-DEMO2026001'), acme.scope);
  await page.evaluate(() => { pid = ''; f = { c: 'USD' }; render(); });
  await checkCsvVsBand('currency filter USD');
  await page.evaluate(() => { pid = db.p[0].id; render(); });
  const acmeUsd = await checkCsvVsBand('Acme + currency USD');
  check('CSV Acme+USD: USD row 2,297.75', acmeUsd.rows['USD'].join('|') === '2,297.75|0.00|0.00|0.00|2,297.75|2,297.75', (acmeUsd.rows['USD'] || []).join('|'));
  check('CSV Acme+USD: CNY received 8,102.09, no CNY row (filtered out)', acmeUsd.rows['CNY 本位币合计'][0] === '8,102.09' && !('CNY' in acmeUsd.rows));
  check('CSV Acme+USD: scope lists project + currency', acmeUsd.scope.includes('项目=PI-DEMO2026001') && acmeUsd.scope.includes('币种=USD'), acmeUsd.scope);
  const scopeNote = await page.textContent('#scopeNote');
  check('page scope note matches CSV scope', scopeNote === acmeUsd.scope, scopeNote);
  await page.evaluate(() => { pid = ''; f = {}; render(); });
}

// 16. Full live-session mutation flow: fx survives every step, CSV==band after each.
{
  await page.evaluate(() => { unlockEntry(db.e.find((e) => e.t === '模具费').id); });
  await page.waitForTimeout(300);
  check('flow: fx intact after unlock mould', await fxIntact());
  await checkCsvVsBand('after unlock mould');
  await page.evaluate(() => { entryForm(db.e.find((e) => e.t === '模具费').id); });
  await page.waitForTimeout(200);
  await page.click('#dlg button.primary');
  await page.waitForTimeout(400);
  check('flow: fx intact after edit mould (unchanged save)', await fxIntact());
  await checkCsvVsBand('after edit mould');
  await page.evaluate(() => { unlockEntry(db.e.find((e) => e.t === '样品费').id); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { entryForm(db.e.find((e) => e.t === '样品费').id); });
  await page.waitForTimeout(200);
  await page.click('#dlg button.primary');
  await page.waitForTimeout(400);
  check('flow: fx intact after edit sample (shared wire, unchanged save)', await fxIntact());
  await checkCsvVsBand('after edit sample');
  await page.evaluate(() => {
    drafts = [{ p: db.p[0].id, date: '2026-12-10', s: '已收款', t: '样品费', amount: '100', c: 'USD', party: '测试客户', use: 'flow probe', ref: '', note: '', source: 'test' }];
    paintDrafts(); openPaste();
  });
  await page.evaluate(() => { document.getElementById('postDrafts').click(); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { if (document.getElementById('confirmDlg').open) document.getElementById('confirmYes').click(); });
  await page.waitForTimeout(400);
  await page.evaluate(() => { document.getElementById('pasteDialog').close(); });
  check('flow: paste row created', await page.evaluate(() => db.e.some((e) => e.use === 'flow probe' && !e.deleted)));
  check('flow: fx intact after paste import', await fxIntact());
  await checkCsvVsBand('after paste import');
  await page.evaluate(() => { pid = db.p[0].id; f = { c: 'USD' }; tab = 0; navPage = 1; render(); });
  const delRow = page.locator('#data tr:has-text("2026-12-10")').first();
  await delRow.locator('button', { hasText: '删除流水' }).click();
  await page.waitForTimeout(150);
  await delRow.locator('button', { hasText: '确认删除？' }).click();
  await page.waitForTimeout(400);
  check('flow: paste row deleted via two-step', await page.evaluate(() => !db.e.some((e) => e.use === 'flow probe' && !e.deleted)));
  check('flow: fx intact after delete', await fxIntact());
  await checkCsvVsBand('after delete');
  await page.evaluate(() => { pid = 'p-test'; f = {}; tab = 0; navPage = 1; render(); });
  await page.waitForTimeout(200);
  await page.locator('button:has-text("编辑档案")').first().click();
  await page.waitForTimeout(200);
  await page.selectOption('#dlg [name="status"]', '已完结');
  await page.click('#dlg button.primary');
  await page.waitForTimeout(400);
  check('flow: status flip to 已完结', await page.evaluate(() => db.p.find((p) => p.id === 'p-test').status === '已完结'));
  await page.locator('button:has-text("编辑档案")').first().click();
  await page.waitForTimeout(200);
  await page.selectOption('#dlg [name="status"]', '进行中');
  await page.click('#dlg button.primary');
  await page.waitForTimeout(400);
  check('flow: status flip back to 进行中', await page.evaluate(() => db.p.find((p) => p.id === 'p-test').status === '进行中'));
  check('flow: fx intact after status flips', await fxIntact());
  await checkCsvVsBand('after status flips');
  await page.evaluate(async () => { await snapshotNow(); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { document.querySelector('#snapList button').click(); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { document.getElementById('confirmYes').click(); });
  await page.waitForTimeout(400);
  check('flow: fx intact after snapshot restore', await fxIntact());
  await checkCsvVsBand('after snapshot restore');
  await page.evaluate(() => { pid = ''; f = {}; tab = 0; render(); });
}

// 17. Editing a settled row to a non-receipt status must ask before dropping fx
//     (the live root cause: the old code deleted fx silently and saved).
{
  await page.evaluate(() => { const m = db.e.find((e) => e.t === '模具费'); if (m.ok === '已核对') unlockEntry(m.id); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { entryForm(db.e.find((e) => e.t === '模具费').id); });
  await page.waitForTimeout(200);
  await page.selectOption('#dlg [name="s"]', '待收款');
  await page.click('#dlg button.primary');
  await page.waitForTimeout(300);
  check('fx-drop: status change on settled row opens in-page confirm', await page.isVisible('#confirmDlg') && (await page.textContent('#confirmMsg')).includes('结汇信息'));
  await page.evaluate(() => { document.getElementById('confirmNo').click(); });
  await page.waitForTimeout(200);
  check('fx-drop: cancel keeps entry dialog open and fx intact', await page.isVisible('#dlg') && await fxIntact());
  await page.click('#dlg button.primary');
  await page.waitForTimeout(300);
  await page.evaluate(() => { document.getElementById('confirmYes').click(); });
  await page.waitForTimeout(400);
  check('fx-drop: confirmed drop removes fx (explicit only)', await page.evaluate(() => !db.e.find((e) => e.t === '模具费').fx));
  await checkCsvVsBand('after confirmed fx drop (CSV==band still holds)');
  await page.evaluate(() => { const m = db.e.find((e) => e.t === '模具费'); m.s = '已收款'; m.fx = { status: '已结汇', rmb: 810209, date: '2026-12-02', received: 122500, wireId: m.id }; return save(); });
  await page.waitForTimeout(400);
  check('fx-drop: fx restored for later sections', await fxIntact());
}

// 18. View updates immediately, before the PUT round-trip finishes
//     (the stub delays PUTs by 600ms; the DOM must update well before that).
{
  await page.evaluate(() => { window.__delayPut = true; pid = ''; f = {}; tab = 0; navPage = 1; render(); });
  const lockBtn = page.locator('#data tr:has-text("2026-11-09") button', { hasText: '取消核对' }).first();
  await lockBtn.click();
  await lockBtn.click();
  await page.waitForFunction(() => ![...document.querySelectorAll('#data tr')].some((tr) => tr.textContent.includes('2026-11-09') && tr.textContent.includes('已核对 · 已锁定')), null, { timeout: 400 });
  check('optimistic: unlock visible in DOM before PUT resolves', true);
  await page.waitForTimeout(800);
  check('optimistic: unlock persisted after PUT', await page.evaluate(() => db.e.filter((e) => e.date === '2026-11-09' && e.n === 23000).every((e) => e.ok === '未核对')));
  await page.evaluate(() => { entryForm(); });
  await page.waitForTimeout(200);
  await page.fill('#dlg [name="date"]', '2026-12-10');
  await page.fill('#dlg [name="amount"]', '77');
  await page.fill('#dlg [name="party"]', '乐观测试');
  await page.click('#dlg button.primary');
  await page.waitForFunction(() => document.getElementById('data').textContent.includes('乐观测试'), null, { timeout: 400 });
  check('optimistic: new entry visible in DOM before PUT resolves', true);
  await page.waitForTimeout(800);
  check('optimistic: new entry persisted after PUT', await page.evaluate(() => db.e.some((e) => e.party === '乐观测试' && e.n === 7700)));
  await page.evaluate(() => { window.__delayPut = false; });
}

// 19. Project P&L table fits at desktop 1137px; stays card-style on phones.
{
  const wpage = await browser.newPage({ viewport: { width: 1137, height: 900 } });
  const werrors = [];
  wpage.on('pageerror', (e) => werrors.push(String(e)));
  wpage.on('console', (m) => { if (m.type() === 'error') werrors.push(m.text()); });
  await wpage.goto('file://' + path.join(ROOT, 'index.html'));
  await wpage.waitForTimeout(1200);
  await wpage.evaluate((args) => {
    const book = args.book;
    window.__store = { rev: 18, book };
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.startsWith('/api/book')) {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') return new Response(JSON.stringify({ book: window.__store.book, rev: window.__store.rev }), { status: 200 });
        const body = JSON.parse(opts.body);
        if (body.rev !== window.__store.rev) return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
        window.__store.book = body.book;
        window.__store.rev += 1;
        return new Response(JSON.stringify({ rev: window.__store.rev }), { status: 200 });
      }
      if (u.startsWith('/api/snapshots')) return new Response(JSON.stringify({ snapshots: [] }), { status: 200 });
      if (u.startsWith('/api/receipts/')) return new Response('not found', { status: 404 });
      return origFetch(url, opts);
    };
    db = book;
    const mould = db.e.find((e) => e.t === '模具费');
    const sample = db.e.find((e) => e.t === '样品费');
    mould.fx = { status: '已结汇', rmb: 810209, date: '2026-12-02', received: 122500, wireId: mould.id };
    sample.fx = { status: '已结汇', wireId: mould.id };
    db.p.push(...args.extra.projects);
    db.e.push(...args.extra.entries);
    db.audit = [];
    revision = 18;
    lastBook = JSON.stringify(db);
    document.getElementById('login').hidden = true;
    document.querySelector('main').hidden = false;
    navPage = 2; render();
  }, { book: SEED_BOOK, extra: EXTRA });
  check('desktop 1137px: no JS errors', werrors.filter((e) => !gsiNoise(e)).length === 0, werrors.filter((e) => !gsiNoise(e)).join(' | ').slice(0, 200));
  const plOverflow = await wpage.evaluate(() => { const el = document.getElementById('plSummary'); return el.scrollWidth - el.clientWidth; });
  check('desktop 1137px: P&L table has no horizontal overflow', plOverflow <= 0, 'overflow=' + plOverflow);
  const sumOverflow = await wpage.evaluate(() => { const el = document.getElementById('summary'); return el.scrollWidth - el.clientWidth; });
  check('desktop 1137px: summary table has no horizontal overflow', sumOverflow <= 0, 'overflow=' + sumOverflow);
  const pageOverflow = await wpage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('desktop 1137px: page has no horizontal overflow', pageOverflow <= 0, 'overflow=' + pageOverflow);
  const lastColVisible = await wpage.evaluate(() => { const el = document.getElementById('plSummary'); const ths = el.querySelectorAll('th'); const last = ths[ths.length - 1]; const r = last.getBoundingClientRect(); const c = el.getBoundingClientRect(); return r.right <= c.right + 1 && r.left >= c.left - 1; });
  check('desktop 1137px: P&L last column fully visible', lastColVisible);
  await wpage.setViewportSize({ width: 390, height: 844 });
  await wpage.waitForTimeout(200);
  const plStacked = await wpage.evaluate(() => getComputedStyle(document.querySelector('#plSummary tbody td')).display);
  check('mobile 390px: P&L table cells stack as labeled rows', plStacked === 'flex', 'display=' + plStacked);
  const mOverflow = await wpage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('mobile 390px: page has no horizontal overflow', mOverflow <= 1, 'overflow=' + mOverflow);
  await wpage.close();
}

// 14. Mobile layout (390px + 360px): no horizontal overflow, stacked tables,
//     single-column cards, 44px tap targets, and the core flows work at phone width.
{
  const mpage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const merrors = [];
  mpage.on('pageerror', (e) => merrors.push(String(e)));
  mpage.on('console', (m) => { if (m.type() === 'error') merrors.push(m.text()); });
  await mpage.goto('file://' + path.join(ROOT, 'index.html'));
  await mpage.waitForTimeout(1200);
  await mpage.evaluate((args) => {
    const book = args.book;
    window.__store = { rev: 18, book };
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.startsWith('/api/book')) {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') return new Response(JSON.stringify({ book: window.__store.book, rev: window.__store.rev }), { status: 200 });
        const body = JSON.parse(opts.body);
        if (body.rev !== window.__store.rev) return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
        window.__store.book = body.book;
        window.__store.rev += 1;
        return new Response(JSON.stringify({ rev: window.__store.rev }), { status: 200 });
      }
      if (u.startsWith('/api/snapshots')) {
        window.__snaps = window.__snaps || [];
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') return new Response(JSON.stringify({ snapshots: window.__snaps }), { status: 200 });
        if (u.includes('/restore')) return new Response(JSON.stringify({ rev: window.__store.rev + 1 }), { status: 200 });
        const s = { id: (window.__snaps[0] ? window.__snaps[0].id : 0) + 1, rev: window.__store.rev, created_at: new Date().toISOString(), projects: window.__store.book.p.length, entries: window.__store.book.e.length };
        window.__snaps.unshift(s);
        return new Response(JSON.stringify({ ok: true, id: s.id }), { status: 200 });
      }
      if (u.startsWith('/api/receipts/')) return new Response('not found', { status: 404 });
      return origFetch(url, opts);
    };
    db = book;
    db.p.push(...args.extra.projects);
    db.e.push(...args.extra.entries);
    db.audit = [];
    revision = 18;
    lastBook = JSON.stringify(db);
    document.getElementById('login').hidden = true;
    document.querySelector('main').hidden = false;
    render();
  }, { book: SEED_BOOK, extra: EXTRA });
  check('mobile: no JS errors', merrors.filter((e) => !gsiNoise(e)).length === 0, merrors.filter((e) => !gsiNoise(e)).join(' | ').slice(0, 300));
  const overflowAt = async () => mpage.evaluate(() => document.documentElement.scrollWidth);
  await mpage.evaluate(() => { navPage = 1; render(); });
  for (const t of [0, 1, 2, 3, 4, 5, 6]) {
    await mpage.evaluate((tt) => { tab = tt; render(); }, t);
    await mpage.waitForTimeout(150);
    const w = await overflowAt();
    check('mobile 390px: tab ' + t + ' no horizontal overflow', w <= 391, 'scrollWidth=' + w);
  }
  await mpage.evaluate(() => { tab = 0; navPage = 0; render(); });
  const cols = await mpage.evaluate(() => getComputedStyle(document.querySelector('.cards')).gridTemplateColumns.split(' ').length);
  check('mobile: summary cards single column', cols === 1, 'columns=' + cols);
  const tapH = await mpage.evaluate(() => document.querySelector('.actions button.primary').getBoundingClientRect().height);
  check('mobile: 记一笔流水 button >= 44px tall', tapH >= 44, 'height=' + tapH);
  await mpage.evaluate(() => { navPage = 1; render(); });
  const tabsScrollable = await mpage.evaluate(() => { const el = document.querySelector('.tabs'); return el.scrollWidth > el.clientWidth; });
  check('mobile: 7 tabs scroll horizontally instead of squeezing', tabsScrollable);
  const stacked = await mpage.evaluate(() => { tab = 2; render(); return getComputedStyle(document.querySelector('#data tbody td')).display; });
  check('mobile: detail table cells stack as labeled rows', stacked === 'flex', 'display=' + stacked);
  // Mobile 记一笔流水： open the entry dialog, fill, save.
  const before = await mpage.evaluate(() => db.e.length);
  await mpage.evaluate(() => { entryForm(); });
  await mpage.waitForTimeout(200);
  const dlgW = await mpage.evaluate(() => document.getElementById('dlg').getBoundingClientRect().width);
  check('mobile: entry dialog fits 390px width', dlgW <= 390, 'width=' + dlgW);
  const fieldCols = await mpage.evaluate(() => getComputedStyle(document.querySelector('#dlg .fields')).gridTemplateColumns.split(' ').length);
  check('mobile: entry form single column', fieldCols === 1, 'columns=' + fieldCols);
  await mpage.fill('#dlg [name="date"]', '2026-12-10');
  await mpage.fill('#dlg [name="amount"]', '100');
  await mpage.fill('#dlg [name="party"]', '手机测试');
  await mpage.click('#dlg button.primary');
  await mpage.waitForTimeout(400);
  check('mobile: 记一笔流水 saves at phone width', await mpage.evaluate(() => db.e.length) === before + 1, 'entries=' + (await mpage.evaluate(() => db.e.length)));
  // Mobile 改状态： select the test project, open 编辑档案， flip status, save.
  await mpage.locator('#projects button.project:has-text("测试订单")').click();
  await mpage.waitForTimeout(200);
  await mpage.locator('button:has-text("编辑档案")').click();
  await mpage.waitForTimeout(200);
  const dlgW2 = await mpage.evaluate(() => document.getElementById('dlg').getBoundingClientRect().width);
  check('mobile: project form dialog fits 390px width', dlgW2 <= 390, 'width=' + dlgW2);
  await mpage.selectOption('#dlg [name="status"]', '已完结');
  await mpage.click('#dlg button.primary');
  await mpage.waitForTimeout(400);
  check('mobile: project status change works', await mpage.evaluate(() => db.p.find((p) => p.id === 'p-test').status === '已完结'));
  // Mobile 导 CSV.
  const dlPromise = mpage.waitForEvent('download', { timeout: 5000 });
  await mpage.locator('button:has-text("导出汇总 CSV")').click();
  const dl = await dlPromise;
  const dlText = fs.readFileSync(await dl.path(), 'utf-8');
  check('mobile: 导出汇总 CSV downloads a CSV', dlText.includes('本位币') && dlText.includes('CNY'), 'suggestedFilename=' + dl.suggestedFilename() + ' / ' + dlText.slice(0, 120));
  // Mobile 看备份： manual snapshot appears.
  await mpage.evaluate(() => { navPage = 3; render(); });
  await mpage.locator('button:has-text("立即创建快照")').click();
  await mpage.waitForTimeout(300);
  check('mobile: 立即创建快照 lists a snapshot', (await mpage.textContent('#snapList')).includes('rev'));
  // 360px narrowest target width.
  await mpage.setViewportSize({ width: 360, height: 800 });
  await mpage.waitForTimeout(200);
  await mpage.evaluate(() => { tab = 0; render(); });
  check('mobile 360px: tab 0 no horizontal overflow', (await overflowAt()) <= 361, 'scrollWidth=' + (await overflowAt()));
  await mpage.evaluate(() => { tab = 2; render(); });
  check('mobile 360px: tab 2 no horizontal overflow', (await overflowAt()) <= 361, 'scrollWidth=' + (await overflowAt()));
  await mpage.close();
}

// Screenshot the new UI (with settlement applied) for the report.
await page.evaluate(() => { tab = 0; render(); });
await page.screenshot({ path: path.join(ROOT, 'tests', 'staging-ui.png'), fullPage: true });

// 20. 记住登录：localStorage 凭证刷新后自动进台账；脏凭证回退到登录页；登录成功后才存凭证。
// (a) 已存有效凭证 → 不点按钮直接进台账。
{
  const p2 = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errs2 = [];
  p2.on('pageerror', (e) => errs2.push(String(e)));
  await p2.addInitScript((book) => {
    localStorage.setItem('tl_token', 'stored-good-token');
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.startsWith('/api/book')) {
        const auth = (opts && opts.headers && opts.headers.Authorization) || '';
        if (auth !== 'Bearer stored-good-token') return new Response('{}', { status: 401 });
        return new Response(JSON.stringify({ book, rev: 18 }), { status: 200 });
      }
      if (u.startsWith('/api/snapshots')) return new Response(JSON.stringify({ snapshots: [] }), { status: 200 });
      return origFetch(url, opts);
    };
  }, SEED_BOOK);
  await p2.goto('file://' + path.join(ROOT, 'index.html'));
  await p2.waitForTimeout(800);
  check('remember-login: stored valid credential auto-enters ledger', await p2.isVisible('main'), 'login hidden=' + (await p2.evaluate(() => document.getElementById('login').hidden)));
  check('remember-login: stored valid credential shows CNY band', (await p2.textContent('#cnyband') || '').includes('¥5,460.00'));
  check('remember-login: no JS errors on auto-enter', errs2.length === 0, errs2.join(' | ').slice(0, 200));
  await p2.close();
}
// (b) 已存无效/过期凭证 → 回到登录页、不崩、凭证被清掉。
{
  const p3 = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errs3 = [];
  p3.on('pageerror', (e) => errs3.push(String(e)));
  await p3.addInitScript(() => {
    localStorage.setItem('tl_token', 'stored-bad-token');
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.startsWith('/api/book')) return new Response('{}', { status: 401 });
      if (u.startsWith('/api/snapshots')) return new Response(JSON.stringify({ snapshots: [] }), { status: 200 });
      return origFetch(url, opts);
    };
  });
  await p3.goto('file://' + path.join(ROOT, 'index.html'));
  await p3.waitForTimeout(800);
  check('remember-login: stored bad credential stays on login page', await p3.isVisible('#login') && !(await p3.isVisible('main')));
  check('remember-login: bad stored credential is cleared', (await p3.evaluate(() => localStorage.getItem('tl_token'))) === null);
  check('remember-login: no JS errors on bad-credential fallback', errs3.length === 0, errs3.join(' | ').slice(0, 200));
  await p3.close();
}
// (c) 登录成功后凭证存入 localStorage；(d) 验证失败（错账号）时不存。
{
  await page.evaluate(() => {
    const prevFetch = window.fetch;
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.startsWith('/api/book')) {
        const auth = (opts && opts.headers && opts.headers.Authorization) || '';
        if (auth !== 'Bearer fresh-token') return new Response('{}', { status: 401 });
      }
      return prevFetch(url, opts);
    };
  });
  await page.evaluate(() => signIn({ credential: 'fresh-token' }));
  await page.waitForTimeout(400);
  check('remember-login: signIn stores credential after successful GET', (await page.evaluate(() => localStorage.getItem('tl_token'))) === 'fresh-token');
  await page.evaluate(() => signIn({ credential: 'wrong-account-token' }));
  await page.waitForTimeout(400);
  check('remember-login: failed signIn does NOT store the bad credential', (await page.evaluate(() => localStorage.getItem('tl_token'))) === 'fresh-token');
  check('remember-login: failed signIn shows login-invalid message', (await page.textContent('#status') || '').includes('登录无效'));
}

// 21. 客户国家 + 产品名称 + 收款统计（国家 / 产品，文字表 + 柱状图）。
{
  // Seed: real mappings (Huang confirmed 2026-12-10 19:38): Acme=意大利；模具费=瓶子；
  // 350 样品费=瓶子；2026-12-04 玻璃厂预付款=瓶子；2026-11-09 寄样=瓶子，2026-12-08 寄样=喷雾器。
  // NOTE: §20 ends with token='' (failed sign-in probe), so saves would 401 and revert db;
  // restore the known-good token first, otherwise every form save below silently rolls back.
  await page.evaluate(() => {
    token = 'fresh-token';
    fxRate = 6.6744; fxRateDate = '2026-12-09';
    const acme = db.p.find((p) => p.name === 'PI-DEMO2026001');
    if (acme) acme.country = '意大利';
    const mould = db.e.find((e) => e.t === '模具费');
    if (mould) mould.product = '瓶子';
    const sample = db.e.find((e) => e.t === '样品费');
    if (sample) sample.product = '瓶子';
    const glass = db.e.find((e) => e.date === '2026-12-04' && e.t === '玻璃厂付款');
    if (glass) glass.product = '瓶子';
    const c1 = db.e.find((e) => e.date === '2026-11-09' && e.t === '寄样运费');
    const c2 = db.e.find((e) => e.date === '2026-12-08' && e.t === '寄样运费');
    if (c1) c1.product = '瓶子';
    if (c2) c2.product = '喷雾器';
    const recv5k = db.e.find((e) => e.id === 'e-recv5k');
    if (recv5k) recv5k.product = '套装';
    const paypal = db.e.find((e) => e.id === 'e-paypal');
    if (paypal) paypal.product = '盖子';
    pid = ''; f = {}; tab = 0; render();
  });
  // Independent re-derivation of the expected groups from db (documented rules).
  const expected = await page.evaluate(() => {
    const rate = fxRate;
    const wireTotal = (wid) => db.e.filter((x) => !x.deleted && x.c === 'USD' && x.s === '已收款' && x.fx && x.fx.wireId === wid).reduce((a, x) => a + x.n, 0);
    const wireRmb = (wid) => { const p = db.e.find((x) => x.id === wid) || db.e.find((x) => x.fx && x.fx.wireId === wid && x.fx.rmb != null); return p && p.fx ? (p.fx.rmb || 0) : 0; };
    const conv = (e) => {
      if (e.s !== '已收款') return null;
      if (e.c === 'CNY') return { cny: e.n, ref: false };
      if (e.c === 'USD') {
        const st = (e.fx && e.fx.status) || '待结汇';
        if (st === '已结汇') { const wid = (e.fx && e.fx.wireId) || e.id; const tot = wireTotal(wid); return { cny: tot ? Math.round(wireRmb(wid) * e.n / tot) : 0, ref: false }; }
        return rate ? { cny: Math.round(e.n * rate), ref: true } : { cny: null, ref: true };
      }
      return { cny: null, ref: false };
    };
    const group = (keyFn) => {
      const out = {};
      for (const e of db.e) {
        if (e.deleted || e.s !== '已收款') continue;
        const k = keyFn(e);
        const g = out[k] = out[k] || { cny: 0, partial: false, hasRef: false, orig: {} };
        g.orig[e.c] = (g.orig[e.c] || 0) + e.n;
        const cv = conv(e);
        if (cv.cny == null) g.partial = true; else g.cny += cv.cny;
        if (cv.ref) g.hasRef = true;
      }
      return out;
    };
    return {
      byCountry: group((e) => { const p = db.p.find((x) => x.id === e.p); return (p && p.country || '').trim() || '未填国家'; }),
      byProduct: group((e) => (e.product || '').trim() || '未填产品'),
    };
  });
  // Read the rendered stats back out of the DOM.
  const domStats = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('#stats .statgroup')].map((g) => ({
      title: g.querySelector('h3').textContent,
      rows: [...g.querySelectorAll('table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim())),
      bars: [...g.querySelectorAll('.barrow')].map((b) => ({ label: b.querySelector('.barlabel').textContent.trim(), width: parseFloat(b.querySelector('.barfill').style.width), value: b.querySelector('.barval').textContent.trim() })),
    })),
  }));
  const moneyStr = (cents) => (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 });
  const parseYuan = (s) => parseFloat((s || '').replace(/,/g, '').replace('¥', ''));
  const checkGroup = (dom, exp, label) => {
    const keys = Object.keys(exp);
    check('stats ' + label + ': ' + keys.length + ' groups rendered', dom.rows.length === keys.length, 'rows=' + dom.rows.length + ' expected=' + keys.length);
    for (const k of keys) {
      const row = dom.rows.find((r) => r[0] === k);
      check('stats ' + label + '[' + k + ']: CNY matches', !!row && Math.abs(parseYuan(row[1]) - exp[k].cny / 100) < 0.01, 'row=' + JSON.stringify(row) + ' expected ¥' + moneyStr(exp[k].cny));
      check('stats ' + label + '[' + k + ']: orig currency shown', !!row && Object.entries(exp[k].orig).every(([c, v]) => row[2].includes(c + ' ' + moneyStr(v))), 'row=' + JSON.stringify(row));
      check('stats ' + label + '[' + k + ']: 参考 marker iff unsettled', !!row && (row[1].includes('含参考折算') === exp[k].hasRef), 'row=' + JSON.stringify(row));
      const bar = dom.bars.find((b) => b.label === k);
      check('stats ' + label + '[' + k + ']: bar value matches', !!bar && Math.abs(parseYuan(bar.value) - exp[k].cny / 100) < 0.01, 'bar=' + JSON.stringify(bar));
    }
    const widths = dom.bars.map((b) => b.width);
    check('stats ' + label + ': longest bar is 100%', widths[0] === 100, 'widths=' + widths.join(','));
    check('stats ' + label + ': bars descend with CNY', widths.every((w, i) => i === 0 || w <= widths[i - 1]), 'widths=' + widths.join(','));
  };
  check('stats: four groups rendered in order', domStats.groups.length === 4 && domStats.groups.map((g) => g.title).join('/') === '按季度/按年/按客户国家/按产品名称', domStats.groups.map((g) => g.title).join('/'));
  checkGroup(domStats.groups[2], expected.byCountry, 'country');
  checkGroup(domStats.groups[3], expected.byProduct, 'product');
  // Literal hand-computed totals (settled wire ¥8,102.09; reference rate 6.6744).
  check('stats country: 意大利 ¥15,095.19', Math.abs(expected.byCountry['意大利'].cny / 100 - 15095.19) < 0.01, 'cny=' + expected.byCountry['意大利'].cny);
  check('stats country: 未填国家 ¥33,690.70', Math.abs(expected.byCountry['未填国家'].cny / 100 - 33690.70) < 0.01, 'cny=' + expected.byCountry['未填国家'].cny);
  check('stats product: 瓶子 ¥8,102.09 (settled wire total)', Math.abs(expected.byProduct['瓶子'].cny / 100 - 8102.09) < 0.01, 'cny=' + expected.byProduct['瓶子'].cny);
  check('stats product: 套装 ¥33,372.00', Math.abs(expected.byProduct['套装'].cny / 100 - 33372.00) < 0.01, 'cny=' + expected.byProduct['套装'].cny);
  check('stats product: 未填产品 ¥6,993.10', Math.abs(expected.byProduct['未填产品'].cny / 100 - 6993.10) < 0.01, 'cny=' + expected.byProduct['未填产品'].cny);
  check('stats product: 350 样品费与 5000 玻璃厂预付款都是瓶子', await page.evaluate(() => { const s = db.e.find((e) => e.t === '样品费'); const g = db.e.find((e) => e.date === '2026-12-04' && e.t === '玻璃厂付款'); return s.product === '瓶子' && g.product === '瓶子'; }));

  // 21b. Project form: country saves round-trip and shows in details + clients tab.
  await page.evaluate(() => { pid = 'p-test'; render(); projectForm(true); });
  await page.waitForTimeout(200);
  check('project form: country input present', await page.evaluate(() => !!document.querySelector('#fields input[name="country"]')));
  await page.fill('#dlg [name="country"]', '中国');
  await page.click('#dlg button.primary');
  await page.waitForTimeout(400);
  check('project form: country saves to project', await page.evaluate(() => db.p.find((p) => p.id === 'p-test').country === '中国'));
  check('project details: shows 客户国家 · 中国', (await page.textContent('#panel')).includes('客户国家 · 中国'));
  await page.evaluate(() => { tab = 4; render(); });
  check('clients tab: 国家 column shows 中国', (await page.textContent('#data')).includes('中国'));
  await page.evaluate(() => { pid = ''; f = {}; tab = 0; render(); });

  // 21c. Entry form: product input + datalist, saves round-trip.
  await page.evaluate(() => { const e = db.e.find((x) => x.id === 'e-aged'); entryForm(e.id); });
  await page.waitForTimeout(200);
  const dlOk = await page.evaluate(() => {
    const q = document.querySelector('#fields input[name="product"]');
    const dl = document.getElementById('productOptions');
    return q && q.getAttribute('list') === 'productOptions' && dl && [...dl.querySelectorAll('option')].map((o) => o.value).join(',') === '瓶子,喷雾器,盖子,套装';
  });
  check('entry form: product input has datalist 瓶子/喷雾器/盖子/套装', dlOk);
  await page.fill('#dlg [name="product"]', '喷雾器');
  await page.click('#dlg button.primary');
  await page.waitForTimeout(400);
  check('entry form: product saves to entry', await page.evaluate(() => db.e.find((x) => x.id === 'e-aged').product === '喷雾器'));

  // 21d. Detail table + detail CSV carry the product column.
  const courierProd = await page.evaluate(() => {
    const tr = [...document.querySelectorAll('#data tbody tr')].find((r) => {
      const tds = [...r.querySelectorAll('td')].map((td) => td.textContent.trim());
      return tds[0].startsWith('2026-12-08') && tds[1] === '寄样运费';
    });
    return tr ? [...tr.querySelectorAll('td')][2].textContent.trim() : '';
  });
  check('detail table: 2026-12-08 courier row product is 喷雾器', courierProd === '喷雾器', 'cell=' + courierProd);
  const csv21 = await page.evaluate(async () => {
    let href = '';
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { href = this.href; };
    downloadDetails();
    HTMLAnchorElement.prototype.click = orig;
    return await (await fetch(href)).text();
  });
  const headCells21 = csv21.split('\r\n')[0].split(',');
  check('detail CSV: header has 20 columns incl. 产品名称', headCells21.length === 20 && csv21.split('\r\n')[0].includes('产品名称'), 'cols=' + headCells21.length);
  const detailRows21 = csv21.split('\r\n').slice(1).map((l) => l.split('","').map((x) => x.replace(/^"|"$/g, '')));
  const mouldRow21 = detailRows21.find((r) => r[3] === '模具费');
  check('detail CSV: mould row product is 瓶子', mouldRow21 && mouldRow21[4] === '瓶子', JSON.stringify(mouldRow21));
  const courierRow21 = detailRows21.find((r) => r[0] === '2026-12-08' && r[3] === '寄样运费');
  check('detail CSV: 2026-12-08 courier row product is 喷雾器', courierRow21 && courierRow21[4] === '喷雾器', JSON.stringify(courierRow21));

  // 21e. Mobile 390px: stats stack, no horizontal overflow.
  const spage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const serrs = [];
  spage.on('pageerror', (e) => serrs.push(String(e)));
  spage.on('console', (m) => { if (m.type() === 'error') serrs.push(m.text()); });
  await spage.goto('file://' + path.join(ROOT, 'index.html'));
  await spage.waitForTimeout(1200);
  await spage.evaluate((args) => {
    const book = args.book;
    window.__store = { rev: 18, book };
    const origFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.startsWith('/api/book')) {
        const method = (opts && opts.method) || 'GET';
        if (method === 'GET') return new Response(JSON.stringify({ book: window.__store.book, rev: window.__store.rev }), { status: 200 });
        const body = JSON.parse(opts.body);
        if (body.rev !== window.__store.rev) return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
        window.__store.book = body.book;
        window.__store.rev += 1;
        return new Response(JSON.stringify({ rev: window.__store.rev }), { status: 200 });
      }
      if (u.startsWith('/api/snapshots')) return new Response(JSON.stringify({ snapshots: [] }), { status: 200 });
      if (u.startsWith('/api/receipts/')) return new Response('not found', { status: 404 });
      return origFetch(url, opts);
    };
    db = book;
    const mould = db.e.find((e) => e.t === '模具费');
    const sample = db.e.find((e) => e.t === '样品费');
    mould.fx = { status: '已结汇', rmb: 810209, date: '2026-12-02', received: 122500, wireId: mould.id };
    sample.fx = { status: '已结汇', wireId: mould.id };
    db.p.push(...args.extra.projects);
    db.e.push(...args.extra.entries);
    const acme = db.p.find((p) => p.name === 'PI-DEMO2026001');
    if (acme) acme.country = '意大利';
    if (mould) mould.product = '瓶子';
    db.audit = [];
    revision = 18;
    lastBook = JSON.stringify(db);
    document.getElementById('login').hidden = true;
    document.querySelector('main').hidden = false;
    navPage = 2; render();
  }, { book: SEED_BOOK, extra: EXTRA });
  check('mobile stats: no JS errors', serrs.filter((e) => !gsiNoise(e)).length === 0, serrs.filter((e) => !gsiNoise(e)).join(' | ').slice(0, 200));
  check('mobile stats: section renders with both groups', (await spage.textContent('#stats')).includes('按客户国家') && (await spage.textContent('#stats')).includes('按产品名称'));
  check('mobile stats: bars render', await spage.evaluate(() => document.querySelectorAll('#stats .barfill').length) >= 2);
  const sOverflow = await spage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('mobile stats: page has no horizontal overflow', sOverflow <= 1, 'overflow=' + sOverflow);
  const statCols = await spage.evaluate(() => getComputedStyle(document.querySelector('#stats .statbody')).gridTemplateColumns.split(' ').length);
  check('mobile stats: table + bars stack single column', statCols === 1, 'columns=' + statCols);
  await spage.close();
}

// 22. 按季度 / 按年收款统计（含自动总结）+ 快照/改动记录默认收起。
{
  // 22a. Quarterly/yearly grouping vs independent re-derivation (same seed book as §21).
  // Inject one extra receipt in 2026 Q3 (p-test/中国， CNY 1,000) so ordering + multi-group is exercised.
  await page.evaluate(() => {
    db.e.push({ id: 'e-q3', p: 'p-test', date: '2026-08-15', s: '已收款', t: '客户货款', c: 'CNY', party: '测试客户', use: '', ref: '', note: '', ok: '未核对', n: 100000 });
    render();
  });
  const expected22 = await page.evaluate(() => {
    const rate = fxRate;
    const wireTotal = (wid) => db.e.filter((x) => !x.deleted && x.c === 'USD' && x.s === '已收款' && x.fx && x.fx.wireId === wid).reduce((a, x) => a + x.n, 0);
    const wireRmb = (wid) => { const p = db.e.find((x) => x.id === wid) || db.e.find((x) => x.fx && x.fx.wireId === wid && x.fx.rmb != null); return p && p.fx ? (p.fx.rmb || 0) : 0; };
    const conv = (e) => {
      if (e.s !== '已收款') return null;
      if (e.c === 'CNY') return { cny: e.n, ref: false };
      if (e.c === 'USD') {
        const st = (e.fx && e.fx.status) || '待结汇';
        if (st === '已结汇') { const wid = (e.fx && e.fx.wireId) || e.id; const tot = wireTotal(wid); return { cny: tot ? Math.round(wireRmb(wid) * e.n / tot) : 0, ref: false }; }
        return rate ? { cny: Math.round(e.n * rate), ref: true } : { cny: null, ref: true };
      }
      return { cny: null, ref: false };
    };
    const group = (mode) => {
      const out = {};
      for (const e of db.e) {
        if (e.deleted || e.s !== '已收款') continue;
        const m = /^(\d{4})-(\d{2})/.exec(e.date || '');
        if (!m) continue;
        const k = mode === 'y' ? m[1] + '年' : m[1] + '年Q' + (Math.floor((+m[2] - 1) / 3) + 1);
        const g = out[k] = out[k] || { cny: 0, partial: false, hasRef: false, orig: {} };
        g.orig[e.c] = (g.orig[e.c] || 0) + e.n;
        const cv = conv(e);
        if (cv.cny == null) g.partial = true; else g.cny += cv.cny;
        if (cv.ref) g.hasRef = true;
      }
      return out;
    };
    return { byQuarter: group('q'), byYear: group('y') };
  });
  const dom22 = await page.evaluate(() => [...document.querySelectorAll('#stats .statgroup')].map((g) => ({
    title: g.querySelector('h3').textContent,
    rows: [...g.querySelectorAll('table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim())),
    bars: [...g.querySelectorAll('.barrow')].map((b) => ({ label: b.querySelector('.barlabel').textContent.trim(), width: parseFloat(b.querySelector('.barfill').style.width), value: b.querySelector('.barval').textContent.trim() })),
    summary: (g.querySelector('.statsum') || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim(),
  })));
  const parseYuan22 = (s) => parseFloat((s || '').replace(/,/g, '').replace('¥', ''));
  const checkTimeGroup = (dom, exp, label) => {
    const keys = Object.keys(exp).sort().reverse();
    check('stats ' + label + ': ' + keys.length + ' groups rendered', dom.rows.length === keys.length, 'rows=' + dom.rows.length + ' expected=' + keys.length + ' ' + JSON.stringify(dom.rows));
    for (const k of keys) {
      const row = dom.rows.find((r) => r[0] === k);
      check('stats ' + label + '[' + k + ']: CNY matches', !!row && Math.abs(parseYuan22(row[1]) - exp[k].cny / 100) < 0.01, 'row=' + JSON.stringify(row) + ' expected ¥' + (exp[k].cny / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 }));
      check('stats ' + label + '[' + k + ']: 参考 marker iff unsettled', !!row && (row[1].includes('含参考折算') === exp[k].hasRef), 'row=' + JSON.stringify(row));
      const bar = dom.bars.find((b) => b.label === k);
      check('stats ' + label + '[' + k + ']: bar value matches', !!bar && Math.abs(parseYuan22(bar.value) - exp[k].cny / 100) < 0.01, 'bar=' + JSON.stringify(bar));
    }
  };
  checkTimeGroup(dom22[0], expected22.byQuarter, 'quarter');
  checkTimeGroup(dom22[1], expected22.byYear, 'year');
  check('stats quarter: groups in descending time order', dom22[0].rows.map((r) => r[0]).join('/') === '2026年Q4/2026年Q3', dom22[0].rows.map((r) => r[0]).join('/'));
  // Literal hand-computed totals (seed book: settled wire ¥8,102.09 + pending 5,000×6.6744 + 47.75×6.6744 + 1,000×6.6744 + §12 PayPal-imported TXN-NEW 47.75×6.6744; Q3 extra CNY 1,000).
  check('stats quarter: 2026年Q4 ¥48,785.89', Math.abs(expected22.byQuarter['2026年Q4'].cny / 100 - 48785.89) < 0.01, 'cny=' + expected22.byQuarter['2026年Q4'].cny);
  check('stats quarter: 2026年Q3 ¥1,000.00', Math.abs(expected22.byQuarter['2026年Q3'].cny / 100 - 1000) < 0.01, 'cny=' + expected22.byQuarter['2026年Q3'].cny);
  check('stats year: 2026年 ¥49,785.89', Math.abs(expected22.byYear['2026年'].cny / 100 - 49785.89) < 0.01, 'cny=' + expected22.byYear['2026年'].cny);
  // Summary lines state facts computed from the data (total, top source + share, ref note).
  check('stats quarter summary: total + top source 中国 68% + 参考', dom22[0].summary === '2026年Q4共收款 ¥48,785.89（含参考折算），中国 ¥33,372.00 占 68%。2026年Q3共收款 ¥1,000.00，全部来自中国。', 'summary=' + dom22[0].summary);
  check('stats year summary: total + top source 中国 69% + 参考', dom22[1].summary === '2026年共收款 ¥49,785.89（含参考折算），中国 ¥34,372.00 占 69%。', 'summary=' + dom22[1].summary);

  // 22b. Stats follow the current filter (project = Acme): only its receipts count.
  await page.evaluate(() => { pid = '69dd5310-37f5-471f-ad0a-a0319da7dc12'; render(); });
  const domAcme = await page.evaluate(() => [...document.querySelectorAll('#stats .statgroup')].map((g) => ({
    title: g.querySelector('h3').textContent,
    rows: [...g.querySelectorAll('table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim())),
    summary: (g.querySelector('.statsum') || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim(),
  })));
  check('stats filter: Acme only, quarter total ¥15,095.19', domAcme[0].rows.length === 1 && Math.abs(parseYuan22(domAcme[0].rows[0][1]) - 15095.19) < 0.01, JSON.stringify(domAcme[0].rows));
  check('stats filter: single source says 全部来自意大利', domAcme[0].summary === '2026年Q4共收款 ¥15,095.19（含参考折算），全部来自意大利。', 'summary=' + domAcme[0].summary);
  check('stats filter: year group also follows filter', domAcme[1].rows.length === 1 && Math.abs(parseYuan22(domAcme[1].rows[0][1]) - 15095.19) < 0.01, JSON.stringify(domAcme[1].rows));
  await page.evaluate(() => { pid = ''; render(); });

  // 22c. No receipts under the filter: stats show the empty message, no groups.
  await page.evaluate(() => { f = { c: 'EUR' }; render(); });
  const statsEmpty = await page.textContent('#stats');
  check('stats empty: no receipts message shown', statsEmpty.includes('暂无已收款记录') && !statsEmpty.includes('按季度'), statsEmpty.replace(/\s+/g, ' ').slice(0, 200));
  await page.evaluate(() => { f = {}; render(); });

  // 22d. Layout: one group per row at desktop 1137px, stacked at mobile 390px, no overflow either way.
  await page.evaluate(() => { navPage = 2; render(); });
  await page.setViewportSize({ width: 1137, height: 900 });
  await page.waitForTimeout(200);
  check('layout 1137px: no horizontal overflow', (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'overflow=' + await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
  check('layout 1137px: four stat groups stacked one per row', (await page.evaluate(() => [...document.querySelectorAll('#stats .statgroup')].length)) === 4);
  check('layout 1137px: table + bars side by side', (await page.evaluate(() => getComputedStyle(document.querySelector('#stats .statbody')).gridTemplateColumns.split(' ').length)) === 2);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  check('layout 390px: no horizontal overflow', (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'overflow=' + await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
  check('layout 390px: table + bars stack single column', (await page.evaluate(() => getComputedStyle(document.querySelector('#stats .statbody')).gridTemplateColumns.split(' ').length)) === 1);
  await page.setViewportSize({ width: 1440, height: 1000 });

  // 22e. Snapshot + audit sections: collapsed by default, header toggles, functions work when expanded.
  await page.evaluate(() => { navPage = 3; render(); });
  const collapsed0 = await page.evaluate(() => ({
    snap: document.getElementById('snapSection').classList.contains('collapsed'),
    audit: document.getElementById('auditSection').classList.contains('collapsed'),
    snapBodyHidden: getComputedStyle(document.querySelector('#snapSection .collapse-body')).display === 'none',
    auditBodyHidden: getComputedStyle(document.querySelector('#auditSection .collapse-body')).display === 'none',
  }));
  check('collapse: both sections start collapsed', collapsed0.snap && collapsed0.audit && collapsed0.snapBodyHidden && collapsed0.auditBodyHidden, JSON.stringify(collapsed0));
  // Seed one snapshot + three audit lines, check header summaries.
  await page.evaluate(() => {
    window.__snaps = [{ id: 1, rev: 59, created_at: '2026-12-10T12:38:12', projects: 2, entries: 7 }];
    db.audit = [
      { ts: '2026-12-10T20:00:00', user: 'you@example.com', action: '取消核对', detail: '测试1' },
      { ts: '2026-12-10T20:01:00', user: 'you@example.com', action: '取消核对', detail: '测试2' },
      { ts: '2026-12-10T20:02:00', user: 'you@example.com', action: '取消核对', detail: '测试3' },
    ];
    render();
    loadSnapshots();
  });
  await page.waitForTimeout(300);
  check('collapse: snapshot header summary shows rev + count', (await page.textContent('#snapSummary')).includes('rev 59') && (await page.textContent('#snapSummary')).includes('共 1 份'), await page.textContent('#snapSummary'));
  check('collapse: audit header summary shows count', (await page.textContent('#auditSummary')).includes('最新 3 条'), await page.textContent('#auditSummary'));
  // Clicking "立即创建快照" must not toggle the section.
  await page.click('#snapSection .collapse-head button');
  await page.waitForTimeout(400);
  check('collapse: snapshot button does not toggle section', await page.evaluate(() => document.getElementById('snapSection').classList.contains('collapsed')));
  check('collapse: snapshot created, summary count updated', (await page.textContent('#snapSummary')).includes('共 2 份'), await page.textContent('#snapSummary'));
  // Expand audit section, list shows. (Checked before the snapshot restore below:
  // restore replaces db with the cloud book, which drops the in-memory seeded audit lines.)
  await page.click('#auditSection .collapse-head h2');
  await page.waitForTimeout(200);
  check('collapse: click header expands audit section', await page.evaluate(() => !document.getElementById('auditSection').classList.contains('collapsed')));
  check('collapse: audit lines visible when expanded', (await page.evaluate(() => document.querySelectorAll('#auditLog .auditline').length)) === 3);
  await page.click('#auditSection .collapse-head h2');
  await page.waitForTimeout(200);
  check('collapse: click header collapses audit again', await page.evaluate(() => document.getElementById('auditSection').classList.contains('collapsed')));
  // Expand snapshot section, restore button works.
  await page.click('#snapSection .collapse-head h2');
  await page.waitForTimeout(200);
  check('collapse: click header expands snapshot section', await page.evaluate(() => !document.getElementById('snapSection').classList.contains('collapsed') && getComputedStyle(document.querySelector('#snapSection .collapse-body')).display !== 'none'));
  check('collapse: restore button visible when expanded', await page.evaluate(() => !!document.querySelector('#snapList button')));
  await page.evaluate(() => { document.querySelector('#snapList button').click(); });
  await page.waitForTimeout(200);
  await page.evaluate(() => { document.getElementById('confirmYes').click(); });
  await page.waitForTimeout(400);
  check('collapse: restore from snapshot works', (await page.textContent('#notice')).includes('已恢复到快照'), await page.textContent('#notice'));
  // Collapse again by clicking the header.
  await page.click('#snapSection .collapse-head h2');
  await page.waitForTimeout(200);
  check('collapse: click header collapses again', await page.evaluate(() => document.getElementById('snapSection').classList.contains('collapsed')));
}

// 23. 四页式 ERP：左侧导航 + 工作台/资金流水/报表分析/档案与备份；
//     新增：应收账龄、汇率损益、到期提醒（项目收款/付款到期日）。
{
  // 23a. 默认打开工作台；导航 4 项齐全；其他三页默认隐藏。
  // （§22e 结束时停在档案与备份页，先回到默认页再断言；新打开页面时 navPage 初始即为 0。）
  await page.evaluate(() => { navPage = 0; render(); });
  const nav0 = await page.evaluate(() => ({
    navPage,
    names: [...document.querySelectorAll('#pagenav button')].map((b) => b.textContent.trim()),
    active: document.querySelector('#pagenav button.active')?.textContent.trim(),
    dashVisible: !document.getElementById('pageDash').hidden,
    journalHidden: document.getElementById('pageJournal').hidden,
    reportsHidden: document.getElementById('pageReports').hidden,
    adminHidden: document.getElementById('pageAdmin').hidden,
  }));
  check('nav: 默认打开工作台，导航 4 项齐全', nav0.navPage === 0 && nav0.names.join('/') === '工作台/资金流水/报表分析/档案与备份' && nav0.active === '工作台' && nav0.dashVisible && nav0.journalHidden && nav0.reportsHidden && nav0.adminHidden, JSON.stringify(nav0));
  check('nav: 工作台含 4 张卡片 + 本位币带 + 待收付提醒带', (await page.textContent('#cards')).includes('已收款') && (await page.textContent('#cnyband')).includes('本位币') && (await page.textContent('#pendingband')).includes('待收款合计'));

  // 23b. 切页：资金流水（7 个页签 + 记账/导入/导出入口）、报表分析（汇总/盈亏/统计/账龄/汇率损益/客户汇总/结汇记录）、档案与备份（项目档案管理/缺凭证/回收站/快照/改动记录）。
  await page.click('#pagenav button:has-text("资金流水")');
  check('nav: 资金流水页显示 panel 且 7 个页签齐全', await page.evaluate(() => !document.getElementById('pageJournal').hidden && [...document.querySelectorAll('#panel .tabs button')].map((b) => b.textContent.trim()).join('/') === '流水明细/收付款时间线/成本明细/回收站/客户汇总/缺凭证/结汇记录'));
  check('nav: 资金流水页有记账/导入/导出入口', await page.evaluate(() => ['记一笔流水', '粘贴流水', '导入 PayPal', '导出汇总 CSV', '导出流水明细 CSV'].every((t) => document.getElementById('pageJournal').textContent.includes(t))));
  await page.click('#pagenav button:has-text("报表分析")');
  check('nav: 报表分析页显示汇总/盈亏/统计/账龄/汇率损益/客户汇总/结汇记录', await page.evaluate(() => ['项目收支汇总', '项目盈亏', '收款统计', '应收账龄分析', '汇率损益', '客户汇总', '结汇记录'].every((t) => document.getElementById('pageReports').textContent.includes(t))));
  await page.click('#pagenav button:has-text("档案与备份")');
  check('nav: 档案与备份页显示项目档案管理/缺凭证/回收站/快照/改动记录', await page.evaluate(() => ['项目档案管理', '缺凭证', '回收站', '自动快照备份', '改动记录'].every((t) => document.getElementById('pageAdmin').textContent.includes(t))));
  check('nav: 档案与备份页有完整备份/导入备份', await page.evaluate(() => document.getElementById('pageAdmin').textContent.includes('完整备份') && document.getElementById('pageAdmin').textContent.includes('导入备份')));
  check('nav: 项目档案管理表列出测试订单', (await page.textContent('#projMgmt')).includes('测试订单'));

  // 23c. 切页不丢筛选；项目选择联动资金流水与报表分析。
  await page.evaluate(() => { pid = '69dd5310-37f5-471f-ad0a-a0319da7dc12'; tab = 2; f = { c: 'USD' }; render(); });
  await page.click('#pagenav button:has-text("报表分析")');
  await page.click('#pagenav button:has-text("资金流水")');
  check('nav: 切页不丢 pid/tab/f', await page.evaluate(() => pid === '69dd5310-37f5-471f-ad0a-a0319da7dc12' && tab === 2 && f.c === 'USD'));
  check('nav: 项目筛选联动资金流水（panel 显示 Acme）', (await page.textContent('#panel')).includes('PI-DEMO2026001'));
  await page.click('#pagenav button:has-text("报表分析")');
  check('nav: 项目筛选联动报表分析（季度统计只有 Acme，¥15,095.19）', await page.evaluate(() => { const g = [...document.querySelectorAll('#stats .statgroup')][0]; return g && g.textContent.includes('2026年Q4') && g.textContent.includes('15,095.19'); }));
  await page.evaluate(() => { pid = ''; f = {}; tab = 0; navPage = 2; render(); });

  // 23d. 应收账龄：分档对照独立重算（以当日账龄为准，不手算字面值）；持有未结汇不计入；待收款按项目列出。
  const expectedAging = await page.evaluate(() => {
    const age = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ''); if (!m) return null; const t = new Date(+m[1], +m[2] - 1, +m[3]); const now = new Date(); now.setHours(0, 0, 0, 0); return Math.max(0, Math.floor((now - t) / 86400000)); };
    const buckets = { '0–30天': { n: 0, usd: 0 }, '31–60天': { n: 0, usd: 0 }, '61–90天': { n: 0, usd: 0 }, '90天以上': { n: 0, usd: 0 } };
    let heldN = 0, heldUsd = 0;
    for (const e of currentRows()) {
      if (e.c !== 'USD' || e.s !== '已收款') continue;
      const st = (e.fx && e.fx.status) || '待结汇';
      if (st === '不结汇') { heldN++; heldUsd += e.n; continue; }
      if (st !== '待结汇') continue;
      const a = age(e.date); if (a == null) continue;
      const k = a <= 30 ? '0–30天' : a <= 60 ? '31–60天' : a <= 90 ? '61–90天' : '90天以上';
      buckets[k].n++; buckets[k].usd += e.n;
    }
    return { buckets, heldN, heldUsd, rate: fxRate };
  });
  const parseNum23 = (s) => parseFloat((s || '').replace(/,/g, '').replace('¥', '').replace('USD ', ''));
  const domAging = await page.evaluate(() => [...document.querySelectorAll('#aging table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim())));
  let agingOk = true; const agingNotes = [];
  for (const [label, exp] of Object.entries(expectedAging.buckets)) {
    const row = domAging.find((r) => r[0] === label);
    const cnyOk = exp.usd === 0 ? row && row[3] === '—' : row && Math.abs(parseNum23(row[3]) - Math.round(exp.usd * expectedAging.rate) / 100) < 0.01;
    if (!row || +row[1] !== exp.n || Math.abs(parseNum23(row[2]) - exp.usd / 100) > 0.01 || !cnyOk) { agingOk = false; agingNotes.push(label + ' row=' + JSON.stringify(row) + ' exp=' + JSON.stringify(exp)); }
  }
  const totRow = domAging.find((r) => r[0] === '合计');
  const totUsd = Object.values(expectedAging.buckets).reduce((a, b) => a + b.usd, 0);
  if (!totRow || Math.abs(parseNum23(totRow[2]) - totUsd / 100) > 0.01) { agingOk = false; agingNotes.push('total row=' + JSON.stringify(totRow)); }
  check('aging: 四档笔数与金额对照独立重算一致', agingOk, agingNotes.join(' | '));
  check('aging: 待结汇总额 USD 6,047.75（实证 dump 2026-12-10）', Math.abs(totUsd / 100 - 6047.75) < 0.01, 'total=' + totUsd / 100);
  check('aging: 持有未结汇 USD 47.75 不计入账龄、单列说明', (await page.textContent('#aging')).includes('持有未结汇') && (await page.textContent('#aging')).includes('47.75') && expectedAging.heldUsd === 4775 && expectedAging.heldN === 1, 'held=' + expectedAging.heldUsd);
  check('aging: 待收款按项目列出测试订单 USD 25,000.00', (await page.textContent('#aging')).includes('测试订单') && (await page.textContent('#aging')).includes('25,000.00'));
  // 账龄跟随项目筛选：只选 Acme 时只剩他的两笔待结汇（47.75 + 1,000）。
  await page.evaluate(() => { pid = '69dd5310-37f5-471f-ad0a-a0319da7dc12'; render(); });
  const agingAcme = await page.evaluate(() => [...document.querySelectorAll('#aging table tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim())));
  const totAcme = agingAcme.find((r) => r[0] === '合计');
  check('aging: Acme 筛选下待结汇合计 USD 1,047.75', !!totAcme && Math.abs(parseNum23(totAcme[2]) - 1047.75) < 0.01, JSON.stringify(totAcme));
  await page.evaluate(() => { pid = ''; render(); });

  // 23e. 汇率损益：注入历史汇率（确定性），对照独立重算；取不到的显示“—”。
  await page.evaluate(() => {
    fxHist['2026-11-23'] = { rate: 6.5000, date: '2026-11-23' };
    fxHist['2026-12-09'] = { rate: 6.6000, date: '2026-12-09' };
    fxHist['2026-10-01'] = { rate: 6.7000, date: '2026-10-01' };
    fxHist['2026-10-17'] = { rate: 6.6500, date: '2026-10-17' };
    render();
  });
  const readFxTables = async () => page.evaluate(() => [...document.querySelectorAll('#fxgl table')].map((t) => [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim()))));
  const fxText0 = await page.textContent('#fxgl');
  check('fx: 口径说明写明参考口径、不计入账面', fxText0.includes('参考口径') && fxText0.includes('不计入账面'));
  const domFx = await readFxTables();
  const realized = domFx[0];
  check('fx: 已实现差异 ¥-22.91（实际 8,102.09 − 当日参考 1,250×6.5=8,125.00）', realized[0][0] === '2026-12-02' && realized[0][1] === 'USD 1,250.00' && realized[0][2] === '¥8,102.09' && realized[0][3] === '6.5000' && realized[0][4] === '¥8,125.00' && realized[0][5] === '¥-22.91', JSON.stringify(realized[0]));
  check('fx: 已实现合计差异 ¥-22.91', realized[1][5] === '¥-22.91', JSON.stringify(realized[1]));
  const unreal = domFx[1];
  const findUnreal = (amt) => unreal.find((r) => r[2] === 'USD ' + amt);
  check('fx: 未实现浮动 5,000 美元 +¥372.00（33,372.00 − 33,000.00）', (() => { const r = findUnreal('5,000.00'); return r && r[3] === '6.6000' && r[4] === '¥33,000.00' && r[5] === '¥33,372.00' && r[6] === '+¥372.00'; })(), JSON.stringify(findUnreal('5,000.00')));
  check('fx: 未实现浮动 1,000 美元 ¥-25.60（6,674.40 − 6,700.00）', (() => { const r = findUnreal('1,000.00'); return r && r[3] === '6.7000' && r[4] === '¥6,700.00' && r[5] === '¥6,674.40' && r[6] === '¥-25.60'; })(), JSON.stringify(findUnreal('1,000.00')));
  check('fx: 未实现浮动 47.75 美元两笔 +¥3.55 / +¥1.16', (() => { const rs = unreal.filter((r) => r[2] === 'USD 47.75'); return rs.length === 2 && rs.some((r) => r[6] === '+¥3.55') && rs.some((r) => r[6] === '+¥1.16'); })(), JSON.stringify(unreal.filter((r) => r[2] === 'USD 47.75')));
  check('fx: 未实现浮动合计 +¥351.11', unreal[unreal.length - 1][6] === '+¥351.11', JSON.stringify(unreal[unreal.length - 1]));
  // 历史汇率取不到：该行与合计显示“—”，不编造。
  await page.evaluate(() => { fxHist['2026-10-01'] = null; fxHist['2026-11-23'] = null; render(); });
  const domFxMiss = await readFxTables();
  const unrealMiss = domFxMiss[1];
  const agedRow = unrealMiss.find((r) => r[2] === 'USD 1,000.00');
  check('fx: 历史汇率缺失时该行显示“—”', !!agedRow && agedRow[3] === '—' && agedRow[4] === '—' && agedRow[6] === '—', JSON.stringify(agedRow));
  check('fx: 历史汇率缺失时未实现合计显示“—”', unrealMiss[unrealMiss.length - 1][6] === '—', JSON.stringify(unrealMiss[unrealMiss.length - 1]));
  check('fx: 历史汇率缺失时已实现差异显示“—”', domFxMiss[0][0][5] === '—' && domFxMiss[0][1][5] === '—', JSON.stringify(domFxMiss[0]));
  await page.evaluate(() => {
    fxHist['2026-10-01'] = { rate: 6.7000, date: '2026-10-01' };
    fxHist['2026-11-23'] = { rate: 6.5000, date: '2026-11-23' };
    render();
  });

  // 23f. 到期提醒：项目表单新增收款/付款到期日；工作台 7 天内与逾期提醒；无日期不提醒。
  await page.evaluate(() => { pid = 'p-test'; navPage = 0; render(); projectForm(true); });
  await page.waitForTimeout(200);
  check('due: 项目表单有收款到期日与付款到期日输入', await page.evaluate(() => !!document.querySelector('#fields input[name="recvDue"]') && !!document.querySelector('#fields input[name="payDue"]')));
  const dueDates = await page.evaluate(() => {
    const fmt = (d) => d.toLocaleDateString('sv-SE');
    const t = new Date();
    const plus = (n) => { const d = new Date(t); d.setDate(t.getDate() + n); return fmt(d); };
    return { r5: plus(5), p3: plus(-3), r30: plus(30) };
  });
  await page.fill('#dlg [name="recvDue"]', dueDates.r5);
  await page.fill('#dlg [name="payDue"]', dueDates.p3);
  await page.click('#dlg button.primary');
  await page.waitForTimeout(400);
  check('due: 到期日保存到项目', await page.evaluate((d) => { const p = db.p.find((x) => x.id === 'p-test'); return p.recvDue === d.r5 && p.payDue === d.p3; }, dueDates));
  check('due: 项目详情显示收款/付款到期日', (await page.textContent('#panel')).includes('收款到期日 · ' + dueDates.r5) && (await page.textContent('#panel')).includes('付款到期日 · ' + dueDates.p3));
  check('due: 项目档案管理表显示到期日', (await page.textContent('#projMgmt')).includes(dueDates.r5) && (await page.textContent('#projMgmt')).includes(dueDates.p3));
  const dueText = await page.textContent('#dueReminders');
  check('due: 工作台列出 7 天内待收款（还剩 5 天，USD 25,000.00）', dueText.includes('测试订单') && dueText.includes('待收款') && dueText.includes('USD 25,000.00') && dueText.includes('还剩 5 天'), dueText.replace(/\s+/g, ' ').slice(0, 300));
  check('due: 工作台列出已逾期待付款（已逾期 3 天，CNY 200,000.00）', dueText.includes('待付款') && dueText.includes('CNY 200,000.00') && dueText.includes('已逾期 3 天'), dueText.replace(/\s+/g, ' ').slice(0, 300));
  await page.evaluate((d) => { const p = db.p.find((x) => x.id === 'p-test'); p.recvDue = d; render(); }, dueDates.r30);
  const dueText2 = await page.textContent('#dueReminders');
  check('due: 30 天外的收款到期日不提醒，只剩逾期付款', !dueText2.includes('待收款') && dueText2.includes('待付款'), dueText2.replace(/\s+/g, ' ').slice(0, 300));
  await page.evaluate(() => { const p = db.p.find((x) => x.id === 'p-test'); p.recvDue = ''; p.payDue = ''; render(); });
  check('due: 无日期时不提醒', (await page.textContent('#dueReminders')).includes('暂无 7 天内到期'));

  // 23g. 版式：桌面 1137px 与手机 390px 下四页均无横向溢出；手机导航可用。
  // 先把到期日重新设上，让工作台的到期提醒表也参与溢出检查。
  await page.evaluate((d) => { const p = db.p.find((x) => x.id === 'p-test'); p.recvDue = d.r5; p.payDue = d.p3; render(); }, dueDates);
  await page.setViewportSize({ width: 1137, height: 900 });
  for (let n = 0; n < 4; n++) {
    await page.evaluate((nn) => { navPage = nn; render(); }, n);
    await page.waitForTimeout(150);
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('layout 1137px: 第 ' + (n + 1) + ' 页无横向溢出', ov <= 1, 'overflow=' + ov);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (let n = 0; n < 4; n++) {
    await page.evaluate((nn) => { navPage = nn; render(); }, n);
    await page.waitForTimeout(150);
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('layout 390px: 第 ' + (n + 1) + ' 页无横向溢出', ov <= 1, 'overflow=' + ov);
  }
  await page.click('#pagenav button:has-text("报表分析")');
  check('layout 390px: 手机导航点击切换到报表分析', await page.evaluate(() => navPage === 2 && !document.getElementById('pageReports').hidden));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => { navPage = 0; render(); });
}

// 24. 月度柱状图（当年 12 个月，彩虹柱 + 累计折线 + 总数徽章），放在收款统计最上面。
{
  // 24a. Monthly grouping + cumulative line vs independent re-derivation.
  await page.evaluate(() => { navPage = 2; pid = ''; f = {}; render(); });
  const expected24 = await page.evaluate(() => {
    const rate = fxRate;
    const wireTotal = (wid) => db.e.filter((x) => !x.deleted && x.c === 'USD' && x.s === '已收款' && x.fx && x.fx.wireId === wid).reduce((a, x) => a + x.n, 0);
    const wireRmb = (wid) => { const p = db.e.find((x) => x.id === wid) || db.e.find((x) => x.fx && x.fx.wireId === wid && x.fx.rmb != null); return p && p.fx ? (p.fx.rmb || 0) : 0; };
    const conv = (e) => {
      if (e.s !== '已收款') return null;
      if (e.c === 'CNY') return { cny: e.n, ref: false };
      if (e.c === 'USD') {
        const st = (e.fx && e.fx.status) || '待结汇';
        if (st === '已结汇') { const wid = (e.fx && e.fx.wireId) || e.id; const tot = wireTotal(wid); return { cny: tot ? Math.round(wireRmb(wid) * e.n / tot) : 0, ref: false }; }
        return rate ? { cny: Math.round(e.n * rate), ref: true } : { cny: null, ref: true };
      }
      return { cny: null, ref: false };
    };
    const recv = currentRows().filter((e) => e.s === '已收款');
    let year = 0;
    for (const e of recv) { const m = /^(\d{4})-(\d{2})/.exec(e.date || ''); if (m) year = Math.max(year, +m[1]); }
    const months = Array.from({ length: 12 }, () => ({ cny: 0, hasRef: false, partial: false }));
    let total = 0, hasRef = false;
    for (const e of recv) {
      const m = /^(\d{4})-(\d{2})/.exec(e.date || '');
      if (!m || +m[1] !== year) continue;
      const cv = conv(e);
      const s = months[+m[2] - 1];
      if (cv.cny == null) { s.partial = true; } else { s.cny += cv.cny; total += cv.cny; }
      if (cv.ref) { s.hasRef = true; hasRef = true; }
    }
    let cum = 0;
    const cums = months.map((s) => (cum += s.cny));
    return { year, months: months.map((s) => s.cny), cums, total, hasRef };
  });
  console.log('MONTHLY DUMP ' + JSON.stringify(expected24));
  const readMonthly = async () => page.evaluate(() => {
    const el = document.getElementById('monthlyChart');
    if (!el) return null;
    return {
      title: el.querySelector('h3').textContent.trim(),
      badge: (el.querySelector('.totalbadge') || { textContent: '' }).textContent.trim(),
      bars: [...el.querySelectorAll('svg rect')].map((r) => ({ month: +r.dataset.month, cny: +r.dataset.cny, h: parseFloat(r.getAttribute('height')) })),
      dots: [...el.querySelectorAll('svg circle')].map((c) => ({ month: +c.dataset.month, cum: +c.dataset.cum })),
      note: (el.querySelector('.mnote') || { textContent: '' }).textContent.replace(/\s+/g, ' ').trim(),
      orderOk: (() => { const kids = [...document.querySelectorAll('#stats > *')]; const ci = kids.findIndex((k) => k.id === 'monthlyChart'); const si = kids.findIndex((k) => k.classList.contains('stats')); return ci >= 0 && si > ci; })(),
    };
  });
  const dom24 = await readMonthly();
  check('monthly: chart present on reports page', !!dom24, dom24 ? dom24.title : 'missing');
  check('monthly: 12 bars, one per month', !!dom24 && dom24.bars.length === 12, 'bars=' + (dom24 && dom24.bars.length));
  check('monthly: 12 cumulative points', !!dom24 && dom24.dots.length === 12, 'dots=' + (dom24 && dom24.dots.length));
  let mOk = !!dom24; const mNotes = [];
  if (dom24) {
    for (let i = 0; i < 12; i++) {
      if (dom24.bars[i].month !== i + 1 || dom24.bars[i].cny !== expected24.months[i]) { mOk = false; mNotes.push('month ' + (i + 1) + ' bar=' + JSON.stringify(dom24.bars[i]) + ' exp=' + expected24.months[i]); }
      if (dom24.dots[i].month !== i + 1 || dom24.dots[i].cum !== expected24.cums[i]) { mOk = false; mNotes.push('month ' + (i + 1) + ' dot=' + JSON.stringify(dom24.dots[i]) + ' exp=' + expected24.cums[i]); }
      if (expected24.months[i] === 0 && dom24.bars[i].h !== 0) { mOk = false; mNotes.push('month ' + (i + 1) + ' zero month should have zero-height bar, h=' + dom24.bars[i].h); }
    }
  }
  check('monthly: bar values + cumulative points match independent re-derivation', mOk, mNotes.join(' | '));
  check('monthly: title shows chart year', !!dom24 && dom24.title === expected24.year + '年按月收款', dom24 && dom24.title);
  check('monthly: total badge equals year total', !!dom24 && dom24.badge === '总：¥' + (expected24.total / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 }), dom24 && dom24.badge);
  check('monthly: caption explains bars + cumulative line', !!dom24 && dom24.note.includes('柱子为当月收款') && dom24.note.includes('折线为累计收款'), dom24 && dom24.note);
  check('monthly: caption notes reference conversion', !!dom24 && dom24.note.includes('含参考折算') === expected24.hasRef, dom24 && dom24.note);
  check('monthly: chart sits above the four stat groups', !!dom24 && dom24.orderOk);
  // Literal values from the empirical MONTHLY DUMP above (seed book at §24):
  // 10月 ¥6,993.10（待结汇 1,000×6.6744 + 不结汇 47.75×6.6744）、11月 ¥8,102.09（已结汇整笔）、
  // 12月 ¥33,690.70（待结汇 5,000×6.6744 + 47.75×6.6744）；累计 10月 ¥6,993.10、11月 ¥15,095.19、12月 ¥48,785.89。
  check('monthly literal: Oct ¥6,993.10 / Nov ¥8,102.09 / Dec ¥33,690.70', !!dom24 && dom24.bars[9].cny === 699310 && dom24.bars[10].cny === 810209 && dom24.bars[11].cny === 3369070, dom24 && JSON.stringify(dom24.bars.slice(9)));
  check('monthly literal: cumulative Oct ¥6,993.10, Nov ¥15,095.19, Dec ¥48,785.89', !!dom24 && dom24.dots[9].cum === 699310 && dom24.dots[10].cum === 1509519 && dom24.dots[11].cum === 4878589, dom24 && JSON.stringify(dom24.dots.slice(9)));
  check('monthly literal: total badge 总：¥48,785.89', !!dom24 && dom24.badge === '总：¥48,785.89', dom24 && dom24.badge);
  check('monthly literal: Jan–Sep bars are zero-height slots', !!dom24 && dom24.bars.slice(0, 9).every((b) => b.cny === 0 && b.h === 0), dom24 && JSON.stringify(dom24.bars.slice(0, 9)));

  // 24b. Chart follows the project filter (Acme only).
  await page.evaluate(() => { pid = '69dd5310-37f5-471f-ad0a-a0319da7dc12'; render(); });
  const domAcme24 = await readMonthly();
  const expAcme = await page.evaluate(() => {
    const rate = fxRate;
    const wireTotal = (wid) => db.e.filter((x) => !x.deleted && x.c === 'USD' && x.s === '已收款' && x.fx && x.fx.wireId === wid).reduce((a, x) => a + x.n, 0);
    const wireRmb = (wid) => { const p = db.e.find((x) => x.id === wid) || db.e.find((x) => x.fx && x.fx.wireId === wid && x.fx.rmb != null); return p && p.fx ? (p.fx.rmb || 0) : 0; };
    const months = Array.from({ length: 12 }, () => 0);
    let total = 0;
    for (const e of currentRows()) {
      if (e.s !== '已收款') continue;
      const m = /^(\d{4})-(\d{2})/.exec(e.date || '');
      if (!m) continue;
      let cny = null;
      if (e.c === 'CNY') cny = e.n;
      else if (e.c === 'USD') {
        const st = (e.fx && e.fx.status) || '待结汇';
        if (st === '已结汇') { const wid = (e.fx && e.fx.wireId) || e.id; const tot = wireTotal(wid); cny = tot ? Math.round(wireRmb(wid) * e.n / tot) : 0; }
        else if (rate) cny = Math.round(e.n * rate);
      }
      if (cny != null) { months[+m[2] - 1] += cny; total += cny; }
    }
    let cum = 0;
    return { months, cums: months.map((v) => (cum += v)), total };
  });
  let rOk = !!domAcme24; const rNotes = [];
  if (domAcme24) {
    for (let i = 0; i < 12; i++) {
      if (domAcme24.bars[i].cny !== expAcme.months[i] || domAcme24.dots[i].cum !== expAcme.cums[i]) { rOk = false; rNotes.push('month ' + (i + 1) + ' bar=' + domAcme24.bars[i].cny + ' dot=' + domAcme24.dots[i].cum + ' exp=' + expAcme.months[i] + '/' + expAcme.cums[i]); }
    }
    if (domAcme24.badge !== '总：¥' + (expAcme.total / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2 })) { rOk = false; rNotes.push('badge=' + domAcme24.badge + ' expTotal=' + expAcme.total); }
  }
  check('monthly filter: Acme only, bars + cumulative + badge follow filter', rOk, rNotes.join(' | '));
  // Acme literals (same verified seed figures: Oct 1,000×6.6744, Nov settled wire, Dec 47.75×6.6744).
  check('monthly filter literal: Acme Oct ¥6,674.40 / Nov ¥8,102.09 / Dec ¥318.70', !!domAcme24 && domAcme24.bars[9].cny === 667440 && domAcme24.bars[10].cny === 810209 && domAcme24.bars[11].cny === 31870, domAcme24 && JSON.stringify(domAcme24.bars.slice(9)));
  check('monthly filter literal: Acme cumulative Oct ¥6,674.40, Nov ¥14,776.49, Dec ¥15,095.19', !!domAcme24 && domAcme24.dots[9].cum === 667440 && domAcme24.dots[10].cum === 1477649 && domAcme24.dots[11].cum === 1509519, domAcme24 && JSON.stringify(domAcme24.dots.slice(9)));
  await page.evaluate(() => { pid = ''; render(); });

  // 24c. No receipts under the filter: no chart, empty message.
  await page.evaluate(() => { f = { c: 'EUR' }; render(); });
  check('monthly empty: no chart under empty filter', await page.evaluate(() => !document.getElementById('monthlyChart')));
  await page.evaluate(() => { f = {}; render(); });

  // 24d. Layout: chart fits at desktop 1137px and mobile 390px, no overflow either way.
  await page.setViewportSize({ width: 1137, height: 900 });
  await page.waitForTimeout(200);
  check('monthly layout 1137px: no horizontal overflow', (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'overflow=' + await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
  check('monthly layout 1137px: svg fits its container', await page.evaluate(() => { const s = document.querySelector('#monthlyChart svg'); const c = document.getElementById('monthlyChart'); return !!s && s.getBoundingClientRect().width <= c.getBoundingClientRect().width + 1; }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  check('monthly layout 390px: no horizontal overflow', (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'overflow=' + await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
  check('monthly layout 390px: svg fits its container', await page.evaluate(() => { const s = document.querySelector('#monthlyChart svg'); const c = document.getElementById('monthlyChart'); return !!s && s.getBoundingClientRect().width <= c.getBoundingClientRect().width + 1; }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => { navPage = 0; render(); });
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log('\n' + results.filter((r) => r.ok).length + '/' + results.length + ' frontend checks passed.');
if (failed.length) { console.log('FAILURES:'); failed.forEach((f) => console.log(' - ' + f.name + ' ' + f.detail)); process.exit(1); }
