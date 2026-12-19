// Two-device sync regression (tablet ↔ phone) against the REAL sync Worker code
// running locally in Miniflare (no network, no real vault). Each device is a separate
// VM context executing the page's production sync/merge/crypto code with its own
// DATA (= separate localStorage/IndexedDB). Run: node study/outline/tests/sync-two-devices.cjs
// Needs miniflare (npm i miniflare@3) — path via MINIFLARE_PATH or a local install.
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path'), assert = require('node:assert/strict');
let Miniflare;
try { ({ Miniflare } = require(process.env.MINIFLARE_PATH || 'miniflare')); }
catch (e) { console.log('SKIP: miniflare not installed'); process.exit(0); }
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const a = script.indexOf("const SYNC_PW_KEY"), b = script.indexOf("/* ========== State ========== */");
const syncBlock = script.slice(a, b);
const workerSrc = fs.readFileSync(path.join(__dirname, '../sync-worker/worker.js'), 'utf8');
const PW = 'throwaway-test-' + Math.random().toString(36).slice(2);
let counts = { get: 0, meta: 0, put: 0, conflict: 0, blobGet: 0, blobPut: 0 };

function device(name, mf, clockSkew = 0) {
  const store = {};
  const ctx = {
    console, Math, JSON, Promise, Map, Set, Array, Object, Error, Uint8Array, TextEncoder, TextDecoder, Blob, Response,
    CompressionStream, DecompressionStream, btoa, atob, URL, String, Number, Boolean,
    crypto: require('node:crypto').webcrypto,
    Date: class extends Date { constructor(...x) { x.length ? super(...x) : super(Date.now() + clockSkew); } static now() { return Date.now() + clockSkew; } },
    setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 30)), clearTimeout, setInterval: () => 0, clearInterval() {},
    navigator: { onLine: true }, document: { visibilityState: 'visible', baseURI: 'https://x/' },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    confirm: () => true, toasts: [], renders: 0,
    fetch: async (u, init = {}) => {
      const url = new URL(u);
      const isBlob = url.pathname.includes('/blob/');
      if (isBlob) { if (init.method === 'PUT') counts.blobPut++; else if (init.method === 'GET') counts.blobGet++; }
      else if (init.method === 'PUT') counts.put++; else if (url.search.includes('meta=1')) counts.meta++; else counts.get++;
      const r = await mf.dispatchFetch('http://sync' + url.pathname + url.search, { ...init, headers: { ...(init.headers || {}), Origin: 'https://youngja1479-prog.github.io' }, body: init.body instanceof Uint8Array ? Buffer.from(init.body) : init.body });
      if (r.status === 409) counts.conflict++;
      const ab = await r.arrayBuffer();
      return { ok: r.ok, status: r.status, headers: { get: h => r.headers.get(h) },
        text: async () => new TextDecoder().decode(ab), arrayBuffer: async () => ab };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`
    const SYNC_URL = 'https://gkc-notes-sync.example';
    const LS_KEY = 'gkc-study-notes-v1';
    const $ = () => null;
    function toast(m) { toasts.push(m); }
    function esc(s) { return String(s); }
    const defaultData = () => ({ version: 1, notebooks: [], updatedAt: 0 });
    var DATA = defaultData(); var saveTimer = null;
    const state = { view: 'draw', drawing: false, nbId: 'nb1', mokId: 'm1', sebuId: 's1' };
    async function idbSet() { return true; }
    async function lsSaveData() {}
    function renderHome(){} function renderMokcha(){} function renderSebu(){} function renderTree(){} function goHome(){}
    function getSebu() { const n = DATA.notebooks.find(x => x.id === 'nb1'); const m = n && n.mokchas.find(x => x.id === 'm1'); return m && m.sebus.find(x => x.id === 's1'); }
    function initDrawPage() { renders++; }
    function openModal(){} function closeModal(){}
  ` + syncBlock + `
    globalThis.api = { get DATA() { return DATA; }, set DATA(d) { DATA = d; },
      connectWithPassword, syncPushNow, syncPullAndMaybeApply, syncNowManual, decryptEnvelope, encryptData,
      ensureAllImageSrcs, fetchBlobSrc,
      st: () => ({ syncBusy, syncPendingPush, syncConflicts, syncLastError }) };
  `, ctx);
  const api = ctx.api;
  api.name = name;
  // what the page's draw code does on pen-up: push stroke with id, bump updatedAt
  api.draw = (n, tag) => {
    let s = api.getSebu();
    if (!s) throw new Error('no sebu');
    const p = s.pages[0];
    for (let i = 0; i < n; i++) {
      const pts = []; let x = Math.random() * 800, y = Math.random() * 4000;
      for (let j = 0; j < 40; j++) { x += Math.random() * 2; y += Math.random() * 2; pts.push({ x, y, p: 0.3 + Math.random() * 0.4 }); }
      p.strokes.push({ id: tag + '-' + i + '-' + Math.random().toString(36).slice(2, 7), tool: 'pen', color: '#1a1a1a', width: 1.5, points: pts, pr: 1 });
    }
    api.DATA.updatedAt = ctx.Date.now();
  };
  api.getSebu = () => vm.runInContext('getSebu()', ctx);
  api.ids = () => new Set((api.getSebu()?.pages[0].strokes || []).map(s => s.id));
  api.ctx = ctx;
  return api;
}
const notebook = (at) => ({ version: 1, updatedAt: at, notebooks: [{ id: 'nb1', title: '국어', mokchas: [{ id: 'm1', title: '목차1', sebus: [{ id: 's1', title: '세부1', pageHeight: 4000, pages: [{ strokes: [], texts: [] }] }] }] }] });
const until = async (fn, ms = 5000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 20)); } };
const idle = (d) => until(() => !d.st().syncBusy && !d.st().syncPendingPush);
const subset = (A, B) => [...A].every(x => B.has(x));

