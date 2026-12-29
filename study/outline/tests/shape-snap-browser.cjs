// Draw & Hold 도형 스냅 회귀 검증 — headless Chromium + 합성 포인터 이벤트, 격리 노트북.
// 확인하는 것
//  · 삐뚤한 선 + 홀드 → 직선 스냅, 끌면 끝점 이동 + 45° 배수(±4°) 각도 스냅
//  · 삐뚤한 원 + 홀드 → 원 스냅, 끌면 중심 기준 크기 조절
//  · 삐뚤한 타원 + 홀드 → 타원 스냅
//  · 뚜렷한 사각형/삼각형 + 홀드 → 다각형 스냅
//  · 빠른 필기(홀드 없음) · 짧은 획 · ㄱ자 · 뭉친 낙서는 스냅되지 않음
//  · 홀드 중 ±10px(화면) 손떨림은 허용, 획 데이터는 기존 형식 그대로(새 스키마 없음)
//  · Undo/Redo 정상, pageerror / console.error 0건
//  · 테스트는 127.0.0.1 로컬 서버만 사용하고 바깥 요청은 전부 차단 → 실제 동기화 데이터 무변경
// Needs Chrome + puppeteer-core (PT_MODULES=/workspace/test-tools/node_modules).
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), http = require('node:http'), assert = require('node:assert/strict');
const M = process.env.PT_MODULES || ['/workspace/test-tools/node_modules', '/tmp/pt/node_modules'].find(p => fs.existsSync(p)) || '/tmp/pt/node_modules';
let puppeteer; try { puppeteer = require(M + '/puppeteer-core'); } catch (e) { console.log('SKIP: puppeteer-core not installed'); process.exit(0); }
const CHROME = process.env.CHROME || ['/usr/bin/google-chrome', '/workspace/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', '/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-linux/headless_shell'].find(p => fs.existsSync(p));
if (!CHROME) { console.log('SKIP: no Chrome'); process.exit(0); }
const ROOT = path.join(__dirname, '../../..');
const SHOTS = process.env.SHOTS || '/workspace/downloads/2026-12-29-shape-snap';
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ── 도형 점 만들기 (노이즈 있는 필기 흉내) ── */
function noisyLine(x0, y0, x1, y1, n = 36, amp = 7) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t + amp * Math.sin(Math.PI * t * 6) * Math.sin(Math.PI * t) });
  }
  return out;
}
function noisyEllipse(cx, cy, rx, ry, n = 44, amp = 0.055, lobes = 0) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = Math.PI * 2 * t;
    const k = 1 + amp * Math.sin(Math.PI * t) * Math.sin(a * 3 + 0.7) + (lobes ? 0.32 * Math.sin(a * lobes) * Math.sin(Math.PI * t) : 0);
    out.push({ x: cx + rx * k * Math.cos(a), y: cy + ry * k * Math.sin(a) });
  }
  return out;
}
function noisyPoly(corners, perEdge = 12, amp = 3) {
  const out = [], m = corners.length;
  for (let e = 0; e < m; e++) {
    const a = corners[e], b = corners[(e + 1) % m];
    for (let i = 0; i < perEdge; i++) {
      const t = i / perEdge;
      const nx = -(b.y - a.y), ny = b.x - a.x, L = Math.hypot(nx, ny) || 1;
      const w = amp * Math.sin(Math.PI * t * 2) * Math.sin(Math.PI * t + e);
      out.push({ x: a.x + (b.x - a.x) * t + (nx / L) * w, y: a.y + (b.y - a.y) * t + (ny / L) * w });
    }
  }
  out.push({ ...out[0] });
  return out;
}

