/* =====================================================================
   병맛오목게임 — 클라이언트 앱
   모드: 온라인 1:1(방 코드 / 자동매치) · 같은 폰 2인 · AI 대전
   ===================================================================== */
import {
  N, SIZES, R0, PLACE_SIZE,
  emptyBoard, cloneBoard, inBounds, topStone, topColor, blockedMap,
  checkWin, canPlace, applyPlace, applyResize, FlickSim, applyFlick,
  validateFlickSource, MAX_FLICK_SPEED, blockedViolations, maxStackHeight,
  CHESS_PIECES, chessName, randomChessPiece, validateTransform, applyTransform,
  validateChessMove, applyChessMove, chessLegalMoves,
  hasKing, findKing, isKingInCheck, isCheckmate,
} from "./engine.js";

const qs = new URLSearchParams(location.search);
const WORKER_URL = (qs.get("worker") || window.OMOK_WORKER || "https://gkc-omok-room.youngja1479.workers.dev").replace(/\/+$/, "");

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const MAX_DRAG = 3.0; /* 최대 당기기 (칸 단위) */
const STACK_OFF = 0.12; /* 2층 스택 아래 돌이 삐져나오는 정도 (칸 단위) */
const MATCH_WAIT_MS = 10000;

/* ------------------------------ 사운드 ------------------------------ */
const Sound = (() => {
  let ctx = null;
  let muted = false;
  try { muted = localStorage.getItem("omok_muted") === "1"; } catch (_) {}
  function ensure() {
    try {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) ctx = new AC();
      }
      if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    } catch (_) {}
    return ctx;
  }
  function tone(freq, dur, opts = {}) {
    const c = ensure();
    if (!c || muted) return;
    try {
      const t0 = c.currentTime + (opts.delay || 0);
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = opts.type || "sine";
      o.frequency.setValueAtTime(freq, t0);
      if (opts.to) o.frequency.exponentialRampToValueAtTime(Math.max(20, opts.to), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(opts.vol || 0.18, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g).connect(c.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.04);
    } catch (_) {}
  }
  function noise(dur, opts = {}) {
    const c = ensure();
    if (!c || muted) return;
    try {
      const t0 = c.currentTime + (opts.delay || 0);
      const len = Math.max(1, Math.floor(c.sampleRate * dur));
      const buf = c.createBuffer(1, len, c.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = c.createBufferSource();
      src.buffer = buf;
      const f = c.createBiquadFilter();
      f.type = opts.filter || "bandpass";
      f.frequency.setValueAtTime(opts.freq || 1200, t0);
      if (opts.toFreq) f.frequency.exponentialRampToValueAtTime(opts.toFreq, t0 + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(opts.vol || 0.25, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(f).connect(g).connect(c.destination);
      src.start(t0);
      src.stop(t0 + dur + 0.02);
    } catch (_) {}
  }
  return {
    ensure,
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      try { localStorage.setItem("omok_muted", muted ? "1" : "0"); } catch (_) {}
      if (!muted) { ensure(); tone(660, 0.08, { type: "triangle", vol: 0.14 }); }
      return muted;
    },
    place() { noise(0.035, { freq: 1800, filter: "bandpass", vol: 0.4 }); tone(230, 0.06, { type: "triangle", vol: 0.2, to: 160 }); },
    stack() { noise(0.06, { freq: 650, vol: 0.5 }); tone(130, 0.12, { type: "sine", vol: 0.34, to: 65 }); },
    invalid() { tone(170, 0.08, { type: "square", vol: 0.07 }); tone(125, 0.12, { type: "square", vol: 0.07, delay: 0.09 }); },
    whoosh() { noise(0.17, { freq: 450, toFreq: 2600, filter: "bandpass", vol: 0.3 }); },
    clack(i = 0) { noise(0.028, { freq: 1150 + (i % 4) * 110, filter: "bandpass", vol: 0.34 }); },
    fall() { tone(560, 0.34, { type: "sine", vol: 0.17, to: 85 }); noise(0.2, { freq: 280, vol: 0.15 }); },
    snap() { tone(480, 0.085, { type: "sine", vol: 0.13, to: 1250 }); },
    grow() { noise(0.1, { freq: 240, vol: 0.5 }); tone(95, 0.26, { type: "sine", vol: 0.4, to: 48 }); },
    win() { [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 0.2, { type: "triangle", vol: 0.16, delay: i * 0.11 })); },
    draw() { [440, 392, 330].forEach((f, i) => tone(f, 0.22, { type: "triangle", vol: 0.15, delay: i * 0.16 })); },
    reaction() { tone(880, 0.06, { type: "sine", vol: 0.1 }); tone(1150, 0.08, { type: "sine", vol: 0.1, delay: 0.06 }); },
  };
})();

/* ------------------------------ 상태 ------------------------------ */
const G = {
  screen: "home",
  mode: "local", /* online | local | ai */
  board: emptyBoard(),
  turn: "B",
  status: "playing", /* playing | finished | waiting */
  winner: null,
  winLines: [],
  lastMove: null,
  uiMode: "place", /* place | flick | resize | transform */
  selected: null, /* {r,c,layer?} 크기 조절 대상 */
  chessSel: null, /* {r,c} 이동할 내 체스 기물 선택 */
  animating: false,
  history: [],
  online: null, /* {code, token, color, seq, lastReactionAt, lastPoll, timer} */
  aiHuman: "B", /* AI 대전: 사람에게 랜덤 배정된 색 ('B' | 'W') */
  rematchVotes: { B: false, W: false },
  kingEscape: { B: false, W: false }, /* 체크메이트 회피 1턴을 받은 색 */
  kingSeen: { B: false, W: false }, /* 이번 판에 킹이 이미 나온 색 (인당 1개) */
  finishReason: null, /* null | "checkmate" */
  players: { B: true, W: true },
  names: { B: "", W: "" },
  round: 1,
};
let aiTimer = null;
let aiToken = 0;

/* ------------------------------ 닉네임 ------------------------------ */
function getNickStored() {
  let v = "";
  try { v = localStorage.getItem("omok_name") || ""; } catch (_) {}
  return String(v).replace(/\s+/g, " ").trim().slice(0, 12);
}
function saveNick(v) {
  const clean = String(v || "").replace(/\s+/g, " ").trim().slice(0, 12);
  try { localStorage.setItem("omok_name", clean); } catch (_) {}
  return clean;
}
/* 지금 입력된 닉네임 (없으면 "") */
function nick() {
  const el = $("input-name");
  const v = el ? String(el.value || "") : getNickStored();
  return v.replace(/\s+/g, " ").trim().slice(0, 12);
}
/* 화면에 보여 줄 흑/백 이름 (비어 있으면 기본값) */
function displayNames() {
  const myNick = nick();
  if (G.mode === "ai") {
    return G.aiHuman === "B" ? { B: myNick || "나", W: "AI" } : { B: "AI", W: myNick || "나" };
  }
  if (G.mode === "online") {
    const nm = G.names || {};
    const myCol = G.online ? G.online.color : null;
    let b = nm.B || "";
    let w = nm.W || "";
    if (!b) b = myCol === "B" ? myNick || "흑돌" : "흑돌";
    if (!w) w = myCol === "W" ? myNick || "백돌" : "백돌";
    return { B: b, W: w };
  }
  return { B: myNick || "흑돌", W: "친구" };
}

/* 이름 옆 꼬리표: 이름과 같은 말이면 '나 (나)', 'AI (AI)' 처럼 겹치므로 숨긴다 */
function chipTagText(name, tag) {
  if (!tag) return "";
  const n = String(name || "").trim();
  if (!n) return `(${tag})`;
  const nl = n.toLowerCase(), tl = tag.toLowerCase();
  if (nl === tl) return "";
  if (tl === "cpu" && (nl === "ai" || nl === "컴퓨터")) return "";
  return `(${tag})`;
}

/* 자동매치 상태 */
const match = { active: false, ticket: null, deadline: 0, timer: null, pollBusy: false, lastPoll: 0, clientId: null };

/* ------------------------------ 토스트 ------------------------------ */
const SNAP_TOASTS = [
  "이유는 모르겠지만 돌들이 정렬됩니다...",
  "물리 법칙 무시하고 정렬 완료",
  "일단 줄은 맞춰야지",
  "뭐... 모르겠고 정렬합니다",
];
const GROW_TOASTS = ["돌이 너무 커져버렸다...", "이게 돌이야 바위야", "주변 정리 완료 (물리력)"];
const FALL_TOASTS = ["어이! 보드 밖으로...", "잘 가...", "증발 완료"];
const STACK_TOASTS = ["얹었다! 2층 완성", "돌돌 성공! 소 위엔 못 얹어요", "위에 올라탔다! 얹기 성공"];
const STACK3_TOASTS = ["돌돌돌 성공! 3층 완성!", "대 돌 위엔 3층까지 얹힌다!", "3층 돌탑 완성!"];
function stackToastForLayer(layer) {
  return layer >= 3 ? pick(STACK3_TOASTS) : pick(STACK_TOASTS);
}
let toastTimer = null;
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
/* 막힌 칸 토스트: 첫 시도는 항상 정식 문구, 2번째부터 가끔 "아 살 좀 빼" */
let blockedToastCount = 0;
function blockedToastMessage() {
  blockedToastCount += 1;
  if (blockedToastCount > 1 && Math.random() < 0.3) return "아 살 좀 빼";
  return "너무 뚱뚱해서 놓을 수 없어";
}
function showToast(text, ms = 1700, warn = false) {
  const el = $("toast");
  el.textContent = text;
  el.classList.toggle("warn", !!warn);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}

/* =====================================================================
   캔버스 렌더링
   ===================================================================== */
/* 칸 단위 격자 바깥 여백(칸 중심에서 캔버스 가장자리까지).
   가장자리 칸의 대(L)·2/3층 배지·체스 기물이 잘 붙지 않도록 실측 최소값 0.95 유지
   (꼭대기 돌이 대인 3층 스택은 배지만 캔버스 안쪽으로 밀어 넣는다). */
const PAD = 0.95;
const boardCanvas = $("board");
const ctx = boardCanvas.getContext("2d");
const layout = { cssW: 0, cssH: 0, dpr: 1, scale: 0, wood: null };
let hover = null;
let rafPending = false;
let flickAnim = null;
let tween = null;

const px = (c) => (c + PAD) * layout.scale;
const py = (r) => (r + PAD) * layout.scale;
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }

function roundRectPath(c, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

function buildWood(cssSize, dpr) {
  const S = Math.max(64, Math.round(cssSize * dpr));
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const x = c.getContext("2d");
  const g = x.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, "#e9c289");
  g.addColorStop(0.45, "#dba968");
  g.addColorStop(1, "#c68f4e");
  x.fillStyle = g;
  x.fillRect(0, 0, S, S);
  let seed = 20261225;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 70; i++) {
    const y0 = rnd() * S;
    const amp = (0.006 + rnd() * 0.018) * S;
    x.beginPath();
    x.moveTo(-10, y0);
    for (let k = 1; k <= 4; k++) {
      x.bezierCurveTo(
        (S * (k - 0.7)) / 4, y0 + (rnd() - 0.5) * amp * 2,
        (S * (k - 0.35)) / 4, y0 + (rnd() - 0.5) * amp * 2,
        (S * k) / 4, y0 + (rnd() - 0.5) * amp
      );
    }
    x.strokeStyle = rnd() > 0.5 ? "rgba(105,58,20,0.07)" : "rgba(255,232,196,0.09)";
    x.lineWidth = (0.6 + rnd() * 2.4) * dpr;
    x.stroke();
  }
  for (let i = 0; i < 3; i++) {
    const kx = rnd() * S, ky = rnd() * S;
    for (let k = 0; k < 4; k++) {
      x.beginPath();
      x.ellipse(kx, ky, (8 + k * 8) * dpr, (3 + k * 3.2) * dpr, 0.3, 0, Math.PI * 2);
      x.strokeStyle = "rgba(105,58,20,0.055)";
      x.lineWidth = 1.3 * dpr;
      x.stroke();
    }
  }
  const v = x.createRadialGradient(S / 2, S / 2, S * 0.22, S / 2, S / 2, S * 0.78);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(70,35,8,0.24)");
  x.fillStyle = v;
  x.fillRect(0, 0, S, S);
  return c;
}

function resizeCanvas() {
  const wrap = boardCanvas.parentElement;
  const rect = wrap.getBoundingClientRect();
  const cs = getComputedStyle(wrap);
  /* .board-wrap 테두리(padding) 안쪽 내용 상자의 정사각형에 캔버스를 맞춘다.
     (예전엔 padding 포함 바깥 폭으로 잡아 캔버스가 오른쪽으로 삐져나왔다) */
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const w = Math.floor(rect.width - padX);
  const h = Math.floor(rect.height - padY);
  const cssSize = Math.min(w, h);
  if (cssSize < 120) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  boardCanvas.width = Math.round(cssSize * dpr);
  boardCanvas.height = Math.round(cssSize * dpr);
  boardCanvas.style.width = cssSize + "px";
  boardCanvas.style.height = cssSize + "px";
  boardCanvas.style.margin = "0 auto";
  layout.cssW = cssSize;
  layout.cssH = cssSize;
  layout.dpr = dpr;
  layout.scale = cssSize / (N - 1 + 2 * PAD);
  layout.wood = buildWood(cssSize, dpr);
  requestDraw();
}

function requestDraw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(frame);
}
function frame(now) {
  rafPending = false;
  if (flickAnim) stepFlickAnim(now);
  if (tween) stepTween(now);
  draw(now);
  if (flickAnim || tween) requestDraw();
}
function stepTween(now) {
  if (!tween) return;
  const t = Math.min(1, (now - tween.start) / tween.dur);
  if (tween.step) tween.step(now, t);
}

/* ------------------------------ 돌 그리기 ------------------------------ */
const CHESS_GLYPHS = { K: "♚", Q: "♛", R: "♜", B: "♝", N: "♞", P: "♟" };
/* 체스 기물 글리프: 흑 돌 위엔 밝은 기호 + 어두운 테두리, 백 돌 위엔 어두운 기호 + 밝은 테두리 */
function drawChessGlyph(x, y, rad, color, chess) {
  const g = CHESS_GLYPHS[chess];
  if (!g) return;
  ctx.save();
  ctx.font = `900 ${Math.round(rad * 1.48)}px "Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", "Arial Unicode MS", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const gy = y + rad * 0.05;
  ctx.lineJoin = "round";
  if (color === "B") {
    ctx.lineWidth = Math.max(1.2, rad * 0.1);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
    ctx.strokeText(g, x, gy);
    ctx.fillStyle = "#fff6df";
    ctx.fillText(g, x, gy);
  } else {
    ctx.lineWidth = Math.max(1.2, rad * 0.1);
    ctx.strokeStyle = "rgba(255, 252, 244, 0.95)";
    ctx.strokeText(g, x, gy);
    ctx.fillStyle = "#231407";
    ctx.fillText(g, x, gy);
  }
  ctx.restore();
}
function drawStoneRad(x, y, rad, color, alpha = 1, chess = null) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.ellipse(x + rad * 0.1, y + rad * 0.18, rad, rad * 0.92, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(40,20,5,0.3)";
  ctx.fill();
  const g = ctx.createRadialGradient(x - rad * 0.35, y - rad * 0.4, rad * 0.08, x, y, rad * 1.05);
  if (color === "B") {
    g.addColorStop(0, "#828282");
    g.addColorStop(0.35, "#343434");
    g.addColorStop(1, "#080808");
  } else {
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.55, "#f4ecdc");
    g.addColorStop(1, "#c9b99e");
  }
  ctx.beginPath();
  ctx.arc(x, y, rad, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = Math.max(1, rad * 0.08);
  ctx.strokeStyle = color === "B" ? "rgba(0,0,0,0.78)" : "rgba(112,90,62,0.82)";
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(x - rad * 0.32, y - rad * 0.38, rad * 0.28, rad * 0.17, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = color === "B" ? "rgba(255,255,255,0.26)" : "rgba(255,255,255,0.9)";
  ctx.fill();
  if (chess) {
    /* 체스 기물 표시: 금빛 얇은 테두리 + 기물 글리프 */
    ctx.beginPath();
    ctx.arc(x, y, rad * 0.99, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1.4, rad * 0.075);
    ctx.strokeStyle = color === "B" ? "rgba(255, 213, 74, 0.95)" : "rgba(170, 105, 20, 0.95)";
    ctx.stroke();
    drawChessGlyph(x, y, rad, color, chess);
  }
  ctx.restore();
}
function drawStone(x, y, size, color, alpha = 1, scaleMul = 1, chess = null) {
  drawStoneRad(x, y, SIZES[size].radius * layout.scale * scaleMul, color, alpha, chess);
}
function drawPip(x, y, alpha = 1, label = "2", sizeMul = 1) {
  const rad = Math.max(8, layout.scale * 0.17) * sizeMul;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, rad, 0, Math.PI * 2);
  ctx.fillStyle = "#ffd54a";
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = "#5a3a00";
  ctx.stroke();
  ctx.fillStyle = "#3a2400";
  ctx.font = `800 ${Math.round(rad * 1.35)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(label), x, y + rad * 0.06);
  ctx.restore();
}

/* 스택 층별 오프셋(칸 단위). 아래층일수록 오른쪽 아래로 삐져나와 2·3층이 다 구분된다. */
function stackOffsets(n) {
  if (n <= 1) return [[0, 0]];
  if (n === 2) {
    const o = STACK_OFF;
    return [[o, o], [-o * 0.28, -o * 0.28]];
  }
  const o = 0.16; /* 3층: 층마다 더 넓게 벌려 3개 층이 다 보이게 */
  return [[o, o], [0, 0], [-o, -o]];
}
function stackOffsetPx(n, layer) {
  const offs = stackOffsets(n);
  const p = offs[Math.max(0, Math.min(offs.length - 1, layer))] || [0, 0];
  return [p[0] * layout.scale, p[1] * layout.scale];
}

/* 셀 좌표(r,c)에 스택(1~3개)을 그린다. 2층은 노란 2, 3층은 노란 3 배지. */
function drawCellAt(cell, r, c, alpha = 1) {
  if (!cell || !cell.length) return;
  const cx = px(c), cy = py(r);
  const n = cell.length;
  if (n === 1) {
    drawStone(cx, cy, cell[0].size, cell[0].color, alpha, 1, cell[0].chess || null);
    return;
  }
  const offs = stackOffsets(n);
  for (let i = 0; i < n; i++) {
    const sx = cx + offs[i][0] * layout.scale, sy = cy + offs[i][1] * layout.scale;
    /* 위층 돌(2층·3층)에는 밝은 테두리를 먼저 그려 같은 색 아래층과 경계가 또렷하게 보이게 한다 */
    if (i > 0) {
      const rr = SIZES[cell[i].size].radius * layout.scale;
      ctx.save();
      ctx.globalAlpha = alpha * 0.85;
      ctx.beginPath();
      ctx.arc(sx, sy, rr + Math.max(1.4, layout.scale * 0.06), 0, Math.PI * 2);
      ctx.lineWidth = Math.max(1.8, layout.scale * 0.075);
      ctx.strokeStyle = "rgba(255, 247, 228, 0.92)";
      ctx.stroke();
      ctx.restore();
    }
    drawStone(sx, sy, cell[i].size, cell[i].color, alpha, 1, cell[i].chess || null);
  }
  const top = cell[n - 1];
  const tp = offs[n - 1];
  const pipMul = n === 3 ? 1.12 : 1;
  const pipRad = Math.max(8, layout.scale * 0.17) * pipMul + 3;
  let pipX = cx + tp[0] * layout.scale + SIZES[top.size].radius * layout.scale * 0.74;
  let pipY = cy + tp[1] * layout.scale - SIZES[top.size].radius * layout.scale * 0.74;
  /* 가장자리 칸에서도 배지가 캔버스 밖으로 잘리지 않게 안쪽으로 붙들어 둔다 */
  pipX = Math.min(Math.max(pipX, pipRad), layout.cssW - pipRad);
  pipY = Math.min(Math.max(pipY, pipRad), layout.cssH - pipRad);
  drawPip(pipX, pipY, alpha, String(n), pipMul);
}

