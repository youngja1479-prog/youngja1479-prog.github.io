/* =====================================================================
   《커피&인절미 Maker》 앱 — 맵 에디터 · 코스 월드 · 업로드 · 플레이 제어
   ===================================================================== */
(function () {
  "use strict";

  const API = "https://gkc-games-world.youngja1479.workers.dev";
  const API_TIMEOUT = 10000;
  const EDIT_W = 40;
  const EDIT_H = 12;
  const CELL = 30;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.prototype.slice.call(document.querySelectorAll(s));
  const LS = {
    get(k, d) {
      try {
        const v = localStorage.getItem(k);
        return v == null ? d : v;
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v);
      } catch (e) {}
    },
  };

  const TILES = [
    { c: "#", emoji: "🟩", name: "잔디", color: "#79c96b", solid: true },
    { c: "D", emoji: "🟫", name: "흙", color: "#96602f", solid: true },
    { c: "B", emoji: "📦", name: "박스", color: "#e0b062", solid: true },
    { c: "^", emoji: "🔻", name: "가시", color: "#cdd6e6" },
    { c: "J", emoji: "🟨", name: "점프대", color: "#f6d34a" },
    { c: "C", emoji: "🥣", name: "사료", color: "#e29a4a" },
    { c: "E", emoji: "🤖", name: "청소기", color: "#4a5570" },
    { c: "S", emoji: "🐾", name: "시작", color: "#ffd7b0" },
    { c: "G", emoji: "🚩", name: "깃발", color: "#ffd95e" },
    { c: "F", emoji: "🧱", name: "무너발판", color: "#b9a98a", solid: true },
    { c: "V", emoji: "⏩", name: "대시패드", color: "#3fb6e8" },
    { c: "R", emoji: "🔥", name: "파이어바", color: "#ff7a1a" },
  ];

  const S = {
    tab: "make",
    char: LS.get("gkc_maker_char", "coffee") === "injeolmi" ? "injeolmi" : "coffee",
    theme: parseInt(LS.get("gkc_maker_theme", "0"), 10) || 0,
    tool: "brush",
    tile: "#",
    rows: null,
    cleared: false,
    clearedMs: 0,
    nick: LS.get("gkc_maker_nick", "GKC"),
    difficulty: "normal",
    sort: "new",
    courses: [],
    game: null,
    play: null, // {mode:'test'|'online', course, won, sentAttempt, startAt}
    busy: false,
  };

  /* ------------------------------------------------------------------ 유틸 */
  function defaultRows() {
    const rows = MK.blankRows(EDIT_W, EDIT_H).map((r) => r.split(""));
    for (let y = 10; y < EDIT_H; y++) for (let x = 0; x < EDIT_W; x++) rows[y][x] = "#";
    rows[9][1] = "S";
    rows[9][38] = "G";
    return rows.map((r) => r.join(""));
  }

  function fmtTime(ms) {
    if (!ms) return "—";
    const total = ms / 1000;
    if (total < 60) return total.toFixed(2) + "초";
    const m = Math.floor(total / 60);
    const s = total - m * 60;
    return m + ":" + (s < 10 ? "0" : "") + s.toFixed(1);
  }

  let toastTimer = 0;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => (el.hidden = true), 260);
    }, 1900);
  }

  let sheetDismiss = null; // 시트를 닫을 때 실행할 동작(없으면 그냥 닫기)
  function openSheet(html, opts) {
    const ov = $("#overlay");
    $("#sheet").innerHTML = html;
    ov.hidden = false;
    sheetDismiss = opts && typeof opts.onDismiss === "function" ? opts.onDismiss : null;
    // 시트마다 새로 생기는 [data-close] 요소에 닫기 동작을 자동으로 물린다
    $$("#sheet [data-close]").forEach((b) =>
      b.addEventListener("click", (e) => {
        e.preventDefault();
        dismissSheet();
      })
    );
    return $("#sheet");
  }
  function closeSheet() {
    sheetDismiss = null;
    $("#overlay").hidden = true;
    $("#sheet").innerHTML = "";
  }
  // 배경(시트 바깥) 터치·[data-close] 공통 닫기 경로
  function dismissSheet() {
    const fn = sheetDismiss;
    sheetDismiss = null;
    if (fn) fn();
    else closeSheet();
  }
  $("#overlay").addEventListener("click", (e) => {
    if (e.target !== e.currentTarget) return; // 시트 안쪽 터치는 무시
    dismissSheet();
  });

  async function api(path, opts) {
    const o = Object.assign({ headers: { "Content-Type": "application/json" } }, opts || {});
    // 네트워크가 늦거나 끊겨도 무한 대기하지 않게 10초 타임아웃을 건다
    // (타임아웃이 없으면 코스 카드를 눌렀을 때 S.busy 가 영구히 잠겨 모든 클릭이 먹통이 됨)
    let timer = 0;
    if (typeof AbortController === "function" && !o.signal) {
      const ctrl = new AbortController();
      o.signal = ctrl.signal;
      timer = setTimeout(() => {
        try {
          ctrl.abort();
        } catch (e) {}
      }, API_TIMEOUT);
    }
    let res;
    try {
      res = await fetch(API + path, o);
    } catch (err) {
      if (err && err.name === "AbortError") throw new Error("응답이 없어요(10초 초과)");
      throw err;
    } finally {
      clearTimeout(timer);
    }
    let body = null;
    try {
      body = await res.json();
    } catch (e) {}
    if (!res.ok || !body || body.ok === false) {
      const msg = (body && body.error) || "HTTP " + res.status;
      throw new Error(msg);
    }
    return body;
  }

  /* ---- 비활성 모양은 유지하되 클릭은 막지 않는다 --------------------------
     네이티브 disabled 를 쓰면 브라우저가 클릭 이벤트를 삼켜서
     "먼저 골인해 주세요" 같은 안내 토스트조차 뜨지 않는다(먹통 버튼).
     그래서 aria-disabled + .is-disabled 클래스로 스타일만 바꾼다. */
  function setSoftDisabled(el, off) {
    if (!el) return;
    if (off) {
      el.setAttribute("aria-disabled", "true");
      el.classList.add("is-disabled");
    } else {
      el.removeAttribute("aria-disabled");
      el.classList.remove("is-disabled");
    }
  }

  /* ------------------------------------------------------------------ 탭 */
  function setTab(tab) {
    S.tab = tab;
    $$(".tab").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    $$(".pane").forEach((p) => p.classList.toggle("on", p.id === "pane-" + tab));
    if (tab === "world") loadCourses();
  }
  $$(".tab").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

  /* ------------------------------------------------------------------ 에디터 */
  const edCanvas = $("#edCanvas");
  const edCtx = edCanvas.getContext("2d");
  const edScroll = $("#edScroll");
  let edDpr = 1;

  function setupEditorCanvas() {
    edDpr = Math.min(window.devicePixelRatio || 1, 2.5);
    edCanvas.width = EDIT_W * CELL * edDpr;
    edCanvas.height = EDIT_H * CELL * edDpr;
    edCanvas.style.width = EDIT_W * CELL + "px";
    edCanvas.style.height = EDIT_H * CELL + "px";
    edCtx.setTransform(edDpr, 0, 0, edDpr, 0, 0);
  }

  const tileOf = (c) => TILES.find((t) => t.c === c);

  let edTiles = null;
  let edTileTheme = -1;

  function drawEditor() {
    const ctx = edCtx;
    const W = EDIT_W * CELL;
    const H = EDIT_H * CELL;
    const th = MK.THEMES[S.theme] || MK.THEMES[0];
    if (!edTiles || edTileTheme !== S.theme) {
      edTiles = MK.buildTiles(S.theme);
      edTileTheme = S.theme;
    }
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, th.sky[0]);
    sky.addColorStop(1, th.sky[1]);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    for (let y = 0; y < EDIT_H; y++) {
      const row = S.rows[y];
      for (let x = 0; x < EDIT_W; x++) {
        const c = row[x];
        if (c === "." || !c) continue;
        const px = x * CELL;
        const py = y * CELL;
        const t = tileOf(c);
        if (!t) continue;
        if (c === "#") {
          const above = y > 0 ? S.rows[y - 1][x] : ".";
          const img = y === 0 || above === "." ? edTiles.top : edTiles.fill[(x + y) & 1];
          ctx.drawImage(img, px, py, CELL, CELL);
        } else if (c === "D") {
          ctx.drawImage(edTiles.fill[(x + y) & 1], px, py, CELL, CELL);
        } else if (c === "B") {
          ctx.drawImage(edTiles.brick, px, py, CELL, CELL);
        } else if (c === "^") {
          ctx.drawImage(edTiles.spike, px, py, CELL, CELL);
        } else {
          if (c === "J") {
            ctx.fillStyle = "#ffe066";
            roundRect(ctx, px + 2, py + 9, CELL - 4, CELL - 12, 6);
            ctx.fill();
            ctx.strokeStyle = "#d8ab1f";
            ctx.lineWidth = 1.4;
            roundRect(ctx, px + 2, py + 9, CELL - 4, CELL - 12, 6);
            ctx.stroke();
          } else if (c === "V") {
            ctx.fillStyle = "#3fb6e8";
            roundRect(ctx, px + 2, py + 10, CELL - 4, CELL - 12, 5);
            ctx.fill();
          } else if (c === "F") {
            ctx.fillStyle = "#b9a98a";
            roundRect(ctx, px + 1, py + 1, CELL - 2, CELL - 2, 4);
            ctx.fill();
            ctx.strokeStyle = "#7d6f58";
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(px + 8, py + 2);
            ctx.lineTo(px + 13, py + 14);
            ctx.lineTo(px + 7, py + CELL - 3);
            ctx.stroke();
          } else if (c === "R") {
            ctx.fillStyle = "#3a3446";
            ctx.beginPath();
            ctx.arc(px + CELL / 2, py + CELL / 2, 7, 0, Math.PI * 2);
            ctx.fill();
          } else if (c === "G") {
            ctx.fillStyle = "#e8e8f0";
            ctx.fillRect(px + CELL / 2 - 1.5, py + 4, 3, CELL - 8);
            ctx.fillStyle = "#ff5a5a";
            ctx.beginPath();
            ctx.moveTo(px + CELL / 2, py + 5);
            ctx.lineTo(px + CELL - 4, py + 11);
            ctx.lineTo(px + CELL / 2, py + 17);
            ctx.closePath();
            ctx.fill();
          }
          ctx.font = "14px system-ui, Apple Color Emoji, Segoe UI Emoji";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(t.emoji, px + CELL / 2, py + CELL / 2 - (c === "J" || c === "V" ? 3 : 0));
        }
        if (c === "S" || c === "G") {
          ctx.strokeStyle = c === "S" ? "#ff9a3c" : "#e0a91a";
          ctx.lineWidth = 2;
          roundRect(ctx, px + 1.5, py + 1.5, CELL - 3, CELL - 3, 6);
          ctx.stroke();
        }
      }
    }
    // 그리드
    ctx.strokeStyle = "rgba(20,30,60,.14)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= EDIT_W; x++) {
      ctx.beginPath();
      ctx.moveTo(x * CELL + 0.5, 0);
      ctx.lineTo(x * CELL + 0.5, H);
      ctx.stroke();
    }
    for (let y = 0; y <= EDIT_H; y++) {
      ctx.beginPath();
      ctx.moveTo(0, y * CELL + 0.5);
      ctx.lineTo(W, y * CELL + 0.5);
      ctx.stroke();
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  /* ---- 실행 취소(↩) : 한 획(획 시작~손 뗌)을 한 단계로 되돌린다 ---- */
  const UNDO_MAX = 30;
  const undoStack = [];
  let strokeDirty = false; // 지금 그리고 있는 획이 실제로 맵을 바꿨는지

  function pushUndo() {
    undoStack.push(S.rows.slice());
    if (undoStack.length > UNDO_MAX) undoStack.shift();
    syncUndoBtn();
  }
  function syncUndoBtn() {
    const b = $("#undoBtn");
    if (!b) return;
    const depth = undoStack.length;
    setSoftDisabled(b, depth === 0);
    b.setAttribute("aria-label", depth ? "실행 취소 (" + depth + "단계 남음)" : "실행 취소");
  }
  function undoOnce() {
    if (!undoStack.length) return toast("되돌릴 작업이 없어요");
    S.rows = undoStack.pop();
    S.cleared = false;
    S.clearedMs = 0;
    strokeDirty = false;
    drawEditor();
    updateEditorInfo();
    syncUndoBtn();
    toast(undoStack.length ? "↩ 한 단계 되돌렸어요" : "↩ 처음 상태로 돌아왔어요");
  }

  function paintCell(cx, cy) {
    if (cx < 0 || cy < 0 || cx >= EDIT_W || cy >= EDIT_H) return;
    const ch = S.tool === "erase" ? "." : S.tile;
    const row = S.rows[cy];
    if (row[cx] === ch) return;
    if (!strokeDirty) {
      pushUndo();
      strokeDirty = true;
    }
    if (ch === "S" || ch === "G") {
      for (let y = 0; y < EDIT_H; y++) {
        S.rows[y] = S.rows[y].split("").map((c) => (c === ch ? "." : c)).join("");
      }
    }
    const arr = S.rows[cy].split("");
    arr[cx] = ch;
    S.rows[cy] = arr.join("");
    drawEditor();
    updateEditorInfo();
    if (S.cleared) {
      S.cleared = false;
      S.clearedMs = 0;
      updateEditorInfo();
    }
  }

  function updateEditorInfo() {
    const flat = S.rows.join("");
    const hasS = flat.indexOf("S") >= 0;
    const hasG = flat.indexOf("G") >= 0;
    const btn = $("#testBtn");
    setSoftDisabled(btn, !(hasS && hasG));
    const up = $("#uploadBtn");
    if (S.cleared) {
      setSoftDisabled(up, false);
      up.textContent = "⬆ 업로드 (클리어 " + fmtTime(S.clearedMs) + ")";
    } else {
      setSoftDisabled(up, true);
      up.textContent = "✅ 클리어 체크 후 업로드";
    }
    $("#edHint").textContent = hasS && hasG ? "칸 눌러 놓기 · 두 손가락 = 이동" : "시작(🐾)·골인(🚩)을 놓아요";
    $("#edFill").textContent = EDIT_W + "×" + EDIT_H + (hasS && hasG ? " · 완료" : "");
  }

  let painting = false;
  let moveDrag = null;
  let panTouch = null; // 두 손가락 팬 기준점 {x, left}
  const pointers = new Map(); // pointerId -> {x, y}

  function panAvgX() {
    let sum = 0;
    pointers.forEach((p) => (sum += p.x));
    return pointers.size ? sum / pointers.size : 0;
  }

  // 두 손가락이 닿으면 그리기를 즉시 취소하고 팬으로 넘어간다
  function beginTwoFingerPan() {
    let reverted = false;
    if (strokeDirty) {
      // 방금 그린 부분을 되돌린다 (획 시작 때 넣은 스냅샷으로 복귀)
      S.rows = undoStack.pop();
      strokeDirty = false;
      reverted = true;
    }
    painting = false;
    moveDrag = null;
    panTouch = { x: panAvgX(), left: edScroll.scrollLeft };
    edCanvas.classList.add("panning");
    if (reverted) {
      drawEditor();
      updateEditorInfo();
      syncUndoBtn();
      toast("두 손가락 이동 — 방금 그린 획은 취소했어요");
    }
  }

  function evCell(e) {
    const r = edCanvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left) / (r.width / (EDIT_W * CELL)) / CELL);
    const y = Math.floor((e.clientY - r.top) / (r.height / (EDIT_H * CELL)) / CELL);
    return { x: x, y: y };
  }

  edCanvas.addEventListener("pointerdown", (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      edCanvas.setPointerCapture(e.pointerId);
    } catch (err) {}
    if (pointers.size >= 2) {
      beginTwoFingerPan(); // 연필·지우개를 쥐었어도 두 손가락은 이동
      return;
    }
    e.preventDefault();
    if (S.tool === "move") {
      moveDrag = { x: e.clientX, left: edScroll.scrollLeft };
      return;
    }
    painting = true;
    strokeDirty = false;
    const c = evCell(e);
    paintCell(c.x, c.y);
  });
  edCanvas.addEventListener("pointermove", (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (panTouch) {
      if (pointers.size >= 1) edScroll.scrollLeft = panTouch.left - (panAvgX() - panTouch.x);
      return;
    }
    if (moveDrag) {
      edScroll.scrollLeft = moveDrag.left - (e.clientX - moveDrag.x);
      return;
    }
    if (!painting) return;
    e.preventDefault();
    const c = evCell(e);
    paintCell(c.x, c.y);
  });
  function endPointer(e) {
    if (e && e.pointerId != null) pointers.delete(e.pointerId);
    if (!pointers.size) {
      painting = false;
      strokeDirty = false;
      moveDrag = null;
      panTouch = null;
      edCanvas.classList.remove("panning");
      return;
    }
    // 두 손가락 중 하나만 떨어져도 남은 손가락으로 계속 이동한다(그리기로 돌아가지 않음)
    if (panTouch) panTouch = { x: panAvgX(), left: edScroll.scrollLeft };
    else painting = false;
  }
  edCanvas.addEventListener("pointerup", endPointer);
  edCanvas.addEventListener("pointercancel", endPointer);
  edCanvas.addEventListener("pointerleave", (e) => {
    if (pointers.has(e.pointerId) && pointers.size === 1 && !panTouch) painting = false;
  });

  $("#undoBtn").addEventListener("click", undoOnce);

  // 팔레트
  function buildPalette() {
    const box = $("#palette");
    box.innerHTML = "";
    TILES.forEach((t) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pal" + (S.tile === t.c && S.tool !== "erase" ? " on" : "");
      b.dataset.tile = t.c;
      b.innerHTML = '<span class="pi">' + t.emoji + "</span><span class=\"pn\">" + t.name + "</span>";
      b.addEventListener("click", () => {
        S.tile = t.c;
        S.tool = "brush";
        syncTools();
      });
      box.appendChild(b);
    });
    const er = document.createElement("button");
    er.type = "button";
    er.className = "pal" + (S.tool === "erase" ? " on" : "");
    er.dataset.tool = "erase";
    er.innerHTML = '<span class="pi">🧽</span><span class="pn">지우개</span>';
    er.addEventListener("click", () => {
      S.tool = "erase";
      syncTools();
    });
    box.appendChild(er);
  }

  function syncTools() {
    $$(".tool").forEach((b) => b.classList.toggle("on", b.dataset.tool === S.tool));
    $$("#palette .pal").forEach((b) => {
      const on = b.dataset.tile ? S.tile === b.dataset.tile && S.tool === "brush" : S.tool === "erase";
      b.classList.toggle("on", on);
    });
    edCanvas.style.cursor = S.tool === "move" ? "grab" : "crosshair";
  }

  $$(".tool").forEach((b) =>
    b.addEventListener("click", () => {
      S.tool = b.dataset.tool;
      syncTools();
    })
  );

  // 캐릭터
  $$(".chip[data-char]").forEach((b) => {
    b.classList.toggle("on", b.dataset.char === S.char);
    b.addEventListener("click", () => {
      S.char = b.dataset.char;
      LS.set("gkc_maker_char", S.char);
      $$(".chip[data-char]").forEach((o) => o.classList.toggle("on", o === b));
    });
  });

  // 배경 테마
  function buildThemes() {
    const box = $("#themes");
    if (!box) return;
    box.innerHTML = "";
    MK.THEMES.forEach((t, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "thm" + (S.theme === i ? " on" : "");
      b.dataset.theme = String(i);
      b.innerHTML = '<i style="background:' + t.sky[0] + '"></i>' + t.name;
      b.addEventListener("click", () => {
        S.theme = i;
        LS.set("gkc_maker_theme", i);
        $$("#themes .thm").forEach((o) => o.classList.toggle("on", o === b));
        drawEditor();
      });
      box.appendChild(b);
    });
  }

  /* ---- 좌우 원터치 이동 + 미니 스크롤 트랙 ---- */
  const ED_STEP = CELL * 9; // 한 번에 9칸(270px)
  function navEditor(dir) {
    if (typeof edScroll.scrollBy === "function") {
      edScroll.scrollBy({ left: dir * ED_STEP, behavior: "smooth" });
    } else {
      edScroll.scrollLeft += dir * ED_STEP;
    }
  }
  $("#edPrev").addEventListener("click", () => navEditor(-1));
  $("#edNext").addEventListener("click", () => navEditor(1));

  const edTrack = $("#edTrack");
  const edWin = $("#edWin");
  function editorScrollMax() {
    return Math.max(0, edScroll.scrollWidth - edScroll.clientWidth);
  }
  function syncScrollUI() {
    const max = editorScrollMax();
    const total = edScroll.scrollWidth || 1;
    const vis = Math.max(0.08, Math.min(1, edScroll.clientWidth / total));
    const p = max > 0 ? edScroll.scrollLeft / max : 0;
    edWin.style.width = vis * 100 + "%";
    edWin.style.left = p * (100 - vis * 100) + "%";
    $("#edPrev").disabled = edScroll.scrollLeft <= 1;
    $("#edNext").disabled = edScroll.scrollLeft >= max - 1;
  }
  edScroll.addEventListener("scroll", syncScrollUI, { passive: true });
  window.addEventListener("resize", syncScrollUI);

  // 트랙을 끌면 그 위치로 바로 이동
  (function bindTrack() {
    let drag = false;
    const seek = (clientX) => {
      const r = edTrack.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, (clientX - r.left) / (r.width || 1)));
      edScroll.scrollLeft = p * editorScrollMax();
    };
    edTrack.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      drag = true;
      try {
        edTrack.setPointerCapture(e.pointerId);
      } catch (err) {}
      seek(e.clientX);
    });
    edTrack.addEventListener("pointermove", (e) => {
      if (drag) seek(e.clientX);
    });
    const stop = () => (drag = false);
    edTrack.addEventListener("pointerup", stop);
    edTrack.addEventListener("pointercancel", stop);
  })();

  $("#resetBtn").addEventListener("click", () => {
    openSheet(
      '<h3>🆕 새 맵</h3><p>지금 만든 맵을 지우고 기본 바닥으로 되돌려요.</p>' +
        '<div class="row"><button class="act ghost" data-close>취소</button><button class="act danger" id="doReset">비우기</button></div>'
    );
    $("#doReset").addEventListener("click", () => {
      pushUndo();
      S.rows = defaultRows();
      S.cleared = false;
      S.clearedMs = 0;
      drawEditor();
      updateEditorInfo();
      closeSheet();
    });
  });

  /* ------------------------------------------------------------------ 플레이 */
  const gameCanvas = $("#gameCanvas");
  let hudTimer = 0;

  function showPlayUI(on) {
    $("#play").hidden = !on;
    $("#app").style.visibility = on ? "hidden" : "visible";
  }

  const kindOf = (ch) => (ch === "injeolmi" || ch === "guinea" ? "guinea" : "poodle");

  function startPlay(o) {
    S.play = { mode: o.mode, course: o.course || null, won: false, sentAttempt: false, startAt: Date.now() };
    $("#playTitle").textContent = o.title || "코스";
    $("#playAuthor").textContent = (o.author ? "by " + o.author : "") + (o.themeName ? " · " + o.themeName : "");
    $("#checkBadge").hidden = o.mode !== "test" || !S.cleared;
    showPlayUI(true);
    $("#hudCoin").textContent = "🥣 0";
    $("#hudTime").textContent = "0.00";

    if (S.game) S.game.stop();
    const character = o.character || S.char;
    const theme = o.theme != null ? o.theme : S.theme;
    S.game = new MK.Game(gameCanvas, {
      character: kindOf(character),
      theme: theme,
      onWin: (r) => onWin(r),
      onDeath: () => onDeath(),
    });
    S.game.load(o.rows, kindOf(character), theme);
    updateSkillUI();
    requestAnimationFrame(() => {
      S.game.resize();
      S.game.start();
    });
    clearInterval(hudTimer);
    hudTimer = setInterval(() => {
      if (!S.game) return;
      $("#hudTime").textContent = fmtTime(S.game.ms);
      $("#hudCoin").textContent = "🥣 " + S.game.coins;
      updateSkillUI();
    }, 90);
  }

  function updateSkillUI() {
    const g = S.game;
    if (!g || !g.player) return;
    const kind = g.player.kind;
    const sk = MK.SKILLS[kind];
    const btn = $("#skillBtn");
    if (!btn) return;
    const cd = g.cd[kind];
    btn.innerHTML = '<small>' + (cd > 0 ? cd.toFixed(1) + "s" : "스킬") + "</small><b>" + sk.short + "</b>";
    btn.classList.toggle("cool", cd > 0);
    btn.classList.toggle("poodleSkill", kind === "poodle");
    btn.classList.toggle("guineaSkill", kind === "guinea");
    const sw = $("#swapBtn");
    if (sw) {
      const other = kind === "poodle" ? "\uD83D\uDC39" : "\uD83D\uDC36";
      sw.innerHTML = "<b>교대</b><small>" + other + "</small>";
    }
  }

  function stopPlay() {
    if (S.game) S.game.stop();
    S.game = null;
    clearInterval(hudTimer);
    showPlayUI(false);
    closeSheet();
  }

  function leavePlay(sendAttempt) {
    const p = S.play;
    if (!p) {
      stopPlay();
      return;
    }
    if (sendAttempt && p.mode === "online" && p.course && !p.won && !p.sentAttempt) {
      const ms = S.game ? S.game.ms : 0;
      if (ms > 1500) {
        p.sentAttempt = true;
        api("/courses/" + p.course.id + "/attempt", {
          method: "POST",
          body: JSON.stringify({ clear: false, ms: ms, author: S.nick }),
        }).catch(() => {});
      }
    }
    stopPlay();
    S.play = null;
  }

  function onWin(r) {
    const p = S.play;
    if (!p) return;
    p.won = true;
    const ms = r.ms;
    if (p.mode === "test") {
      S.cleared = true;
      S.clearedMs = ms;
      updateEditorInfo();
      S.game.pause();
      const sheet = openSheet(
        '<h3>🎉 클리어 체크 완료!</h3>' +
          '<div class="big">' + fmtTime(ms) + "</div>" +
          '<div class="statline"><span>' + (S.char === "injeolmi" ? "🥕 " : "🦴 ") + r.coins + " 간식</span><span>🤖 " + r.stomps + " 처치</span></div>" +
          '<p>이제 이 맵을 서버에 올려 다른 사람과 겨룰 수 있어요.</p>' +
          '<div class="row"><button class="act ghost" id="backEdit">계속 만들기</button><button class="act up" id="goUpload">올리기</button></div>'
      );
      $("#backEdit").addEventListener("click", () => leavePlay(false));
      $("#goUpload").addEventListener("click", () => {
        leavePlay(false);
        setTab("make");
        openUpload();
      });
      return;
    }
    // 온라인 코스 클리어 → 서버 기록
    S.game.pause();
    S.play.sentAttempt = true;
    const course = p.course;
    api("/courses/" + course.id + "/attempt", {
      method: "POST",
      body: JSON.stringify({ clear: true, ms: ms, author: S.nick }),
    })
      .then((res) => {
        const c = res.course || {};
        const sheet = openSheet(
          '<h3>🎉 클리어!</h3>' +
            '<div class="big">' + fmtTime(ms) + "</div>" +
            '<div class="statline"><span>' + (course.character === "injeolmi" ? "🥕 " : "🦴 ") + r.coins + " 간식</span><span>🤖 " + r.stomps + " 처치</span></div>" +
            (res.isWr ? '<div class="rec">🏆 신기록! 세계 최고 기록을 세웠어요</div>' : '<div class="rec">WR ' + fmtTime(c.wrMs) + " · " + (c.wrAuthor || "") + "</div>") +
            '<button class="likes" id="likeBtn">❤ 좋아요 ' + (c.likes || 0) + "</button>" +
            '<div class="row"><button class="act ghost" id="again">한 번 더</button><button class="act up" id="toList">코스 월드</button></div>'
        );
        $("#likeBtn").addEventListener("click", (e) => {
          const b = e.currentTarget;
          b.disabled = true;
          api("/courses/" + course.id + "/like", { method: "POST", body: "{}" })
            .then((lr) => {
              b.classList.add("on");
              b.textContent = "❤ 좋아요 " + lr.likes;
            })
            .catch(() => {
              b.disabled = false;
              toast("좋아요를 보낼 수 없어요");
            });
        });
        $("#again").addEventListener("click", () => {
          closeSheet();
          stopPlay();
          S.play = null;
          openCourse(course.id);
        });
        $("#toList").addEventListener("click", () => {
          leavePlay(false);
          setTab("world");
        });
      })
      .catch((err) => {
        openSheet(
          '<h3>🎉 클리어!</h3><div class="big">' + fmtTime(ms) + "</div>" +
            '<p>기록을 서버에 보내지 못했어요 (' + err.message + ").</p>" +
            '<div class="row"><button class="act ghost" id="again2">한 번 더</button><button class="act up" id="toList2">코스 월드</button></div>'
        );
        $("#again2").addEventListener("click", () => {
          closeSheet();
          stopPlay();
          S.play = null;
          openCourse(course.id);
        });
        $("#toList2").addEventListener("click", () => {
          leavePlay(false);
          setTab("world");
        });
      });
  }

  function onDeath() {
    if (S.game) S.game.pause();
    const p = S.play;
    const isTest = !p || p.mode === "test";
    openSheet(
      '<h3>😵 실패!</h3><p>' + (isTest ? "다시 도전해 볼까요?" : "코스 처음부터 다시 시작해요.") + "</p>" +
        '<div class="row"><button class="act ghost" id="giveUp">' + (isTest ? "편집으로" : "나가기") + '</button><button class="act test" id="retry">다시 도전</button></div>'
    );
    $("#giveUp").addEventListener("click", () => leavePlay(true));
    $("#retry").addEventListener("click", () => {
      closeSheet();
      if (!S.game) return;
      if (p && p.mode === "online" && p.course) {
        const course = p.course;
        stopPlay();
        S.play = null;
        openCourse(course.id, true);
      } else {
        const rows = S.rows.slice();
        const ch = S.char;
        stopPlay();
        S.play = null;
        startPlay({ mode: "test", title: "테스트 플레이", author: "", rows: rows, character: ch });
      }
    });
  }

  $("#playExit").addEventListener("click", () => {
    if (S.play && S.play.mode === "online" && !S.play.won) {
      openSheet(
        '<h3>나갈까요?</h3><p>클리어하지 않고 나가면 시도 1회로 기록돼요.</p>' +
          '<div class="row"><button class="act ghost" id="stay">계속하기</button><button class="act danger" id="out">나가기</button></div>'
      );
      $("#stay").addEventListener("click", () => {
        closeSheet();
        if (S.game) S.game.resume();
      });
      $("#out").addEventListener("click", () => leavePlay(true));
      if (S.game) S.game.pause();
      return;
    }
    leavePlay(false);
  });

  $("#playPause").addEventListener("click", () => {
    const g = S.game;
    if (!g) return;
    if (g.paused) {
      g.resume();
      closeSheet();
      $("#playPause").textContent = "⏸";
      return;
    }
    g.pause();
    $("#playPause").textContent = "▶";
    openSheet(
      '<h3>⏸ 잠깐 멈춤</h3><p>계속할까요?</p>' +
        '<div class="row"><button class="act ghost" id="pOut">나가기</button><button class="act test" id="pGo">계속하기</button></div>',
      {
        // 바깥을 눌러 닫아도 멈춘 채로 남지 않게 이어서 플레이
        onDismiss: () => {
          g.resume();
          closeSheet();
          $("#playPause").textContent = "⏸";
        },
      }
    );
    $("#pGo").addEventListener("click", () => {
      g.resume();
      closeSheet();
      $("#playPause").textContent = "⏸";
    });
    $("#pOut").addEventListener("click", () => {
      $("#playPause").textContent = "⏸";
      leavePlay(true);
    });
  });

  // 키보드
  const KEYMAP = {
    ArrowLeft: -1, KeyA: -1, ArrowRight: 1, KeyD: 1,
  };
  window.addEventListener("keydown", (e) => {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (!S.game || S.game.paused) return;
    const d = KEYMAP[e.code];
    if (d) {
      S.game.setDir(d, true);
      e.preventDefault();
    }
    if (e.code === "Space" || e.code === "ArrowUp" || e.code === "KeyW") {
      S.game.setJump(true);
      e.preventDefault();
    }
    if (e.code === "KeyX" || e.code === "ShiftLeft" || e.code === "ShiftRight") {
      S.game.useSkill();
      updateSkillUI();
      e.preventDefault();
    }
    if (e.code === "Tab") {
      S.game.swap();
      updateSkillUI();
      e.preventDefault();
    }
  });
  window.addEventListener("keyup", (e) => {
    if (!S.game) return;
    const d = KEYMAP[e.code];
    if (d) S.game.setDir(d, false);
    if (e.code === "Space" || e.code === "ArrowUp" || e.code === "KeyW") S.game.setJump(false);
  });

  // 터치 조작
  function bindHold(el, onDown, onUp) {
    const ids = new Set();
    const down = (e) => {
      e.preventDefault();
      ids.add(e.pointerId);
      el.classList.add("press");
      try {
        el.setPointerCapture(e.pointerId);
      } catch (err) {}
      onDown(e);
    };
    const up = (e) => {
      ids.delete(e.pointerId);
      if (!ids.size) {
        el.classList.remove("press");
        onUp(e);
      }
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("lostpointercapture", up);
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  $$(".ctrl").forEach((btn) => {
    const dir = btn.dataset.dir === "left" ? -1 : 1;
    bindHold(
      btn,
      () => {
        MK.Sfx.unlock();
        if (S.game) S.game.setDir(dir, true);
      },
      () => {
        if (S.game) S.game.setDir(dir, false);
      }
    );
  });
  bindHold(
    $("#jumpBtn"),
    () => {
      MK.Sfx.unlock();
      if (S.game) S.game.setJump(true);
    },
    () => {
      if (S.game) S.game.setJump(false);
    }
  );

  $("#skillBtn").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    MK.Sfx.unlock();
    if (S.game) S.game.useSkill();
    updateSkillUI();
    $("#skillBtn").classList.add("press");
  });
  $("#skillBtn").addEventListener("pointerup", () => $("#skillBtn").classList.remove("press"));
  $("#skillBtn").addEventListener("pointercancel", () => $("#skillBtn").classList.remove("press"));

  $("#swapBtn").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    MK.Sfx.unlock();
    if (S.game) S.game.swap();
    updateSkillUI();
    $("#swapBtn").classList.add("press");
  });
  $("#swapBtn").addEventListener("pointerup", () => $("#swapBtn").classList.remove("press"));
  $("#swapBtn").addEventListener("pointercancel", () => $("#swapBtn").classList.remove("press"));

  // 창 크기 변화
  window.addEventListener("resize", () => {
    if (S.game) S.game.resize();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && S.game && !S.game.paused && !S.game.won && !S.game.dead) {
      S.game.pause();
      $("#playPause").textContent = "▶";
    }
  });

  /* ------------------------------------------------------------------ 업로드 */
  function openUpload() {
    if (!S.cleared) {
      toast("먼저 테스트 플레이에서 골인해야 해요");
      return;
    }
    const sheet = openSheet(
      '<h3>⬆ 코스 올리기</h3>' +
        '<p>클리어 체크 완료 (' + fmtTime(S.clearedMs) + ") · 검증된 코스만 올라가요.</p>" +
        '<div class="field"><label>코스 이름</label><input id="upTitle" maxlength="40" placeholder="예: 커피의 산책길" value="' + escAttr(defaultTitle()) + '"></div>' +
        '<div class="field"><label>제작자 닉네임</label><input id="upAuthor" maxlength="16" value="' + escAttr(S.nick) + '"></div>' +
        '<div class="field"><label>난이도</label><select id="upDiff">' +
        ["easy", "normal", "hard"].map((d) => '<option value="' + d + '"' + (S.difficulty === d ? " selected" : "") + ">" + diffName(d) + "</option>").join("") +
        "</select></div>" +
        '<p style="margin:-2px 0 2px">배경 테마: <b>' + (MK.THEMES[S.theme] || MK.THEMES[0]).name + "</b> (만들기 탭에서 바꿀 수 있어요)</p>" +
        '<div class="row"><button class="act ghost" id="upCancel">취소</button><button class="act up" id="upGo">서버에 올리기</button></div>'
    );
    $("#upCancel").addEventListener("click", closeSheet);
    $("#upGo").addEventListener("click", () => {
      const title = $("#upTitle").value.trim();
      const author = $("#upAuthor").value.trim();
      const difficulty = $("#upDiff").value;
      if (title.length < 1) return toast("코스 이름을 적어 주세요");
      if (author.length < 1) return toast("닉네임을 적어 주세요");
      S.nick = author;
      S.difficulty = difficulty;
      LS.set("gkc_maker_nick", author);
      const btn = $("#upGo");
      btn.disabled = true;
      btn.textContent = "올리는 중…";
      api("/courses", {
        method: "POST",
        body: JSON.stringify({
          title: title,
          author: author,
          character: S.char,
          difficulty: difficulty,
          theme: S.theme,
          verified: true,
          clearTimeMs: S.clearedMs,
          map: { rows: S.rows },
        }),
      })
        .then((res) => {
          closeSheet();
          toast("서버에 올렸어요! 코스 월드에서 확인");
          S.sort = "new";
          setTab("world");
          loadCourses(res.id);
        })
        .catch((err) => {
          btn.disabled = false;
          btn.textContent = "서버에 올리기";
          toast("업로드 실패: " + err.message);
        });
    });
  }

  function defaultTitle() {
    return S.char === "injeolmi" ? "인절미의 모험" : "커피의 산책길";
  }
  function escAttr(s) {
    return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function diffName(d) {
    return d === "easy" ? "쉬움 (Easy)" : d === "hard" ? "어려움 (Hard)" : "보통 (Normal)";
  }
  function diffBadge(d) {
    const label = d === "easy" ? "EASY" : d === "hard" ? "HARD" : "NORMAL";
    return '<span class="diff ' + d + '">' + label + "</span>";
  }

  $("#testBtn").addEventListener("click", () => {
    const flat = S.rows.join("");
    if (flat.indexOf("S") < 0 || flat.indexOf("G") < 0) return toast("시작과 골인을 먼저 놓아 주세요");
    MK.Sfx.unlock();
    startPlay({ mode: "test", title: "테스트 플레이", author: "", rows: S.rows.slice(), character: S.char });
  });
  $("#uploadBtn").addEventListener("click", () => {
    if (!S.cleared) return toast("먼저 테스트 플레이에서 골인해 주세요");
    openUpload();
  });

  /* ------------------------------------------------------------------ 코스 월드 */
  function loadCourses(highlightId) {
    const list = $("#list");
    if (!S.courses.length) list.innerHTML = '<div class="empty">코스를 불러오는 중…</div>';
    api("/courses?sort=" + encodeURIComponent(S.sort))
      .then((res) => {
        S.courses = res.courses || [];
        renderCourses(highlightId);
      })
      .catch((err) => {
        list.innerHTML = '<div class="empty">서버에 연결할 수 없어요.<br>' + escAttr(err.message) + '<br><br><button class="mini" id="retryList">다시 시도</button></div>';
        const b = $("#retryList");
        if (b) b.addEventListener("click", () => loadCourses());
      });
  }

  function renderCourses(highlightId) {
    const list = $("#list");
    const cnt = $("#worldCount");
    cnt.hidden = false;
    cnt.textContent = String(S.courses.length);
    if (!S.courses.length) {
      list.innerHTML = '<div class="empty">아직 올라온 코스가 없어요.<br>만들기 탭에서 첫 코스를 올려 보세요!</div>';
      return;
    }
    list.innerHTML = S.courses
      .map((c) => {
        const avatar = c.character === "injeolmi" ? "🐹" : "🐶";
        const wr = c.wrMs ? '<span class="wr">🏆 ' + fmtTime(c.wrMs) + "</span>" : '<span class="wr none">🏆 기록 없음</span>';
        const th = MK.THEMES[c.theme || 0] || MK.THEMES[0];
        const mine = highlightId && highlightId === c.id ? ' style="border-color:#ffc478;box-shadow:0 8px 22px rgba(255,170,70,.28)"' : "";
        return (
          '<div class="card" data-id="' + c.id + '"' + mine + ">" +
          '<div class="ctop"><span class="cavatar">' + avatar + "</span><b>" + escHtml(c.title) + "</b>" + diffBadge(c.difficulty) + "</div>" +
          '<div class="cmeta"><span>by ' + escHtml(c.author) + '</span><i class="dot"></i><span>' + th.name + '</span><i class="dot"></i><span>시도 ' + c.attempts + " · 클리어 " + c.clears + "</span></div>" +
          '<div class="cstats"><span>❤ ' + c.likes + "</span><span>🏁 " + c.clearRate + "%</span>" + wr + '<span class="playchip">▶ 플레이</span></div>' +
          "</div>"
        );
      })
      .join("");
    $$("#list .card").forEach((el) => {
      el.addEventListener("click", () => openCourse(el.dataset.id));
    });
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* 코스 카드 클릭 잠금(S.busy)은 어떤 경우에도 풀리게 한다.
     api() 타임아웃(10초) + 감시 타이머(12초) 이중 안전장치. */
  let busyWatchdog = 0;
  function setBusy(on) {
    S.busy = !!on;
    clearTimeout(busyWatchdog);
    if (on) {
      busyWatchdog = setTimeout(() => {
        if (!S.busy) return;
        S.busy = false;
        toast("응답이 느려요. 잠시 후 다시 시도해 주세요");
      }, API_TIMEOUT + 2000);
    }
  }

  function openCourse(id, silent) {
    if (S.busy) {
      toast("코스를 불러오는 중이에요…");
      return;
    }
    setBusy(true);
    if (!silent) toast("코스를 불러오는 중…");
    api("/courses/" + encodeURIComponent(id))
      .then((res) => {
        setBusy(false);
        const c = res.course;
        startPlay({
          mode: "online",
          course: c,
          title: c.title,
          author: c.author,
          rows: c.rows,
          character: c.character,
          theme: c.theme || 0,
          themeName: (MK.THEMES[c.theme || 0] || MK.THEMES[0]).name,
        });
      })
      .catch((err) => {
        setBusy(false);
        toast("코스를 열 수 없어요: " + err.message);
      });
  }

  $$(".f").forEach((b) =>
    b.addEventListener("click", () => {
      S.sort = b.dataset.sort;
      $$(".f").forEach((o) => o.classList.toggle("on", o === b));
      loadCourses();
    })
  );
  $("#refreshBtn").addEventListener("click", () => loadCourses());

  /* ------------------------------------------------------------------ 사운드 */
  $("#soundBtn").addEventListener("click", () => {
    const muted = MK.Sfx.toggle();
    $("#soundBtn").textContent = muted ? "🔇" : "🔊";
  });
  try {
    $("#soundBtn").textContent = MK.Sfx.muted ? "🔇" : "🔊";
  } catch (e) {}

  /* ------------------------------------------------------------------ 시작 */
  function boot() {
    S.rows = defaultRows();
    setupEditorCanvas();
    buildPalette();
    buildThemes();
    syncTools();
    drawEditor();
    updateEditorInfo();
    syncUndoBtn();
    setTab("make");
    requestAnimationFrame(syncScrollUI);
    // 디버그/검증용 훅
    window.__MKAPP = S;
    window.__MKGO = openCourse;
    window.__MKSTART = startPlay;
  }
  boot();
})();