(async () => {
  const mf = new Miniflare({ modules: true, script: workerSrc, kvNamespaces: ['NOTES'], compatibilityDate: '2024-11-01' });
  try {
    const tablet = device('tablet', mf), phone = device('phone', mf);
    // 1) tablet (reference) has ink, connects first → uploads compressed v2
    tablet.DATA = notebook(Date.now()); tablet.draw(300, 'T');
    assert.equal(await tablet.connectWithPassword(PW), true); await idle(tablet);
    assert.equal(tablet.st().syncLastError, '');
    // 2) phone (empty) connects → receives every tablet stroke, points within 0.01 px
    assert.equal(await phone.connectWithPassword(PW), true);
    assert(subset(tablet.ids(), phone.ids()) && phone.ids().size === 300, 'phone got tablet ink');
    const ts = tablet.getSebu().pages[0].strokes[5], ps = phone.getSebu().pages[0].strokes.find(s => s.id === ts.id);
    ts.points.forEach((pt, i) => { assert(Math.abs(pt.x - ps.points[i].x) <= 0.005 && Math.abs(pt.y - ps.points[i].y) <= 0.005); });
    // 3) tablet writes more, pushes; phone's auto-poll picks it up
    tablet.draw(50, 'T2'); await tablet.syncPushNow(); await idle(tablet);
    await phone.syncPullAndMaybeApply({ quiet: true });
    assert(subset(tablet.ids(), phone.ids()), 'phone poll got new tablet ink');
    // 4) unchanged polls use the cheap meta check, not full downloads
    const g0 = counts.get; for (let i = 0; i < 5; i++) await phone.syncPullAndMaybeApply({ quiet: true });
    assert.equal(counts.get, g0, 'unchanged poll must not download the vault'); assert(counts.meta >= 5);
    // 5) simultaneous writing on both devices → CAS conflict → no lost ink, both converge
    tablet.draw(20, 'T3'); phone.draw(7, 'P1');
    await Promise.all([tablet.syncPushNow(), phone.syncPushNow()]);
    await Promise.all([idle(tablet), idle(phone)]);
    await tablet.syncPullAndMaybeApply({}); await phone.syncPullAndMaybeApply({});
    await Promise.all([idle(tablet), idle(phone)]);
    await tablet.syncPullAndMaybeApply({}); await phone.syncPullAndMaybeApply({});
    assert.deepEqual([...tablet.ids()].sort(), [...phone.ids()].sort(), 'both devices converge');
    assert.equal(tablet.ids().size, 300 + 50 + 20 + 7);
    // 6) a phone with an OLD copy (missing new tablet ink) and a clock 1h ahead pushes:
    //    the cloud and the tablet must keep all tablet ink
    const stale = device('stale-phone', mf, 3600e3);
    stale.DATA = JSON.parse(JSON.stringify(phone.DATA)); stale.ctx.localStorage.setItem('gkc-sync-pw', PW);
    tablet.draw(30, 'T4'); await tablet.syncPushNow(); await idle(tablet);
    const tabletIds = tablet.ids();
    stale.ctx.syncReady = vm.runInContext(`syncPassword='${PW}'; vaultIdFromPassword('${PW}').then(v => { syncVaultId = v; })`, stale.ctx); await stale.ctx.syncReady;
    stale.draw(3, 'S'); await stale.syncPushNow(); await idle(stale);
    await tablet.syncPullAndMaybeApply({});
    assert(subset(tabletIds, tablet.ids()), 'tablet keeps its ink'); assert(subset(stale.ids(), tablet.ids()));
    await phone.syncPullAndMaybeApply({}); assert(subset(tablet.ids(), phone.ids()));
    // 7) empty device never wipes the cloud
    const fresh = device('fresh', mf); fresh.ctx.localStorage.setItem('gkc-sync-pw', PW);
    assert.equal(await fresh.connectWithPassword(PW), true); await fresh.syncPushNow(); await idle(fresh);
    await phone.syncPullAndMaybeApply({}); assert(subset(tablet.ids(), phone.ids()));
    // 8) migration: a legacy ~19.8 MB v1 envelope (old 20 MB limit) is read, merged and
    //    re-uploaded far smaller as v2; old clients cannot decrypt v2 and so never overwrite it
    const big = device('big-tablet', mf); big.DATA = notebook(Date.now()); big.draw(5100, 'B');
    const kv = await mf.getKVNamespace('NOTES');
    const vid = await vm.runInContext(`vaultIdFromPassword('${PW}-big')`, big.ctx);
    const v1 = await vm.runInContext(`(async () => { const s = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)); const k = await deriveAesKey('${PW}-big', s); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(JSON.stringify(DATA))); return { v: 1, salt: bufToB64(s), iv: bufToB64(iv), ct: bufToB64(ct), updatedAt: DATA.updatedAt - 1 }; })()`, big.ctx);
    const v1Len = JSON.stringify(v1).length; await kv.put(vid, JSON.stringify(v1));
    big.draw(100, 'B2');
    assert.equal(await big.connectWithPassword(PW + '-big'), true); await idle(big);
    assert.equal(big.st().syncLastError, '');
    const after = JSON.parse(await kv.get(vid)); assert.equal(after.v, 2);
    const v2Len = JSON.stringify(after).length;
    const oldDecrypt = vm.runInContext(`(async (env, pw) => { const k = await deriveAesKey(pw, b64ToBuf(env.salt)); const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBuf(env.iv) }, k, b64ToBuf(env.ct)); return JSON.parse(new TextDecoder().decode(plain)); })`, big.ctx);
    await assert.rejects(oldDecrypt(after, PW + '-big'));
    const bigPhone = device('big-phone', mf); assert.equal(await bigPhone.connectWithPassword(PW + '-big'), true);
    assert.equal(bigPhone.ids().size, 5200);
    // 9) PDF pages (images, incompressible JPEG data) + ink on top sync tablet → phone;
    //    the page's size estimate (sum of image data) is close to the real upload
    const pt = device('pdf-tablet', mf), pp = device('pdf-phone', mf);
    pt.DATA = notebook(Date.now()); pt.draw(50, 'PI');
    const rnd = n => require('node:crypto').randomBytes(n).toString('base64');
    const pdfPages = Array.from({ length: 30 }, (_, k) => ({ id: 'pdf' + k, x: 0, y: 1200 * (k + 1) + 34, w: 800, h: 1131, src: 'data:image/jpeg;base64,' + rnd(195000) }));
    pt.getSebu().pages[0].images = pdfPages; pt.getSebu().pageHeight = 1200 * 31;
    const added = pdfPages.reduce((a, o) => a + o.src.length, 0);
    assert.equal(await pt.connectWithPassword(PW + '-pdf'), true); await idle(pt);
    assert.equal(pt.st().syncLastError, '');
    // v3: images go to individual encrypted blobs; the main vault upload stays tiny
    const sent = vm.runInContext('syncLastBytes', pt.ctx);
    assert(sent < 400000, `main vault must stay small after blob split: ${sent}`);
    const kvPdf = await mf.getKVNamespace('NOTES');
    const vidPdf = await vm.runInContext(`vaultIdFromPassword('${PW}-pdf')`, pt.ctx);
    const mainEnv = JSON.parse(await kvPdf.get(vidPdf));
    const mainData = await pt.decryptEnvelope(mainEnv, PW + '-pdf');
    const mainImgs = mainData.notebooks[0].mokchas[0].sebus[0].pages[0].images;
    assert.equal(mainImgs.length, 30);
    assert.ok(mainImgs.every(o => o.blobId && !o.src), 'main vault keeps only blob refs');
    let blobBytes = 0;
    for (let k = 0; k < 30; k++) {
      const bv = await kvPdf.get('b:' + vidPdf + ':' + mainImgs[k].blobId, 'arrayBuffer');
      assert.ok(bv && bv.byteLength > 100000, 'blob stored ' + mainImgs[k].blobId);
      blobBytes += bv.byteLength;
    }
    assert(blobBytes > added * 0.7, 'blobs hold the image bytes: ' + blobBytes + ' vs ' + added);
    assert.equal(await pp.connectWithPassword(PW + '-pdf'), true); await idle(pp);
    const ref = pp.getSebu().pages[0].images || [];
    assert.equal(ref.length, 30); assert.ok(ref.every(o => o.blobId && !o.src), 'fresh device gets refs first');
    assert.equal(await pp.ensureAllImageSrcs(), 30);
    const got = pp.getSebu().pages[0].images || [];
    assert.equal(got.length, 30); got.forEach((o, k) => assert.equal(o.src, pdfPages[k].src));
    assert(subset(pt.ids(), pp.ids()) && pp.ids().size === 50, 'ink over PDF synced');
    assert.equal(pp.getSebu().pageHeight, 1200 * 31);
    // 9b) legacy vault with inline images (old app upload): a new device splits it into blobs on connect
    const lt = device('legacy-tablet', mf);
    const legacyData = notebook(Date.now() - 1000);
    legacyData.notebooks[0].mokchas[0].sebus[0].pages[0].images = Array.from({ length: 3 }, (_, k) => ({ id: 'lg' + k, x: 0, y: 1200 * (k + 1) + 34, w: 800, h: 1131, src: 'data:image/jpeg;base64,' + rnd(60000) }));
    legacyData.notebooks[0].mokchas[0].sebus[0].pageHeight = 1200 * 4;
    const vidLeg = await vm.runInContext(`vaultIdFromPassword('${PW}-legacy')`, lt.ctx);
    const legacyEnv = await lt.encryptData(legacyData, PW + '-legacy');
    await kvPdf.put(vidLeg, JSON.stringify(legacyEnv));
    const beforeLen = JSON.stringify(legacyEnv).length;
    assert.equal(await lt.connectWithPassword(PW + '-legacy'), true);
    await idle(lt);
    assert.equal(lt.st().syncLastError, '');
    const afterEnv = JSON.parse(await kvPdf.get(vidLeg));
    assert(afterEnv.ct.length < beforeLen / 2, `legacy vault shrunk after split: ${afterEnv.ct.length} vs ${beforeLen}`);
    const afterData = await lt.decryptEnvelope(afterEnv, PW + '-legacy');
    const afterImgs = afterData.notebooks[0].mokchas[0].sebus[0].pages[0].images;
    assert.equal(afterImgs.length, 3); assert.ok(afterImgs.every(o => o.blobId && !o.src), 'legacy images became blob refs');
    assert.ok(lt.getSebu().pages[0].images.every(o => o.src && o.src.startsWith('data:image/jpeg')), 'local device keeps its src');
    for (const o of afterImgs) {
      const bv = await kvPdf.get('b:' + vidLeg + ':' + o.blobId, 'arrayBuffer');
      assert.ok(bv && bv.byteLength > 10000, 'legacy image blob uploaded');
    }
    // 10) 목차 reorder on the tablet reaches the phone; a phone edit with the OLD order
    //     (newer updatedAt) must not undo the tablet's reorder; new items are kept
    const ot = device('ord-tablet', mf), op = device('ord-phone', mf);
    ot.DATA = notebook(Date.now() - 5000);
    ot.DATA.notebooks[0].mokchas = ['A', 'B', 'C', 'D'].map(t => ({ id: 'o' + t, title: t, sebus: [] }));
    assert.equal(await ot.connectWithPassword(PW + '-ord'), true); await idle(ot);
    assert.equal(await op.connectWithPassword(PW + '-ord'), true);
    const order = d => d.DATA.notebooks[0].mokchas.map(m => m.title).join('');
    assert.equal(order(op), 'ABCD');
    const tn = ot.DATA.notebooks[0];
    vm.runInContext('reorderByIds', ot.ctx)(tn.mokchas, ['oC', 'oA', 'oB', 'oD']); tn.ordAt = Date.now(); ot.DATA.updatedAt = Date.now();
    await ot.syncPushNow(); await idle(ot);
    await new Promise(r => setTimeout(r, 5));
    op.DATA.notebooks[0].mokchas.push({ id: 'oE', title: 'E', sebus: [] }); op.DATA.updatedAt = Date.now() + 1000; // phone edits later, stale order
    await op.syncPushNow(); await idle(op);
    await op.syncPullAndMaybeApply({}); await ot.syncPullAndMaybeApply({});
    assert.equal(order(op), 'CABDE', 'phone got tablet order + kept its new item: ' + order(op));
    assert.equal(order(ot), 'CABDE', 'tablet order survives: ' + order(ot));
    // 11) 포스트잇: add on tablet → phone; phone edits text while tablet moves another note →
    //     both kept (newest edit per note wins); a delete propagates and does not come back
    const nt = device('note-tablet', mf), nphone = device('note-phone', mf);
    nt.DATA = notebook(Date.now() - 5000);
    const t0 = Date.now();
    nt.getSebu().pages[0].notes = [{ id: 'n1', x: 100, y: 100, w: 200, h: 150, c: '#fff59d', t: '외울 것', f: false, u: t0 }, { id: 'n2', x: 400, y: 600, w: 200, h: 150, c: '#bbdefb', t: '', f: false, u: t0 }];
    assert.equal(await nt.connectWithPassword(PW + '-note'), true); await idle(nt);
    assert.equal(await nphone.connectWithPassword(PW + '-note'), true);
    const notesOf = d => (d.getSebu().pages[0].notes || []).map(n => n.id + ':' + n.x + ':' + n.t).sort().join('|');
    assert.equal(notesOf(nphone), notesOf(nt));
    const pn = nphone.getSebu().pages[0].notes.find(n => n.id === 'n1'); pn.t = '외울 것 + 폰에서 추가'; pn.u = Date.now() + 10; nphone.DATA.updatedAt = Date.now() + 10;
    const tn2 = nt.getSebu().pages[0].notes.find(n => n.id === 'n2'); tn2.x = 50; tn2.u = Date.now() + 5; nt.DATA.updatedAt = Date.now() + 5;
    await Promise.all([nt.syncPushNow(), nphone.syncPushNow()]); await Promise.all([idle(nt), idle(nphone)]);
    await nt.syncPullAndMaybeApply({}); await nphone.syncPullAndMaybeApply({}); await Promise.all([idle(nt), idle(nphone)]);
    await nt.syncPullAndMaybeApply({}); await nphone.syncPullAndMaybeApply({});
    assert.equal(notesOf(nt), 'n1:100:외울 것 + 폰에서 추가|n2:50:', 'tablet: ' + notesOf(nt));
    assert.equal(notesOf(nphone), notesOf(nt));
    vm.runInContext('(p => { diffTombs(p, "delN", p.notes, p.notes.filter(n => n.id !== "n2"), o => o && o.id); p.notes = p.notes.filter(n => n.id !== "n2"); })', nt.ctx)(nt.getSebu().pages[0]);
    nt.DATA.updatedAt = Date.now() + 20; await nt.syncPushNow(); await idle(nt);
    await nphone.syncPullAndMaybeApply({}); await idle(nphone);
    nphone.DATA.updatedAt = Date.now() + 30; await nphone.syncPushNow(); await idle(nphone); await nt.syncPullAndMaybeApply({});
    assert.equal(notesOf(nphone), 'n1:100:외울 것 + 폰에서 추가'); assert.equal(notesOf(nt), notesOf(nphone), 'deleted note stays deleted');
    // an older app version (no notes support) keeps notes it has when it merges/saves
    const oldScript = require('node:child_process').execSync('git show 7565e83:study/outline/index.html', { cwd: path.join(__dirname, '..'), maxBuffer: 64e6 }).toString().match(/<script>([\s\S]*?)<\/script>/)[1];
    const oc = { Set, Array, Object, Math }; vm.createContext(oc);
    vm.runInContext(oldScript.slice(oldScript.indexOf('const TOMB_MAX'), oldScript.indexOf('async function syncPushNow')), oc);
    const withNotes = JSON.parse(JSON.stringify(nt.DATA)), without = JSON.parse(JSON.stringify(nt.DATA)); delete without.notebooks[0].mokchas[0].sebus[0].pages[0].notes;
    const om = vm.runInContext('mergeData', oc)(withNotes, without).data;
    assert.equal(om.notebooks[0].mokchas[0].sebus[0].pages[0].notes.length, 1, 'old client keeps notes on merge');
    console.log('PASS: 포스트잇 sync tablet ↔ phone (per-note newest edit wins, concurrent edits kept, delete sticks); old app version keeps notes');
    // 12) 포스트잇 필기: both devices write on the same note at once → both inks kept (even though
    //     one device's note edit is newer); an undone stroke (dk tombstone) stays gone; old versions keep ink
    const inkOf = d => (d.getSebu().pages[0].notes.find(n => n.id === 'n1').k || []).map(st => st.id).sort().join(',');
    const stroke = id => ({ id, tool: 'pen', color: '#111', width: 1.5, points: [{ x: 10, y: 10 }, { x: 60, y: 20 }] });
    const tn1 = nt.getSebu().pages[0].notes.find(n => n.id === 'n1'), pn1 = nphone.getSebu().pages[0].notes.find(n => n.id === 'n1');
    tn1.k = (tn1.k || []).concat([stroke('ink-tab')]); tn1.u = Date.now() + 40; nt.DATA.updatedAt = Date.now() + 40;
    pn1.k = (pn1.k || []).concat([stroke('ink-phone')]); pn1.t = '폰 필기'; pn1.u = Date.now() + 50; nphone.DATA.updatedAt = Date.now() + 50;
    await Promise.all([nt.syncPushNow(), nphone.syncPushNow()]); await Promise.all([idle(nt), idle(nphone)]);
    for (let i = 0; i < 2; i++) { await nt.syncPullAndMaybeApply({}); await nphone.syncPullAndMaybeApply({}); await Promise.all([idle(nt), idle(nphone)]); }
    assert.equal(inkOf(nt), 'ink-phone,ink-tab', 'tablet ink: ' + inkOf(nt)); assert.equal(inkOf(nphone), inkOf(nt));
    assert.equal(nt.getSebu().pages[0].notes.find(n => n.id === 'n1').t, '폰 필기', 'newest text wins');
    // tablet undoes its stroke (setNotesArr records dk) → phone loses it too, and it does not come back
    const tp = nt.getSebu().pages[0];
    {   // run the app's own setNotesArr (as undo does) on the tablet's page
      const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
      const fnSrc = n => { const a = html.indexOf('function ' + n + '('); return html.slice(a, html.indexOf('\n}', a) + 2); };
      const uc = { Set, Map, Array, Object, Math, Date, JSON, TOMB_MAX: 20000, ensurePage: () => tp }; vm.createContext(uc);
      vm.runInContext(['addTomb', 'diffTombs', 'noteSig', 'setNotesArr'].map(fnSrc).join('\n'), uc);
      uc.setNotesArr(tp.notes.map(n => n.id === 'n1' ? Object.assign({}, n, { k: n.k.filter(st => st.id !== 'ink-tab') }) : n));
    }
    assert.ok(tp.notes.find(n => n.id === 'n1').dk.includes('ink-tab'));
    nt.DATA.updatedAt = Date.now() + 60; await nt.syncPushNow(); await idle(nt);
    await nphone.syncPullAndMaybeApply({}); await idle(nphone);
    nphone.DATA.updatedAt = Date.now() + 70; await nphone.syncPushNow(); await idle(nphone); await nt.syncPullAndMaybeApply({});
    assert.equal(inkOf(nphone), 'ink-phone'); assert.equal(inkOf(nt), 'ink-phone', 'undone ink stays gone');
    // PR #28 app version (notes without ink support) keeps the ink when it merges/saves
    const v28 = require('node:child_process').execSync('git show 91d896d:study/outline/index.html', { cwd: path.join(__dirname, '..'), maxBuffer: 64e6 }).toString().match(/<script>([\s\S]*?)<\/script>/)[1];
    const c28 = { Set, Array, Object, Math }; vm.createContext(c28);
    vm.runInContext(v28.slice(v28.indexOf('const TOMB_MAX'), v28.indexOf('async function syncPushNow')), c28);
    const mine = JSON.parse(JSON.stringify(nt.DATA)), theirs = JSON.parse(JSON.stringify(nt.DATA));
    theirs.notebooks[0].mokchas[0].sebus[0].pages[0].notes[0].t = 'old app edit';
    const m28 = vm.runInContext('mergeData', c28)(mine, theirs).data.notebooks[0].mokchas[0].sebus[0].pages[0].notes.find(n => n.id === 'n1');
    assert.deepEqual(m28.k.map(st => st.id), ['ink-phone'], 'PR #28 version keeps note ink');
    // 13) 분홍 형광펜: a pink highlighter stroke on the sheet and on a note reaches the other device unchanged
    const pinkSt = { id: 'hl-pink', tool: 'highlighter', color: '#f472b6', width: 3, points: [{ x: 50, y: 700 }, { x: 400, y: 700 }] };
    nt.getSebu().pages[0].strokes.push(pinkSt);
    const tnp = nt.getSebu().pages[0].notes.find(n => n.id === 'n1'); tnp.k = tnp.k.concat([Object.assign({}, pinkSt, { id: 'hl-pink-note' })]); tnp.u = Date.now() + 80;
    nt.DATA.updatedAt = Date.now() + 80; await nt.syncPushNow(); await idle(nt);
    await nphone.syncPullAndMaybeApply({}); await idle(nphone);
    assert.deepEqual(nphone.getSebu().pages[0].strokes.find(st => st.id === 'hl-pink'), pinkSt);
    assert.equal(nphone.getSebu().pages[0].notes.find(n => n.id === 'n1').k.find(st => st.id === 'hl-pink-note').color, '#f472b6');
    console.log('PASS: 포스트잇 필기 sync — concurrent ink on one note kept on both devices, newest text wins, undone ink stays gone; previous app version keeps ink; pink highlighter syncs');
    console.log('PASS: 목차 reorder syncs tablet → phone; newer stale-order edit cannot undo it');
    console.log(`PASS: PDF 30 pages ${(added / 1e6).toFixed(1)} MB images → split into 30 encrypted blobs (${(blobBytes / 1e6).toFixed(1)} MB), main vault ${(sent / 1e3).toFixed(0)} KB, phone decrypts all pages + ink; legacy inline vault auto-migrated`);
    console.log(`PASS: tablet→phone ink, poll pickup, meta-only unchanged polls, concurrent writes (409 conflicts: ${counts.conflict}) converge, stale+clock-skewed phone cannot drop tablet ink, empty device cannot wipe, legacy v1 ${(v1Len / 1e6).toFixed(1)} MB → v2 ${(v2Len / 1e6).toFixed(1)} MB, old client cannot read v2`);
  } finally { await mf.dispose(); }
})().catch(e => { console.error('FAIL', e); process.exitCode = 1; });