function drawBoardScene(board, opts = {}) {
  const hidden = opts.hidden || null;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      if (!cell || !cell.length) continue;
      if (hidden && hidden.has(`${r},${c}`)) continue;
      drawCellAt(cell, r, c, 1);
    }
  }
}

function drawBlockedOverlay(board) {
  const bm = blockedMap(board);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!bm[r][c]) continue;
      const cell = board[r][c];
      if (cell && cell.length) continue; /* 돌이 있으면 굳이 안 그려도 됨 */
      const s = layout.scale;
      const x0 = px(c - 0.46), y0 = py(r - 0.46), w = s * 0.92;
      roundRectPath(ctx, x0, y0, w, w, s * 0.18);
      ctx.fillStyle = "rgba(214, 40, 40, 0.16)";
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = "rgba(196, 28, 28, 0.42)";
      ctx.lineWidth = Math.max(1, s * 0.05);
      for (let k = -w; k < w * 2; k += s * 0.17) {
        ctx.beginPath();
        ctx.moveTo(x0 + k, y0);
        ctx.lineTo(x0 + k - w, y0 + w);
        ctx.stroke();
      }
      ctx.restore();
      ctx.setLineDash([s * 0.11, s * 0.08]);
      ctx.lineWidth = Math.max(2, s * 0.06);
      ctx.strokeStyle = "rgba(186, 22, 22, 0.88)";
      roundRectPath(ctx, x0, y0, w, w, s * 0.18);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

function drawWinLines(lines) {
  if (!lines || !lines.length) return;
  for (const ln of lines) {
    const a = ln.cells[0], b = ln.cells[ln.cells.length - 1];
    const x0 = px(a.c), y0 = py(a.r), x1 = px(b.c), y1 = py(b.r);
    ctx.save();
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(80, 42, 0, 0.6)";
    ctx.lineWidth = layout.scale * 0.27;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.strokeStyle = "#ffd54a";
    ctx.lineWidth = layout.scale * 0.15;
    ctx.shadowColor = "rgba(255, 213, 74, 0.95)";
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.restore();
  }
}

function drawMarker(r, c, color) {
  const cell = G.board[r][c];
  const t = topStone(cell);
  if (!t) return;
  const rad = SIZES[t.size].radius * layout.scale;
  const x = px(c) - rad * 0.62, y = py(r) - rad * 0.62;
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, Math.max(4, layout.scale * 0.11), 0, Math.PI * 2);
  ctx.fillStyle = color === "B" ? "#ffd54a" : "#e0452f";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(50, 25, 5, 0.85)";
  ctx.stroke();
  ctx.restore();
}

function drawChessSelection() {
  if (!G.chessSel) return;
  const { r, c } = G.chessSel;
  const t = topStone(G.board[r] && G.board[r][c]);
  if (!t || !t.chess) return;
  const s = layout.scale;
  /* 선택된 기물 링 */
  const rad = SIZES[t.size].radius * s + s * 0.14;
  ctx.save();
  ctx.setLineDash([s * 0.16, s * 0.1]);
  ctx.lineWidth = Math.max(2.5, s * 0.08);
  ctx.strokeStyle = "#ffd54a";
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 4;
  ctx.beginPath();
  ctx.arc(px(c), py(r), rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  /* 합법 이동 칸: 빈 칸 = 초록 점 · 잡기 = 빨간 링 */
  const moves = chessSelectionMoves();
  for (const m of moves) {
    const mx = px(m.c), my = py(m.r);
    if (m.capture) {
      const tt = topStone(G.board[m.r][m.c]);
      const rr = SIZES[tt ? tt.size : "M"].radius * s + s * 0.1;
      ctx.save();
      ctx.lineWidth = Math.max(2.6, s * 0.085);
      ctx.strokeStyle = "#e03a25";
      ctx.shadowColor = "rgba(0,0,0,0.35)";
      ctx.shadowBlur = 3;
      ctx.beginPath();
      ctx.arc(mx, my, rr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(4.5, s * 0.17), 0, Math.PI * 2);
      ctx.fillStyle = "rgba(46, 170, 76, 0.88)";
      ctx.fill();
      ctx.lineWidth = Math.max(1.2, s * 0.035);
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.stroke();
      ctx.restore();
    }
  }
}

function chessSelectionMoves() {
  if (!G.chessSel) return [];
  if (G.uiMode !== "place" || !canAct()) return [];
  const sel = G.chessSel;
  const t = topStone(G.board[sel.r] && G.board[sel.r][sel.c]);
  if (!t || !t.chess || t.color !== myColor()) return [];
  return chessLegalMoves(G.board, sel.r, sel.c, myColor());
}

function drawBackground() {
  const W = layout.cssW;
  ctx.setTransform(layout.dpr, 0, 0, layout.dpr, 0, 0);
  ctx.clearRect(0, 0, W, W);
  if (layout.wood) ctx.drawImage(layout.wood, 0, 0, W, W);
  ctx.strokeStyle = "rgba(58, 34, 14, 0.72)";
  ctx.lineWidth = Math.max(1, layout.scale * 0.035);
  ctx.beginPath();
  for (let i = 0; i < N; i++) {
    ctx.moveTo(px(i), py(0));
    ctx.lineTo(px(i), py(N - 1));
    ctx.moveTo(px(0), py(i));
    ctx.lineTo(px(N - 1), py(i));
  }
  ctx.stroke();
  ctx.strokeStyle = "rgba(58, 34, 14, 0.9)";
  ctx.lineWidth = Math.max(1.6, layout.scale * 0.06);
  roundRectPath(ctx, px(-0.5), py(-0.5), layout.scale * N, layout.scale * N, layout.scale * 0.15);
  ctx.stroke();
  ctx.fillStyle = "rgba(48, 26, 8, 0.9)";
  for (const [r, c] of [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]]) {
    ctx.beginPath();
    ctx.arc(px(c), py(r), Math.max(2, layout.scale * 0.075), 0, Math.PI * 2);
    ctx.fill();
  }
}

