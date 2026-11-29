# Outline ink latency regression (2026-11-08)

Run with Node 22+ (no dependencies):

```
node study/outline/tests/ink-latency.cjs
node study/outline/tests/ink-benchmark.cjs
```

Evidence from code: pen input previously waited for requestAnimationFrame. An
already-queued idle save could start after the next pen-down without rechecking
`state.drawing`; IndexedDB completion also unconditionally stringified the whole
notebook into localStorage, even during a new stroke. These are independently
reproducible main-thread interference paths, not a proven diagnosis of a specific
user's device.

The fix submits incremental opaque ink in the input task (including the first
dot), keeps translucent highlighter snapshots frame-batched, cancels stale idle
saves and checks drawing at execution/completion. The canvas requests the browser's
optional desynchronized low-latency mode, with the existing fallback. Lifecycle
saves first commit the captured last stroke, and `pagehide` covers BFCache/mobile
navigation. IndexedDB, data format, sync, page dimensions, text/images, lasso and
undo/redo behavior are otherwise unchanged.

The VM regression harness executes extracted production functions with mocked
canvas/scheduling/storage boundaries. It checks syntax, both save races, idle
cancellation, immediate pen/eraser dispatch, highlighter batching, lifecycle save,
and actual pointercancel stroke/undo commit.

The synthetic benchmark uses 12 pages, 8,400 strokes × 80 points and 12 synthetic
image sources, and deliberately places full-notebook serialization between input
and the next animation frame. One box run: first canvas call 243.59 ms before,
0.19 ms after; 21.1 MB serialization still takes ~250 ms. This measures JS task
ordering only, NOT rasterization, display latency or improvement on the user's
device. The serialization cost has not disappeared, and sync or browser/device
load can still delay an input task that has not started.

Device acceptance (requires a real browser/pen; not run by this code-only harness):
open an existing large notebook without clearing storage, write several short
strokes then a long stroke; pause 2–4 seconds and resume quickly (save race), test
pen/eraser/highlighter, pan/zoom, lasso, text/image placement, undo/redo; write and
immediately background/return/reload and confirm the final stroke and images
survive. Check another device's normal sync behavior. Record actual input-to-ink
latency on that device before declaring the symptom resolved.

## Whole-app follow-up (after user reported the first fix insufficient)

New tests:

```
node study/outline/tests/performance.cjs
node study/outline/tests/main-thread-benchmark.cjs
```

Source-confirmed shared UI-thread work: each encrypted sync encoded the entire
notebook and built its base64 string by concatenating one character per byte;
unchanged five-second auto-polls still decoded/decrypted/parsed/merged all data;
localStorage fallback serialized the whole notebook on the main thread. Screen
background redraws submitted lines for the entire page height despite using a
viewport-size canvas. Pen/eraser submitted a separate stroke() per new segment.
Existing live pen rendering was already independent of historical strokes; the
follow-up does not falsely claim to have removed a per-move full-history redraw.

The optional same-origin worker now handles sync JSON/base64/crypto and normal
fallback JSON. Envelope v1, PBKDF2/AES parameters, IndexedDB schema, keys, union/
tombstone merge rules and manual refresh remain unchanged. Worker load failure
uses the old page path; wrong-password errors propagate. Base64 fallback uses
32KB chunks instead of millions of one-character concatenations. Unchanged quiet
pulls skip decode/merge only if ciphertext, vault, DATA reference and local
updatedAt all match a successful pull. New edits invalidate the shortcut and edits
arriving during encryption queue another push. Lifecycle fallback remains
synchronous, and stale worker fallback output cannot overwrite newer revisions.

Background geometry is clipped to the viewport for screen use; full-page export
retains full geometry. Cached stroke bounds avoid rescanning every historical
point on revisits. Equal-width pen/eraser subpaths are batched without connecting
independent segments or changing their widths; highlighter behavior is unchanged.
A remote apply renders before asynchronous IDB completion, so it cannot discard a
new stroke which started during that wait.

One synthetic Node run, 12 pages, 2400 *distinct* strokes ×80 points plus 12×100KB
image strings:

| Work | Total | Largest main-thread 5ms-heartbeat gap |
| --- | ---: | ---: |
| Original main-thread sync encrypt/base64 | 1379.7ms | 1319.8ms |
| Worker sync encrypt/base64 | 344.8ms | 42.2ms |
| Original main-thread fallback JSON | 77.2ms | 81.4ms |
| Worker fallback JSON | 184.1ms | 56.5ms |

Worker postMessage cloning still blocked 36.8–51.2ms in that run, and worker
fallback has greater total overhead. These are not browser INP or user-device
results. localStorage.setItem, IDB clone, first history scan, remote merge and
browser rasterization can still block and have not been proven fast on the user's
device. Full 120000px lined-page screen background commands fall from 4286 line
segments to 44; grid 5030 to 81. A 100-segment equal-width live batch falls from
100 stroke calls to 1; pressure width changes retain separate batches.

Storage-free browser fixture: `study/outline/tests/perf-fixture.html`. Compare
full-export-clipped versus viewport backgrounds (lined/grid), then run the worker
roundtrip with the animated green dot. It reads production function source but
never loads the app or accesses the user's storage/accounts. Real existing-note
navigation/scroll/write/save/sync checks are still required before asserting the
user's overall lag is resolved.

## Black-page report: staged compatibility repair

The screenshot's Android compositor behavior has NOT been reproduced on this box.
The renderer explicitly fills paper `#fffef8`; no source path intentionally fills
the entire paper black. The newly enabled desynchronized transparent context plus
existing self-copy `globalCompositeOperation='copy'` is a compatibility suspect,
not a proven device diagnosis. The repair removes both accelerated dependencies:
normal alpha Canvas2D and repaint retained strokes on viewport relocation. Worker,
sync and viewport-only background work remain. Scroll can do more redraw work,
which is an intentional correctness-first trade-off. No stored content changes.

`canvas-pixels.cjs` executes actual renderer functions on a native CPU canvas and
checks 36 combinations (37/100/114% zoom, lined/grid/blank, 1/100 sheets, DPR1/2,
scrolled viewport, pen/eraser). These are real raster pixels but NOT browser/GPU
compositing. Dependency is installed outside the repository under
`/workspace/canvas-regression-tools/node_modules/@napi-rs/canvas`.

BEFORE MERGE: open the storage-free `tests/black-page-fixture.html` in a real
browser. Left is the repair, right recreates previous context/self-copy choices.
Check 37%, 100%, 114%, offset0/72000, all backgrounds and repeat redraw. Left paper
must stay cream with blue/black/yellow marks and a transparent eraser cut. Read
context attributes/empty pixel output and take screenshots. A desktop pass does
not establish Android compatibility; if the screenshot symptom remains, further
device investigation is needed. Never clear actual storage as a diagnostic step.

Release decision: the browser could not reach the box HTTP fixture and file URLs
were blocked, so no browser visual verification occurred. The conservative
compatibility rollback is released with the CPU raster/regression checks only;
Android cause and symptom resolution remain unverified. The public fixture after
Pages deployment is available for a subsequent real-browser check.

## Sync fix: tablet ink not reaching the phone (2026-11-11)

Cause (from Cloudflare analytics + KV): the encrypted vault had grown to 19.84 MB,
just under the old Worker's 20,000,000-char PUT limit. Every upload since
2026-11-04 11:30 UTC was rejected (`PUT 413`, zero KV writes since), so new tablet
ink never reached the cloud. The old Worker also buffered 20 MB strings
(`exceededResources` errors), and every 5-second poll downloaded the whole vault.

Fix: envelope v2 = ink coordinates rounded to 0.01 px (only strokes with an id) +
gzip, then AES-GCM (≈ 8× smaller; v1 still readable). The Worker (`sync-worker/`,
deployed as `gkc-notes-sync`) streams GET/PUT, allows 25 MB, stores a revision in KV
metadata, answers `?meta=1` cheaply for unchanged polls, and supports
compare-and-swap (`X-Base-Rev` → 409) so a device that merged an older copy re-reads
and merges instead of overwriting newer ink. Old clients cannot decrypt v2, so they
fail closed (no upload) until refreshed.

