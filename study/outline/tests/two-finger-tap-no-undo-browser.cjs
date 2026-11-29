// 두 손가락 탭은 아무 일도 하지 않는다(2026-11-29 제거) — 실기기 터치(CDP)로 확인, headless Chrome.
//  · 두 손가락 탭으로 실행취소되지 않고, 토스트도 뜨지 않는다
//  · 핀치 확대/축소·한 손가락 팬은 그대로 동작한다
//  · ↩ 버튼과 Ctrl/⌘+Z 실행취소는 그대로 동작한다
// Synthetic notebook in a throwaway profile; no real vault, password or notes.
// Needs Chrome + puppeteer-core (PT_MODULES=/tmp/pt/node_modules).
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), http = require('node:http'), assert = require('node:assert/strict');
const M = process.env.PT_MODULES || ['/workspace/test-tools/node_modules', '/tmp/pt/node_modules'].find(p => fs.existsSync(p)) || '/tmp/pt/node_modules';
let puppeteer; try { puppeteer = require(M + '/puppeteer-core'); } catch (e) { console.log('SKIP: puppeteer-core not installed'); process.exit(0); }
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
if (!fs.existsSync(CHROME)) { console.log('SKIP: no Chrome'); process.exit(0); }
const ROOT = path.join(__dirname, '../../..');
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notwotap-'));
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(ROOT, u); if (u.endsWith('/')) f = path.join(f, 'index.html');
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html' : 'text/javascript' }); fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/study/outline/`;
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', userDataDir: path.join(tmp, 'p'), args: ['--no-sandbox', '--no-first-run'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 800, height: 1100, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.goto(base, { waitUntil: 'networkidle0' });
    await page.evaluate(() => {
      __gkcSync.setData({ version: 1, updatedAt: Date.now(), notebooks: [{ id: 'nb1', title: 'T', mokchas: [{ id: 'm1', title: 'M', sebus: [{ id: 's1', title: 'S', pageHeight: 1200,
        pages: [{ strokes: [{ id: 'k1', tool: 'pen', color: '#111', width: 1.5, points: [{ x: 100, y: 100 }, { x: 200, y: 120 }] }], texts: [] }] }] }] }] });
      __gkcNav.goMokcha('nb1'); __gkcNav.goSebu('m1'); __gkcNav.goDraw('s1');
    });
    const n = () => page.evaluate(() => __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes.length);
    const draw = (y) => page.evaluate(async (y) => {
      document.querySelector('.tool-btn[data-tool="pen"]').click();
      const stage = document.querySelector('#page-stage'), cv = [...stage.querySelectorAll('canvas')].pop();
      stage.parentElement.scrollTop = 0; await new Promise(r => requestAnimationFrame(r));
      const r = stage.getBoundingClientRect(), k = r.width / 800;
      const ev = (type, x) => cv.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: r.left + x * k, clientY: r.top + y * k, bubbles: true }));
      ev('pointerdown', 200); for (let x = 220; x <= 600; x += 20) ev('pointermove', x); ev('pointerup', 600);
    }, y);
    const cdp = await page.target().createCDPSession();
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const box = await page.evaluate(() => { const r = document.querySelector('#canvas-wrap').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 300 }; });
    const pts = (k, dx = 0) => Array.from({ length: k }, (_, i) => ({ x: box.x - 60 + i * 60 + dx * (i ? 1 : -1), y: box.y, id: i + 1 }));
    const tap = async (k, { hold = 60, spread = 0, stagger = 0 } = {}) => {
      const p = pts(k);
      for (let i = 0; i < k; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: p.slice(0, i + 1) }); if (stagger) await sleep(stagger); }
      if (spread) for (let s = 4; s <= spread; s += 4) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(k, s) });
      await sleep(hold);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(80);
    };
    const toasts = () => page.evaluate(() => document.getElementById('toast') ? document.getElementById('toast').textContent : '');
    // 소스에 두 손가락 탭 로직이 남아 있지 않다
    assert.equal(await page.evaluate(() => typeof window.twoTap), 'undefined', 'twoTap state is gone');
    assert.equal(await page.evaluate(() => typeof window.onTwoTapTouchEnd), 'undefined', 'two-finger tap handler is gone');

    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await draw(300); await draw(400); await draw(500);
    assert.equal(await n(), 4, 'three strokes drawn');

    for (const [label, opt] of [['two fingers', {}], ['second finger 40ms later', { stagger: 40 }], ['long hold', { hold: 600 }], ['three fingers', { k: 3 }]]) {
      const before = await n();
      await tap(opt.k || 2, opt);
      assert.equal(await n(), before, `no undo: ${label}`);
      assert.doesNotMatch(await toasts(), /실행취소/, `no undo toast: ${label}`);
    }
    await tap(1); assert.equal(await n(), 4, 'one-finger tap leaves the strokes alone');

    const z0 = await page.$eval('#btn-zoom-reset', b => b.textContent);
    await tap(2, { spread: 60 });
    assert.equal(await n(), 4, 'pinch zoom does not undo');
    assert.notEqual(await page.$eval('#btn-zoom-reset', b => b.textContent), z0, 'pinch still zooms');
    await page.$eval('#btn-zoom-reset', b => b.click()); await sleep(120);
    assert.equal(await page.evaluate(() => __gkcNav.getState().view), 'draw', 'still on the drawing page');

    // ↩ 버튼 / Ctrl+Z 실행취소는 그대로
    await page.$eval('#btn-undo', b => b.click()); await sleep(60);
    assert.equal(await n(), 3, 'undo button still works');
    await page.$eval('#btn-redo', b => b.click()); await sleep(60);
    assert.equal(await n(), 4, 'redo button still works');
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control'); await sleep(80);
    assert.equal(await n(), 3, 'Ctrl+Z still works');

    // 손가락 쓰기 모드에서도 두 손가락 탭은 점도, 실행취소도 만들지 않는다
    await page.$eval('#btn-finger-mode', b => b.click());
    assert.equal(await page.evaluate(() => __gkcFinger.get()), 'draw');
    await tap(2); assert.equal(await n(), 3, 'finger-draw mode: two-finger tap adds nothing and undoes nothing');
    await page.$eval('#btn-finger-mode', b => b.click());

    await sleep(1500);
    await page.reload({ waitUntil: 'networkidle0' });
    assert.equal(await n(), 3, 'state persisted');
    assert.deepEqual(errors, []);
    console.log('PASS: 두 손가락 탭이 실행취소하지 않음(2/3손가락·늦은 두번째 손가락·길게 누르기·쓰기 모드) · 핀치 확대는 그대로 · ↩ 버튼·Ctrl+Z 실행취소 정상 · 두 손가락 탭 로직 제거 확인');
  } finally { await browser.close(); srv.close(); }
})().catch(e => { console.error(e); process.exit(1); });