function draw(now) {
  if (!layout.cssW) return;
  drawBackground();
  if (flickAnim) { drawFlickFrame(now); return; }
  if (tween && tween.drawScene) { tween.drawScene(now); return; }

  drawBlockedOverlay(G.board); /* 빗금을 먼저 그려 돌(특히 대 돌)이 그 위에 덮이게 → 잘린 것처럼 안 보임 */
  drawBoardScene(G.board, {});
  drawWinLines(G.winLines);

  /* 마지막 수 표시 */
  if (G.lastMove && G.status !== "finished") {
    if (G.lastMove.type === "place" || G.lastMove.type === "resize") drawMarker(G.lastMove.r, G.lastMove.c, G.lastMove.color);
    else if (G.lastMove.type === "chess_move") drawMarker(G.lastMove.toR, G.lastMove.toC, G.lastMove.color);
  }
  /* 체스 기물 이동 선택 + 합법 이동 칸 하이라이트 */
  if (G.uiMode === "place" && G.chessSel) drawChessSelection();
  /* 크기 조절 선택 링 (고른 층의 돌 위치에 그린다) */
  if (G.uiMode === "resize" && G.selected) {
    const { r, c } = G.selected;
    const cell = G.board[r][c];
    const sel = selectedStone();
    if (sel && cell) {
      const idx = G.selected.layer == null ? cell.length - 1 : G.selected.layer;
      const [ox, oy] = stackOffsetPx(cell.length, idx);
      const rad = SIZES[sel.size].radius * layout.scale + layout.scale * 0.14;
      ctx.save();
      ctx.setLineDash([layout.scale * 0.16, layout.scale * 0.1]);
      ctx.lineWidth = Math.max(2.5, layout.scale * 0.08);
      ctx.strokeStyle = "#ffd54a";
      ctx.shadowColor = "rgba(0,0,0,0.45)";
      ctx.shadowBlur = 4;
      ctx.beginPath();
      ctx.arc(px(c) + ox, py(r) + oy, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
  /* 알까기 조준 */
  if (ptr.flick && ptr.aim) drawAim();

  /* 마우스 호버 고스트 (돌 놓기) */
  if (hover && G.uiMode === "place" && canAct() && !G.chessSel && inBounds(hover.r, hover.c) && !ptr.down) {
    const chk = canPlace(G.board, hover.r, hover.c, myColor());
    if (chk.ok) {
      drawStone(px(hover.c), py(hover.r), PLACE_SIZE, myColor(), 0.42);
      if (chk.stack) {
        const off = STACK_OFF * layout.scale;
        ctx.save();
        ctx.globalAlpha = 0.55;
        drawPip(px(hover.c) + off + R0 * layout.scale * 0.72, py(hover.r) - off * 0.3 - R0 * layout.scale * 0.72, 0.7, String(chk.layer || 2));
        ctx.restore();
      }
    } else {
      const s = layout.scale;
      ctx.save();
      ctx.strokeStyle = "rgba(190, 30, 25, 0.55)";
      ctx.lineWidth = Math.max(2, s * 0.06);
      const cx = px(hover.c), cy = py(hover.r), rr = s * 0.3;
      ctx.beginPath();
      ctx.moveTo(cx - rr, cy - rr); ctx.lineTo(cx + rr, cy + rr);
      ctx.moveTo(cx + rr, cy - rr); ctx.lineTo(cx - rr, cy + rr);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawAim() {
  const { r, c } = ptr.flick;
  const t = topStone(G.board[r][c]);
  if (!t) return;
  const sx = px(c), sy = py(r);
  const aim = ptr.aim;
  const nx = px(ptr.curGx), ny = py(ptr.curGy);
  ctx.save();
  /* 당기는 선 */
  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = "rgba(60, 40, 20, 0.5)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(nx, ny);
  ctx.stroke();
  ctx.setLineDash([]);

  if (aim && aim.len > 0.06) {
    const dirx = aim.dx / aim.len, diry = aim.dy / aim.len;
    const reach = layout.scale * (0.9 + aim.power * 3.8);
    for (let k = 1; k <= 7; k++) {
      const tt = k / 7;
      ctx.beginPath();
      ctx.arc(sx + dirx * reach * tt, sy + diry * reach * tt, Math.max(2, layout.scale * 0.075 * (0.55 + tt * 0.65)), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(176, 108, 50, ${0.32 + 0.55 * tt})`;
      ctx.fill();
    }
    const ex = sx + dirx * reach, ey = sy + diry * reach;
    ctx.fillStyle = aim.power > 0.85 ? "#c0392b" : "#8a4a1c";
    ctx.beginPath();
    ctx.moveTo(ex + dirx * 13, ey + diry * 13);
    ctx.lineTo(ex - diry * 8 - dirx * 4, ey + dirx * 8 - diry * 4);
    ctx.lineTo(ex + diry * 8 - dirx * 4, ey - dirx * 8 - diry * 4);
    ctx.closePath();
    ctx.fill();
  }
  /* 파워 링 */
  const rad = SIZES[t.size].radius * layout.scale + layout.scale * 0.2;
  ctx.lineWidth = Math.max(3, layout.scale * 0.11);
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.beginPath();
  ctx.arc(sx, sy, rad, 0, Math.PI * 2);
  ctx.stroke();
  if (aim && aim.power > 0) {
    ctx.strokeStyle = aim.power > 0.85 ? "#e0452f" : "#ffd54a";
    ctx.beginPath();
    ctx.arc(sx, sy, rad, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * aim.power);
    ctx.stroke();
  }
  ctx.restore();
}

/* ------------------------------ 알까기 애니메이션 ------------------------------ */
function animateFlick(prevBoard, from, vx, vy, finalBoard) {
  return new Promise((resolve) => {
    const sim = new FlickSim(prevBoard, from, vx, vy);
    if (sim.error) { resolve(false); return; }
    G.animating = true;
    flickAnim = {
      sim,
      acc: 0,
      last: performance.now(),
      phase: "sim",
      snapStart: 0,
      snapDur: 340,
      fallAnims: [],
      finalBoard,
      resolve,
      clackCount: 0,
      snapSoundDone: false,
    };
    requestDraw();
  });
}
function stepFlickAnim(now) {
  const fa = flickAnim;
  if (!fa) return;
  if (fa.phase === "sim") {
    const dt = Math.min(80, Math.max(0, now - fa.last));
    fa.last = now;
    fa.acc += dt;
    const stepMs = 1000 / 60;
    let steps = 0;
    while (fa.acc >= stepMs && !fa.sim.done && steps < 14) {
      fa.sim.step();
      fa.acc -= stepMs;
      steps++;
      if (fa.sim.lastCollisions > 0) {
        Sound.clack(fa.clackCount % 4);
        fa.clackCount += 1;
      }
      while (fa.fallAnims.length < fa.sim.falls.length) {
        const f = fa.sim.falls[fa.fallAnims.length];
        fa.fallAnims.push({ x: f.x, y: f.y, color: f.color, size: f.size, start: now });
        Sound.fall();
        if (fa.sim.falls.length > 0) showToast(pick(FALL_TOASTS), 1100);
      }
    }
    if (fa.sim.done) {
      fa.phase = "snap";
      fa.snapStart = now;
      while (fa.fallAnims.length < fa.sim.falls.length) {
        const f = fa.sim.falls[fa.fallAnims.length];
        fa.fallAnims.push({ x: f.x, y: f.y, color: f.color, size: f.size, start: now });
        Sound.fall();
      }
      Sound.snap();
      showToast(pick(SNAP_TOASTS), 1700);
    }
  } else if (fa.phase === "snap") {
    const t = Math.min(1, (now - fa.snapStart) / fa.snapDur);
    if (t >= 1) {
      flickAnim = null;
      fa.resolve(true);
      requestDraw();
    }
  }
}
function drawFallAnims(fa, now) {
  for (let i = fa.fallAnims.length - 1; i >= 0; i--) {
    const f = fa.fallAnims[i];
    const t = (now - f.start) / 700;
    if (t >= 1) { fa.fallAnims.splice(i, 1); continue; }
    const gx = f.x + (f.x < 7 ? -0.35 : 0.35) * t;
    const gy = f.y + (f.y < 7 ? -0.2 : 0.2) * t + 0.9 * t * t;
    drawStone(px(gx), py(gy), f.size, f.color, Math.max(0, 1 - t * 1.05), 1 - 0.8 * t, f.chess || null);
  }
}
function drawFlickFrame(now) {
  const fa = flickAnim;
  if (!fa) return;
  if (fa.phase === "sim") {
    for (const b of fa.sim.bodies) {
      if (b.fallen) continue;
      let ox = 0, oy = 0;
      if (b.stackSize > 1) {
        const [dx, dy] = stackOffsetPx(b.stackSize, (b.stackLayer || 1) - 1);
        ox = dx; oy = dy;
      }
      drawStone(px(b.x) + ox, py(b.y) + oy, b.size, b.color, 1, 1, b.chess || null);
    }
    for (const b of fa.sim.bodies) {
      if (b.fallen) continue;
      /* 가려진 층 중 바로 위가 꼭대기 돌이면 그 묶음의 층수 배지(2/3)를 그린다 */
      if (b.covered && b.cover && !b.cover.fallen && !b.cover.covered) {
        let ox = 0, oy = 0;
        if (b.stackSize > 1) {
          const [dx, dy] = stackOffsetPx(b.stackSize, (b.stackLayer || 1) - 1);
          ox = dx; oy = dy;
        }
        const tt = b.cover;
        drawPip(px(tt.x) + ox + SIZES[tt.size].radius * layout.scale * 0.74, py(tt.y) + oy - SIZES[tt.size].radius * layout.scale * 0.74, 1, String((b.stackLayer || 1) + 1));
      }
    }
    drawFallAnims(fa, now);
  } else if (fa.phase === "snap") {
    const t = easeOutCubic(Math.min(1, (now - fa.snapStart) / fa.snapDur));
    /* 같은 목적지 칸에 여러 돌이 남으면(안 건드린 스택 유지) 층 오프셋을 적용해 스택으로 그린다 */
    const groups = new Map();
    for (const s of fa.sim.snaps) {
      const key = s.toR + "," + s.toC;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }
    for (const arr of groups.values()) {
      const offs = stackOffsets(arr.length);
      for (let i = 0; i < arr.length; i++) {
        const s = arr[i];
        const gx = s.fromX + (s.toC - s.fromX) * t;
        const gy = s.fromY + (s.toR - s.fromY) * t;
        drawStone(px(gx) + offs[i][0] * layout.scale, py(gy) + offs[i][1] * layout.scale, s.size, s.color, 1, 1, s.chess || null);
      }
    }
    drawFallAnims(fa, now);
  }
}

/* ------------------------------ 돌 놓기 애니메이션 ------------------------------ */
function animatePlace(before, r, c, stack, color) {
  return new Promise((resolve) => {
    const start = performance.now();
    const dur = 160;
    let landed = false;
    G.animating = true;
    tween = {
      start,
      dur,
      step(now) {
        const t = Math.min(1, (now - start) / dur);
        if (t > 0.75 && !landed) {
          landed = true;
          if (stack) Sound.stack(); else Sound.place();
        }
        if (t >= 1) {
          tween = null;
          G.animating = false;
          resolve();
        }
      },
      drawScene(now) {
        const t = Math.min(1, (now - start) / dur);
        const e = t * t;
        drawBoardScene(before, {});
        const cx = px(c), cyT = py(r);
        const prev = before[r][c] || [];
        const n = prev.length + 1; /* 놓은 뒤 층수 (2 또는 3) */
        const [ox, oy] = stackOffsetPx(n, n - 1);
        const tx = cx + ox, ty = cyT + oy;
        const startY = ty - layout.scale * 1.9;
        drawStone(tx, startY + (ty - startY) * e, PLACE_SIZE, color);
      },
    };
    requestDraw();
  });
}

/* ------------------------------ 크기 조절 애니메이션 ------------------------------ */
function drawPushedStack(x, y, stones) {
  if (!stones || !stones.length) return;
  const n = stones.length;
  const offs = stackOffsets(n);
  for (let i = 0; i < n; i++) {
    drawStone(x + offs[i][0] * layout.scale, y + offs[i][1] * layout.scale, stones[i].size, stones[i].color, 1, 1, stones[i].chess || null);
  }
}
function animateResize(before, res, r, c, fromSize, toSize, layerIdx) {
  return new Promise((resolve) => {
    const start = performance.now();
    const dur = 340;
    const pushed = res.pushed || [];
    const toppled = res.toppled || [];
    const hidden = new Set();
    hidden.add(`${r},${c}`);
    for (const ev of pushed) hidden.add(`${ev.fr},${ev.fc}`);
    let started = false;
    let growToastShown = false;
    G.animating = true;
    tween = {
      start,
      dur,
      step(now) {
        const t = Math.min(1, (now - start) / dur);
        if (!started) {
          started = true;
          if (toSize === "L") Sound.grow(); else Sound.place();
        }
        if (t >= 1) {
          tween = null;
          G.animating = false;
          resolve();
        }
      },
      drawScene(now) {
        const t = Math.min(1, (now - start) / dur);
        const e = easeOutCubic(t);
        drawBoardScene(before, { hidden });
        /* 크기가 바뀌는 돌 (고른 층, 기본은 꼭대기) */
        const cell = before[r][c];
        const idx = layerIdx === undefined || layerIdx === null ? cell.length - 1 : layerIdx;
        const n = cell.length;
        const offs = stackOffsets(n);
        const cx = px(c), cy = py(r);
        const r0 = SIZES[fromSize].radius * layout.scale;
        const r1 = SIZES[toSize].radius * layout.scale;
        const rad = r0 + (r1 - r0) * e;
        /* 층 순서대로 그린다: 바꿔지는 층은 크기 보간, 나머지는 그대로 (위층이 덮는다).
           소(S)로 작아져 굴러떨어진 위층 돌들은 여기서 그리지 않고 아래에서 이동 애니메이션으로 그린다. */
        const hasToppledAbove = toppled.length > 0 && idx < n - 1;
        for (let i = 0; i < n; i++) {
          if (hasToppledAbove && i > idx) continue;
          const sx = cx + offs[i][0] * layout.scale, sy = cy + offs[i][1] * layout.scale;
          if (i === idx) drawStoneRad(sx, sy, rad, cell[i].color, 1, cell[i].chess || null);
          else drawStone(sx, sy, cell[i].size, cell[i].color, 1, 1, cell[i].chess || null);
        }
        /* 받침돌이 소로 작아져 굴러떨어지는 위층 돌들 */
        for (const tp of toppled) {
          if (!tp.to) {
            /* 빈 칸이 없어 보드 밖으로 떨어지는 경우: 가장 가까운 가장자리 쪽으로 */
            const dl = c, dr = 14 - c, dt = r, db = 14 - r;
            const m = Math.min(dl, dr, dt, db);
            let dx = 0, dy = 0;
            if (m === dl) dx = -1; else if (m === dr) dx = 1; else if (m === dt) dy = -1; else dy = 1;
            const ex = c + dx * e * 2.2, ey = r + dy * e * 2.2;
            drawStone(px(ex), py(ey), tp.size, tp.color, Math.max(0, 1 - e * 0.95), 1 - 0.55 * e, tp.chess || null);
          } else {
            const [tr, tc] = tp.to;
            const gx = c + (tc - c) * e;
            const gy = r + (tr - r) * e - Math.sin(e * Math.PI) * 0.28;
            drawStone(px(gx), py(gy), tp.size, tp.color, 1, 1, tp.chess || null);
          }
        }
        /* 밀려나는 돌들 */
        for (const ev of pushed) {
          if (ev.tr === null) {
            const dr = ev.fr - r, dc = ev.fc - c;
            const len = Math.hypot(dr, dc) || 1;
            const extra = 0.2 + e * 0.9;
            const gx = ev.fc + (dc / len) * extra;
            const gy = ev.fr + (dr / len) * extra;
            for (const st of ev.stones) {
              drawStone(px(gx), py(gy), st.size, st.color, Math.max(0, 1 - e * 0.95), 1 - 0.55 * e, st.chess || null);
            }
          } else {
            const fx = px(ev.fc), fy = py(ev.fr);
            const txp = px(ev.tc), typ = py(ev.tr);
            drawPushedStack(fx + (txp - fx) * e, fy + (typ - fy) * e, ev.stones);
          }
        }
      },
    };
    requestDraw();
  });
}

/* =====================================================================
   UI / 화면
   ===================================================================== */
function showScreen(name) {
  G.screen = name;
  $("screen-home").classList.toggle("active", name === "home");
  $("screen-game").classList.toggle("active", name === "game");
  if (name === "game") setTimeout(resizeCanvas, 0);
}

/* AI 대전: AI가 두는 색 (사람 색의 반대) */
function aiColor() { return G.aiHuman === "B" ? "W" : "B"; }
function aiAssignToast() {
  return G.aiHuman === "W" ? "랜덤 배정: 당신은 백돌! (AI 선공)" : "랜덤 배정: 당신은 흑돌! (선공)";
}

function myColor() {
  if (G.mode === "online") return G.online ? G.online.color : null;
  if (G.mode === "ai") return G.aiHuman;
  return G.turn; /* 같은 폰 2인: 지금 차례인 사람 */
}

function canAct() {
  if (G.animating) return false;
  if (G.status !== "playing") return false;
  if (G.mode === "online") return !!G.online && G.online.color === G.turn;
  if (G.mode === "ai") return G.turn === G.aiHuman;
  return true;
}

function toastTurnBlocked() {
  if (G.animating) return;
  if (G.status === "waiting") { showToast("아직 상대가 입장하지 않았어요!", 1400); return; }
  if (G.status === "finished") return;
  if (G.mode === "online") showToast("상대 차례예요. 잠시만!", 1100);
  else if (G.mode === "ai" && G.turn !== G.aiHuman) showToast("AI가 생각 중... 🤖", 900);
}

const MODE_INFO = {
  place: "<b>빈 교차점</b>, 또는 <b>1층 돌 위(내 돌·상대 돌 모두)</b>에 얹기(돌돌 O). <b>소(S)</b> 위엔 얹기 불가 · <b>중(M)</b> 최대 2층 · <b>대(L)</b> 포함 칸 최대 3층! 대돌 주변 8칸(대각선 포함, 빗금)은 못 놓아요. <b>내 체스 기물을 탭하면 이동</b>할 수 있어요(1턴, 초록 점=이동·빨간 링=통째로 잡기)! 체스 기물 위엔 못 얹어요.",
  flick: "내 돌을 <b>뒤로 당겼다 놓으면 알까기</b>! 1턴을 쓰고, 부딪힌 돌은 날아가요. 멈추면 ‘이유는 모르겠지만’ 움직인 돌만 가장 가까운 <b>빈 칸(1층) 또는 1층 돌 위(2층)</b>로 자동 정렬 (안 건드린 스택 유지, 소(S)·체스 위엔 못 얹고 중 2층·대 3층 한도 유지)! <b>체스 기물은 알까기 발사 불가 (단, 맞아서 튕겨 나가긴 함! 킹만은 맞아도 안 움직여요)</b>",
  resize: "내 돌을 탭해 고르고 <b>소/중/대</b> 선택(1턴). 깔려 있는 내 돌도 층을 골라 크기 변경 가능! 대는 엄청 무겁고 주변 8칸(대각선 포함) 돌을 1칸씩 연쇄로 밀쳐내요. 소는 가볍고 멀리 날아가요. 받침돌을 소로 줄이면 위 돌이 굴러떨어져요! <b>체스 기물은 크기 조절 못 해!</b>",
  transform: "내 <b>일반 꼭대기 돌</b>을 탭하면 1턴으로 <b>체스 기물 6종(킹·퀸·룩·비숍·나이트·폰) 중 랜덤</b> 변신! <b>킹은 인당 1개</b>만 나와서, 킹이 나온 뒤에는 나머지 5종 중 랜덤이에요. 내 <b>체스 기물</b>을 탭하면 1턴으로 <b>일반 돌(M)로 되돌아와</b>요. 이동은 놓기 모드에서 기물을 탭(1턴 · 폰은 상하좌우 1칸 이동·대각선 4방향 1칸 잡기), 상대 돌 칸으로 가면 스택을 <b>통째로 잡기</b>! 단 <b>킹은 잡을 수 없고</b>, 체크메이트를 당하면 <b>회피할 1턴</b> 안에 체크를 풀지 못하면 패배해요!",
};
const MODE_WARN = {
  place: "대돌 주변 8칸(대각선 포함, 빗금)은 주인도 못 놓아요! 소 돌·체스 기물 위에는 못 얹어요!",
  flick: "돌을 너무 세게 튕기면 보드 밖으로 떨어져 증발해요! 체스 기물은 발사 불가(맞아서 날아가긴 해요). 킹은 맞아도 안 움직여요!",
  resize: "대로 키우면 주변 8칸(대각선 포함) 돌이 밀려나고, 내 돌도 그 주변 8칸이 막혀요! 체스 기물은 크기 조절 불가",
  transform: "변신·되돌리기 모두 1턴 소모! 킹은 인당 1개 · 잡기/알까기 불가 · 체크메이트 회피 1턴 안에 못 풀면 패배!",
};

/* 차례 배너 문구: '나 차례 · 내 차례!' 처럼 차례가 두 번 겹치지 않게 */
function turnBannerText(names) {
  const tn = names[G.turn] || "";
  if (G.mode === "ai") {
    if (G.turn === G.aiHuman) return tn && tn !== "나" ? `${tn} 차례!` : "내 차례!";
    return "AI 차례 · 생각 중...";
  }
  if (G.mode === "online" && G.online) {
    if (G.turn === G.online.color) return tn && tn !== "나" ? `${tn} 차례!` : "내 차례!";
    return tn && tn !== "상대" ? `${tn} 차례` : "상대 차례";
  }
  return `${tn} 차례`;
}

function updateUI() {
  if (G.screen !== "game") { $("btn-mute").textContent = Sound.muted ? "🔇" : "🔊"; return; }
  /* 배너 */
  const names = displayNames();
  $("chip-B-name").textContent = names.B;
  $("chip-W-name").textContent = names.W;
  const banner = $("banner");
  if (G.status === "waiting") banner.textContent = "상대 기다리는 중...";
  else if (G.status === "finished") banner.textContent = G.winner === "D" ? "동시 오목! 무승부!" : `${names[G.winner]} 승리!`;
  else banner.textContent = turnBannerText(names);

  /* 플레이어 칩 */
  $("chip-B").classList.toggle("active", G.status === "playing" && G.turn === "B");
  $("chip-W").classList.toggle("active", G.status === "playing" && G.turn === "W");
  let tagB = "", tagW = "";
  if (G.mode === "ai") { tagB = G.aiHuman === "B" ? "나" : "CPU"; tagW = G.aiHuman === "W" ? "나" : "CPU"; }
  else if (G.mode === "online" && G.online) {
    tagB = G.online.color === "B" ? "나" : G.players && G.players.B ? "상대" : "대기";
    tagW = G.online.color === "W" ? "나" : G.players && G.players.W ? "상대" : "대기";
  }
  $("chip-B-tag").textContent = chipTagText(names.B, tagB);
  $("chip-W-tag").textContent = chipTagText(names.W, tagW);

  /* 모드 버튼 */
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === G.uiMode);
    b.disabled = G.status !== "playing";
  });

  /* 크기 버튼 */
  const selCell = G.selected ? G.board[G.selected.r][G.selected.c] : null;
  const selIdx = selCell ? (G.selected.layer == null ? selCell.length - 1 : G.selected.layer) : -1;
  const selStone = selCell ? selCell[selIdx] || null : null;
  const mineLayers = selCell ? myResizableLayers(selCell, myColor()) : [];
  const canResize = G.uiMode === "resize" && canAct() && !!selStone && selStone.color === myColor() && !selStone.chess;
  document.querySelectorAll(".size-btn").forEach((b) => {
    b.disabled = !canResize;
    b.classList.toggle("current", !!selStone && !selStone.chess && selStone.size === b.dataset.size);
  });
  /* 층 선택 버튼 (내 돌이 2개 이상 쌓인 칸에서만 표시) */
  const layerRow = $("layer-row");
  if (layerRow) {
    const showLayers = G.uiMode === "resize" && canAct() && !!selCell && mineLayers.length >= 2;
    layerRow.classList.toggle("hidden", !showLayers);
    document.querySelectorAll(".layer-btn").forEach((b) => {
      const idx = Number(b.dataset.layer);
      const has = showLayers && idx < selCell.length && mineLayers.includes(idx);
      b.classList.toggle("hidden", !has);
      b.classList.toggle("active", has && idx === selIdx);
      b.disabled = !has || !canAct();
    });
  }
  let hint = "";
  if (G.uiMode === "place") {
    if (G.chessSel) hint = "기물 이동: 초록 점(이동)·빨간 링(잡기)을 탭! (다시 탭하면 취소)";
    else hint = "빈 칸 또는 1층 돌 위를 탭! 내 체스 기물은 탭해 이동(1턴)";
  } else if (G.uiMode === "flick") hint = "내 돌을 뒤로 당겼다 놓으면 알까기! 체스 기물은 발사 불가";
  else if (G.uiMode === "transform") hint = "변신할 내 일반 돌 · 되돌릴 내 체스 기물을 탭! (1턴)";
  else if (!selStone) hint = "크기를 바꿀 내 돌을 탭하세요 (1턴) · 체스 기물은 불가";
  else hint = `${selStone.color === "B" ? "흑" : "백"} 돌(${SIZES[selStone.size].label}) · ${selIdx + 1}층 → 새 크기를 고르세요`;
  $("size-hint").textContent = hint;

  /* 모드 설명 */
  $("mode-info").innerHTML = MODE_INFO[G.uiMode] || "";
  const warn = MODE_WARN[G.uiMode] || "";
  $("mode-warning").textContent = warn;
  $("mode-warning").classList.toggle("hidden", !warn);

  /* 상태 줄 */
  let statusLine = "";
  if (G.mode === "online") {
    if (G.status === "waiting") statusLine = "친구가 입장하면 자동으로 시작돼요";
    else statusLine = `방 코드 ${G.online ? G.online.code : ""} · ${G.round}라운드`;
  } else if (G.mode === "local") statusLine = "같은 폰에서 번갈아 둬요 · 무르기는 사이드 버튼";
  else statusLine = `당신은 ${G.aiHuman === "B" ? "흑" : "백"}! AI는 ${aiColor() === "B" ? "흑" : "백"}으로 두며 얹기·알까기·크기 조절·체스 변신도 해요`;
  $("status-line").textContent = statusLine;

  /* 온라인 박스 */
  $("online-box").classList.toggle("hidden", G.mode !== "online");
  if (G.mode === "online" && G.online) $("room-code").textContent = G.online.code;

  /* 무르기 */
  $("btn-undo").classList.toggle("hidden", G.mode === "online" || !G.history.length || G.animating);

  /* 다시 대전 */
  const rm = $("btn-rematch");
  rm.classList.toggle("hidden", G.status !== "finished");
  rm.textContent = G.mode === "online" ? "다시 대전!" : "한 판 더!";

  /* 다시 대전 메모 */
  const note = $("rematch-note");
  if (G.mode === "online" && G.online && G.status === "finished") {
    const mine = !!(G.rematchVotes && G.rematchVotes[G.online.color]);
    const other = !!(G.rematchVotes && G.rematchVotes[G.online.color === "B" ? "W" : "B"]);
    if (mine && !other) { note.textContent = "상대 응답을 기다리는 중..."; note.classList.remove("hidden"); }
    else if (!mine && other) { note.textContent = "상대가 다시 대전을 원해요! 버튼을 눌러 주세요"; note.classList.remove("hidden"); }
    else note.classList.add("hidden");
  } else note.classList.add("hidden");

  /* 결과 모달 버튼 라벨 */
  const rbtn = $("btn-result-rematch");
  if (G.mode === "online" && G.online) {
    const mine = !!(G.rematchVotes && G.rematchVotes[G.online.color]);
    rbtn.textContent = mine ? "상대 응답 기다리는 중..." : "다시 대전!";
    rbtn.disabled = mine;
  } else {
    rbtn.textContent = "한 판 더!";
    rbtn.disabled = false;
  }

  /* 대기 오버레이 */
  const wo = $("waiting-overlay");
  const waiting = G.mode === "online" && G.status === "waiting";
  wo.classList.toggle("hidden", !waiting);
  if (waiting && G.online) {
    $("wait-code").textContent = G.online.code;
    $("wait-link").textContent = shareLink();
  }

  $("btn-mute").textContent = Sound.muted ? "🔇" : "🔊";
  requestDraw();
}

function shareLink() {
  if (!G.online) return "";
  return `${location.origin}${location.pathname}?room=${G.online.code}`;
}

/* ------------------------------ 결과 모달 ------------------------------ */
let resultShownFor = null;
function showResultModal(winner) {
  const names = displayNames();
  const title = winner === "D" ? "동시 오목! 무승부!" : `${names[winner]} 승리!`;
  let sub = "";
  if (G.finishReason === "checkmate" && winner !== "D") {
    sub = "킹 체크메이트를 회피 1턴 안에 막지 못했어요! 👑";
  } else
  if (G.mode === "ai") {
    sub = winner === "D" ? "AI랑 비겼다! 한 판 더?" : winner === G.aiHuman ? "AI를 이겼다! 🎉" : "AI 승리... 한 판 더 하자!";
  } else if (G.mode === "online" && G.online) {
    sub = winner === "D" ? "둘 다 5목! 진짜 무승부!" : winner === G.online.color ? "내가 이겼다! 🎉" : `${names[winner]} 승리... 다음 판 가자!`;
  } else {
    sub = winner === "D" ? "둘 다 5목! 무승부!" : `${names[winner]} 승리!`;
  }
  $("result-title").textContent = (winner === "D" ? "🤝 " : "🏆 ") + title;
  $("result-sub").textContent = sub;
  $("result-modal").classList.remove("hidden");
  resultShownFor = "shown";
}
function hideResultModal() {
  $("result-modal").classList.add("hidden");
  resultShownFor = null;
}
function onGameFinished(winner) {
  if (resultShownFor === "shown") return;
  if (winner === "D") Sound.draw(); else Sound.win();
  showResultModal(winner);
  updateUI();
}

/* ------------------------------ 홈/온라인 패널 ------------------------------ */
function setOnlineMsg(t) { $("online-msg").textContent = t || ""; }
function openOnlinePanel() {
  $("menu-card").classList.add("hidden");
  $("online-panel").classList.remove("hidden");
  setOnlineMsg("");
  try { $("online-panel").scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_) {}
}
function closeOnlinePanel() {
  if (match.active) cancelMatch();
  $("match-wait").classList.add("hidden");
  $("online-panel").classList.add("hidden");
  $("menu-card").classList.remove("hidden");
  setOnlineMsg("");
}

/* =====================================================================
   로컬 / AI 수 실행
   ===================================================================== */
function pushHistory() {
  G.history.push({
    board: cloneBoard(G.board),
    turn: G.turn,
    status: G.status,
    winner: G.winner,
    winLines: G.winLines.map((l) => ({ color: l.color, cells: l.cells.map((p) => ({ r: p.r, c: p.c })) })),
    lastMove: G.lastMove,
    kingEscape: { ...G.kingEscape },
    kingSeen: { ...G.kingSeen },
    finishReason: G.finishReason,
  });
  if (G.history.length > 60) G.history.shift();
}

function clearSelection() {
  G.selected = null;
  G.chessSel = null;
}

/* 지금 고른 층의 돌 (layer 생략 시 꼭대기) */
function selectedStone() {
  if (!G.selected) return null;
  const cell = G.board[G.selected.r] && G.board[G.selected.r][G.selected.c];
  if (!cell || !cell.length) return null;
  const idx = G.selected.layer == null ? cell.length - 1 : G.selected.layer;
  return cell[idx] || null;
}

/* 이 칸에서 내 색 돌이 있는 층 인덱스들 (0 = 바닥) */
function myLayerIndices(cell, color) {
  const out = [];
  if (!cell) return out;
  for (let i = 0; i < cell.length; i++) if (cell[i].color === color) out.push(i);
  return out;
}

/* 크기 조절 대상이 될 수 있는 내 돌 층 (체스 기물은 크기 조절 불가) */
function myResizableLayers(cell, color) {
  const out = [];
  if (!cell) return out;
  for (let i = 0; i < cell.length; i++) if (cell[i].color === color && !cell[i].chess) out.push(i);
  return out;
}

/* ------------------------------ 킹 체크메이트 규칙 ------------------------------
   - 킹은 잡을 수 없고 알까기로도 안 움직인다(engine.js).
   - 체크메이트(체스 행동만으로 체크 해소 불가)를 당하면 바로 끝나지 않고
     회피할 1턴을 준다. 회피 턴에는 놓기·알까기·크기 조절·되돌리기까지 전부 가능.
   - 회피 턴이 끝났는데도 여전히 체크 상태면 패배.
   - 온라인은 서버(Worker)가 이 저장소 밖이라 클라이언트가 같은 기준으로 판정한다. */
function otherColor(color) { return color === "B" ? "W" : "B"; }

function updateKingSeen(board) {
  for (const col of ["B", "W"]) if (hasKing(board, col)) G.kingSeen[col] = true;
}

/* 변신 기물 뽑기: 이번 판에 킹이 이미 나왔으면 K 제외(나머지 5종 각 1/5) */
function rollTransformPiece(board, color) {
  const exclude = G.kingSeen[color] || hasKing(board, color) ? ["K"] : [];
  return randomChessPiece(exclude);
}

/* mover 의 수가 끝난 뒤 킹 규칙 판정.
   반환: { winner, warnings: [체크메이트 경고를 받을 색...] } */
function evaluateKingRules(board, mover) {
  updateKingSeen(board);
  const warnings = [];
  /* 회피 턴을 받은 사람이 수를 뒀으면, 체크를 풀었는지부터 본다 */
  if (G.kingEscape[mover]) {
    G.kingEscape[mover] = false;
    if (isKingInCheck(board, mover)) return { winner: otherColor(mover), warnings };
  }
  for (const col of [otherColor(mover), mover]) {
    if (isCheckmate(board, col)) {
      if (!G.kingEscape[col]) warnings.push(col);
      G.kingEscape[col] = true;
    } else if (!isKingInCheck(board, col)) {
      G.kingEscape[col] = false;
    }
  }
  return { winner: null, warnings };
}

function kingWarningToast(warnings) {
  if (!warnings || !warnings.length) return;
  const names = displayNames();
  const who = warnings.map((col) => names[col] || (col === "B" ? "흑" : "백")).join("·");
  showToast(`👑 체크메이트! ${who} 킹 위험! 이번 1턴 안에 체크를 풀지 못하면 패배해요!`, 3200, true);
  Sound.invalid();
}

function finishLocalMove(board, mover, lastMove) {
  const w = checkWin(board);
  G.board = board;
  G.lastMove = lastMove;
  G.winner = w.winner;
  G.winLines = w.lines;
  clearSelection();
  G.animating = false;
  if (w.winner) {
    G.finishReason = null;
    G.status = "finished";
    updateUI();
    requestDraw();
    onGameFinished(w.winner);
    return;
  }
  const king = evaluateKingRules(board, mover);
  if (king.winner) {
    G.winner = king.winner;
    G.finishReason = "checkmate";
    G.status = "finished";
    updateUI();
    requestDraw();
    onGameFinished(king.winner);
    return;
  }
  G.turn = otherColor(mover);
  updateUI();
  requestDraw();
  if (king.warnings.length) kingWarningToast(king.warnings);
  if (G.mode === "ai" && G.turn === aiColor()) scheduleAI();
  else if (G.mode === "ai" && G.turn === G.aiHuman && !king.warnings.length) showToast("네 차례예요!", 800);
}

async function handleTapPlace(r, c) {
  if (!canAct()) { toastTurnBlocked(); return; }
  const color = myColor();
  /* 체스 기물 선택 중: 합법 이동 칸이면 이동, 다른 내 기물이면 선택 변경, 그 외엔 선택 해제 */
  if (G.chessSel) {
    const sel = G.chessSel;
    const moves = chessSelectionMoves();
    const mv = moves.find((m) => m.r === r && m.c === c);
    if (mv) { await performChessMove(sel.r, sel.c, r, c); return; }
    const tt = topStone(G.board[r][c]);
    if (tt && tt.chess && tt.color === color && !(r === sel.r && c === sel.c)) {
      G.chessSel = { r, c };
      Sound.place();
      updateUI();
      requestDraw();
      return;
    }
    G.chessSel = null;
    updateUI();
    requestDraw();
    return;
  }
  /* 내 체스 기물을 탭하면 이동 선택 */
  const cellTop = topStone(G.board[r][c]);
  if (cellTop && cellTop.chess && cellTop.color === color) {
    G.chessSel = { r, c };
    Sound.place();
    updateUI();
    requestDraw();
    return;
  }
  const chk = canPlace(G.board, r, c, color);
  if (!chk.ok) {
    showToast(chk.code === "blocked" ? blockedToastMessage() : chk.message, 1500, true);
    Sound.invalid();
    return;
  }
  if (G.mode === "online") {
    clearSelection();
    await onlineSendMove({ type: "place", r, c });
    return;
  }
  const stack = !!chk.stack;
  pushHistory();
  const before = G.board;
  const after = applyPlace(before, r, c, color, PLACE_SIZE);
  clearSelection();
  await animatePlace(before, r, c, stack, color);
  if (stack) showToast(stackToastForLayer(chk.layer || 2), 1300);
  finishLocalMove(after, color, { type: "place", r, c, color, stack, layer: chk.layer || 1 });
}

/* v10-2: 알까기·크기 조절 모드에서 내 체스 기물을 누르면 놓기(체스 이동) 모드로 자동 전환하고 기물을 선택 */
function switchToChessMove(r, c, msg) {
  G.uiMode = "place";
  G.selected = null;
  G.chessSel = { r, c };
  ptr.flick = null;
  ptr.aim = null;
  Sound.place();
  showToast(msg, 1500);
  updateUI();
  requestDraw();
}

async function handleTapResize(r, c) {
  if (!canAct()) { toastTurnBlocked(); return; }
  if (resizeBusy || isResizeModalOpen()) return;
  const cell = G.board[r][c];
  if (!cell || !cell.length) { showToast("그 자리에 돌이 없어요. 내 돌을 탭하세요!", 1300, true); Sound.invalid(); return; }
  const my = myColor();
  const allMine = myLayerIndices(cell, my);
  if (!allMine.length) { showToast("내 돌이 있는 칸을 골라 주세요!", 1300, true); Sound.invalid(); return; }
  /* v10-2: 내 꼭대기 체스 기물 → 크기 조절 대신 체스 이동 모드로 자동 전환 */
  const top = topStone(cell);
  if (top && top.chess && top.color === my) { switchToChessMove(r, c, "체스 기물은 변경 불가 → 체스 이동으로 전환!"); return; }
  const mine = myResizableLayers(cell, my);
  if (!mine.length) { showToast("체스 기물은 크기 조절 못 해!", 1400, true); Sound.invalid(); return; }
  const topMine = mine[mine.length - 1];
  /* v10-1: 2층·3층 쌓인 칸은 층 선택 + 크기 조절 모달 (1층 단일 돌은 아래 빠른 흐름 유지) */
  if (cell.length >= 2) {
    const keep = G.selected && G.selected.r === r && G.selected.c === c && mine.includes(G.selected.layer) ? G.selected.layer : topMine;
    Sound.place();
    openResizeModal(r, c, keep);
    return;
  }
  /* 1층 단일 돌: 탭으로 바로 고르고 하단 소/중/대 버튼 */
  if (mine.length === 1) {
    if (G.selected && G.selected.r === r && G.selected.c === c && G.selected.layer === mine[0]) G.selected = null;
    else G.selected = { r, c, layer: mine[0] };
  } else {
    const keep = G.selected && G.selected.r === r && G.selected.c === c && mine.includes(G.selected.layer);
    G.selected = { r, c, layer: keep ? G.selected.layer : topMine };
  }
  Sound.place();
  updateUI();
  requestDraw();
}

/* ------------------------------ v10-1: 크기 조절 층 선택 모달 ------------------------------ */
let resizePending = null; /* { r, c, layer, color } — 모달에서 고른 칸·층 */
let resizeBusy = false;   /* 크기 버튼을 누른 뒤 실행이 끝날 때까지 잠금 (연타·중복 전송 방지) */
function isResizeModalOpen() {
  const m = $("resize-modal");
  return !!m && !m.classList.contains("hidden");
}
function closeResizeModal() {
  const m = $("resize-modal");
  if (m) m.classList.add("hidden");
  resizePending = null;
}
/* 취소 · 배경 탭 · Esc: 아무것도 바꾸지 않고 닫기 (턴 소모 0) */
function cancelResizeModal() {
  if (resizeBusy) return;
  const had = isResizeModalOpen();
  closeResizeModal();
  if (had) { G.selected = null; updateUI(); requestDraw(); }
}
function renderResizeModal() {
  if (!resizePending) return;
  const { r, c } = resizePending;
  const cell = G.board[r][c];
  if (!cell || !cell.length) { closeResizeModal(); return; }
  const my = myColor();
  const box = $("resize-layers");
  box.innerHTML = "";
  for (let i = cell.length - 1; i >= 0; i--) {
    const st = cell[i];
    const mine = st.color === my;
    const selectable = mine && !st.chess;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "resize-layer" + (selectable ? "" : " disabled");
    btn.dataset.layer = String(i);
    btn.setAttribute("role", "option");
    btn.disabled = !selectable;
    const colorName = st.color === "B" ? "흑" : "백";
    const cur = st.chess ? `체스 ${chessName(st.chess)} — 변경 불가` : SIZES[st.size].label;
    const tags = [];
    if (!mine) tags.push("상대 돌");
    if (st.chess) tags.push("체스 기물");
    btn.innerHTML =
      `<span class="rl-badge">${i + 1}층</span>` +
      `<span class="stone-dot ${st.color === "B" ? "black" : "white"}"></span>` +
      `<span class="rl-name">${colorName} 돌</span>` +
      `<span class="rl-cur${st.chess ? " chess" : ""}">${cur}</span>` +
      tags.map((t) => `<span class="rl-tag">${t}</span>`).join("");
    if (selectable) btn.addEventListener("click", () => selectResizeLayer(i));
    box.appendChild(btn);
  }
  updateResizeModalUI();
}
function updateResizeModalUI() {
  if (!resizePending) return;
  const { r, c, layer } = resizePending;
  const cell = G.board[r][c];
  const st = cell && cell[layer];
  if (!st) return;
  const colorName = st.color === "B" ? "흑" : "백";
  $("resize-size-label").textContent = `${layer + 1}층 · ${colorName} 돌(${SIZES[st.size].label})`;
  document.querySelectorAll(".rsize-btn").forEach((b) => {
    const cur = !st.chess && b.dataset.size === st.size;
    b.classList.toggle("current", cur);
    b.setAttribute("aria-pressed", cur ? "true" : "false");
    b.disabled = cur || !!st.chess || resizeBusy;
  });
  document.querySelectorAll("#resize-layers .resize-layer").forEach((b) => {
    const isSel = Number(b.dataset.layer) === layer;
    b.classList.toggle("selected", isSel);
    b.setAttribute("aria-selected", isSel ? "true" : "false");
  });
  G.selected = { r, c, layer }; /* 캔버스에 고른 층 강조 */
  requestDraw();
}
function selectResizeLayer(i) {
  if (resizeBusy || !resizePending) return;
  const cell = G.board[resizePending.r][resizePending.c];
  const st = cell && cell[i];
  if (!st || st.color !== myColor() || st.chess) return;
  resizePending.layer = i;
  Sound.place();
  updateResizeModalUI();
  updateUI();
}
function openResizeModal(r, c, layer) {
  resizePending = { r, c, layer, color: myColor() };
  resizeBusy = false;
  const cancel = $("btn-resize-cancel");
  if (cancel) cancel.disabled = false;
  renderResizeModal();
  $("resize-modal").classList.remove("hidden");
  updateUI();
  requestDraw();
  const sel = document.querySelector("#resize-layers .resize-layer.selected");
  if (sel && sel.focus) { try { sel.focus({ preventScroll: true }); } catch (_) { sel.focus(); } }
}
/* 소/중/대 버튼: 누르는 즉시 잠그고 모달을 닫은 뒤 그 층(layerIdx)에 바로 적용 */
async function confirmResizeModal(size) {
  if (resizeBusy || !resizePending) return;
  const p = { ...resizePending };
  resizeBusy = true;
  $("btn-resize-cancel").disabled = true;
  document.querySelectorAll(".rsize-btn").forEach((b) => { b.disabled = true; });
  document.querySelectorAll("#resize-layers .resize-layer").forEach((b) => { b.disabled = true; });
  closeResizeModal();
  G.selected = null;
  try {
    await performResize(p.r, p.c, size, p.layer);
  } finally {
    resizeBusy = false;
    const cb = $("btn-resize-cancel");
    if (cb) cb.disabled = false;
    updateUI();
    requestDraw();
  }
}

async function performResize(r, c, size, layer) {
  if (!canAct()) { toastTurnBlocked(); return; }
  const color = myColor();
  const res = applyResize(G.board, r, c, color, size, layer);
  if (!res.ok) {
    showToast(res.message, 1400, true);
    Sound.invalid();
    return;
  }
  if (G.mode === "online") {
    clearSelection();
    await onlineSendMove({ type: "resize", r, c, size, layer: res.layer });
    return;
  }
  pushHistory();
  const before = G.board;
  clearSelection();
  await animateResize(before, res, r, c, res.from, res.to, res.layer);
  if (size === "L") showToast(pick(GROW_TOASTS), 1700);
  if (res.fellCount > 0) showToast(`밀려난 돌 ${res.fellCount}개 낙하!`, 1600);
  if (res.toppled && res.toppled.length) { showToast("받침돌이 너무 작아져서 위 돌이 떨어졌어!", 1800); Sound.fall(); }
  finishLocalMove(res.board, color, { type: "resize", r, c, color, layer: res.layer, from: res.from, to: res.to, pushed: res.pushed, toppled: res.toppled, fellCount: res.fellCount });
}

async function performFlick(r, c, vx, vy) {
  if (!canAct()) { toastTurnBlocked(); return; }
  const color = myColor();
  const src = validateFlickSource(G.board, r, c, color);
  if (!src.ok) { showToast(src.message, 1400, true); Sound.invalid(); return; }
  if (G.mode === "online") {
    clearSelection();
    await onlineSendMove({ type: "flick", r, c, vx: Math.round(vx * 1000) / 1000, vy: Math.round(vy * 1000) / 1000 });
    return;
  }
  clearSelection();
  Sound.whoosh();
  pushHistory();
  const before = G.board;
  const fin = applyFlick(before, { r, c }, vx, vy);
  await animateFlick(before, { r, c }, fin.vx, fin.vy, fin.board);
  G.animating = false;
  finishLocalMove(fin.board, color, { type: "flick", r, c, color, vx: fin.vx, vy: fin.vy, eliminated: fin.eliminated });
}

/* ------------------------------ 체스 변신 / 이동 ------------------------------ */
function transformToastText(res) {
  if (res && res.action === "revert") return "일반 돌로 되돌아왔다!";
  return `체스 ${chessName(res ? res.piece : "")}(으)로 변신!`;
}
function chessMoveToastText(lm) {
  const nm = chessName(lm && lm.piece);
  if (lm && lm.capture && lm.wholeStack) return `통째로 잡았다! ${nm}의 기습!`;
  return `${nm}이(가) 상대 돌을 잡았다!`;
}

/* ------------------------------ v10: 변신 확인 모달 ------------------------------ */
let transformPending = null; /* { r, c, color, action, prevPiece } — 확인 대기 중인 변신 */
let transformBusy = false;    /* 확인 버튼을 누른 뒤 실행이 끝날 때까지 잠금 (연타·중복 전송 방지) */
function isTransformModalOpen() {
  const m = $("transform-modal");
  return !!m && !m.classList.contains("hidden");
}
function closeTransformModal() {
  const m = $("transform-modal");
  if (m) m.classList.add("hidden");
  transformPending = null;
}
/* 취소 · 배경 탭 · Esc: 아무것도 바꾸지 않고 닫기 (턴 소모 0, 온라인 전송 0, 변신 모드 유지) */
function cancelTransformModal() {
  if (transformBusy) return;
  closeTransformModal();
}
function openTransformModal(r, c, v) {
  const revert = v.action === "revert";
  transformPending = { r, c, color: myColor(), action: v.action, prevPiece: v.prevPiece || null };
  $("transform-title").textContent = revert ? "일반 돌로 되돌리시겠습니까?" : "진짜로 변신하시겠습니까?";
  const kingUsed = G.kingSeen[myColor()] || hasKing(G.board, myColor());
  $("transform-sub").textContent = revert
    ? `1턴 소모 · 현재 ${chessName(v.prevPiece)} → 일반 돌(M)`
    : kingUsed
      ? "1턴 소모 · 킹은 이미 나왔어요! 나머지 체스 5종 중 랜덤으로 변신해요!"
      : "1턴 소모 · 체스 6종 중 랜덤으로 변신해요! (킹은 인당 1개)";
  const ok = $("btn-transform-ok");
  ok.textContent = revert ? "되돌리기" : "변신!";
  ok.disabled = false;
  ok.removeAttribute("aria-busy");
  $("transform-modal").classList.remove("hidden");
  const cancel = $("btn-transform-cancel");
  if (cancel && cancel.focus) { try { cancel.focus({ preventScroll: true }); } catch (_) { cancel.focus(); } }
}

/* 변신 모드 탭: 내 꼭대기 돌이면 바로 실행하지 않고 확인 모달만 띄운다 (턴 소모·전송 없음) */
async function handleTapTransform(r, c) {
  if (!canAct()) { toastTurnBlocked(); return; }
  if (transformBusy) return; /* 확인 실행(온라인 전송) 중에만 잠깐 무시 — 요청은 fetchJson 12초 제한으로 반드시 끝난다 */
  if (isTransformModalOpen()) return;
  const v = validateTransform(G.board, r, c, myColor());
  if (!v.ok) { showToast(v.message, 1300, true); Sound.invalid(); return; }
  openTransformModal(r, c, v);
}

/* 확인 모달의 변신! / 되돌리기: 버튼을 누르는 즉시 잠그고 모달을 닫은 뒤 실행 */
async function confirmTransformModal() {
  if (transformBusy || !transformPending) return;
  const p = transformPending;
  const ok = $("btn-transform-ok");
  transformBusy = true;
  ok.disabled = true;
  ok.setAttribute("aria-busy", "true");
  closeTransformModal();
  try {
    await executeTransform(p);
  } finally {
    transformBusy = false;
    ok.disabled = false;
    ok.removeAttribute("aria-busy");
  }
}

/* 실제 변신 실행 (로컬·AI·온라인 동일): 내 일반 꼭대기 돌 → 체스 랜덤 / 내 체스 기물 → 일반 돌(M) (둘 다 1턴) */
async function executeTransform(p) {
  if (!canAct()) { toastTurnBlocked(); return; }
  const { r, c } = p;
  const color = myColor();
  const v = validateTransform(G.board, r, c, color);
  if (!v.ok) { showToast(v.message, 1400, true); Sound.invalid(); return; }
  if (v.action !== p.action) return; /* 확인창을 연 뒤 판이 바뀌어 대상이 달라졌으면 조용히 취소 */
  if (G.mode === "online") {
    clearSelection();
    await onlineSendMove({ type: "transform", r, c });
    return;
  }
  const res = applyTransform(G.board, r, c, color, rollTransformPiece(G.board, color));
  if (!res.ok) { showToast(res.message, 1400, true); Sound.invalid(); return; }
  pushHistory();
  clearSelection();
  if (res.action === "revert") Sound.place(); else Sound.snap();
  showToast(transformToastText(res), 1500);
  finishLocalMove(res.board, color, { type: "transform", r, c, color, action: res.action, piece: res.piece, prevPiece: res.prevPiece, layer: res.layer });
}

/* 체스 기물 이동 (1턴): 놓기 모드에서 내 기물을 선택한 뒤 초록 점/빨간 링 칸을 탭 */
async function performChessMove(r, c, tr, tc) {
  if (!canAct()) { toastTurnBlocked(); return; }
  const color = myColor();
  const v = validateChessMove(G.board, r, c, tr, tc, color);
  if (!v.ok) { showToast(v.message, 1400, true); Sound.invalid(); return; }
  if (G.mode === "online") {
    clearSelection();
    await onlineSendMove({ type: "chess_move", r, c, toR: tr, toC: tc });
    return;
  }
  pushHistory();
  const res = applyChessMove(G.board, r, c, tr, tc, color);
  if (!res.ok) { showToast(res.message, 1400, true); Sound.invalid(); return; }
  clearSelection();
  if (res.capture) Sound.clack(0);
  Sound.place();
  if (res.capture) showToast(chessMoveToastText({ piece: res.piece, capture: res.capture, wholeStack: res.wholeStack }), 1700);
  finishLocalMove(res.board, color, { type: "chess_move", r, c, toR: tr, toC: tc, color, piece: res.piece, capture: res.capture, wholeStack: res.wholeStack, capturedCount: res.capturedCount, leftBehind: res.leftBehind });
}

function undoMove() {
  if (G.mode === "online" || G.animating) return;
  if (!G.history.length) return;
  let restored = null;
  for (let i = 0; i < 3 && G.history.length; i++) {
    restored = G.history.pop();
    if (G.mode !== "ai") break;
    if (restored.turn === G.aiHuman && restored.status === "playing") break;
  }
  if (!restored) return;
  aiToken++;
  clearTimeout(aiTimer);
  G.board = cloneBoard(restored.board);
  G.turn = restored.turn;
  G.status = restored.status;
  G.winner = restored.winner;
  G.winLines = restored.winLines || [];
  G.lastMove = restored.lastMove;
  G.kingEscape = restored.kingEscape || { B: false, W: false };
  G.kingSeen = restored.kingSeen || { B: false, W: false };
  G.finishReason = restored.finishReason || null;
  G.animating = false;
  clearSelection();
  hideResultModal();
  updateUI();
  requestDraw();
  showToast("한 수 되돌렸어요 ↩", 1100);
  if (G.mode === "ai" && G.turn === aiColor() && G.status === "playing") scheduleAI();
}

/* ------------------------------ AI ------------------------------ */
/* AI v7: 확률 게이트 제거 · 즉시 승리 → 상대 즉시 승리 차단 → 평가 최고 수.
   - evalBoardFor: 4방향 런(run)의 열린 끝(양쪽/한쪽/막힘)을 세어 점수화하고, 5칸 창 보조 점수로
     띄어진 패턴(XX_X 등)을 보완한다. 막힌 끝(보드 밖 · 대 돌 후광 · 소 꼭대기 · 최대 층)은 열린 끝이 아니다.
     상대 위협에는 1.2배 가중해 단단한 방어를 한다.
   - pickAIMove: 합법 배치(덮기 포함) + 영리한 알까기(위협 돌 겨냥, 평소 ≤6 · 상대 즉시 승리 위협 시 ≤10 시뮬) +
     크기 조절(대 확장 ≤12 · 받침돌 소 축소 ≤8, 합계 ≤20)을 모두 평가한다. 확률 게이트 없음.
     상대의 즉시 승리(덮어쓰기 포함)가 남는 수는 '불안전' 등급으로 밀리고, 안전한 수가 있으면 절대 고르지 않는다.
     동점 흔들림은 ±1.2로 작게 유지한다. */
const AI_DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
const AI_DIRS8 = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const AI_WIN = 1e9;
/* 런 점수: [0] 양쪽 막힘, [1] 한쪽 열림, [2] 양쪽 열림 */
const AI_RUN_SCORE = {
  1: [0, 3, 16],
  2: [0, 80, 430],
  3: [0, 900, 6200],
  4: [0, 16000, 130000],
};
const AI_RUN_WIN = 1e7;
/* 5칸 창 보조 점수 (띄어진 패턴 보완) */
const AI_WINDOW_SCORE = [0, 0, 22, 300, 3000, AI_RUN_WIN];
const AI_FLICK_CAP = 6; /* 한 수당 FlickSim 최대 실행 (평소) */
const AI_FLICK_CAP_THREAT = 10; /* 상대 즉시 승리 위협을 막아야 할 때 */
const AI_FLICK_SRC_PER_TARGET = 2;
const AI_RESIZE_CAP = 20; /* 한 수당 applyResize 최대 실행 */
const AI_RESIZE_L_CAP = 12;
const AI_RESIZE_S_CAP = 8;
const AI_NOISE = 1.2; /* 동점 흔들림 */
const AI_CHESS_MOVE_CAP = 36; /* 한 수당 체스 이동 후보 최대 */
const AI_TRANSFORM_CAP = 4; /* 한 수당 체스 변신 후보 최대 */
/* v10: AI가 실제 대전에서도 체스를 적극적으로 쓰도록 — 전략 변신 기준 */
const AI_CHESS_WANT = 3; /* AI가 유지하려는 체스 기물 수 (이 미만일 때만 전략 변신) */
const AI_CHESS_MIN_STONES = 6; /* 중반 진입: 전체 돌 수가 이 이상일 때 (실대전은 대개 9~10돌이면 끝나서 8로는 기회가 없음) */
const AI_CHESS_CHANCE = 0.30; /* 평온한(전술적 급함 없음) 안전 턴마다 전략 변신을 고르는 확률 */

/* eval/승리 칸 탐색용 공유 스크래치 버퍼 (한 번에 한 보드만 로드해 사용) */
const AI_CELLS = N * N;
const aiInfo = (() => {
  const top = new Uint8Array(AI_CELLS); /* 0 없음 · 1 B · 2 W */
  const len = new Uint8Array(AI_CELLS); /* 칸 층수 */
  const topS = new Uint8Array(AI_CELLS); /* 꼭대기가 소(S) → 더 못 얹음 */
  const topChess = new Uint8Array(AI_CELLS); /* 꼭대기가 체스 기물 → 더 못 얹음 */
  const hasL = new Uint8Array(AI_CELLS); /* 어느 층이든 대(L) 포함 */
  const blocked = new Uint8Array(AI_CELLS); /* 대 돌 주변 8칸 막힘 */
  return { top, len, topS, topChess, hasL, blocked };
})();

function aiLoadInfo(board) {
  const { top, len, topS, topChess, hasL, blocked } = aiInfo;
  top.fill(0);
  len.fill(0);
  topS.fill(0);
  topChess.fill(0);
  hasL.fill(0);
  blocked.fill(0);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      if (!cell || !cell.length) continue;
      const i = r * N + c;
      const t = cell[cell.length - 1];
      top[i] = t.color === "B" ? 1 : 2;
      len[i] = cell.length;
      if (t.size === "S") topS[i] = 1;
      if (t.chess) topChess[i] = 1;
      for (let k = 0; k < cell.length; k++) {
        if (cell[k].size === "L") { hasL[i] = 1; break; }
      }
    }
  }
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!hasL[r * N + c]) continue;
      for (const [dr, dc] of AI_DIRS8) {
        const rr = r + dr, cc = c + dc;
        if (rr >= 0 && rr < N && cc >= 0 && cc < N) blocked[rr * N + cc] = 1;
      }
    }
  }
  return aiInfo;
}

/* 그 색이 (r,c)에 놓았을 때 5목이 되는 칸인지 (top/len/topS/hasL/blocked 기준) */
function aiWouldWinAt(info, r, c, colId) {
  const { top } = info;
  for (let d = 0; d < 4; d++) {
    const dr = AI_DIRS[d][0], dc = AI_DIRS[d][1];
    let n = 1;
    for (let s = 1; s <= 4; s++) {
      const rr = r + dr * s, cc = c + dc * s;
      if (rr < 0 || rr >= N || cc < 0 || cc >= N || top[rr * N + cc] !== colId) break;
      n++;
    }
    for (let s = 1; s <= 4 && n < 5; s++) {
      const rr = r - dr * s, cc = c - dc * s;
      if (rr < 0 || rr >= N || cc < 0 || cc >= N || top[rr * N + cc] !== colId) break;
      n++;
    }
    if (n >= 5) return true;
  }
  return false;
}

/* color 가 다음 수에 '놓기'로 즉시 이길 수 있는 모든 칸 (합법 배치 = 덮어쓰기 포함) */
function aiWinningCells(info, color) {
  const { top, len, topS, topChess, hasL, blocked } = info;
  const colId = color === "B" ? 1 : 2;
  const out = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const i = r * N + c;
      if (blocked[i] || topS[i] || topChess[i] || top[i] === colId) continue;
      const maxH = hasL[i] ? 3 : 2;
      if (len[i] >= maxH) continue;
      if (aiWouldWinAt(info, r, c, colId)) out.push({ r, c });
    }
  }
  return out;
}

function aiEvalInfo(info, me, opp) {
  const { top, len, topS, topChess, hasL, blocked } = info;
  const meId = me === "B" ? 1 : 2;
  const oppId = opp === "B" ? 1 : 2;
  let sm = 0, so = 0;
  /* 그 색이 그 칸에 이어 놓을 수 있는 열린 끝인지 */
  const endOpen = (i, colId) => {
    if (blocked[i] || topS[i] || topChess[i] || top[i] === colId) return false;
    return len[i] < (hasL[i] ? 3 : 2);
  };
  for (let d = 0; d < 4; d++) {
    const dr = AI_DIRS[d][0], dc = AI_DIRS[d][1];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const col = top[r * N + c];
        if (!col) continue;
        const pr = r - dr, pc = c - dc;
        if (pr >= 0 && pr < N && pc >= 0 && pc < N && top[pr * N + pc] === col) continue; /* 런 시작만 */
        let k = 1, rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr < N && cc >= 0 && cc < N && top[rr * N + cc] === col) {
          k++;
          rr += dr;
          cc += dc;
        }
        let val;
        if (k >= 5) val = AI_RUN_WIN;
        else {
          let opens = 0;
          if (pr >= 0 && pr < N && pc >= 0 && pc < N && endOpen(pr * N + pc, col)) opens++;
          if (rr >= 0 && rr < N && cc >= 0 && cc < N && endOpen(rr * N + cc, col)) opens++;
          val = AI_RUN_SCORE[k][opens];
        }
        if (col === meId) sm += val;
        else if (col === oppId) so += val;
      }
    }
  }
  /* 5칸 창 보조 점수: 띄어진 패턴(예: XX_X)도 위협으로 반영. 막힌 칸이 낀 창은 제외. */
  for (let d = 0; d < 4; d++) {
    const dr = AI_DIRS[d][0], dc = AI_DIRS[d][1];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const er = r + dr * 4, ec = c + dc * 4;
        if (er < 0 || er >= N || ec < 0 || ec >= N) continue;
        let cm = 0, co = 0, dead = false;
        for (let k = 0; k < 5; k++) {
          const i = (r + dr * k) * N + (c + dc * k);
          if (blocked[i]) { dead = true; break; } /* 막힌 칸이 낀 창은 아무도 못 채운다 */
          const t = top[i];
          if (t === meId) cm++;
          else if (t === oppId) co++;
          if (cm && co) break;
        }
        if (dead || (cm && co)) continue;
        if (cm) sm += AI_WINDOW_SCORE[cm];
        else if (co) so += AI_WINDOW_SCORE[co];
      }
    }
  }
  return sm - 1.2 * so;
}

function evalBoardFor(board, me, opp) {
  return aiEvalInfo(aiLoadInfo(board), me, opp);
}

/* 크기 조절 후보: 대(L) 확장(상대 돌·위협에 인접/낙하 유도) + 받침돌 소(S) 축소(위 상대 돌 굴러떨어짐) */
function aiResizeCandidates(board, ai, human, oppWins) {
  const oppWinKeys = new Set(oppWins.map((w) => w.r * N + w.c));
  const lCands = [], sCands = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      if (!cell || !cell.length) continue;
      const clen = cell.length;
      for (let idx = 0; idx < clen; idx++) {
        const s = cell[idx];
        if (s.color !== ai) continue;
        if (s.chess) continue; /* 체스 기물은 크기 조절 불가 */
        const isTop = idx === clen - 1;
        let oppAbove = false;
        for (let k = idx + 1; k < clen; k++) if (cell[k].color === human) { oppAbove = true; break; }
        /* 받침돌을 소(S)로 축소 → 위 돌 굴러떨어짐 (v6 토플) */
        if (s.size !== "S") {
          let h = 0;
          if (oppAbove) h += 60 + (clen - 1 - idx) * 10;
          if (isTop && oppWinKeys.has(r * N + c)) h += 240; /* 상대 즉시 승리 칸을 소 꼭대기로 잠금 */
          if (h > 0) sCands.push({ r, c, layer: idx, size: "S", h });
        }
        /* 대(L) 확장: 꼭대기 내 돌만 · 상대 돌에 인접(밀치기) · 상대 돌을 보드 밖으로 밀어내기 · 상대 승리 칸 막기 */
        if (s.size !== "L" && isTop) {
          let h = 0;
          for (const [dr, dc] of AI_DIRS8) {
            const rr = r + dr, cc = c + dc;
            if (rr < 0 || rr >= N || cc < 0 || cc >= N) continue;
            const t = topStone(board[rr][cc]);
            if (!t || t.color !== human) continue;
            h += 12;
            const nr = rr + dr, nc = cc + dc;
            if (nr < 0 || nr >= N || nc < 0 || nc >= N) h += 40;
          }
          if (h > 0) {
            for (const w of oppWins) {
              if (Math.max(Math.abs(w.r - r), Math.abs(w.c - c)) <= 1) { h += 50; break; }
            }
            lCands.push({ r, c, layer: idx, size: "L", h });
          }
        }
      }
    }
  }
  lCands.sort((a, b) => b.h - a.h || a.r - b.r || a.c - b.c);
  sCands.sort((a, b) => b.h - a.h || a.r - b.r || a.c - b.c);
  return [...lCands.slice(0, AI_RESIZE_L_CAP), ...sCands.slice(0, AI_RESIZE_S_CAP)];
}

/* 알까기 후보: 상대 위협 돌(즉시 승리 라인·2+ 런·내 5목 가로막는 돌)을 직접 겨냥한다. */
function aiFlickCandidates(board, ai, human, oppWins, oppChessWins) {
  const heat = new Map();
  const addHeat = (r, c, h) => { const k = r * N + c; heat.set(k, (heat.get(k) || 0) + h); };
  if (oppChessWins) {
    for (const w of oppChessWins) {
      addHeat(w.r, w.c, 900); /* 상대 체스 기물 레이 위협 */
      addHeat(w.toR, w.toC, 300);
    }
  }
  /* (1) 상대 즉시 승리 라인에 참여한 상대 돌 */
  for (const w of oppWins) {
    for (const [dr, dc] of AI_DIRS) {
      const line = [];
      for (let s = 1; s <= 4; s++) {
        const rr = w.r + dr * s, cc = w.c + dc * s;
        if (rr < 0 || rr >= N || cc < 0 || cc >= N || topColor(board, rr, cc) !== human) break;
        line.push([rr, cc]);
      }
      for (let s = 1; s <= 4; s++) {
        const rr = w.r - dr * s, cc = w.c - dc * s;
        if (rr < 0 || rr >= N || cc < 0 || cc >= N || topColor(board, rr, cc) !== human) break;
        line.push([rr, cc]);
      }
      if (line.length + 1 >= 5) for (const [rr, cc] of line) addHeat(rr, cc, 500);
    }
  }
  /* (2) 내 5목을 가로막는 상대 돌 · (3) 상대 2+ 런의 돌 */
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (topColor(board, r, c) !== human) continue;
      let blocker = false;
      for (let d = 0; d < 4 && !blocker; d++) {
        const dr = AI_DIRS[d][0], dc = AI_DIRS[d][1];
        let n = 1;
        for (let s = 1; s <= 4; s++) {
          const rr = r + dr * s, cc = c + dc * s;
          if (rr < 0 || rr >= N || cc < 0 || cc >= N || topColor(board, rr, cc) !== ai) break;
          n++;
        }
        for (let s = 1; s <= 4 && n < 5; s++) {
          const rr = r - dr * s, cc = c - dc * s;
          if (rr < 0 || rr >= N || cc < 0 || cc >= N || topColor(board, rr, cc) !== ai) break;
          n++;
        }
        if (n >= 5) blocker = true;
      }
      if (blocker) addHeat(r, c, 800);
      for (let d = 0; d < 4; d++) {
        const dr = AI_DIRS[d][0], dc = AI_DIRS[d][1];
        const pr = r - dr, pc = c - dc;
        if (pr >= 0 && pr < N && pc >= 0 && pc < N && topColor(board, pr, pc) === human) continue; /* 런 시작만 */
        let k = 1, rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr < N && cc >= 0 && cc < N && topColor(board, rr, cc) === human) {
          k++;
          rr += dr;
          cc += dc;
        }
        if (k >= 2) {
          const h = k >= 4 ? 90 : k === 3 ? 46 : 20;
          for (let s = 0; s < k; s++) addHeat(r + dr * s, c + dc * s, h);
        }
      }
    }
  }
  if (!heat.size) return [];
  const sources = [];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const st = topStone(board[r][c]);
    if (st && st.color === ai && !st.chess) sources.push({ r, c }); /* 체스 기물은 알까기 발사 불가 */
  }
  if (!sources.length) return [];
  const targets = Array.from(heat.entries())
    .map(([k, h]) => ({ r: Math.floor(k / N), c: k % N, h }))
    .sort((a, b) => b.h - a.h || a.r - b.r || a.c - b.c);
  const out = [];
  const seen = new Set();
  const hasChessThreat = !!(oppChessWins && oppChessWins.length);
  const cap = oppWins.length || hasChessThreat ? AI_FLICK_CAP_THREAT : AI_FLICK_CAP;
  for (const t of targets) {
    const srcs = sources
      .map((s) => ({ r: s.r, c: s.c, d: Math.hypot(t.c - s.c, t.r - s.r) }))
      .filter((s) => s.d >= 1 && s.d <= 6.2)
      .sort((a, b) => a.d - b.d || a.r - b.r || a.c - b.c);
    for (const s of srcs.slice(0, AI_FLICK_SRC_PER_TARGET)) {
      const key = s.r * N + s.c + ":" + (t.r * N + t.c);
      if (seen.has(key)) continue;
      seen.add(key);
      const dx = t.c - s.c, dy = t.r - s.r;
      const d = Math.hypot(dx, dy);
      const speed = Math.min(MAX_FLICK_SPEED, 8 + d * 1.5);
      out.push({ r: s.r, c: s.c, vx: (dx / d) * speed, vy: (dy / d) * speed });
      if (out.length >= cap) return out;
    }
  }
  return out;
}

function aiStripMove(c) {
  if (c.type === "place") return { type: "place", r: c.r, c: c.c };
  if (c.type === "flick") return { type: "flick", r: c.r, c: c.c, vx: c.vx, vy: c.vy };
  if (c.type === "chess_move") return { type: "chess_move", r: c.r, c: c.c, toR: c.toR, toC: c.toC };
  if (c.type === "transform") return { type: "transform", r: c.r, c: c.c };
  return { type: "resize", r: c.r, c: c.c, size: c.size, layer: c.layer };
}

/* 체스 기물 이동이 내 색 colId 의 5목을 완성하는지 (출발 칸을 비우고 도착 칸에 기물이 올라선 보드 기준) */
function aiWouldWinByMove(board, fromR, fromC, toR, toC, colId) {
  const at = (r, c) => {
    if (r < 0 || r >= N || c < 0 || c >= N) return 0;
    if (r === fromR && c === fromC) {
      const cell = board[r][c];
      if (cell && cell.length >= 2) {
        const s = cell[cell.length - 2];
        return s.color === "B" ? 1 : 2;
      }
      return 0;
    }
    if (r === toR && c === toC) return colId;
    const t = topStone(board[r][c]);
    return t ? (t.color === "B" ? 1 : 2) : 0;
  };
  for (let d = 0; d < 4; d++) {
    const dr = AI_DIRS[d][0], dc = AI_DIRS[d][1];
    let n = 1;
    for (let s = 1; s <= 4; s++) {
      if (at(toR + dr * s, toC + dc * s) !== colId) break;
      n++;
    }
    for (let s = 1; s <= 4 && n < 5; s++) {
      if (at(toR - dr * s, toC - dc * s) !== colId) break;
      n++;
    }
    if (n >= 5) return true;
  }
  return false;
}

/* 그 색의 체스 기물 중 다음 수에 이동으로 바로 5목을 완성하는 수 (없으면 빈 배열) */
function aiChessImmediateWins(board, color) {
  const colId = color === "B" ? 1 : 2;
  const out = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const t = topStone(board[r][c]);
      if (!t || !t.chess || t.color !== color) continue;
      for (const m of chessLegalMoves(board, r, c, color)) {
        if (aiWouldWinByMove(board, r, c, m.r, m.c, colId)) {
          out.push({ r, c, toR: m.r, toC: m.c });
          break;
        }
      }
    }
  }
  return out;
}

/* AI 체스 이동 후보: 잡기(스택 통째로·상대 위협·기물)에 가산점, 그 외는 평가로 */
function aiChessMoveCandidates(board, ai, human, oppWins, oppChessWins) {
  const threatSet = new Set(oppWins.map((w) => w.r * N + w.c));
  const chessThreatSrc = new Set(oppChessWins.map((w) => w.r * N + w.c));
  const out = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const t = topStone(board[r][c]);
      if (!t || !t.chess || t.color !== ai) continue;
      for (const m of chessLegalMoves(board, r, c, ai)) {
        let bonus = 0;
        if (m.capture) {
          const cap = board[m.r][m.c];
          const n = cap ? cap.length : 0;
          /* 큰 스택 통째로 잡기 우선 — 1층 190 · 2층 340 · 3층 490 수준 */
          bonus += 40 + n * 150;
          if (cap && cap.some((s) => s.size === "L")) bonus += 60;
          if (cap && cap.some((s) => s.chess)) bonus += 70;
          if (threatSet.has(m.r * N + m.c)) bonus += 80;
          if (chessThreatSrc.has(m.r * N + m.c)) bonus += 240;
        }
        out.push({ type: "chess_move", r, c, toR: m.r, toC: m.c, bonus });
      }
    }
  }
  out.sort((a, b) => b.bonus - a.bonus || a.r - b.r || a.c - b.c);
  return out.slice(0, AI_CHESS_MOVE_CAP);
}

/* AI 체스 변신 후보: 내 일반 꼭대기 돌 → 6종 랜덤 기대값.
   — 되돌리기는 후보에 넣지 않는다 (무의미한 변신↔되돌리기 반복 방지).
   — 기대 잡기 가치가 유의미한 칸만 본다. */
function aiTransformCandidates(board, ai, human) {
  const colId = ai === "B" ? 1 : 2;
  const seeds = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      const t = topStone(cell);
      if (!t || t.chess || t.color !== ai) continue;
      let heat = 0;
      for (let rr = Math.max(0, r - 6); rr <= Math.min(N - 1, r + 6); rr++) {
        for (let cc = Math.max(0, c - 6); cc <= Math.min(N - 1, c + 6); cc++) {
          if (topColor(board, rr, cc) === human) heat += 1;
        }
      }
      if (heat > 0) seeds.push({ r, c, heat });
    }
  }
  seeds.sort((a, b) => b.heat - a.heat || a.r - b.r || a.c - b.c);
  const out = [];
  for (const sd of seeds.slice(0, 8)) {
    let sum = 0, winPieces = 0;
    for (const piece of CHESS_PIECES) {
      const nb = cloneBoard(board);
      const cl = nb[sd.r][sd.c];
      cl[cl.length - 1] = { color: ai, size: "M", chess: piece };
      let best = 0;
      for (const m of chessLegalMoves(nb, sd.r, sd.c, ai)) {
        if (aiWouldWinByMove(nb, sd.r, sd.c, m.r, m.c, colId)) { best = Math.max(best, 70); break; }
        if (m.capture) {
          const cap = nb[m.r][m.c];
          const cnt = cap ? cap.length : 0;
          let val = 12 + cnt * 12;
          if (cap && cap.some((s) => s.chess)) val += 14;
          if (cap && cap.some((s) => s.size === "L")) val += 8;
          best = Math.max(best, val);
        }
      }
      if (best >= 70) winPieces += 1;
      sum += best;
    }
    const exp = sum / CHESS_PIECES.length;
    /* 기대값이 잡기 1돌 수준(≈16) 이상일 때만 후보로 — 평범한 칸 변신 남발 방지 */
    if (exp >= 16) out.push({ type: "transform", r: sd.r, c: sd.c, bonus: exp * 30 + winPieces * 60 });
  }
  out.sort((a, b) => b.bonus - a.bonus || a.r - b.r || a.c - b.c);
  return out.slice(0, AI_TRANSFORM_CAP);
}

/* 이 색의 '열린 3목'(3+ 연속, 양쪽 끝 모두 그 색이 이어 놓을 수 있는 칸)이 있는지 — 열린 4로 이어지는 전술적 급함 감지.
   info 는 aiLoadInfo(board) 결과여야 한다. */
function aiHasOpenThree(info, color) {
  const { top, len, topS, topChess, hasL, blocked } = info;
  const colId = color === "B" ? 1 : 2;
  const ext = (i) => !blocked[i] && !topS[i] && !topChess[i] && top[i] !== colId && len[i] < (hasL[i] ? 3 : 2);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (top[r * N + c] !== colId) continue;
      for (const [dr, dc] of AI_DIRS) {
        const pr = r - dr, pc = c - dc;
        if (pr >= 0 && pr < N && pc >= 0 && pc < N && top[pr * N + pc] === colId) continue; /* 런 시작만 */
        let k = 1, rr = r + dr, cc = c + dc;
        while (rr >= 0 && rr < N && cc >= 0 && cc < N && top[rr * N + cc] === colId) { k++; rr += dr; cc += dc; }
        if (k < 3) continue;
        const e1 = pr >= 0 && pr < N && pc >= 0 && pc < N && ext(pr * N + pc);
        const e2 = rr >= 0 && rr < N && cc >= 0 && cc < N && ext(rr * N + cc);
        if (e1 && e2) return true;
      }
    }
  }
  return false;
}

/* v10: AI 전략 체스 변신 — 즉시 승리·상대 즉시 위협이 없는 중반에 전략적으로 쓸 내 일반 돌 고르기.
   - 중반(전체 돌 ≥ AI_CHESS_MIN_STONES) · AI 체스 기물 < AI_CHESS_WANT 일 때만.
   - 대(L) 돌은 제외 (이미 강함). 체스 기물은 5목 판정에 그대로 1돌이라 내 런 안의 돌도 변신 가능.
   - 상대 돌/스택에 가까운 돌 · 중앙일수록 높은 점수. */
function aiStrategicTransformCandidates(board, ai, human) {
  let stones = 0, aiChess = 0;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      if (!cell || !cell.length) continue;
      stones += cell.length;
      const t = cell[cell.length - 1];
      if (t.chess && t.color === ai) aiChess += 1;
    }
  }
  if (stones < AI_CHESS_MIN_STONES || aiChess >= AI_CHESS_WANT) return [];
  const out = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      const t = topStone(cell);
      if (!t || t.chess || t.color !== ai) continue;
      if (t.size === "L") continue; /* 대 돌은 이미 강함(밀치기·주변 8칸 막기) — 그대로 둔다 */
      /* 체스 기물은 5목 판정에 그대로 1돌로 세어지므로, 내 런(3목 등) 안의 돌이어도 줄이 붙지 않고 변신 가능 */
      let adj = 0, near = 0;
      for (let rr = 0; rr < N; rr++) {
        for (let cc = 0; cc < N; cc++) {
          if (topColor(board, rr, cc) !== human) continue;
          const d = Math.max(Math.abs(rr - r), Math.abs(cc - c));
          if (d <= 1) adj += 1;
          if (d <= 5) near += 1;
        }
      }
      const center = 14 - (Math.abs(r - 7) + Math.abs(c - 7));
      out.push({ r, c, score: adj * 30 + near * 4 + center * 3 });
    }
  }
  out.sort((a, b) => b.score - a.score || a.r - b.r || a.c - b.c);
  return out;
}
/* 확률 게이트: 평온한 중반 턴마다 ~AI_CHESS_CHANCE 확률로 가장 좋은 전략 돌을 변신 */
function aiStrategicTransformPick(board, ai, human) {
  const cands = aiStrategicTransformCandidates(board, ai, human);
  if (!cands.length) return null;
  if (Math.random() > AI_CHESS_CHANCE) return null;
  return { type: "transform", r: cands[0].r, c: cands[0].c };
}

function pickAIMove(board, ai, human) {
  /* 체크메이트 회피 턴: 체크를 푸는 수를 최우선으로 찾는다.
     놓기(경로 차단) → 체스 이동 → 크기 조절 순으로 보고, 없으면 킹을 되돌려서라도 산다. */
  if (G.kingEscape[ai] && isKingInCheck(board, ai)) {
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if (!canPlace(board, r, c, ai).ok) continue;
        const nb = applyPlace(board, r, c, ai, PLACE_SIZE);
        if (!isKingInCheck(nb, ai) && checkWin(nb).winner !== human) return { type: "place", r, c };
      }
    }
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const t = topStone(board[r][c]);
        if (!t || !t.chess || t.color !== ai) continue;
        for (const m of chessLegalMoves(board, r, c, ai)) {
          const res = applyChessMove(board, r, c, m.r, m.c, ai);
          if (res.ok && !isKingInCheck(res.board, ai)) return { type: "chess_move", r, c, toR: m.r, toC: m.c };
        }
      }
    }
    for (const rc of aiResizeCandidates(board, ai, human, [])) {
      const res = applyResize(board, rc.r, rc.c, ai, rc.size, rc.layer);
      if (res.ok && !isKingInCheck(res.board, ai)) return { type: "resize", r: rc.r, c: rc.c, size: rc.size, layer: rc.layer };
    }
    const king = findKing(board, ai);
    if (king) return { type: "transform", r: king.r, c: king.c }; /* 킹 되돌리기 = 체크 해소 */
  }
  const info = aiLoadInfo(board);
  const legal = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const i = r * N + c;
      if (info.blocked[i] || info.topS[i] || info.topChess[i]) continue;
      const maxH = info.hasL[i] ? 3 : 2;
      if (info.len[i] >= maxH) continue;
      legal.push({ r, c });
    }
  }
  const oppWins = aiWinningCells(info, human);
  const oppChessWins = aiChessImmediateWins(board, human);
  const oppThreat = oppWins.length > 0 || oppChessWins.length > 0;

  const best = { win: null, safe: null, unsafe: null };
  const evalMove = (nb, mv, bonus) => {
    const w = checkWin(nb);
    if (w.winner === human || w.winner === "D") return;
    if (w.winner === ai) {
      const sc = AI_WIN + bonus + Math.random() * AI_NOISE;
      if (!best.win || sc > best.win.score) best.win = Object.assign({}, mv, { score: sc });
      return;
    }
    /* 킹 규칙: 상대 체크메이트를 만들면 큰 가산점, 내 킹이 체크메이트면 큰 감점 */
    if (isCheckmate(nb, human)) bonus += 60000;
    if (isCheckmate(nb, ai)) bonus -= 60000;
    const ni = aiLoadInfo(nb);
    /* 상대 즉시 승리 위협: 놓기(덮어쓰기 포함) + 체스 기물 이동 5목 */
    const threats = aiWinningCells(ni, human).length + (aiChessImmediateWins(nb, human).length ? 1 : 0);
    const cand = Object.assign({}, mv, { score: aiEvalInfo(ni, ai, human) + bonus + Math.random() * AI_NOISE });
    if (threats === 0) {
      if (!best.safe || cand.score > best.safe.score) best.safe = cand;
    } else {
      cand.threats = threats;
      if (!best.unsafe || threats < best.unsafe.threats || (threats === best.unsafe.threats && cand.score > best.unsafe.score)) best.unsafe = cand;
    }
  };

  /* 1) 놓기: 즉시 승리부터 확인, 아니면 전부 평가 (상대 돌 덮기 선호 · 내 돌 위 쌓기 회피) */
  for (const { r, c } of legal) {
    const nb = applyPlace(board, r, c, ai, PLACE_SIZE);
    let bonus = 0;
    const cell = board[r][c];
    if (cell && cell.length) {
      const t = cell[cell.length - 1];
      bonus = t.color === human ? 14 : -45;
    }
    evalMove(nb, { type: "place", r, c }, bonus);
  }
  if (best.win) return aiStripMove(best.win);

  /* 1b) 체스 기물 이동: 즉시 승리·잡기(칸 스택 통째로) · 위협 기물 제거 */
  for (const cm of aiChessMoveCandidates(board, ai, human, oppWins, oppChessWins)) {
    const res = applyChessMove(board, cm.r, cm.c, cm.toR, cm.toC, ai);
    if (!res.ok) continue;
    evalMove(res.board, { type: "chess_move", r: cm.r, c: cm.c, toR: cm.toR, toC: cm.toC }, cm.bonus);
    if (best.win) return aiStripMove(best.win);
  }

  /* 2) 크기 조절: 대 확장 · 받침돌 소 축소(토플) */
  let resSims = 0;
  for (const rc of aiResizeCandidates(board, ai, human, oppWins)) {
    if (resSims >= AI_RESIZE_CAP) break;
    const res = applyResize(board, rc.r, rc.c, ai, rc.size, rc.layer);
    if (!res.ok) continue;
    resSims += 1;
    let bonus = 0;
    if (rc.size === "L") {
      for (const ev of res.pushed || []) {
        if (ev.tr === null) for (const st of ev.stones) bonus += st.color === human ? 34 : -30;
      }
    } else {
      for (const tp of res.toppled || []) bonus += tp.color === human ? 30 : -20;
      if (res.toppled && res.toppled.length) bonus += 8;
    }
    evalMove(res.board, { type: "resize", r: rc.r, c: rc.c, size: rc.size, layer: rc.layer }, bonus);
    if (best.win) return aiStripMove(best.win);
  }

  /* 3) 알까기: 상대 위협 돌을 겨냥한 소수 시뮬레이션 (가짜 가산점 없음) */
  let flickSims = 0;
  const flickCap = oppWins.length || oppChessWins.length ? AI_FLICK_CAP_THREAT : AI_FLICK_CAP;
  for (const f of aiFlickCandidates(board, ai, human, oppWins, oppChessWins)) {
    if (flickSims >= flickCap) break;
    const sim = new FlickSim(board, { r: f.r, c: f.c }, f.vx, f.vy);
    if (sim.error) continue;
    flickSims += 1;
    sim.run();
    const nb = sim.resultBoard;
    const w = checkWin(nb);
    if (w.winner === ai) return { type: "flick", r: f.r, c: f.c, vx: f.vx, vy: f.vy };
    let bonus = 0;
    for (const fl of sim.falls || []) bonus += fl.color === human ? 22 : -22;
    evalMove(nb, { type: "flick", r: f.r, c: f.c, vx: f.vx, vy: f.vy }, bonus);
  }

  /* 4) 체스 변신: 기대 잡기 가치가 있는 내 일반 꼭대기 돌만 (되돌리기·무의미한 반복 없음)
        — 상대 즉시 승리 위협이 있으면 변신 금지 (v10) */
  if (!oppThreat) {
    for (const tc of aiTransformCandidates(board, ai, human)) {
      const nb = cloneBoard(board);
      const cl = nb[tc.r][tc.c];
      cl[cl.length - 1] = { color: ai, size: "M", chess: "N" };
      evalMove(nb, { type: "transform", r: tc.r, c: tc.c }, tc.bonus);
      if (best.win) break;
    }
  }

  /* 5) v10: AI 체스 변신 적극 활용 — 즉시 승리·상대 즉시 위협이 없고, 상대에게 열린 3목(열린 4로 이어지는 급한 수비)이 없는
        안전한 중반(돌 ≥ AI_CHESS_MIN_STONES · 내 체스 기물 < AI_CHESS_WANT)이면 전략적 변신을 ~30% 확률로 선택 */
  if (!oppThreat && !best.win) {
    const cur = aiLoadInfo(board); /* evalMove가 공유 버퍼를 덮어썼으므로 현재 판으로 다시 로드 */
    const oppOpenThree = aiHasOpenThree(cur, human);
    if (!oppOpenThree) {
      const st = aiStrategicTransformPick(board, ai, human);
      if (st) return st;
    }
  }

  const chosen = best.win || best.safe || best.unsafe;
  if (chosen) return aiStripMove(chosen);
  return legal.length ? { type: "place", r: legal[0].r, c: legal[0].c } : null;
}

function scheduleAI() {
  clearTimeout(aiTimer);
  if (G.mode !== "ai" || G.turn !== aiColor() || G.status !== "playing") return;
  const token = ++aiToken;
  aiTimer = setTimeout(() => runAIMove(token), 620);
}
async function runAIMove(token) {
  if (token !== aiToken) return;
  const ac = aiColor();
  if (G.mode !== "ai" || G.turn !== ac || G.status !== "playing" || G.animating) return;
  const mv = pickAIMove(G.board, ac, G.aiHuman);
  if (!mv) {
    G.turn = G.aiHuman;
    updateUI();
    return;
  }
  pushHistory();
  const before = G.board;
  if (mv.type === "place") {
    const prevCell = before[mv.r][mv.c];
    const stack = !!(prevCell && prevCell.length);
    const layer = (prevCell ? prevCell.length : 0) + 1;
    clearSelection();
    await animatePlace(before, mv.r, mv.c, stack, ac);
    const after = applyPlace(before, mv.r, mv.c, ac, PLACE_SIZE);
    finishLocalMove(after, ac, { type: "place", r: mv.r, c: mv.c, color: ac, stack, layer });
  } else if (mv.type === "flick") {
    clearSelection();
    Sound.whoosh();
    const fin = applyFlick(before, { r: mv.r, c: mv.c }, mv.vx, mv.vy);
    await animateFlick(before, { r: mv.r, c: mv.c }, fin.vx, fin.vy, fin.board);
    G.animating = false;
    finishLocalMove(fin.board, ac, { type: "flick", r: mv.r, c: mv.c, color: ac, vx: fin.vx, vy: fin.vy, eliminated: fin.eliminated });
  } else if (mv.type === "resize") {
    const res = applyResize(before, mv.r, mv.c, ac, mv.size, mv.layer);
    if (!res.ok) { G.turn = G.aiHuman; updateUI(); return; }
    clearSelection();
    await animateResize(before, res, mv.r, mv.c, res.from, res.to, res.layer);
    finishLocalMove(res.board, ac, { type: "resize", r: mv.r, c: mv.c, color: ac, layer: res.layer, from: res.from, to: res.to, pushed: res.pushed, toppled: res.toppled, fellCount: res.fellCount });
    /* 결과 토스트는 finishLocalMove 뒤에 — '네 차례예요!' 토스트에 덮이지 않게 */
    if (mv.size === "L") showToast("AI가 돌을 거대하게 키웠다!", 1600);
    if (res.fellCount > 0) showToast(`밀려난 돌 ${res.fellCount}개 낙하!`, 1600);
    if (res.toppled && res.toppled.length) { showToast("받침돌이 너무 작아져서 위 돌이 떨어졌어!", 1800); Sound.fall(); }
  } else if (mv.type === "chess_move") {
    const res = applyChessMove(before, mv.r, mv.c, mv.toR, mv.toC, ac);
    if (!res.ok) { G.turn = G.aiHuman; updateUI(); return; }
    clearSelection();
    if (res.capture) Sound.clack(0);
    Sound.place();
    finishLocalMove(res.board, ac, { type: "chess_move", r: mv.r, c: mv.c, toR: mv.toR, toC: mv.toC, color: ac, piece: res.piece, capture: res.capture, wholeStack: res.wholeStack, capturedCount: res.capturedCount, leftBehind: res.leftBehind });
    if (res.capture) showToast(`AI: ${chessMoveToastText({ piece: res.piece, capture: true, wholeStack: res.wholeStack })}`, 1700);
  } else if (mv.type === "transform") {
    const res = applyTransform(before, mv.r, mv.c, ac, rollTransformPiece(before, ac));
    if (!res.ok) { G.turn = G.aiHuman; updateUI(); return; }
    clearSelection();
    Sound.snap();
    finishLocalMove(res.board, ac, { type: "transform", r: mv.r, c: mv.c, color: ac, action: res.action, piece: res.piece, prevPiece: res.prevPiece, layer: res.layer });
    showToast(`AI: ${transformToastText(res)}`, 1600);
  }
}

/* =====================================================================
   온라인
   ===================================================================== */
async function fetchJson(url, opts = {}) {
  /* v11: 서버가 응답 없이 멈춰도 G.animating·transformBusy 잠금이 영원히 안 풀리지 않게 12초 제한 */
  const o = Object.assign({}, opts);
  let ctrl = null, timer = 0;
  if (typeof AbortController !== "undefined" && !o.signal) {
    ctrl = new AbortController();
    o.signal = ctrl.signal;
    timer = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 12000);
  }
  try {
    const res = await fetch(url, o);
    let data = null;
    try { data = await res.json(); } catch (_) {}
    if (!data || typeof data !== "object") data = { ok: false, error: "bad_response", message: "서버 응답이 이상해요." };
    data._status = res.status;
    return data;
  } finally {
    clearTimeout(timer);
  }
}
function apiCall(path, body, method = "POST") {
  const headers = { "Content-Type": "application/json" };
  if (G.online && G.online.token) headers["Authorization"] = "Bearer " + G.online.token;
  return fetchJson(WORKER_URL + path, {
    method,
    headers,
    body: method === "GET" ? undefined : JSON.stringify(body === undefined ? {} : body),
  });
}

function enterGame(mode, state, note) {
  aiToken++;
  clearTimeout(aiTimer);
  G.mode = mode;
  G.history = [];
  G.animating = false;
  tween = null;
  flickAnim = null;
  G.uiMode = "place";
  G.selected = null;
  G.chessSel = null;
  ptr.flick = null;
  ptr.aim = null;
  ptr.chessSwitch = false;
  ptr.down = false;
  transformBusy = false;
  resizeBusy = false;
  ghostClickUntil = 0;
  closeTransformModal();
  closeResizeModal();
  hideResultModal();
  G.kingEscape = { B: false, W: false };
  G.kingSeen = { B: false, W: false };
  G.finishReason = null;
  if (mode === "online" && state) {
    G.board = state.board;
    G.turn = state.turn;
    G.status = state.status;
    G.winner = state.winner;
    G.winLines = state.winLines || [];
    G.lastMove = state.lastMove;
    G.rematchVotes = state.rematchVotes || { B: false, W: false };
    G.players = state.players || { B: true, W: true };
    G.names = state.names || { B: "", W: "" };
    G.round = state.round || 1;
    if (state.you && G.online) G.online.color = state.you;
    updateKingSeen(G.board);
    /* 중간 입장/재접속: 지금 차례인 쪽이 체크메이트 상태면 그 턴이 회피 턴 */
    if (G.status === "playing" && isCheckmate(G.board, G.turn)) G.kingEscape[G.turn] = true;
  } else {
    G.board = emptyBoard();
    G.turn = "B";
    G.status = "playing";
    G.winner = null;
    G.winLines = [];
    G.lastMove = null;
    G.rematchVotes = { B: false, W: false };
    G.players = { B: true, W: true };
    G.names = { B: "", W: "" };
    G.round = 1;
    if (mode === "ai") G.aiHuman = Math.random() < 0.5 ? "B" : "W"; /* 매 판 50/50 랜덤 배정 */
  }
  showScreen("game");
  updateUI();
  requestDraw();
  if (mode === "online") {
    startPolling();
    if (G.status === "waiting") showToast("초대 코드를 친구에게 알려주세요!", 2200);
    else if (G.status === "finished") { showResultModal(G.winner); resultShownFor = "shown"; }
  } else if (mode === "ai") {
    showToast((note ? note + " " : "") + aiAssignToast(), 2600);
    if (aiColor() === "B") scheduleAI(); /* AI가 흑이면 AI 선공 */
  } else {
    showToast("흑부터 시작! 같은 폰 2인 대전", 1500);
  }
}

function startLocalGame() { G.online = null; enterGame("local"); }
function startAIGame(note) {
  G.online = null;
  enterGame("ai", null, note);
}

function goHome() {
  aiToken++;
  clearTimeout(aiTimer);
  stopPolling();
  if (match.active) cancelMatch();
  G.online = null;
  G.animating = false;
  tween = null;
  flickAnim = null;
  ptr.down = false;
  transformBusy = false;
  resizeBusy = false;
  ghostClickUntil = 0;
  closeTransformModal();
  closeResizeModal();
  hideResultModal();
  try { history.replaceState(null, "", location.pathname); } catch (_) {}
  showScreen("home");
  $("online-panel").classList.add("hidden");
  $("menu-card").classList.remove("hidden");
  setOnlineMsg("");
}

/* ------------------------------ 방 만들기 / 참여 ------------------------------ */
async function createRoom() {
  if (match.active) { setOnlineMsg("자동매치 대기 중이에요. 먼저 취소해 주세요!"); return; }
  setOnlineMsg("방 만드는 중...");
  try {
    const res = await fetchJson(WORKER_URL + "/api/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: nick() }) });
    if (!res.ok) { setOnlineMsg(res.message || "방을 만들지 못했어요. 잠시 후 다시 시도해 주세요."); return; }
    sessionStorage.setItem("omok_tok_" + res.code, res.token);
    G.online = { code: res.code, token: res.token, color: res.color, seq: res.state.seq, lastReactionAt: 0, lastPoll: 0, timer: null };
    try { history.replaceState(null, "", location.pathname + "?room=" + res.code); } catch (_) {}
    setOnlineMsg("");
    enterGame("online", res.state);
  } catch (err) {
    setOnlineMsg("서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
  }
}

async function joinRoom(rawCode) {
  if (match.active) { setOnlineMsg("자동매치 대기 중이에요. 먼저 취소해 주세요!"); return false; }
  const code = String(rawCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 5) { setOnlineMsg("방 코드 5자리를 입력해 주세요. (예: K7M2P)"); return false; }
  setOnlineMsg("방 찾는 중...");
  let saved = "";
  try { saved = sessionStorage.getItem("omok_tok_" + code) || ""; } catch (_) {}
  try {
    const res = await fetchJson(WORKER_URL + `/api/rooms/${code}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ name: nick() }, saved ? { token: saved } : {})),
    });
    if (!res.ok) {
      let m = res.message || "들어가지 못했어요.";
      if (res.error === "full") m = "이미 두 명이 들어찼어요! (2명 정원)";
      if (res.error === "not_found") m = "그런 방이 없어요. 코드를 확인해 주세요.";
      setOnlineMsg(m);
      return false;
    }
    try { sessionStorage.setItem("omok_tok_" + code, res.token); } catch (_) {}
    G.online = { code, token: res.token, color: res.color, seq: res.state.seq, lastReactionAt: 0, lastPoll: 0, timer: null };
    try { history.replaceState(null, "", location.pathname + "?room=" + code); } catch (_) {}
    setOnlineMsg("");
    enterGame("online", res.state);
    return true;
  } catch (err) {
    setOnlineMsg("서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
    return false;
  }
}

/* ------------------------------ 자동매치 ------------------------------ */
function getClientId() {
  if (match.clientId) return match.clientId;
  let id = "";
  try { id = localStorage.getItem("omok_client_id") || ""; } catch (_) {}
  if (!id) {
    const buf = new Uint8Array(8);
    try { crypto.getRandomValues(buf); } catch (_) { for (let i = 0; i < 8; i++) buf[i] = Math.floor(Math.random() * 256); }
    id = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
    try { localStorage.setItem("omok_client_id", id); } catch (_) {}
  }
  match.clientId = id;
  return id;
}
function endMatchUI() {
  $("match-wait").classList.add("hidden");
  $("match-count").textContent = String(MATCH_WAIT_MS / 1000);
}
async function cancelTicket(ticket) {
  try {
    return await fetchJson(WORKER_URL + "/api/match/" + encodeURIComponent(ticket), { method: "DELETE" });
  } catch (_) {
    return null;
  }
}
async function enterMatched(res) {
  match.active = false;
  clearInterval(match.timer);
  match.timer = null;
  endMatchUI();
  if (!res || !res.code || !res.token || !res.state) {
    setOnlineMsg("매칭 결과를 받지 못했어요. 다시 시도해 주세요.");
    return;
  }
  try { sessionStorage.setItem("omok_tok_" + res.code, res.token); } catch (_) {}
  G.online = { code: res.code, token: res.token, color: res.color, seq: res.state.seq, lastReactionAt: 0, lastPoll: 0, timer: null };
  try { history.replaceState(null, "", location.pathname + "?room=" + res.code); } catch (_) {}
  setOnlineMsg("");
  enterGame("online", res.state);
  showToast("⚡ 자동매치 성공! 바로 시작합니다!", 2200);
}

async function startMatch() {
  if (match.active) return;
  setOnlineMsg("");
  match.active = true;
  match.ticket = null;
  match.deadline = 0;
  match.pollBusy = false;
  match.lastPoll = 0;
  $("match-wait").classList.remove("hidden");
  $("match-count").textContent = String(MATCH_WAIT_MS / 1000);
  let res = null;
  try {
    res = await fetchJson(WORKER_URL + "/api/match", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: getClientId(), name: nick() }),
    });
  } catch (err) {
    res = null;
  }
  if (!match.active) {
    /* 응답 오기 전에 취소됨 */
    if (res && res.ok && res.ticket) cancelTicket(res.ticket);
    return;
  }
  if (!res || !res.ok) {
    match.active = false;
    endMatchUI();
    setOnlineMsg((res && res.message) || "자동매치를 시작하지 못했어요. 다시 시도해 주세요.");
    return;
  }
  if (res.status === "matched") { await enterMatched(res); return; }
  match.ticket = res.ticket;
  match.deadline = Date.now() + MATCH_WAIT_MS;
  match.timer = setInterval(matchTick, 250);
}

async function matchTick() {
  if (!match.active || !match.ticket) return;
  const remain = match.deadline - Date.now();
  $("match-count").textContent = String(Math.max(0, Math.ceil(remain / 1000)));
  if (remain <= 0) { await matchFallbackAI(); return; }
  if (match.pollBusy) return;
  const now = Date.now();
  if (now - match.lastPoll < 750) return;
  match.lastPoll = now;
  match.pollBusy = true;
  let res = null;
  try { res = await fetchJson(WORKER_URL + "/api/match/" + encodeURIComponent(match.ticket), { method: "GET" }); } catch (_) {}
  match.pollBusy = false;
  if (!match.active) return;
  if (res && res.ok && res.status === "matched") { await enterMatched(res); return; }
  if (res && res.ok && res.status === "expired") { await matchFallbackAI(true); return; }
}

async function cancelMatch() {
  if (!match.active) return;
  const ticket = match.ticket;
  match.active = false;
  clearInterval(match.timer);
  match.timer = null;
  endMatchUI();
  setOnlineMsg("자동매치를 취소했어요.");
  if (ticket) {
    const res = await cancelTicket(ticket);
    if (res && res.ok && res.cancelled === false && res.status === "matched") {
      const poll = await fetchJson(WORKER_URL + "/api/match/" + encodeURIComponent(ticket), { method: "GET" }).catch(() => null);
      if (poll && poll.ok && poll.status === "matched") { await enterMatched(poll); return; }
    }
  }
}

async function matchGoAI() {
  if (!match.active) { startAIGame("AI 대전 시작! 🤖"); return; }
  const ticket = match.ticket;
  match.active = false;
  clearInterval(match.timer);
  match.timer = null;
  endMatchUI();
  if (ticket) {
    const res = await cancelTicket(ticket);
    if (res && res.ok && res.cancelled === false && res.status === "matched") {
      const poll = await fetchJson(WORKER_URL + "/api/match/" + encodeURIComponent(ticket), { method: "GET" }).catch(() => null);
      if (poll && poll.ok && poll.status === "matched") { await enterMatched(poll); return; }
    }
  }
  startAIGame("AI 대전 시작! 🤖");
}

async function matchFallbackAI(serverExpired) {
  if (!match.active) return;
  const ticket = match.ticket;
  match.active = false;
  clearInterval(match.timer);
  match.timer = null;
  match.pollBusy = false;
  endMatchUI();
  if (ticket && !serverExpired) {
    /* 막 매칭된 순간일 수 있으니 취소 결과를 확인 */
    const res = await cancelTicket(ticket);
    if (res && res.ok && res.cancelled === false && res.status === "matched") {
      const poll = await fetchJson(WORKER_URL + "/api/match/" + encodeURIComponent(ticket), { method: "GET" }).catch(() => null);
      if (poll && poll.ok && poll.status === "matched") { await enterMatched(poll); return; }
    }
  } else if (ticket && serverExpired) {
    cancelTicket(ticket).catch(() => {});
  }
  startAIGame("사람이 없어서 AI가 대신 나왔습니다! 🤖");
}

/* ------------------------------ 상태 동기화 / 폴링 ------------------------------ */
function startPolling() {
  stopPolling();
  if (!G.online) return;
  G.online.timer = setInterval(pollTick, 250);
}
function stopPolling() {
  if (G.online && G.online.timer) clearInterval(G.online.timer);
  if (G.online) G.online.timer = null;
}
async function pollTick() {
  if (!G.online || !G.online.timer) return;
  if (document.hidden || G.animating || G.polling) return;
  if (G.screen !== "game") return;
  const now = Date.now();
  const myTurn = G.status === "playing" && G.turn === G.online.color;
  const interval = myTurn ? 2500 : 650;
  if (now - (G.online.lastPoll || 0) < interval) return;
  G.online.lastPoll = now;
  G.polling = true;
  let res = null;
  try {
    res = await apiCall(`/api/rooms/${G.online.code}/state`, undefined, "GET");
  } catch (_) {}
  G.polling = false;
  if (!res || !G.online) return;
  if (res.ok && res.state) {
    const st = res.state;
    if (st.reaction && st.reaction.at !== G.online.lastReactionAt) {
      G.online.lastReactionAt = st.reaction.at;
      showReaction(st.reaction);
    }
    const namesChanged = !!(st.names && (st.names.B !== G.names.B || st.names.W !== G.names.W));
    if (st.seq !== G.online.seq || st.you !== G.online.color || namesChanged || (st.status === "finished" && resultShownFor !== "shown")) {
      if (!G.animating) await applyServerState(st, st.seq > G.online.seq);
    } else {
      G.rematchVotes = st.rematchVotes || G.rematchVotes;
      G.players = st.players || G.players;
      G.names = st.names || G.names;
      updateUI();
    }
  } else if (res.error === "not_found") {
    stopPolling();
    showToast("방이 만료되었어요.", 2500, true);
  }
}

async function onlineSendMove(move) {
  if (G.animating || !G.online) return;
  G.animating = true;
  try {
    const res = await apiCall(`/api/rooms/${G.online.code}/move`, { seq: G.online.seq, move });
    if (!res || !res.ok) {
      if (res && res.state) await applyServerState(res.state, false);
      const errMsg = res && res.error === "blocked" ? blockedToastMessage() : (res && res.message) || "움직임을 보내지 못했어요";
      showToast(errMsg, 1700, true);
      Sound.invalid();
      G.animating = false;
      updateUI();
      requestDraw();
      return;
    }
    await applyServerState(res.state, true);
  } catch (err) {
    showToast("서버에 연결하지 못했어요. 잠시 후 다시!", 1700, true);
    Sound.invalid();
  }
  G.animating = false;
  updateUI();
  requestDraw();
}

async function applyServerState(state, animate) {
  if (!state || !G.online) return;
  const prevSeq = G.online.seq;
  const prevRound = G.round;
  const prevBoard = G.board;
  const lm = state.lastMove;
  const newSeq = state.seq;
  const shouldAnimate = !!animate && !!lm && lm.seq === newSeq && newSeq > prevSeq;

  if (shouldAnimate) {
    G.animating = true;
    if (lm.type === "place") {
      G.board = prevBoard;
      const prevCell = prevBoard[lm.r] && prevBoard[lm.r][lm.c];
      const layerAfter = (prevCell ? prevCell.length : 0) + 1;
      await animatePlace(prevBoard, lm.r, lm.c, !!lm.stack, lm.color);
      if (lm.stack) showToast(stackToastForLayer(lm.layer || layerAfter), 1300);
    } else if (lm.type === "resize") {
      const res = { ok: true, board: state.board, pushed: lm.pushed || [], toppled: lm.toppled || [], fellCount: lm.fellCount || 0, from: lm.from, to: lm.to };
      await animateResize(prevBoard, res, lm.r, lm.c, lm.from, lm.to, lm.layer);
      if (lm.to === "L") showToast(pick(GROW_TOASTS), 1700);
      if ((lm.fellCount || 0) > 0) showToast(`밀려난 돌 ${lm.fellCount}개 낙하!`, 1600);
      if (lm.toppled && lm.toppled.length) { showToast("받침돌이 너무 작아져서 위 돌이 떨어졌어!", 1800); Sound.fall(); }
    } else if (lm.type === "flick") {
      Sound.whoosh();
      await animateFlick(prevBoard, { r: lm.r, c: lm.c }, lm.vx, lm.vy, state.board);
    } else if (lm.type === "transform") {
      if (lm.action === "revert") Sound.place(); else Sound.snap();
      showToast(transformToastText(lm), 1500);
    } else if (lm.type === "chess_move") {
      if (lm.capture) Sound.clack(0);
      Sound.place();
      if (lm.capture) showToast(chessMoveToastText(lm), 1700);
    } else if (lm.type === "rematch") {
      showToast(`새 판 시작! ${state.round}라운드 — 색이 바뀌어요!`, 2400);
    }
    G.board = state.board;
  } else {
    G.board = state.board;
  }

  G.online.seq = newSeq;
  if (state.you) G.online.color = state.you;
  G.turn = state.turn;
  G.status = state.status;
  G.winner = state.winner;
  G.winLines = state.winLines || [];
  G.lastMove = lm;
  G.round = state.round || G.round;
  /* 킹 체크메이트 판정 (온라인 서버는 저장소 밖이라 클라이언트 판정).
     새 수가 도착했을 때만 한 번 판정한다. 서버가 이미 끝낸 판은 서버 결과를 따른다. */
  let kingWarnings = [];
  const roundChanged = !!(state.round && state.round !== prevRound);
  if (roundChanged || (lm && lm.type === "rematch")) {
    G.kingEscape = { B: false, W: false };
    G.kingSeen = { B: false, W: false };
    G.finishReason = null;
    updateKingSeen(G.board);
  } else if (G.status === "finished") {
    G.kingEscape = { B: false, W: false };
    G.finishReason = null;
    updateKingSeen(G.board);
  } else if (newSeq > prevSeq && lm && lm.color) {
    const king = evaluateKingRules(G.board, lm.color);
    kingWarnings = king.warnings;
    if (king.winner) {
      G.winner = king.winner;
      G.finishReason = "checkmate";
      G.status = "finished";
    }
  } else {
    updateKingSeen(G.board);
  }
  G.rematchVotes = state.rematchVotes || { B: false, W: false };
  G.players = state.players || G.players;
  G.names = state.names || G.names || { B: "", W: "" };
  clearSelection();
  G.animating = false;
  /* v11: 판이 끝났거나 새 라운드가 시작되면 이전 변신·크기 요청 잠금이 남지 않게 정리 */
  if (G.status === "finished" || (state.round && state.round !== prevRound)) { transformBusy = false; resizeBusy = false; }
  /* v10: 변신 확인 모달이 열려 있는데 판이 바뀌어 대상이 달라졌으면 닫는다 */
  if (transformPending) {
    const pv = canAct() ? validateTransform(G.board, transformPending.r, transformPending.c, myColor()) : { ok: false };
    if (!pv.ok || pv.action !== transformPending.action) closeTransformModal();
  }
  /* v10: 크기 조절 층 선택 모달도 판이 바뀌어 고른 층이 더 이상 내 돌이 아니면 닫는다 */
  if (resizePending) {
    const rc = G.board[resizePending.r] && G.board[resizePending.r][resizePending.c];
    const rv = canAct() ? myResizableLayers(rc, myColor()) : [];
    if (!rv.includes(resizePending.layer)) closeResizeModal();
  }

  if (shouldAnimate && lm.type === "rematch") hideResultModal();
  updateUI();
  requestDraw();
  if (kingWarnings.length && G.status !== "finished") kingWarningToast(kingWarnings);

  if (shouldAnimate && G.status === "finished") onGameFinished(G.winner);
  else if (G.status === "finished" && resultShownFor !== "shown") {
    showResultModal(G.winner);
    resultShownFor = "shown";
  }
}

/* ------------------------------ 반응 ------------------------------ */
function showReaction(rx) {
  if (!rx) return;
  const el = $("reaction-bubble");
  const mine = G.online && rx.color === G.online.color;
  const nm = displayNames();
  const who = (nm[rx.color] || (rx.color === "B" ? "흑" : "백")) + (mine ? "(나)" : "(상대)");
  el.textContent = `${who}: ${rx.text}`;
  el.classList.remove("hidden");
  el.classList.remove("pop");
  void el.offsetWidth;
  el.classList.add("pop");
  clearTimeout(showReaction._t);
  showReaction._t = setTimeout(() => el.classList.add("hidden"), 2400);
  Sound.reaction();
}
async function sendReact(text) {
  if (G.mode !== "online" || !G.online) return;
  try {
    const res = await apiCall(`/api/rooms/${G.online.code}/react`, { text });
    if (res.ok && res.reaction) {
      G.online.lastReactionAt = res.reaction.at;
      showReaction(res.reaction);
    }
  } catch (_) {}
}

async function copyShareLink() {
  const link = G.online ? shareLink() : "";
  if (!link) return;
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(link); ok = true; }
  } catch (_) {}
  if (!ok) {
    try {
      const ta = document.createElement("textarea");
      ta.value = link;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand("copy");
      document.body.removeChild(ta);
    } catch (_) {}
  }
  showToast(ok ? "초대 링크를 복사했어요! 🔗" : "복사에 실패했어요. 링크를 길게 눌러 복사해 주세요.", 1600);
}