/* ── 점 통계 ── */
function lineStats(pts) {
  const a = pts[0], b = pts[pts.length - 1];
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  let maxPerp = 0;
  for (const p of pts) maxPerp = Math.max(maxPerp, Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / L);
  return { a, b, L, maxPerp };
}
function circleStats(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const rs = pts.map(p => Math.hypot(p.x - cx, p.y - cy));
  const rMin = Math.min(...rs), rMax = Math.max(...rs);
  return { cx, cy, rMin, rMax, r: (rMin + rMax) / 2, spread: rMax - rMin, w: x1 - x0, h: y1 - y0 };
}
function pointNear(p, q, tol) { return Math.hypot(p.x - q.x, p.y - q.y) <= tol; }
function ellipseStats(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  let maxErr = 0;
  for (const p of pts) maxErr = Math.max(maxErr, Math.abs(Math.hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1));
  return { cx, cy, rx, ry, maxErr, w: x1 - x0, h: y1 - y0 };
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shapesnap-'));
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(ROOT, u); if (u.endsWith('/')) f = path.join(f, 'index.html');
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    const ct = f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : f.endsWith('.png') ? 'image/png' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': ct }); fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const base = origin + '/study/outline/';
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', userDataDir: path.join(tmp, 'p'), args: ['--no-sandbox', '--no-first-run'] });
  const external = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 1000, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await page.setRequestInterception(true);
    page.on('request', (rq) => {
      const u = rq.url();
      if (u.startsWith(origin) || u.startsWith('data:') || u.startsWith('blob:')) return rq.continue();
      external.push(u); return rq.abort();
    });
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.goto(base, { waitUntil: 'networkidle0' });
    await page.evaluate(() => {
      try { localStorage.setItem('gkc-draw-zoom', '1'); } catch (_) {}
      __gkcSync.setData({ version: 1, updatedAt: Date.now(), notebooks: [{ id: 'nb1', title: 'T', mokchas: [{ id: 'm1', title: 'M', sebus: [{ id: 's1', title: 'S', pageHeight: 1200, pages: [{ strokes: [], texts: [] }] }] }] }] });
      __gkcNav.goMokcha('nb1'); __gkcNav.goSebu('m1'); __gkcNav.goDraw('s1');
    });
    await sleep(200);
    await page.evaluate(() => { const st = document.getElementById('page-stage'); st.parentElement.scrollTop = 0; });
    await sleep(80);

    const strokes = () => page.evaluate(() => __gkcSync.getData().notebooks[0].mokchas[0].sebus[0].pages[0].strokes);
    const cur = () => page.evaluate(() => { const cs = __gkcNav.getState().currentStroke; return cs ? { tool: cs.tool, pr: cs.pr, n: cs.points.length, pts: cs.points } : null; });
    const snapKind = () => page.evaluate(() => __gkcInk.snap.isActive());
    const snapShape = () => page.evaluate(() => __gkcInk.snap.shape());
    const shot = async (name) => { await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
    const key = async (mods, k) => { for (const m of mods) await page.keyboard.down(m); await page.keyboard.press(k); for (const m of mods.slice().reverse()) await page.keyboard.up(m); await sleep(40); };
    const undo = async () => { await page.evaluate(() => document.activeElement && document.activeElement.blur()); await key(['Control'], 'KeyZ'); };
    const redo = async () => { await page.evaluate(() => document.activeElement && document.activeElement.blur()); await key(['Control', 'Shift'], 'KeyZ'); };

    const pev = (type, x, y, opts = {}) => page.evaluate(({ type, x, y, opts }) => {
      const stage = document.getElementById('page-stage'), cv = [...stage.querySelectorAll('canvas')].pop();
      const r = stage.getBoundingClientRect(), k = r.width / 800;
      cv.dispatchEvent(new PointerEvent(type, Object.assign({ pointerId: 31, pointerType: 'pen', isPrimary: true, pressure: 0.5, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, cancelable: true, clientX: r.left + x * k, clientY: r.top + y * k }, opts)));
    }, { type, x, y, opts });

    const pickTool = (tool) => page.evaluate((tool) => {
      document.querySelector(`.tool-btn[data-tool="${tool}"]`).click();
      document.getElementById('page-stage').parentElement.scrollTop = 0;
    }, tool);

    let PID = 40;
    async function startStroke(pts, { tool = 'pen', pointerType = 'pen' } = {}) {
      await pickTool(tool);
      PID++;
      const id = PID;
      const o = { pointerId: id, pointerType };
      await pev('pointerdown', pts[0].x, pts[0].y, o);
      for (let i = 1; i < pts.length; i++) {
        await pev('pointermove', pts[i].x, pts[i].y, o);
        await sleep(4);
      }
      return id;
    }
    async function endStroke(x, y, id = PID) { await pev('pointerup', x, y, { pointerId: id }); await sleep(70); }

    // ────────────────────────────────────────────────────────────
    // 1) 직선: 홀드 전(빠른 필기) → 스냅 후 → 끌어서 각도 스냅 → 저장 → Undo/Redo
    // ────────────────────────────────────────────────────────────
    const linePts = noisyLine(120, 170, 620, 240);
    // 1a) 홀드 없이 빠르게 → 스냅되지 않음 (스냅 전 스크린샷 겸용)
    await startStroke(linePts);
    assert.equal(await snapKind(), null, '빠른 필기는 스냅 전');
    await endStroke(620, 240);
    let ss = await strokes();
    assert.equal(ss.length, 1, '빠른 필기는 그대로 저장');
    assert.ok(lineStats(ss[0].points).maxPerp > 2, '홀드 없는 선은 삐뚤 그대로');
    assert.ok(ss[0].pr === 1, '스타일러스 획은 pr 유지(스냅 안 됨)');
    await shot('01-line-before');
    await undo();
    assert.equal((await strokes()).length, 0, '실행취소로 지워짐');

    // 1b) 같은 선을 그리고 홀드 (±4px 손떨림 섞음) → 직선 스냅
    let id = await startStroke(linePts);
    await sleep(250);
    await pev('pointermove', 621, 241, { pointerId: id }); // 10px(화면) 안 손떨림
    await sleep(120);
    await pev('pointermove', 618, 238, { pointerId: id });
    await sleep(250); // 마지막 큰 이동(620,240)에서 총 약 620ms 경과
    assert.equal(await snapKind(), 'line', '홀드 → 직선 스냅');
    let c = await cur();
    let ls = lineStats(c.pts);
    assert.ok(c.n > 50, `직선은 촘촘히 샘플링: ${c.n}점`);
    assert.ok(ls.maxPerp < 0.2, `스냅 후 일직선: maxPerp=${ls.maxPerp}`);
    assert.ok(pointNear(ls.a, { x: 120, y: 170 }, 14), '시작점 유지');
    assert.ok(pointNear(ls.b, { x: 620, y: 240 }, 16), `끝점 유지 (실제 ${ls.b.x.toFixed(1)},${ls.b.y.toFixed(1)})`);
    assert.equal(c.pr, undefined, '스냅된 도형은 일정 굵기(pr 없음)');
    await shot('02-line-snapped');

    // 1c) 스냅된 채 끌기: 끝점 이동 + 수평(0°)으로 스냅
    const a0 = ls.a, b0 = ls.b;
    const dxp = 50, dyp = 195 - 240; // 끝점을 (b0.x+50, b0.y-45) 근처로 → 각도 약 2.6° → 0° 스냅
    await pev('pointermove', 620 + dxp, 240 + dyp, { pointerId: id });
    await sleep(30);
    c = await cur();
    ls = lineStats(c.pts);
    assert.ok(Math.abs(ls.b.x - (b0.x + dxp)) < 2, `끌어서 끝점 이동: b0.x=${b0.x.toFixed(1)} → ${ls.b.x.toFixed(1)} (기대 ${(b0.x + dxp).toFixed(1)})`);
    assert.ok(ls.b.y < b0.y - 40, `끌어 올려 끝점 y가 올라감: ${b0.y.toFixed(1)} → ${ls.b.y.toFixed(1)}`);
    assert.ok(Math.abs(ls.b.y - ls.a.y) < 0.3, `수평 근처(±4°)면 수평으로 스냅: dy=${(ls.b.y - ls.a.y).toFixed(2)}`);
    assert.ok(ls.L > Math.hypot(b0.x - a0.x, b0.y - a0.y), '길이 늘어남');
    await shot('03-line-adjusted');
    await endStroke(620 + dxp, 240 + dyp, id);
    ss = await strokes();
    assert.equal(ss.length, 1, '스냅된 선이 저장됨');
    const saved = ss[0];
    assert.deepEqual(Object.keys(saved).sort(), ['color', 'id', 'points', 'tool', 'width'], '기존과 같은 획 스키마(새 필드 없음)');
    assert.equal(saved.tool, 'pen');
    let sl = lineStats(saved.points);
    assert.ok(sl.maxPerp < 0.2 && Math.abs(sl.b.y - sl.a.y) < 0.3, '저장된 선도 반듯');
    assert.ok(saved.points.every(p => typeof p.x === 'number' && typeof p.y === 'number' && typeof p.p === 'number'), '점 형식 {x,y,p}');
    assert.equal(await snapKind(), null, '펜을 떼면 홀드 상태 해제');

    // 1d) Undo / Redo
    await undo();
    assert.equal((await strokes()).length, 0, 'Undo로 스냅 선 사라짐');
    await redo();
    ss = await strokes();
    assert.equal(ss.length, 1, 'Redo로 스냅 선 복구');
    assert.ok(lineStats(ss[0].points).maxPerp < 0.2, 'Redo 후에도 반듯한 선');
    console.log('✓ 직선 스냅 + 드래그 각도 스냅 + Undo/Redo');

    // 2) 원: 스냅 전 → 홀드 → 끌어서 크기 조절
    const circPts = noisyEllipse(220, 470, 82, 82, 46, 0.05);
    await startStroke(circPts); await endStroke(220 + 82, 470);
    assert.equal((await strokes()).length, 1 + 1, '원 자유곡선 저장');
    await shot('04-circle-before');
    await undo();
    assert.equal((await strokes()).length, 1);

    id = await startStroke(circPts);
    await sleep(560);
    assert.equal(await snapKind(), 'circle', '홀드 → 정원 스냅');
    c = await cur();
    let cs = circleStats(c.pts);
    assert.ok(cs.spread < 0.5, `정원: 반지름 편차 ${cs.spread.toFixed(3)}`);
    assert.ok(cs.r > 76 && cs.r < 88, `반지름 ≈ 82 (실제 ${cs.r.toFixed(1)})`);
    await shot('05-circle-snapped');

    // 끌어서 크기 조절: 중심에서 더 멀리 → 비율만큼 커짐
    const cCenter = { x: cs.cx, y: cs.cy }, rBefore = cs.r;
    await pev('pointermove', cCenter.x + rBefore * 1.8, cCenter.y, { pointerId: id });
    await sleep(30);
    c = await cur();
    cs = circleStats(c.pts);
    assert.ok(cs.spread < 0.5, `조절 후에도 정원: 편차 ${cs.spread.toFixed(3)}`);
    assert.ok(Math.abs(cs.r / rBefore - 1.8) < 0.08, `중심 기준 크기 조절 비율 ≈ 1.8 (실제 ${(cs.r / rBefore).toFixed(2)})`);
    await shot('06-circle-resized');
    await endStroke(cCenter.x + rBefore * 1.8, cCenter.y, id);
    ss = await strokes();
    assert.equal(ss.length, 2);
    assert.ok(circleStats(ss[1].points).spread < 0.5, '저장된 원도 정원');
    assert.deepEqual(Object.keys(ss[1]).sort(), ['color', 'id', 'points', 'tool', 'width']);
    console.log('✓ 원 스냅 + 드래그 크기 조절');

    // 3) 타원
    const ellPts = noisyEllipse(600, 470, 125, 60, 52, 0.05);
    await startStroke(ellPts); await endStroke(600 + 125, 470);
    await shot('07-ellipse-before');
    await undo(); assert.equal((await strokes()).length, 2);
    id = await startStroke(ellPts);
    await sleep(560);
    assert.equal(await snapKind(), 'ellipse', '홀드 → 타원 스냅');
    c = await cur();
    let es = ellipseStats(c.pts);
    assert.ok(es.maxErr < 0.01, `타원 매끈: 정규화 편차 ${es.maxErr.toFixed(4)}`);
    assert.ok(Math.abs(es.rx - 125) < 12 && Math.abs(es.ry - 60) < 10, `축 ≈ 125×60 (실제 ${es.rx.toFixed(1)}×${es.ry.toFixed(1)})`);
    await shot('08-ellipse-snapped');
    // 끌어서 타원도 비율 조절
    await pev('pointermove', es.cx + es.w * 0.75, es.cy, { pointerId: id });
    await sleep(30);
    c = await cur(); es = ellipseStats(c.pts);
    assert.ok(es.maxErr < 0.01, '확대 후에도 타원꼴');
    assert.ok(es.w > 300 && es.w / es.h > 1.8 && es.w / es.h < 2.4, `타원 비율 유지한 채 확대 (${es.w.toFixed(0)}×${es.h.toFixed(0)})`);
    await endStroke(es.cx + es.w * 0.75, es.cy, id);
    assert.equal((await strokes()).length, 3);
    console.log('✓ 타원 스냅 + 드래그 크기 조절');

    // 4) 사각형 (뚜렷한 모서리만)
    const rectCorners = [{ x: 100, y: 590 }, { x: 300, y: 590 }, { x: 300, y: 710 }, { x: 100, y: 710 }];
    const rectPts = noisyPoly(rectCorners, 12, 3);
    await startStroke(rectPts); await endStroke(100, 590);
    await shot('09-rect-before');
    await undo(); assert.equal((await strokes()).length, 3);
    id = await startStroke(rectPts);
    await sleep(560);
    assert.equal(await snapKind(), 'poly', '홀드 → 사각형 스냅');
    let sh = await snapShape();
    assert.equal(sh.sub, 'rectangle', '사각형으로 분류');
    assert.equal(sh.verts.length, 4);
    for (const q of rectCorners) assert.ok(sh.verts.some(v => pointNear(v, q, 12)), `모서리 ${q.x},${q.y} 근처`);
    // 직각 확인
    for (let i = 0; i < 4; i++) {
      const pv = sh.verts[(i + 3) % 4], cu = sh.verts[i], nx = sh.verts[(i + 1) % 4];
      const ux = pv.x - cu.x, uy = pv.y - cu.y, vx = nx.x - cu.x, vy = nx.y - cu.y;
      const cosA = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy));
      assert.ok(Math.abs(cosA) < 0.02, `직각 모서리 (cos=${cosA.toFixed(3)})`);
    }
    await shot('10-rect-snapped');
    await endStroke(100, 590, id);
    ss = await strokes();
    assert.equal(ss.length, 4);
    assert.deepEqual(Object.keys(ss[3]).sort(), ['color', 'id', 'points', 'tool', 'width']);
    console.log('✓ 사각형 스냅');

    // 5) 삼각형
    const triCorners = [{ x: 430, y: 590 }, { x: 630, y: 590 }, { x: 530, y: 710 }];
    const triPts = noisyPoly(triCorners, 12, 3);
    await startStroke(triPts); await endStroke(430, 590);
    await shot('11-tri-before');
    await undo(); assert.equal((await strokes()).length, 4);
    id = await startStroke(triPts);
    await sleep(560);
    assert.equal(await snapKind(), 'poly', '홀드 → 삼각형 스냅');
    sh = await snapShape();
    assert.equal(sh.sub, 'triangle', '삼각형으로 분류');
    assert.equal(sh.verts.length, 3);
    for (const q of triCorners) assert.ok(sh.verts.some(v => pointNear(v, q, 12)), `꼭짓점 ${q.x},${q.y} 근처`);
    await shot('12-tri-snapped');
    await endStroke(430, 590, id);
    assert.equal((await strokes()).length, 5);
    console.log('✓ 삼각형 스냅');

    // 6) 오인식 방지 — 짧은 획 / ㄱ자 / 뭉친 낙서 / 홀드 없는 필기
    const baseCount = (await strokes()).length;
    // 6a) 짧은 선(30px) 홀드
    id = await startStroke(noisyLine(700, 150, 730, 150, 8, 1));
    await sleep(560);
    assert.equal(await snapKind(), null, '짧은 획은 절대 스냅 안 됨');
    await endStroke(730, 150, id);
    // 6b) ㄱ자 홀드 (열린 획, 직선성 부족)
    const lShape = [];
    for (let i = 0; i <= 10; i++) lShape.push({ x: 640 + i * 6, y: 600 + (i % 2) });
    for (let i = 1; i <= 10; i++) lShape.push({ x: 700 + (i % 2), y: 600 + i * 8 });
    id = await startStroke(lShape);
    await sleep(560);
    assert.equal(await snapKind(), null, 'ㄱ자 획은 스냅 안 됨');
    await endStroke(700, 680, id);
    // 6c) 뭉친 낙서(닫힌 3갈래 울퉁불퉁) 홀드
    const blob = noisyEllipse(720, 470, 48, 48, 40, 0.05, 3);
    id = await startStroke(blob);
    await sleep(560);
    assert.equal(await snapKind(), null, '울퉁불퉁한 닫힌 낙서는 스냅 안 됨');
    await endStroke(720 + 48, 470, id);
    ss = await strokes();
    assert.equal(ss.length, baseCount + 3, '세 경우 모두 원래 획 그대로 저장');
    for (const st of ss.slice(baseCount)) {
      assert.equal(st.pr, 1, '스냅되지 않았으면 원래 획 그대로(pr 유지 — 스냅된 도형은 pr이 없다)');
      assert.ok(st.points.length < 100, `원래 점 수 유지: ${st.points.length}점`);
    }
    console.log('✓ 오인식 방지 (짧은 획 · ㄱ자 · 뭉친 낙서)');

    // 7) 형광펜: 같은 홀드로 직선 스냅
    const hlPts = noisyLine(120, 760, 420, 760, 30, 6);
    id = await startStroke(hlPts, { tool: 'highlighter' });
    await sleep(560);
    assert.equal(await snapKind(), 'line', '형광펜도 직선 스냅');
    await endStroke(420, 760, id);
    ss = await strokes();
    assert.equal(ss[ss.length - 1].tool, 'highlighter');
    assert.ok(lineStats(ss[ss.length - 1].points).maxPerp < 0.2, '형광펜 스냅 선 반듯');
    console.log('✓ 형광펜 직선 스냅');

    // 8) 마우스도 동작 (pointerType mouse)
    const mPts = noisyLine(120, 820, 400, 820, 24, 5);
    id = await startStroke(mPts, { tool: 'pen', pointerType: 'mouse' });
    await sleep(560);
    assert.equal(await snapKind(), 'line', '마우스도 홀드 스냅');
    await endStroke(400, 820, id);
    console.log('✓ 마우스 홀드 스냅');

    await shot('13-final-page');
    assert.equal(errors.length, 0, 'pageerror/console.error 0건: ' + errors.join(' | '));
    assert.equal(external.length, 0, '바깥(동기화 Worker 등) 요청 0건: ' + external.join(', '));
    console.log(`ALL PASS — pageerror/console.error: 0, external requests: 0, screenshots: ${SHOTS}`);
  } finally {
    await browser.close();
    srv.close();
  }
})().catch(e => { console.error('FAIL:', e && e.stack || e); process.exit(1); });
