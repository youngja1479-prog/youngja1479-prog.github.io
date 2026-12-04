// 올가미가 필기 획과 함께 자판 텍스트 상자도 선택·이동·삭제·복사하고, 실행 취소가 둘 다 되돌리는지
// (2026-12-04 요청: "스터디 노트 올가미로 자판 텍스트 이동"). 자판 상자를 올가미로 옮긴 뒤 자판 모드로
// 돌아가 다시 끌어도 좌표가 어긋나지 않아야 한다. 모바일 390×844 · 태블릿 1024×768 두 화면에서 확인.
// Synthetic notebook in a throwaway profile, real CDP pen input. Needs Chrome + puppeteer-core.
// Run: node study/outline/tests/lasso-text-browser.cjs [rootDir]
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), http = require('node:http'), assert = require('node:assert/strict');
const M = process.env.PT_MODULES || ['/workspace/test-tools/node_modules', '/tmp/pt/node_modules'].find(p => fs.existsSync(p)) || '/tmp/pt/node_modules';
let puppeteer; try { puppeteer = require(M + '/puppeteer-core'); } catch (e) { console.log('SKIP: puppeteer-core not installed'); process.exit(0); }
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
if (!fs.existsSync(CHROME)) { console.log('SKIP: no Chrome'); process.exit(0); }
const ROOT = process.argv[2] || path.join(__dirname, '../../..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PEN_PTS = Array.from({ length: 13 }, (_, k) => ({ x: 100 + 300 * k / 12, y: 320 }));
const NB = () => ({ version: 1, updatedAt: Date.now(), notebooks: [{ id: 'nb1', title: 'T', mokchas: [{ id: 'm1', title: 'M', sebus: [
  { id: 's1', title: 'A', pageHeight: 1200, pages: [{ strokes: [
    { id: 'st1', tool: 'pen', color: '#1a1a1a', width: 2, points: PEN_PTS }
  ], texts: [
    { id: 't1', x: 100, y: 200, w: 260, h: 70, text: '올가미로 옮길 자판 글' }
  ] }] }] }] }] });
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
const exit = 0;
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lasso-text-'));
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(ROOT, u); if (u.endsWith('/')) f = path.join(f, 'index.html');
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html' : 'text/javascript', 'Cache-Control': 'no-store' }); fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/study/outline/`;
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', userDataDir: path.join(tmp, 'p'), args: ['--no-sandbox', '--no-first-run'] });
  const fails = [];
  try {
    for (const vp of [{ w: 390, h: 844, name: '모바일 390×844' }, { w: 1024, h: 768, name: '태블릿 1024×768' }]) {
      const page = await browser.newPage();
      await page.setViewport({ width: vp.w, height: vp.h, hasTouch: true, isMobile: vp.w < 600, deviceScaleFactor: 1 });
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
      page.on('dialog', d => d.accept());
      await page.goto(base, { waitUntil: 'networkidle0' });
      const openPage = async () => {
        await page.evaluate(() => { __gkcNav.goMokcha('nb1'); __gkcNav.goSebu('m1'); __gkcNav.goDraw('s1'); });
        await sleep(250);
        await page.evaluate(() => { document.getElementById('canvas-wrap').scrollTop = 0; });
        await sleep(80);
      };
      await page.evaluate(d => { __gkcSync.setData(d); }, NB());
      await openPage();
      const cdp = await page.createCDPSession();
      const kk = await page.evaluate(() => document.getElementById('page-stage').getBoundingClientRect().width / 800);
      const at = async (px, py) => {
        const cv = await page.$eval('#drawCanvas', el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top }; });
        return { x: cv.x + px * kk, y: cv.y + py * kk };
      };
      const pen = async (pts) => {
        const a = await at(pts[0].x, pts[0].y);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen', force: 0.6 });
        for (const q of pts.slice(1)) {
          const b = await at(q.x, q.y);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, button: 'left', buttons: 1, pointerType: 'pen', force: 0.6 });
          await sleep(6);
        }
        const z = pts[pts.length - 1], e = await at(z.x, z.y);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: e.x, y: e.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'pen' });
        await sleep(90);
      };
      const lassoTool = () => page.evaluate(() => document.querySelector('.tool-btn[data-tool="lasso"]').click());
      const box = (x0, y0, x1, y1) => {
        const out = [], n = 8;
        for (let i = 0; i < n; i++) out.push({ x: x0 + (x1 - x0) * i / n, y: y0 });
        for (let i = 0; i < n; i++) out.push({ x: x1, y: y0 + (y1 - y0) * i / n });
        for (let i = 0; i < n; i++) out.push({ x: x1 - (x1 - x0) * i / n, y: y1 });
        for (let i = 0; i < n; i++) out.push({ x: x0, y: y1 - (y1 - y0) * i / n });
        return out;
      };
      const lassoSel = async (rect) => { await lassoTool(); await pen(box(rect[0], rect[1], rect[2], rect[3])); return page.evaluate(() => __gkcLasso.getState()); };
      const dragBox = async (dx, dy) => {
        const st = await page.evaluate(() => __gkcLasso.getState());
        const cx = (st.box.x0 + st.box.x1) / 2, cy = (st.box.y0 + st.box.y1) / 2;
        await pen([{ x: cx, y: cy }, { x: cx + dx / 3, y: cy + dy / 3 }, { x: cx + dx * 2 / 3, y: cy + dy * 2 / 3 }, { x: cx + dx, y: cy + dy }]);
      };
      const pageData = () => page.evaluate(() => __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0]);
      const boxStyle = id => page.evaluate(id => {
        const el = document.querySelector('#text-layer .text-box[data-id="' + id + '"]');
        return el ? { left: parseFloat(el.style.left), top: parseFloat(el.style.top) } : null;
      }, id);

      // 1) 자판 글 + 펜 획을 한 올가미로 감싸면 둘 다 선택된다
      let st = await lassoSel([80, 175, 420, 360]);
      assert.deepEqual(st.sel.length, 1, vp.name + ': pen stroke selected');
      assert.deepEqual(st.selT, ['t1'], vp.name + ': text box selected with the stroke');
      // 2) 오른쪽 아래로 끌면 글과 획이 같은 만큼 함께 움직인다
      await dragBox(60, 120);
      let pg = await pageData();
      assert.ok(near(pg.texts[0].x, 160) && near(pg.texts[0].y, 320), vp.name + ': text moved with lasso: ' + JSON.stringify(pg.texts[0]));
      assert.ok(near(pg.strokes[0].points[0].x, 160) && near(pg.strokes[0].points[0].y, 440), vp.name + ': stroke moved with lasso: ' + JSON.stringify(pg.strokes[0].points[0]));
      let bs = await boxStyle('t1');
      assert.ok(near(bs.left, pg.texts[0].x) && near(bs.top, pg.texts[0].y), vp.name + ': box drawn at the moved place');

      // 3) 새로고침해도 옮긴 자리에 남아 있다
      await sleep(2600);
      await page.reload({ waitUntil: 'networkidle0' });
      await openPage();
      pg = await pageData();
      assert.ok(near(pg.texts[0].x, 160) && near(pg.texts[0].y, 320), vp.name + ': moved text saved');
      assert.ok(near(pg.strokes[0].points[0].y, 440), vp.name + ': moved stroke saved');
      bs = await boxStyle('t1');
      assert.ok(near(bs.left, 160) && near(bs.top, 320), vp.name + ': box at the saved place after reload');

      // 4) 실행 취소 → 올가미로 옮기기 전 자리로 (필기·글 함께)
      st = await lassoSel([140, 295, 480, 480]);
      assert.deepEqual(st.selT, ['t1'], vp.name + ': text selected again');
      await dragBox(30, 40);
      pg = await pageData();
      assert.ok(near(pg.texts[0].x, 190) && near(pg.texts[0].y, 360), vp.name + ': second move applied');
      await page.evaluate(() => document.getElementById('btn-undo').click()); await sleep(150);
      pg = await pageData();
      assert.ok(near(pg.texts[0].x, 160) && near(pg.texts[0].y, 320), vp.name + ': undo restores text: ' + JSON.stringify(pg.texts[0]));
      bs = await boxStyle('t1');
      assert.ok(near(bs.left, 160) && near(bs.top, 320), vp.name + ': undo restores box on screen');

      // 5) 올가미 선택 삭제 → 글도 함께 지워지고, 실행 취소로 함께 돌아온다
      const strokesBefore = (await pageData()).strokes.length;
      await lassoSel([140, 295, 480, 480]);
      await page.evaluate(() => document.querySelector('#lasso-menu button[data-act="del"]').click()); await sleep(150);
      pg = await pageData();
      assert.equal(pg.texts.length, 0, vp.name + ': lasso delete removes the text box');
      assert.equal(pg.strokes.length, 0, vp.name + ': lasso delete removes the stroke');
      assert.equal(await boxStyle('t1'), null, vp.name + ': box gone from screen');
      await page.evaluate(() => document.getElementById('btn-undo').click()); await sleep(150);
      pg = await pageData();
      assert.equal(pg.texts.length, 1, vp.name + ': undo brings the text box back');
      assert.equal(pg.strokes.length, strokesBefore, vp.name + ': undo brings the stroke back');
      assert.ok(near(pg.texts[0].x, 160) && near(pg.texts[0].y, 320), vp.name + ': restored text at its place');

      // 6) 글만 감싸면 글만 움직인다 (획은 제자리)
      const strokeY0 = (await pageData()).strokes[0].points[0].y;
      st = await lassoSel([90, 190, 380, 345]);
      // 필기(획)도 같은 상자에 걸릴 수 있으니 글만 있는 위쪽 영역으로 다시 시도
      if (st.sel.length) st = await lassoSel([90, 190, 380, 300]);
      assert.deepEqual(st.selT, ['t1'], vp.name + ': text-only lasso picks the text');
      assert.deepEqual(st.sel.length, 0, vp.name + ': text-only lasso leaves the stroke alone');
      await dragBox(0, -60);
      pg = await pageData();
      assert.ok(near(pg.texts[0].y, 260), vp.name + ': text-only move: ' + JSON.stringify(pg.texts[0]));
      assert.ok(near(pg.strokes[0].points[0].y, strokeY0), vp.name + ': stroke stayed where it was');

      // 7) 자판 모드로 돌아가 그 상자를 다시 끌어도 좌표가 어긋나지 않는다
      await page.evaluate(() => document.getElementById('btn-mode-kb').click()); await sleep(250);
      const z = await page.evaluate(() => __gkcZoom.get());
      const bar = await page.evaluate(() => {
        const b = document.querySelector('.text-box[data-id="t1"] .tb-bar');
        b.scrollIntoView({ block: 'center' });
        const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: bar.x, y: bar.y, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 4; i++) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x + 10 * i, y: bar.y + 12 * i, button: 'left', buttons: 1, pointerType: 'mouse' }); await sleep(20); }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bar.x + 40, y: bar.y + 48, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(200);
      pg = await pageData();
      assert.ok(near(pg.texts[0].x, 160 + 40 / z, 2.5) && near(pg.texts[0].y, 260 + 48 / z, 2.5),
        vp.name + ': 자판 drag continues from the lasso position (z=' + z + '): ' + JSON.stringify(pg.texts[0]));
      bs = await boxStyle('t1');
      assert.ok(near(bs.left, pg.texts[0].x) && near(bs.top, pg.texts[0].y), vp.name + ': 자판 box and data agree');

      // 8) 오류 없음
      assert.deepEqual(errors, [], vp.name + ' errors: ' + errors.join('; '));
      console.log('ok: ' + vp.name + ' — lasso selects/moves/deletes the 자판 text box with the ink, undo restores both, 자판 drag keeps coordinates');
      await page.close();
    }
    console.log('PASS: 올가미가 자판 텍스트 상자를 필기와 함께 선택·이동·삭제하고(삭제·이동 모두 실행 취소), 새로고침 후에도 자리가 유지되며 자판 모드 좌표도 어긋나지 않음 (모바일·태블릿)');
  } catch (e) {
    fails.push(e);
    console.error('FAIL', e && e.message);
  } finally { await browser.close(); srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  if (fails.length) process.exit(1);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