async function requestRematch() {
  if (G.mode !== "online") {
    hideResultModal();
    enterGame(G.mode);
    return;
  }
  if (!G.online || G.status !== "finished") return;
  try {
    const res = await apiCall(`/api/rooms/${G.online.code}/rematch`, {});
    if (!res.ok) { showToast(res.message || "다시 대전을 시작하지 못했어요", 1500, true); return; }
    await applyServerState(res.state, res.started === true);
    if (!res.started) showToast("상대도 동의하면 새 판이 시작돼요!", 1700);
  } catch (_) {
    showToast("서버에 연결하지 못했어요", 1500, true);
  }
}

/* =====================================================================
   입력 (캔버스 포인터)
   ===================================================================== */
const ptr = { down: false, id: null, type: "mouse", startX: 0, startY: 0, startGx: 0, startGy: 0, curGx: 0, curGy: 0, flick: null, aim: null, chessSwitch: false };

/* v11: 터치 탭으로 모달이 열리면 브라우저가 같은 탭에 이어 합성 click(고스트 클릭)을 보낸다.
   그 click 이 방금 뜬 모달 배경(=닫기)이나 버튼(=취소·변신!)을 눌러 버려서 확인창이 열리자마자 사라지는
   '무반응' 버그가 있었다. 모달을 연 터치 pointerup 뒤, 새 pointerdown 없이 오는 click 한 번을 막는다. */