```
npm i miniflare@3   # or MINIFLARE_PATH=/path/to/node_modules/miniflare
node study/outline/tests/sync-two-devices.cjs
```

## Lasso picked up erased ink (2026-11-12)

```
node study/outline/tests/lasso-eraser.cjs
```

Report: "지우개로 지우면 뭔 이상한게 올가미로 잡히는데?". The eraser is stored as a
destination-out stroke after the ink, so erased ink still exists in the data. Lasso
selected and outlined it (blue outline of invisible/erased writing, oversized box).
Lasso now computes per-point visibility against later eraser strokes: fully erased
ink is not selectable or outlined, erased parts of a stroke are not outlined or
counted in the box, and erasers move only with ink they actually cut. Stored
strokes/sync data are unchanged. The test fails on the previous version.

### Follow-up: moved ink got erased (2026-11-12)

Report: "올가미로 필기 가져오면 지우개 영향 때문에 필기가 삭제됌". Moved ink kept its old
z-order, so eraser strokes drawn later anywhere (e.g. an old erase at the destination)
cut it, and erase strokes carried with the selection cut other writing at the
destination. Now erasers are never selected; on the first move (and on copy) the
selected ink is replaced by its visible pieces only (new ids, originals tombstoned
via setStrokes, erasers stay put) placed on top, so it arrives intact and erased
parts don't come back. Undo/pinch-cancel restore the original page snapshot.
Data format unchanged. Cases 7–11 of lasso-eraser.cjs fail on the PR19 version.

## PDF 넣기 (2026-11-14)

```
node study/outline/tests/pdf-insert.cjs            # logic: ranges, placement, size limits
node study/outline/tests/pdf-insert-browser.cjs    # headless Chrome + vendored pdf.js (needs puppeteer-core, pdf-lib)
MINIFLARE_PATH=... node study/outline/tests/sync-two-devices.cjs   # step 9: 30 PDF pages + ink sync
```

"📄＋ PDF" renders chosen pages on the device with vendored pdf.js 3.11.174 (legacy
build, `vendor/pdfjs-3.11.174/`, loaded only when used; the PDF itself is never
uploaded). Each page becomes an ordinary image (same data as 🖼 photos: JPEG q0.72,
1200px wide = 1.5× the 800px page) on its own new sheet below existing content, so
pen/highlighter/eraser/lasso behave exactly as on photos (eraser cuts ink only).
Max 30 pages per insert. When sync is on, the upload size is estimated (last
payload + new image data; verified within ~1% by the sync test): over 20 MB asks
for confirmation, over the 25 MB limit refuses. Data format unchanged.

## 목차/세부목차 순서 바꾸기 on touch (2026-11-14)

```
node study/outline/tests/reorder-browser.cjs   # headless Chrome, real touch events (needs puppeteer-core)
```

