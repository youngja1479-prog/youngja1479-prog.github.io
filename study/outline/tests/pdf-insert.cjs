// PDF 넣기 logic (no browser): page-range parsing, sheet placement, 200-page cap, per-page blob guard.
// Production functions from index.html with a mocked pdf.js; real rendering is in pdf-insert-browser.cjs.
const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const script = fs.readFileSync(__dirname + '/../index.html', 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
new vm.Script(script);
function fn(n) { const a = script.indexOf((script.includes('async function ' + n + '(') ? 'async ' : '') + 'function ' + n + '('); assert(a >= 0, n); return script.slice(a, script.indexOf('\n}', a) + 2); }
const constBlock = script.slice(script.indexOf('const PDFJS_DIR'), script.indexOf('let pdfjsPromise'));
function setup({ vault = 'v', answer = '', pageBytes = 250000, numPages = 5 } = {}) {
  const sebu = { pageHeight: 1200, pages: [{ strokes: [{ tool: 'pen', points: [{ x: 1, y: 300 }] }, { tool: 'eraser', points: [{ x: 1, y: 5000 }] }], texts: [], images: [] }] };
  const c = { toasts: [], confirms: [], prompts: [], saves: 0, Math, Array, Set, String, Uint8Array, Promise, Object, Number,
    PAGE_W: 800, SHEET_H: 1200, syncVaultId: vault, CSS_H: 1200, DATA: {},
    getSebu: () => sebu, getStrokes: () => sebu.pages[0].strokes, getTexts: () => sebu.pages[0].texts, getImages: () => sebu.pages[0].images, getNotes: () => sebu.pages[0].notes || [],
    uid: (() => { let i = 0; return () => 'u' + (++i); })(), toast(t) { c.toasts.push(t); }, pushImgUndo() { c.undo = true; },
    scheduleSave() { c.saves++; }, resizeCanvas() {}, redrawAll() {}, updateGuideOverlay() {}, renderTextLayer() {}, renderImages() {},
    wrap: () => ({}), $: () => ({ getBoundingClientRect: () => ({ height: 1 }) }), freeCanvas() {},
    window: { prompt: (m, d) => { c.prompts.push([m, d]); return answer; }, confirm: m => { c.confirms.push(m); return confirmOk; } },
    document: { createElement: () => ({ getContext: () => ({ fillRect() {} }), toDataURL: () => 'data:image/jpeg;base64,' + 'A'.repeat(pageBytes) }) },
    loadPdfJs: async () => ({ getDocument: () => ({ promise: Promise.resolve({ numPages, destroy() {},
      getPage: async n => ({ getViewport: ({ scale }) => (n === 3 ? { width: 842 * scale, height: 595 * scale } : { width: 595 * scale, height: 842 * scale }),
        render: () => ({ promise: Promise.resolve() }), cleanup() {} }) }) }) }),
    sebu };
  vm.createContext(c);
  vm.runInContext(constBlock + 'let pdfBusy = false; const fmtMB = b => (b / 1048576).toFixed(1);\n' +
    ['parsePdfPages', 'pdfPageBox', 'pdfStartY', 'renderPdfPage', 'insertPdfFile'].map(fn).join('\n'), c);
  return c;
}
const file = { arrayBuffer: async () => new ArrayBuffer(8) };
(async () => {
  let c = setup();
  assert.deepEqual([...c.parsePdfPages('', 3)], [1, 2, 3]);
  assert.deepEqual([...c.parsePdfPages('전체', 2)], [1, 2]);
  assert.deepEqual([...c.parsePdfPages('1-3, 5 ,7~8', 9)], [1, 2, 3, 5, 7, 8]);
  assert.deepEqual([...c.parsePdfPages('4-2', 5)], [2, 3, 4]);
  assert.equal(c.parsePdfPages('0', 5), null); assert.equal(c.parsePdfPages('6', 5), null); assert.equal(c.parsePdfPages('a', 5), null);
  assert.deepEqual(JSON.parse(JSON.stringify(c.pdfPageBox(595, 842))), { w: 800, h: 1132, x: 0, dy: 34 });
  const land = c.pdfPageBox(842, 595); assert.equal(land.w, 800); assert(land.h < 600);
  const tall = c.pdfPageBox(300, 1000); assert.equal(tall.h, 1200); assert(tall.w < 800 && tall.x > 0);
  // normal insert: below existing ink (eraser ignored), one page per sheet
  await c.insertPdfFile(file);
  let im = c.sebu.pages[0].images;
  assert.equal(im.length, 5); assert.equal(im[0].y, 1200 + 34); assert.equal(im[4].y, 1200 * 5 + 34); assert.equal(c.sebu.pageHeight, 7200);
  assert(c.undo && c.saves === 1); assert.match(c.toasts.pop(), /PDF 5쪽을 넣었어요/);
  // a 포스트잇 lower on the sheet counts as content: PDF starts on the next sheet below it
  c = setup(); c.sebu.pages[0].notes = [{ id: 'n', x: 10, y: 2000, w: 200, h: 150 }]; await c.insertPdfFile(file);
  assert.equal(c.sebu.pages[0].images[0].y, 2400 + 34);
  // >200 pages: prompt proposes 1-200 and refuses more
  c = setup({ numPages: 220, answer: '1-220' }); await c.insertPdfFile(file);
  assert.equal(c.prompts[0][1], '1-200'); assert.match(c.toasts.pop(), /최대 200쪽/); assert.equal(c.sebu.pages[0].images.length, 0);
  // 40 pages ≈ 28 MB of images are no longer blocked or confirmed: each page is its own blob
  c = setup({ numPages: 40, pageBytes: 700000 }); await c.insertPdfFile(file);
  assert.equal(c.sebu.pages[0].images.length, 40); assert.equal(c.confirms.length, 0);
  assert.match(c.toasts.pop(), /PDF 40쪽을 넣었어요/);
  // a single page over ~25 MB is refused before anything is added
  c = setup({ pageBytes: 24 * 1024 * 1024 }); await c.insertPdfFile(file);
  assert.match(c.toasts.pop(), /그림이 너무 커서 넣을 수 없어요/); assert.equal(c.sebu.pages[0].images.length, 0);
  // no sync connected: same behavior (still no total cap)
  c = setup({ vault: null, numPages: 40, pageBytes: 700000 }); await c.insertPdfFile(file);
  assert.equal(c.sebu.pages[0].images.length, 40);
  // 413 now names the single-image 25 MB limit
  assert(script.includes("if (/\\b413\\b/.test(msg)) return '한 장이 25MB를 넘어 못 올렸어요 — 이미지를 줄여 주세요'"));
  console.log('PASS: page ranges, A4/landscape/tall fit, one page per sheet below content, 200-page cap, 28 MB multi-page insert allowed, single-page >25MB refused, 413 message updated');
})().catch(e => { console.error(e); process.exitCode = 1; });