let ghostClickUntil = 0;
function armGhostClickGuard() { ghostClickUntil = performance.now() + 600; }

/* v11: 애니메이션·요청이 예외·중단으로 멈춰 G.animating 잠금이 남았을 때 자동 해제 (온라인 요청 타임아웃 12초보다 길게) */
let animLockSince = 0;
function healStuckAnimating() {
  if (!G.animating) { animLockSince = 0; return; }
  if (!animLockSince) { animLockSince = performance.now(); return; }
  if (performance.now() - animLockSince > 14000 && !tween && !flickAnim) {
    G.animating = false;
    animLockSince = 0;
    updateUI();
    requestDraw();
  }
}

function boardPoint(e) {
  const rect = boardCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  return { x, y, gx: x / layout.scale - PAD, gy: y / layout.scale - PAD };
}
function nearestStoneAt(gx, gy) {
  let best = null;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const t = topStone(G.board[r][c]);
      if (!t) continue;
      const rad = SIZES[t.size].radius + 0.06;
      const d = Math.hypot(gx - c, gy - r);
      if (d <= rad && (!best || d < best.d)) best = { r, c, d };
    }
  }
  return best;
}

/* v11: 눈에 보이는 꼭대기 돌 기준 히트테스트 — 스택 오프셋(2·3층)과 돌 크기를 반영하고,
   손가락 굵기를 감안해 slack(칸 단위)만큼 넉넉히 잡는다. 가장 가까운 돌(반지름으로 정규화)을 고른다. */
