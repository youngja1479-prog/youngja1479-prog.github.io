// 필기감(펜 입력·렌더링) 회귀 검증 — headless Chrome + 실제 CDP 펜 입력, 합성 노트북.
// 확인하는 것:
//  · 고주사율 펜 입력 경로가 샘플을 잃지 않는다(pointermove + coalesced)
//  · 빠른 획이 손끝을 따라간다(적응형 손떨림 보정 — 예전 고정 α 대비 뒤처짐 감소)
//  · 느린 획의 미세 떨림은 눌러 준다
//  · 필압(force)이 폭으로 살아나고, 필압 없는 예전 strokes도 그대로 그려진다(하위 호환)
//  · 형광펜 · 지우개 · ↩ 버튼 · Ctrl+Z · 저장 후 재로드가 정상, pageerror/console.error 0건
// Needs Chrome + puppeteer-core (PT_MODULES=/tmp/pt/node_modules).
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), http = require('node:http'), assert = require('node:assert/strict');
const M = process.env.PT_MODULES || ['/workspace/test-tools/node_modules', '/tmp/pt/node_modules'].find(p => fs.existsSync(p)) || '/tmp/pt/node_modules';
let puppeteer; try { puppeteer = require(M + '/puppeteer-core'); } catch (e) { console.log('SKIP: puppeteer-core not installed'); process.exit(0); }
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
if (!fs.existsSync(CHROME)) { console.log('SKIP: no Chrome'); process.exit(0); }
const ROOT = path.join(__dirname, '../../..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'penfeel-'));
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
    await page.setViewport({ width: 900, height: 1100, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.goto(base, { waitUntil: 'networkidle0' });
    await page.evaluate(() => {
      __gkcSync.setData({ version: 1, updatedAt: Date.now(), notebooks: [{ id: 'nb1', title: 'T', mokchas: [{ id: 'm1', title: 'M', sebus: [{ id: 's1', title: 'S', pageHeight: 2000,
        // 예전 형식(pr·p 없음) 획을 함께 둔다 — 하위 호환이 깨지면 이 획이 사라지거나 에러가 난다
        pages: [{ strokes: [{ id: 'old1', tool: 'pen', color: '#111', width: 1.5, points: [{ x: 80, y: 900 }, { x: 200, y: 940 }, { x: 320, y: 900 }] }], texts: [] }] }] }] }] });
      __gkcNav.goMokcha('nb1'); __gkcNav.goSebu('m1'); __gkcNav.goDraw('s1');
    });
    await sleep(150);
    const cdp = await page.createCDPSession();
    const strokes = () => page.evaluate(() => __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes);
    const tool = (t) => page.evaluate(t => document.querySelector(`.tool-btn[data-tool="${t}"]`).click(), t);
    const stage = async () => page.evaluate(() => {
      const st = document.getElementById('page-stage'); st.parentElement.scrollTop = 0;
      const r = st.getBoundingClientRect(); return { x: r.left, y: r.top, k: r.width / 800 };
    });
    const clampY = (r, y) => Math.min(r.y + 700, Math.max(r.y + 20, y));
    const pen = async (r, pts, { force = 0.6, stepWait = 4 } = {}) => {
      const at = (p) => ({ x: r.x + p.x * r.k, y: clampY(r, r.y + p.y * r.k) });
      let q = at(pts[0]);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: q.x, y: q.y, button: 'left', buttons: 1, clickCount: 1, pointerType: 'pen', force });
      for (const p of pts.slice(1)) {
        q = at(p);
        const f = typeof force === 'function' ? force(p) : force;
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: q.x, y: q.y, button: 'left', buttons: 1, pointerType: 'pen', force: f });
        if (stepWait) await sleep(stepWait);
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: q.x, y: q.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'pen', force: 0 });
      await sleep(60);
    };
    const inkPixels = () => page.evaluate(() => {
      const c = [...document.querySelectorAll('#page-stage canvas')].pop();
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++; return n;
    });
    const line = (x0, y0, x1, y1, n) => Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + (x1 - x0) * i / n, y: y0 + (y1 - y0) * i / n }));

    // 0) 예전 형식 획이 그대로 그려진다 (하위 호환)
    assert.ok(await inkPixels() > 100, 'old-format stroke still renders');
    assert.equal((await strokes())[0].pr, undefined, 'old stroke keeps its format');

    let r = await stage();

    // 1) 필압이 폭으로 살아난다 — force 램프로 그은 획의 p가 압력을 따라가고, 폭이 커진다
    await tool('pen');
    await pen(r, line(100, 200, 600, 200, 40), { force: (p) => 0.15 + 0.8 * (p.x - 100) / 500 });
    let ss = await strokes();
    const ps = ss[ss.length - 1];
    assert.equal(ps.pr, 1, 'stylus stroke marks pr');
    const pv = ps.points.map(p => p.p);
    assert.ok(pv.every(v => v > 0 && v <= 1), 'every point carries pressure');
    assert.ok(pv[pv.length - 1] > pv[0] + 0.2, `pressure ramps up: ${pv[0]} → ${pv[pv.length - 1]}`);
    const wLow = await page.evaluate((p) => __gkcInk.segWidth({ pr: 1, tool: 'pen', width: 3, points: [{ p }] }, 0, 1, false), 0.15);
    const wHigh = await page.evaluate((p) => __gkcInk.segWidth({ pr: 1, tool: 'pen', width: 3, points: [{ p }] }, 0, 1, false), 0.95);
    assert.ok(wHigh > wLow * 1.5, `pressure widens the line: ${wLow.toFixed(2)} → ${wHigh.toFixed(2)}`);

    // 2) 빠른 획은 손끝을 따라간다 — 합성 포인터 이벤트로 샘플 간격을 20px로 고정
    //    (샘플 20px에서 고정 α 0.42면 20*(0.58/0.42) ≈ 28px 뒤처지고, 적응형 α≈0.9면 ~2px)
    const fastEnd = await page.evaluate(async () => {
      document.querySelector('.tool-btn[data-tool="pen"]').click();
      const st = document.getElementById('page-stage'), cv = [...st.querySelectorAll('canvas')].pop();
      const rr = st.getBoundingClientRect(), k = rr.width / 800;
      const mk = (type, x, y) => new PointerEvent(type, { pointerId: 9, pointerType: 'pen', isPrimary: true, pressure: 0.5, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, clientX: rr.left + x * k, clientY: rr.top + y * k });
      cv.dispatchEvent(mk('pointerdown', 100, 320));
      for (let x = 120; x <= 700; x += 20) cv.dispatchEvent(mk('pointermove', x, 320));
      cv.dispatchEvent(mk('pointerup', 700, 320));
      await new Promise(r => setTimeout(r, 60));
      const ss = __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes;
      const pts = ss[ss.length - 1].points;
      return { tip: 700, last: pts[pts.length - 1].x, n: pts.length };
    });
    const fast = null;
    assert.ok(Math.abs(fastEnd.last - fastEnd.tip) < 8, `fast stroke ends near the tip: x=${fastEnd.last.toFixed(1)} (want ≈700, ${fastEnd.n} points)`);
    // 3) 느린 획의 미세 떨림은 눌러 준다 — 합성 이벤트로 ±3px 흔들기(샘플당 1개)
    const spread = await page.evaluate(async () => {
      const st = document.getElementById('page-stage'), cv = [...st.querySelectorAll('canvas')].pop();
      const rr = st.getBoundingClientRect(), k = rr.width / 800;
      const mk = (type, x, y) => new PointerEvent(type, { pointerId: 11, pointerType: 'pen', isPrimary: true, pressure: 0.5, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, clientX: rr.left + x * k, clientY: rr.top + y * k });
      cv.dispatchEvent(mk('pointerdown', 100, 460));
      for (let i = 1; i <= 40; i++) cv.dispatchEvent(mk('pointermove', 100 + i * 1.2, 460 + (i % 2 ? 3 : -3)));
      cv.dispatchEvent(mk('pointerup', 148, 460));
      await new Promise(r => setTimeout(r, 60));
      const ss = __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes;
      const ys = ss[ss.length - 1].points.slice(3).map(p => p.y);
      return Math.max(...ys) - Math.min(...ys);
    });
    assert.ok(spread < 4.2, `slow jitter is damped: recorded y spread ${spread.toFixed(2)} (input 6)`);

    // 4) 입력 샘플이 버려지지 않는다 — 20px 간격 14샘플을 그대로 기록
    const before = (await strokes()).length;
    const sampleInfo = await page.evaluate(async () => {
      document.querySelector('.tool-btn[data-tool="pen"]').click();
      const st = document.getElementById('page-stage'), cv = [...st.querySelectorAll('canvas')].pop();
      const rr = st.getBoundingClientRect(), k = rr.width / 800;
      const mk = (type, x, y) => new PointerEvent(type, { pointerId: 7, pointerType: 'pen', isPrimary: true, pressure: 0.5, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, clientX: rr.left + x * k, clientY: rr.top + y * k });
      cv.dispatchEvent(mk('pointerdown', 120, 620));
      let sent = 0;
      for (let x = 140; x <= 400; x += 20) { cv.dispatchEvent(mk('pointermove', x, 620)); sent++; }
      cv.dispatchEvent(mk('pointerup', 400, 620));
      await new Promise(r => setTimeout(r, 60));
      const ss = __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes;
      return { sent, points: ss[ss.length - 1].points.length };
    });
    await sleep(80);
    ss = await strokes();
    assert.equal(ss.length, before + 1, 'stroke committed');
    assert.ok(sampleInfo.points >= sampleInfo.sent, `every input sample kept (${sampleInfo.points} points for ${sampleInfo.sent} moves)`);
    const raw = ss[ss.length - 1];

    // 5) 형광펜 · 지우개
    const px0 = await inkPixels();
    await tool('highlighter');
    await pen(r, line(120, 560, 520, 560, 20), { stepWait: 2 });
    await tool('eraser');
    await pen(r, line(300, 540, 340, 580, 6), { stepWait: 2 });
    ss = await strokes();
    assert.equal(ss[ss.length - 1].tool, 'eraser', 'eraser stroke recorded');
    assert.ok(ss.some(s => s.tool === 'highlighter'), 'highlighter stroke recorded');

    // 6) ↩ 버튼 · Ctrl+Z (지우개 획 되돌리기) — 실행취소 경로는 그대로
    await tool('pen');
    const nBeforeUndo = (await strokes()).length;
    await page.$eval('#btn-undo', b => b.click()); await sleep(80);
    assert.equal((await strokes()).length, nBeforeUndo - 1, 'undo button removes the last stroke');
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control'); await sleep(80);
    assert.equal((await strokes()).length, nBeforeUndo - 2, 'Ctrl+Z removes the previous one');

    // 7) 저장 후 재로드 — 획 데이터·그림이 그대로 (렌더 일관성)
    const pxBefore = await inkPixels();
    const countBefore = (await strokes()).length;
    await sleep(1600);
    await page.reload({ waitUntil: 'networkidle0' });
    await page.evaluate(() => { __gkcNav.goMokcha('nb1'); __gkcNav.goSebu('m1'); __gkcNav.goDraw('s1'); });
    await sleep(500);
    assert.equal((await strokes()).length, countBefore, 'strokes survive reload');
    const pxAfter = await inkPixels();
    assert.ok(pxAfter > 0, 'ink still drawn after reload');
    const ratio = pxAfter / Math.max(1, pxBefore);
    assert.ok(ratio > 0.85 && ratio < 1.15, `ink looks the same after reload (${pxBefore} → ${pxAfter})`);

    // 8) 획 중간 끊김 방지 — 'ㅏ'처럼 꺾이는 지점에서 buttons=0 이 스쳐도,
    //    pointerleave/lostpointercapture 가 끼어들어도 한 획으로 이어지고 끝점이 정확하다
    const cont = await page.evaluate(async () => {
      document.querySelector('.tool-btn[data-tool="pen"]').click();
      const st = document.getElementById('page-stage'), cv = [...st.querySelectorAll('canvas')].pop();
      const rr = st.getBoundingClientRect(), k = rr.width / 800;
      const mk = (type, x, y, opt = {}) => new PointerEvent(type, { pointerId: 13, pointerType: 'pen', isPrimary: true,
        pressure: opt.pressure != null ? opt.pressure : 0.5, button: 0,
        buttons: opt.buttons != null ? opt.buttons : (type === 'pointerup' ? 0 : 1),
        bubbles: true, clientX: rr.left + x * k, clientY: rr.top + y * k });
      const before = __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes.length;
      cv.dispatchEvent(mk('pointerdown', 200, 100));
      for (let y = 120; y <= 220; y += 20) cv.dispatchEvent(mk('pointermove', 200, y));
      cv.dispatchEvent(mk('pointermove', 200, 240, { buttons: 0, pressure: 0.3 })); // 필압만 남은 샘플
      cv.dispatchEvent(mk('pointermove', 205, 245, { buttons: 0, pressure: 0 }));   // buttons·필압 0 스침
      cv.dispatchEvent(mk('pointerleave', 205, 245));
      cv.dispatchEvent(mk('lostpointercapture', 205, 245));
      for (let x = 220; x <= 280; x += 20) cv.dispatchEvent(mk('pointermove', x, 240)); // 가로획 이어 긋기
      cv.dispatchEvent(mk('pointerup', 300, 240, { pressure: 0 }));
      await new Promise(r => setTimeout(r, 60));
      const ss = __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes;
      const pts = ss[ss.length - 1].points;
      return { added: ss.length - before, first: pts[0], last: pts[pts.length - 1], n: pts.length,
               hasCorner: pts.some(p => Math.abs(p.x - 200) < 6 && p.y > 225) };
    });
    assert.equal(cont.added, 1, `stroke stays one piece through buttons=0/leave/capture-loss (added ${cont.added})`);
    assert.ok(cont.hasCorner, 'corner points kept');
    assert.ok(Math.abs(cont.last.x - 300) < 1 && Math.abs(cont.last.y - 240) < 1,
      `final point is the exact pen tip: (${cont.last.x}, ${cont.last.y})`);

    // 9) 빠른 획 시작점 보존 — 첫 샘플 간격이 60px를 넘어도 시작점을 지우지 않는다
    const fastStart = await page.evaluate(async () => {
      const st = document.getElementById('page-stage'), cv = [...st.querySelectorAll('canvas')].pop();
      const rr = st.getBoundingClientRect(), k = rr.width / 800;
      const mk = (type, x, y) => new PointerEvent(type, { pointerId: 15, pointerType: 'pen', isPrimary: true, pressure: 0.5,
        button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, clientX: rr.left + x * k, clientY: rr.top + y * k });
      cv.dispatchEvent(mk('pointerdown', 400, 100));
      cv.dispatchEvent(mk('pointermove', 400, 185)); // 85px 점프 (빠른 세로획)
      cv.dispatchEvent(mk('pointermove', 400, 260));
      cv.dispatchEvent(mk('pointerup', 400, 300, ));
      await new Promise(r => setTimeout(r, 60));
      const ss = __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes;
      const pts = ss[ss.length - 1].points;
      return { firstY: pts[0].y, lastY: pts[pts.length - 1].y, n: pts.length };
    });
    assert.ok(Math.abs(fastStart.firstY - 100) < 2, `fast stroke keeps its start: firstY=${fastStart.firstY}`);
    assert.ok(Math.abs(fastStart.lastY - 300) < 1, `fast stroke ends at tip: lastY=${fastStart.lastY}`);

    assert.deepEqual(errors, []);
    console.log(`PASS: 필기감 — 필압 폭(${wLow.toFixed(2)}→${wHigh.toFixed(2)}), 빠른 획 끝 x=${fastEnd.last.toFixed(1)}/700 (${fastEnd.n}점), 느린 떨림 ${spread.toFixed(2)}px, 샘플 보존 ${sampleInfo.points}/${sampleInfo.sent}, 형광펜·지우개·↩·Ctrl+Z, 재로드 그림 일치(${pxBefore}→${pxAfter}), 예전 형식 획 유지, 획 끊김 방지(buttons=0·leave·캡처유실에도 한 획, 끝점 정확), 빠른 획 시작점 보존, 에러 0`);
  } finally { await browser.close(); srv.close(); }
})().catch(e => { console.error(e); process.exit(1); });