Old reorder used HTML5 drag-and-drop (`draggable`), which Android touch never fires.
Now the ⋮⋮ handle uses pointer events (touch/pen/mouse, `touch-action:none` so the page
doesn't scroll), rows swap live and numbers update, the list auto-scrolls at the
screen edge; tapping ⋮⋮ shows ▲▼ buttons as a fallback. The dragged row is never
moved in the DOM (that drops pointer capture). Reorders set `ordAt` on the parent
(notebook / 목차); merge applies the side with the newer `ordAt` and counts it as a
change so it is pushed/applied (sync-two-devices step 10). The test fails on the old version.

## Sync status flapping (2026-11-14)

```
node study/outline/tests/sync-flap.cjs   # real Worker in Miniflare + injected blips/hangs/413
```

Report: "동기화 중" and "오프라인 · 나중에 동기화" kept alternating. Cause: any waiting upload
(every edit, a retry after a dropped request, or a conflict retry) was labelled
"오프라인(나중에 올라감)" even while online, so writing flipped 오프라인 → 동기화 중 → … .
Failed requests (Cloudflare analytics: no Worker errors, but clientDisconnected /
responseStreamDisconnected and up to ~84 s wall time on large payloads) had no retry
and no time limit, and auto-checks could overlap uploads. Now: pending/uploading is one
steady "동기화 중…"; "오프라인" only when navigator.onLine is false; network blips,
timeouts, 5xx/429 retry with backoff (2 s → 60 s) and after 3 failures show one steady
"연결이 불안정해요 · 다시 시도 중"; real errors (413, wrong password) stay visible without a
retry loop; requests have time limits; uploads and checks never run concurrently.
Local data is never dropped (still marked for upload). The test fails on the previous version.

## 포스트잇 (sticky notes)

```
node study/outline/tests/sticky-browser.cjs        # headless Chrome, touch emulation
node study/outline/tests/sync-two-devices.cjs      # step 11: notes across devices
```

Toolbar "🗒 포스트잇" puts a note in the middle of the visible sheet. Tap it to type; drag the
top bar to move (touch or pen); drag the bottom-right corner to resize; 🎨 cycles 5 colours;
➖ folds it into a small icon (tap the icon to open, drag it to move); ✕ deletes (asks first
if it has text). Notes live on `page.notes = [{id,x,y,w,h,c,t,f,u}]` in sheet coordinates,
on their own layer above ink and below the lasso, so pen/eraser/lasso/PDF pages are not
changed; a pen stroke started on a note does not draw. Undo covers add/move/delete.
Sync: notes are merged per id, the most recently edited copy (`u`) wins, deletions are
`page.delN` tombstones so a deleted note does not come back. Older app versions keep the
`notes` field when they merge and save (checked against the PR #22 version).

## 포스트잇 필기 (ink on sticky notes)

```
node study/outline/tests/note-ink-browser.cjs      # headless Chrome, real stylus events via CDP + touch
node study/outline/tests/sync-two-devices.cjs      # step 12: note ink across devices
```

With 펜 / 형광펜 / 지우개 selected, a stylus on a note writes on the note itself. A finger tap
types (keyboard opens), a finger drag scrolls the sheet; in 손가락: 쓰기 the finger draws too, and
⌨️ 자판 mode always types. Note ink is stored on the note, `note.k` (same stroke shape as sheet
ink, coordinates relative to the note below its bar), so it moves, folds and is deleted with the
note; resizing keeps the ink in place and the note edge clips it. The note eraser only erases
note ink (its own canvas). Undo/redo work per stroke. Sync: ink is unioned per stroke id from both
devices (concurrent writing on the same note is kept), strokes removed by undo become `note.dk`
tombstones; position/size/colour/text still follow the newest edit. Older app versions keep `k`
(checked against the PR #28 version). PNG export draws note ink.

## 도구줄 글자 (toolbar labels)

```
node study/outline/tests/toolbar-labels-browser.cjs   # headless Chrome: phone / tablet / landscape
```

Labelled toolbar buttons (지우개·올가미·이미지·선택·PDF·포스트잇·종이) used a fixed 36px box, so their text
wrapped onto two lines and the icon/text were clipped. They now show the icon above a one-line name
(`.tool-btn.lbl`), width grows to fit. Draw-toolbar buttons get `touch-action: manipulation` so fast
repeated taps (e.g. ↩) are not eaten by double-tap zoom; the toolbar still scrolls sideways. No data,
sync, tool behaviour or storage change.

## Reopen a note at the last viewed position (2026-11-17)

```
node study/outline/tests/view-position-browser.cjs
```

Opening a 세부목차 used to keep the scroll offset of the previously open note (so note B
opened somewhere in the middle after reading the end of note A) and always forgot where you
were after an app restart. The vertical position (page coordinates, zoom-independent) is now
kept per note in a separate device-local key `gkc-outline-viewpos-v1` (max 300 notes, oldest
trimmed); notes never opened before start at the top. Notebook data, IndexedDB/localStorage
notebook storage and sync payloads are untouched; a sync re-render does not move the view.

## 분홍 형광펜 (pink highlighter)

```
node study/outline/tests/pink-highlighter-browser.cjs   # headless Chrome, touch pick + stylus strokes
```

A second highlighter button (`data-color="#f472b6"`, 분홍 형광펜) right after the yellow one. It is the
same `highlighter` tool with another colour, so it has the same 40% translucency and works on paper
and on sticky notes, with undo/redo and sync (sync-two-devices step 13). The toolbar now
highlights the highlighter button that matches the current colour. No data format change.

## 기기 연결 (device linking — QR / code instead of typing the password)

```
node study/outline/tests/device-link.cjs     # real Worker (Durable Object LinkRoom) in Miniflare, VM devices
node study/outline/tests/link-browser.cjs    # headless Chrome ×3, fake camera plays the QR, touch only
```

동기화 → (connected device) **QR·코드 보여주기** shows a 10-character code (alphabet without 0/O/1/I,
50 bits) and a QR of `…/study/outline/#link=CODE`. On the new device: 동기화 → **📷 QR 찍기**
(BarcodeDetector, or the vendored jsQR on iOS Safari) or type the code → **코드로 연결**; opening the QR
with the phone's camera app fills the code too. PBKDF2-SHA256(code, 200k) → 32-byte slot id + AES-GCM
key. The connected device uploads only `{iv, ct}` (its sync secret encrypted with that key) to
`POST /link/<slot>`; the new device claims it once (`POST /link/<slot>/claim`, the Worker drops the
ciphertext), decrypts locally and runs the normal password connect (same merge rules/prompts). The
Worker never sees the code, key or password; guessing the code from the slot id needs 2^50 PBKDF2 runs.
Codes expire after 10 minutes, are single-use (atomic in one Durable Object), closing the window
cancels the code, and per IP: 20 codes/hour, 12 failed claims/10 min. The password path and the vault
format/KV keys are unchanged; QR libs (vendor/qr) load only on the linking screens.

## 기준 기기 (which notes win when linking a device that already has notes)

```
node study/outline/tests/device-link.cjs     # step 12: merge / remote / local, cancel, backup failure, 되살리기
node study/outline/tests/link-browser.cjs    # 3-way choice by touch, confirm, backup list, restore
```

After the code/QR is accepted, a new device that already has its own (different) notes asks:
**🔀 둘 다 합치기** (recommended, union — nothing deleted), **☁️ 연결된 기기 노트로 맞추기** (this
device takes the cloud notes) or **📱 이 기기 노트로 맞추기** (every device ends with this device's
notes: items only the cloud has get the normal deletion markers). The two replacing choices show a
confirm saying what will be replaced; declining returns to the choice, 취소 changes nothing. Before
anything changes, the device's own notes — and for "이 기기 노트로" also the cloud copy — are saved
as a local backup (IndexedDB `link-backups`, last 5); if that fails nothing is changed. 동기화 →
**🗂 연결 전 백업** lists them with ⬇ 파일 저장 (JSON, same as the normal backup file) and **되살리기**,
which only adds back items that are missing now (fresh ids, so deletion markers cannot hide them
again) and backs up the current notes first. An empty new device links without a question, as
before. Server, encryption, Worker and data format are unchanged; the password path is unchanged.

## App starts with existing notes (2026-11-19 outage guard)

```
node study/outline/tests/startup-existing-data-browser.cjs
```

On 2026-11-19 20:29 KST three direct commits on main (not PR #38) replaced `study/outline/index.html`
with a one-line placeholder (`$(cat /tmp/outline-patched.html)` → `<!-- pen recognition improved -->`),
so the app had no code and did not start; no script ran, so stored notes were not touched. The file was
restored from the PR #38 merge (1967308). This test fails if index.html is not the whole app, and checks
that the current app starts without errors on a phone that already has notes saved by PR #37 (ffad710)
and PR #38 (1967308, incl. 연결 전 백업): notes load unchanged, sticky note + ink render, IndexedDB
copy is not reset.

## 지우개 and 필기 획수 (2026-11-19)

```
node study/outline/tests/eraser-count-browser.cjs
```

The eraser is stored as its own stroke (drawn with destination-out), and the list counted every stored
stroke, so each eraser pass added 1 to "필기 N획". Now the count is the number of ink strokes that are
still visible (eraser passes and fully erased ink don't count; a partly erased stroke counts once).
New eraser passes also stop leaving invisible junk: ink they erase completely is removed (with a `del`
tombstone, same format as before, so other devices and old versions drop it too), older passes that
then touch no ink are removed, and a pass over empty paper is not stored. Old data is not rewritten
just by opening it. The test draws, erases fully/partly/over nothing, checks the label and stored
strokes, undo/redo, and that PR38 (1967308) still opens the data.

## 과목 → 수준 → 카테고리 (PR41)

```
node study/outline/tests/subject-level-browser.cjs
MINIFLARE_PATH=… node study/outline/tests/subject-level-sync.cjs
```

Data (additive; older apps ignore it and keep listing every category):
`DATA.subjects = [{ id, title, u, ordAt, levels: [{ id, title, u }] }]`, `DATA.subjOrdAt`, and on a
category `sl = { s, l, st, lt, at }` (st/lt = title copies used only if the registry entry got lost).
A category without `sl`, or whose 과목/수준 is gone, is shown under 미분류 (fixed ids `subj-default` /
`lvl-default`, so two devices never create two). Deleted 과목/수준 use the shared `delIds` tombstones.
Merge: newer `u` wins a title, levels/subjects union by id, order by `ordAt`/`subjOrdAt`, a category's
place by `sl.at`; a copy without `sl` (older app) never clears it. First start of the new app on a
device with notes: automatic local backup (동기화 → 연결 전 백업, kind `migrate`), then only the 미분류
registry entry is added — categories are not rewritten. Deleting a 과목/수준 that holds any 노트 is
refused; an empty one is deleted after a confirm with 되돌리기 (fresh ids).
The browser test migrates PR38/PR40 data, does touch CRUD/move/breadcrumbs/delete safety and has the
PR40 app open and edit the new data. The sync test runs new and PR40 sync code against the real Worker,
including an old device with a stale copy whose merge drops the new fields (the new app restores them).

## 홈 통합 빠른 검색 + 목차 암기 가리기 (2026-11-21)

```
node study/outline/tests/home-search-tree-blind-browser.cjs   # headless Chrome, desktop 1280x800 + phone 390x844
SHOT_DIR=/path node study/outline/tests/home-search-tree-blind-browser.cjs   # + 화면 캡처(검색/가리기, desktop·mobile)
```

홈의 `.masthead`와 과목 목록 사이에 모노톤 검색창(`#home-search`, 지우기 버튼 `#home-search-clear`,
`Ctrl K` 힌트)이 들어간다. 검색어가 비어 있으면 기존 `#subj-list`·`.section-head`가 그대로 보이고,
입력하면 그 둘을 접고 `#home-search-results`에 과목·수준·노트·목차·세부목차 이름을 대소문자 구분 없이
부분 일치로 보여준다(경로 `과목 › 수준 › 노트 › 목차`와 결과 개수, 최대 60개, 일치 부분 강조). 결과를
누르면 그 항목의 `state`(과목/수준/노트/목차 id)를 채운 뒤 `goLevels`·`goCats`·`goMokcha`·`goSebu`·
세부목차는 `goDraw`로 이동하고 검색창은 비운다(뒤로 가기 경로도 그대로 동작). 데스크톱에서는 홈에서
`Ctrl/⌘+K`(또는 `/`)로 검색창에 포커스, `Esc`로 검색어를 지운다(입력 중인 다른 칸에서는 가로채지 않음).

`#view-tree` 상단 오른쪽 `#btn-tree-blind`(암기 가리기)는 세부목차 제목만 가림막+블러로 가려 대목차만
보고 떠올리게 한다. 가려진 행을 탭하면 그 항목만 답이 드러나고 다시 탭하면 가려지며, 오른쪽 `열기`
버튼(가리기 중에만 보임)으로 필기 페이지에 들어간다. 평소(가리기 꺼짐)에는 기존처럼 행 클릭 한 번에
바로 필기로 간다. 모드는 이 탭 세션 안에서만 유지되고(새로고침하면 꺼짐) 노트 데이터·IndexedDB·
localStorage 키·동기화 payload에 아무것도 저장하지 않는다 — 검색과 가리기 모두 메모리 조회/UI 상태뿐이다.
The test builds sample 과목/수준/노트/목차/세부목차 (same sebu title under two places), types and taps real
rows, walks the back path, checks Ctrl/⌘+K·`/`·Esc·clear, no-match, empty-query restore, overflow and
console errors on both viewports, then checks blind toggle, per-row reveal, 열기, normal one-click open,
mode memory, and that `DATA`/device keys are unchanged.

## 두 손가락 탭 실행취소 제거 + 필기감 (2026-11-29)

```
CHROME=/path/to/chrome node study/outline/tests/two-finger-tap-no-undo-browser.cjs
CHROME=/path/to/chrome node study/outline/tests/pen-feel-browser.cjs
```

두 손가락 탭 실행취소(`TWO_TAP_MS`, `twoTap`, `onTwoTapTouch*`, `twoTapCheckMove`)를 완전히 지웠다.
실수로 두 손가락이 닿기만 해도 획이 사라지던 문제 때문이다. 실행취소는 상단 ↩ 버튼과
`Ctrl/⌘+Z`(다시실행 `Ctrl/⌘+Shift+Z`, `Ctrl+Y`)만 남는다. 핀치 확대/축소와 한 손가락 팬은
그대로다. 테스트는 2·3손가락 탭, 늦게 닿는 두 번째 손가락, 길게 누르기, 손가락 쓰기 모드에서
획 수가 변하지 않고 토스트도 뜨지 않음을 확인하고, 같은 화면에서 핀치 확대·↩ 버튼·`Ctrl+Z`가
여전히 동작하는지, 새로고침 뒤 데이터가 남는지 본다.

필기감 쪽 변경(저장 형식은 그대로 — `strokes[].points[{x,y,p,t}]`, `pr` 플래그만 그대로 쓴다):

- 손떨림 보정 α를 고정 0.42에서 **속도 적응형**으로. 최근 4샘플의 순 이동량(창 이동)으로 속도를
  재서 α = 0.42 + 0.05×속도 (상한 0.9). 샘플 간 거리가 아니라 창 순이동을 쓰므로 제자리에서
  떨리는 펜은 여전히 느리게 판정된다. 빠른 획은 손끝을 따라가 잉크가 뒤처지지 않고, 느린 획은
  예전처럼 부드럽다.
- 시작점 stale 판정을 보정된 점이 아니라 **raw 이동 거리(60px)** 기준으로 바꿨다. 보정이 점 간격을
  줄여 주기 때문에 보정 거리로 판정하면 빠른 필기가 stale로 오판되어 획이 시작 지점으로 되감겼다
  (고정 α 0.42에서 25px는 raw로 약 60px에 해당해 실제 감도는 그대로다).
- 필압 폭 범위 0.72~1.28 → 0.68~1.32, 필압 EMA 0.3 → 0.35, 첫 점(도트)도 필압 폭으로.
- 획을 긋는 동안 `#page-stage` rect를 한 번만 읽어 샘플마다 layout을 읽지 않는다.
- `desynchronized` 캔버스는 다시 넣지 않았다(2026-11-08 안드로이드 검은 화면 수정 `2ff9d03`).
- `pointerrawupdate` 도 넣지 않았다: 헤드리스 CDP 검증에서 raw 샘플을 개별 이벤트로 듣는 순간
  `pointermove`의 coalesced 샘플이 줄어 획 점 수가 26 → 12로 떨어졌다(입력 해상도 손실 위험).

`pen-feel-browser.cjs`는 필압 램프가 `p`와 폭으로 살아나는지, 빠른 획의 끝이 손끝에서 8px 안에
오는지(고정 α면 ~28px), 느린 떨림이 눌리는지, 20px 간격 샘플이 하나도 버려지지 않는지, 형광펜·
지우개·↩·`Ctrl+Z`·재로드 뒤 그림 일치, 예전 형식(`pr`·`p` 없는) 획 렌더링, pageerror 0건을 본다.
이 검증은 헤드리스 Chromium의 합성/CDP 펜 입력 기준이고, 실기기(안드로이드 태블릿 + S펜)의
체감 지연은 여전히 실기기 확인이 필요하다.