function visualTopStoneAt(gx, gy, slack = 0.16, color = null) {
  let best = null;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = G.board[r][c];
      const t = topStone(cell);
      if (!t) continue;
      if (color && t.color !== color) continue;
      let ox = 0, oy = 0;
      if (cell.length >= 2) {
        const o = stackOffsets(cell.length)[cell.length - 1];
        ox = o[0]; oy = o[1];
      }
      const rad = SIZES[t.size].radius + slack;
      const d = Math.hypot(gx - (c + ox), gy - (r + oy));
      if (d <= rad) {
        const score = d / rad;
        if (!best || score < best.score) best = { r, c, score };
      }
    }
  }
  return best;
}
/* v11: 변신 모드 탭 대상 — 손가락 아래에 내 꼭대기 돌이 보이면 그 돌(가장자리·대 돌·스택 오프셋 포함).
   없으면 가장 가까운 교차점(반올림)을 그대로 넘겨 validateTransform 토스트가 뜨게 한다. */
function transformTapTarget(gx, gy) {
  const mine = visualTopStoneAt(gx, gy, 0.16, myColor());
  if (mine) return { r: mine.r, c: mine.c };
  const r = Math.round(gy), c = Math.round(gx);
  return inBounds(r, c) ? { r, c } : null;
}
/* v11: 크기 조절 모드 탭 대상 — 반올림한 칸이 비었거나 보드 밖이면 가까운 돌(스택·대 돌 포함)로 구제 */
function stoneTapTarget(gx, gy) {
  const r0 = Math.round(gy), c0 = Math.round(gx);
  if (inBounds(r0, c0) && topStone(G.board[r0][c0])) return { r: r0, c: c0 };
  const hit = visualTopStoneAt(gx, gy, 0.16);
  if (hit) return { r: hit.r, c: hit.c };
  return inBounds(r0, c0) ? { r: r0, c: c0 } : null;
}
function cellToClient(r, c) {
  const rect = boardCanvas.getBoundingClientRect();
  return { x: rect.left + px(c), y: rect.top + py(r) };
}

function updateAim() {
  if (!ptr.flick) { ptr.aim = null; return; }
  const dx = ptr.startGx - ptr.curGx;
  const dy = ptr.startGy - ptr.curGy;
  const len = Math.hypot(dx, dy);
  ptr.aim = { dx, dy, len, power: Math.min(1, len / MAX_DRAG) };
}

function onPointerDown(e) {
  Sound.ensure();
  if (e.pointerType === "mouse" && e.button !== 0) return;
  if (e.isPrimary === false) return; /* v11: 두 번째 손가락·손바닥이 닿아도 첫 포인터의 탭을 가로채지 않는다 */
  healStuckAnimating();
  if (e.cancelable) e.preventDefault();
  const p = boardPoint(e);
  ptr.down = true;
  ptr.id = e.pointerId;
  ptr.type = e.pointerType || "mouse";
  ptr.startX = e.clientX;
  ptr.startY = e.clientY;
  ptr.startGx = p.gx;
  ptr.startGy = p.gy;
  ptr.curGx = p.gx;
  ptr.curGy = p.gy;
  ptr.flick = null;
  ptr.aim = null;
  ptr.chessSwitch = false;
  try { boardCanvas.setPointerCapture(e.pointerId); } catch (_) {}
  if (G.uiMode === "flick") {
    if (!canAct()) { toastTurnBlocked(); return; }
    const cell = nearestStoneAt(p.gx, p.gy);
    if (!cell) return;
    /* v10-2: 내 꼭대기 체스 기물을 누르면 알까기 대신 체스 이동 모드로 자동 전환 */
    const top = topStone(G.board[cell.r][cell.c]);
    if (top && top.chess && top.color === myColor()) {
      ptr.chessSwitch = true;
      switchToChessMove(cell.r, cell.c, "발사 불가 → 체스 이동으로 전환!");
      return;
    }
    const src = validateFlickSource(G.board, cell.r, cell.c, myColor());
    if (!src.ok) {
      showToast(src.message, 1300, true);
      Sound.invalid();
      return;
    }
    ptr.flick = { r: cell.r, c: cell.c };
    updateAim();
    requestDraw();
  }
}

function onPointerMove(e) {
  const p = boardPoint(e);
  if (ptr.down && e.pointerId === ptr.id) {
    ptr.curGx = p.gx;
    ptr.curGy = p.gy;
    if (ptr.flick) { updateAim(); requestDraw(); }
    return;
  }
  if (e.pointerType === "mouse" && G.screen === "game") {
    const r = Math.round(p.gy), c = Math.round(p.gx);
    if (!hover || hover.r !== r || hover.c !== c) { hover = { r, c }; requestDraw(); }
  }
}

function onPointerUp(e) {
  if (!ptr.down || e.pointerId !== ptr.id) return;
  ptr.down = false;
  try { boardCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
  const p = boardPoint(e);
  ptr.curGx = p.gx;
  ptr.curGy = p.gy;
  const moved = Math.hypot(e.clientX - ptr.startX, e.clientY - ptr.startY);
  const flick = ptr.flick;
  ptr.flick = null;
  ptr.aim = null;
  if (ptr.chessSwitch) { ptr.chessSwitch = false; requestDraw(); return; } /* v10-2: 누를 때 이미 체스 이동 모드로 전환됨 — 이어지는 탭 처리 취소 */

  if (G.uiMode === "flick" && flick) {
    updateAimFromVals();
    const dx = ptr.startGx - ptr.curGx;
    const dy = ptr.startGy - ptr.curGy;
    const len = Math.hypot(dx, dy);
    const power = Math.min(1, len / MAX_DRAG);
    const speed = power * MAX_FLICK_SPEED;
    requestDraw();
    if (speed < 2.2) {
      showToast("더 세게 당겼다 놓아야 날아가요!", 1300, true);
      return;
    }
    performFlick(flick.r, flick.c, (dx / len) * speed, (dy / len) * speed);
    return;
  }
  requestDraw();
  /* v11: 마우스는 16px 그대로, 터치·펜은 손가락이 굴러가는 흔들림을 감안해 32px까지 탭으로 인정 */
  const tapSlop = ptr.type === "mouse" ? 16 : 32;
  if (moved > tapSlop) return;
  /* v11: 터치 탭 위치는 누른 순간(pointerdown) 기준 — 조금 굴러도 처음 겨냥한 자리로 판정 */
  const touch = ptr.type !== "mouse";
  const gx = touch ? ptr.startGx : p.gx;
  const gy = touch ? ptr.startGy : p.gy;
  if (G.uiMode === "transform") {
    const tgt = transformTapTarget(gx, gy);
    if (!tgt) { showToast("보드 밖이에요!", 1300, true); Sound.invalid(); return; }
    handleTapTransform(tgt.r, tgt.c);
    if (touch && isTransformModalOpen()) armGhostClickGuard();
    return;
  }
  if (G.uiMode === "resize") {
    const tgt = stoneTapTarget(gx, gy);
    if (!tgt) return;
    handleTapResize(tgt.r, tgt.c);
    if (touch && isResizeModalOpen()) armGhostClickGuard();
    return;
  }
  const r = Math.round(gy), c = Math.round(gx);
  if (!inBounds(r, c)) return;
  if (G.uiMode === "place") handleTapPlace(r, c);
}
function updateAimFromVals() {
  const dx = ptr.startGx - ptr.curGx;
  const dy = ptr.startGy - ptr.curGy;
  const len = Math.hypot(dx, dy);
  ptr.aim = { dx, dy, len, power: Math.min(1, len / MAX_DRAG) };
}
function onPointerCancel(e) {
  if (e.pointerId !== ptr.id) return;
  ptr.down = false;
  ptr.flick = null;
  ptr.aim = null;
  ptr.chessSwitch = false;
  requestDraw();
}
function onPointerLeave(e) {
  if (e.pointerType === "mouse") { hover = null; requestDraw(); }
}

/* =====================================================================
   이벤트 연결 / 초기화
   ===================================================================== */
function setUiMode(mode) {
  if (G.status !== "playing") return;
  if (isTransformModalOpen()) closeTransformModal();
  if (isResizeModalOpen()) closeResizeModal();
  G.uiMode = mode;
  G.selected = null;
  G.chessSel = null;
  ptr.flick = null;
  ptr.aim = null;
  updateUI();
  requestDraw();
}

function onSizeButton(size) {
  if (!G.selected || !canAct()) return;
  const { r, c, layer } = G.selected;
  performResize(r, c, size, layer);
}

function onLayerButton(layer) {
  if (!G.selected || !canAct()) return;
  const cell = G.board[G.selected.r] && G.board[G.selected.r][G.selected.c];
  if (!cell || !myResizableLayers(cell, myColor()).includes(layer)) return;
  G.selected = { r: G.selected.r, c: G.selected.c, layer };
  Sound.place();
  updateUI();
  requestDraw();
}

function wireEvents() {
  $("btn-online").addEventListener("click", openOnlinePanel);
  $("btn-online-back").addEventListener("click", closeOnlinePanel);
  $("btn-create").addEventListener("click", createRoom);
  $("btn-join").addEventListener("click", () => joinRoom($("input-code").value));
  $("input-code").addEventListener("input", (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
  });
  $("input-code").addEventListener("keydown", (e) => { if (e.key === "Enter") joinRoom($("input-code").value); });
  const nameInput = $("input-name");
  nameInput.value = getNickStored();
  nameInput.addEventListener("input", () => {
    let v = nameInput.value.replace(/[\r\n]/g, " ");
    if (v.length > 12) v = v.slice(0, 12);
    if (v !== nameInput.value) nameInput.value = v;
    saveNick(v);
  });
  nameInput.addEventListener("blur", () => { nameInput.value = saveNick(nameInput.value); });
  $("btn-match").addEventListener("click", startMatch);
  $("btn-match-cancel").addEventListener("click", cancelMatch);
  $("btn-match-ai").addEventListener("click", matchGoAI);
  $("btn-local").addEventListener("click", startLocalGame);
  $("btn-ai").addEventListener("click", () => startAIGame());
  $("btn-home").addEventListener("click", goHome);
  $("btn-mute").addEventListener("click", () => { Sound.toggle(); updateUI(); });

  document.querySelectorAll(".mode-btn").forEach((b) => b.addEventListener("click", () => setUiMode(b.dataset.mode)));
  document.querySelectorAll(".size-btn").forEach((b) => b.addEventListener("click", () => onSizeButton(b.dataset.size)));
  document.querySelectorAll(".layer-btn").forEach((b) => b.addEventListener("click", () => onLayerButton(Number(b.dataset.layer))));
  document.querySelectorAll("#react-row button").forEach((b) => b.addEventListener("click", () => sendReact(b.dataset.react)));

  $("btn-undo").addEventListener("click", undoMove);
  $("btn-rematch").addEventListener("click", requestRematch);
  $("btn-copy-link").addEventListener("click", copyShareLink);
  $("btn-wait-copy").addEventListener("click", copyShareLink);
  $("btn-rules-modal").addEventListener("click", () => $("rules-modal").classList.remove("hidden"));
  $("btn-rules-close").addEventListener("click", () => $("rules-modal").classList.add("hidden"));
  $("rules-modal").addEventListener("click", (e) => { if (e.target === $("rules-modal")) $("rules-modal").classList.add("hidden"); });

  $("btn-result-rematch").addEventListener("click", requestRematch);
  $("btn-result-close").addEventListener("click", hideResultModal);
  $("btn-result-home").addEventListener("click", goHome);

  /* v10: 변신 확인 모달 — 취소 / 변신!·되돌리기 / 배경 탭 / Esc */
  $("btn-transform-cancel").addEventListener("click", cancelTransformModal);
  $("btn-transform-ok").addEventListener("click", confirmTransformModal);
  $("transform-modal").addEventListener("click", (e) => { if (e.target === $("transform-modal")) cancelTransformModal(); });
  /* v10: 크기 조절 층 선택 모달 — 취소 / 소·중·대 / 배경 탭 */
  $("btn-resize-cancel").addEventListener("click", cancelResizeModal);
  $("resize-modal").addEventListener("click", (e) => { if (e.target === $("resize-modal")) cancelResizeModal(); });
  document.querySelectorAll(".rsize-btn").forEach((b) => b.addEventListener("click", () => confirmResizeModal(b.dataset.size)));
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (isTransformModalOpen()) { e.preventDefault(); cancelTransformModal(); }
    else if (isResizeModalOpen()) { e.preventDefault(); cancelResizeModal(); }
  });

  boardCanvas.addEventListener("pointerdown", onPointerDown);
  boardCanvas.addEventListener("pointermove", onPointerMove);
  boardCanvas.addEventListener("pointerup", onPointerUp);
  boardCanvas.addEventListener("pointercancel", onPointerCancel);
  boardCanvas.addEventListener("pointerleave", onPointerLeave);
  boardCanvas.addEventListener("contextmenu", (e) => e.preventDefault());

  document.addEventListener("pointerdown", () => { ghostClickUntil = 0; Sound.ensure(); }, { capture: true, passive: true });
  /* v11: 모달을 연 터치 탭 뒤에 따라오는 합성 click(고스트 클릭) 한 번을 삼킨다 — 새 pointerdown이 선행한 진짜 클릭은 통과 */
  document.addEventListener("click", (e) => {
    if (!ghostClickUntil) return;
    if (performance.now() >= ghostClickUntil) { ghostClickUntil = 0; return; }
    ghostClickUntil = 0;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && G.online && G.screen === "game") { G.online.lastPoll = 0; }
  });
  window.addEventListener("resize", () => resizeCanvas());
}

function init() {
  wireEvents();
  const wrap = boardCanvas.parentElement;
  if (window.ResizeObserver) new ResizeObserver(() => resizeCanvas()).observe(wrap);
  updateUI();

  /* PWA 서비스 워커 */
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  /* ?room=CODE 초대 링크로 들어온 경우 자동 참여 시도 */
  const roomParam = (qs.get("room") || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (roomParam) {
    $("menu-card").classList.add("hidden");
    $("online-panel").classList.remove("hidden");
    $("input-code").value = roomParam.slice(0, 5);
    joinRoom(roomParam.slice(0, 5));
  }
}

/* 테스트/디버그용 훅 (읽기 전용 상태 + 좌표 변환) */
window.__omok = {
  get G() { return G; },
  get match() { return match; },
  get animatingNow() { return !!G.animating || !!tween || !!flickAnim; },
  get tweenActive() { return !!tween; },
  get flickActive() { return !!flickAnim; },
  async animationIdle() { for (let i = 0; i < 200; i++) { if (!G.animating && !tween && !flickAnim) return true; await sleep(50); } return false; },
  cellClient(r, c) { return cellToClient(r, c); },
  get layoutInfo() { return { cssW: layout.cssW, scale: layout.scale }; },
  blockedMap() { return blockedMap(G.board); },
  blockedViolations(board) { return blockedViolations(board || G.board); },
  get blockedToastCount() { return blockedToastCount; },
  topStone(r, c) { return topStone(G.board[r][c]); },
  canPlace(r, c, color) { return canPlace(G.board, r, c, color); },
  checkWin(board) { return checkWin(board || G.board); },
  applyResize(board, r, c, color, size, layer) { return applyResize(board, r, c, color, size, layer); },
  applyFlick(board, from, vx, vy) { return applyFlick(board, from, vx, vy); },
  pickAIMove(board, ai, human) { return pickAIMove(board, ai, human); },
  evalBoardFor(board, me, opp) { return evalBoardFor(board, me, opp); },
  aiColor,
  emptyBoard, cloneBoard, applyPlace, SIZES, N, PLACE_SIZE, WORKER_URL,
  maxStackHeight,
  CHESS_PIECES, chessName, randomChessPiece, validateTransform, applyTransform,
  validateChessMove, applyChessMove, chessLegalMoves,
  showToast,
  setUiMode,
  get transformModal() { return { open: isTransformModalOpen(), busy: transformBusy, pending: transformPending ? { ...transformPending } : null }; },
  cancelTransformModal,
  get resizeModal() { return { open: isResizeModalOpen(), busy: resizeBusy, pending: resizePending ? { ...resizePending } : null,
    layers: Array.from(document.querySelectorAll("#resize-layers .resize-layer")).map((b) => ({ layer: Number(b.dataset.layer), disabled: b.disabled, selected: b.classList.contains("selected"), text: b.textContent })),
    sizes: Array.from(document.querySelectorAll(".rsize-btn")).map((b) => ({ size: b.dataset.size, disabled: b.disabled, current: b.classList.contains("current"), text: b.textContent })) }; },
  cancelResizeModal,
};

init();
