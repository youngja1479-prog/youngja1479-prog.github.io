/* =====================================================================
   병맛오목게임 엔진 (순수 로직 · DOM/네트워크 없음)
   - 브라우저(omok/app.js)와 Cloudflare Worker(work/omok-room/worker.js)가
     같은 소스를 공유한다. (build_worker.py 가 이 파일을 worker.js 안에 넣는다)
   - 보드 칸(board[r][c]): null 또는 [{color:'B'|'W', size:'S'|'M'|'L'}, ...]
     배열의 앞이 바닥, 뒤가 꼭대기. 최대 길이 2 (돌돌 O, 돌돌돌 X)
   ===================================================================== */

export const N = 15;
export const PLACE_SIZE = "M";
export const R0 = 0.42; /* 중간 돌 반지름 (칸 단위) */

export const SIZES = {
  S: { key: "S", label: "소", scale: 0.55, mass: 0.5, radius: R0 * 0.55 },
  M: { key: "M", label: "중", scale: 1.0, mass: 1.0, radius: R0 },
  L: { key: "L", label: "대", scale: 1.75, mass: 3.2, radius: R0 * 1.75 },
};
export const SIZE_ORDER = ["S", "M", "L"];
export const DIRS4 = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

export function emptyBoard() {
  const b = new Array(N);
  for (let r = 0; r < N; r++) {
    const row = new Array(N);
    for (let c = 0; c < N; c++) row[c] = null;
    b[r] = row;
  }
  return b;
}

export function cloneBoard(b) {
  const out = new Array(N);
  for (let r = 0; r < N; r++) {
    const row = new Array(N);
    for (let c = 0; c < N; c++) {
      const cell = b[r][c];
      row[c] = cell && cell.length ? cell.map((s) => ({ color: s.color, size: s.size })) : null;
    }
    out[r] = row;
  }
  return out;
}

export function inBounds(r, c) {
  return r >= 0 && r < N && c >= 0 && c < N;
}

export function topStone(cell) {
  return cell && cell.length ? cell[cell.length - 1] : null;
}

export function topColor(board, r, c) {
  if (!inBounds(r, c)) return null;
  const t = topStone(board[r][c]);
  return t ? t.color : null;
}

/* 대(L) 돌의 상하좌우 4칸은 '막힌 칸' — 아무도 새 돌을 놓을 수 없다 */
export function blockedMap(board) {
  const m = new Array(N);
  for (let r = 0; r < N; r++) m[r] = new Array(N).fill(false);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const t = topStone(board[r][c]);
      if (!t || t.size !== "L") continue;
      for (const [dr, dc] of DIRS4) {
        const rr = r + dr, cc = c + dc;
        if (inBounds(rr, cc)) m[rr][cc] = true;
      }
    }
  }
  return m;
}

export function isBlocked(board, r, c) {
  if (!inBounds(r, c)) return false;
  for (const [dr, dc] of DIRS4) {
    const rr = r + dr, cc = c + dc;
    if (!inBounds(rr, cc)) continue;
    const t = topStone(board[rr][cc]);
    if (t && t.size === "L") return true;
  }
  return false;
}

/* 꼭대기 돌 색 기준 5목 판정. 양쪽 동시 성립 → 무승부('D') */
export function checkWin(board) {
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];
  const lines = [];
  let winB = false, winW = false;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const col = topColor(board, r, c);
      if (!col) continue;
      for (const [dr, dc] of dirs) {
        const pr = r - dr, pc = c - dc;
        if (topColor(board, pr, pc) === col) continue; /* 줄의 시작만 */
        const cells = [];
        let rr = r, cc = c;
        while (inBounds(rr, cc) && topColor(board, rr, cc) === col) {
          cells.push({ r: rr, c: cc });
          rr += dr; cc += dc;
        }
        if (cells.length >= 5) {
          lines.push({ color: col, cells });
          if (col === "B") winB = true; else winW = true;
        }
      }
    }
  }
  let winner = null;
  if (winB && winW) winner = "D";
  else if (winB) winner = "B";
  else if (winW) winner = "W";
  return { winner, lines };
}

export function canPlace(board, r, c, color) {
  if (!inBounds(r, c)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  if (isBlocked(board, r, c)) return { ok: false, code: "blocked", message: "대돌 옆(십자 칸)에는 놓을 수 없어요!" };
  const cell = board[r][c];
  if (!cell || cell.length === 0) return { ok: true };
  if (cell.length >= 2) return { ok: false, code: "stack2", message: "돌돌돌은 안 돼요! 2층까지!" };
  if (cell[0].color === color) return { ok: false, code: "own", message: "내 돌 위에는 못 얹어요!" };
  return { ok: true, stack: true };
}

export function applyPlace(board, r, c, color, size) {
  const nb = cloneBoard(board);
  nb[r][c] = nb[r][c] || [];
  nb[r][c].push({ color, size: size || PLACE_SIZE });
  return nb;
}

/* 크기 조절 (1턴 소모). 대로 커지면 상하좌우 돌을 바깥으로 1칸씩 연쇄 밀치고,
   보드 밖으로 밀려난 돌은 떨어져 제거된다. 막힌 칸은 별도 계산(blockedMap). */
export function applyResize(board, r, c, color, newSize) {
  if (!inBounds(r, c)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  const cell = board[r][c];
  const top = topStone(cell);
  if (!top) return { ok: false, code: "empty", message: "그 자리에 돌이 없어요!" };
  if (top.color !== color) return { ok: false, code: "notyours", message: "내 돌만 크기를 바꿀 수 있어요!" };
  if (!SIZES[newSize]) return { ok: false, code: "badsize", message: "알 수 없는 크기예요." };
  if (top.size === newSize) return { ok: false, code: "same", message: "이미 그 크기예요!" };

  const nb = cloneBoard(board);
  nb[r][c][nb[r][c].length - 1].size = newSize;
  const pushed = [];
  let fellCount = 0;

  if (newSize === "L") {
    for (const [dr, dc] of DIRS4) {
      /* 이 방향으로 (r,c) 바로 옆부터 이어진 돌 줄의 끝 찾기 */
      let end = 0;
      for (let k = 1; ; k++) {
        const rr = r + dr * k, cc = c + dc * k;
        if (!inBounds(rr, cc)) break;
        const cl = nb[rr][cc];
        if (!cl || cl.length === 0) break;
        end = k;
      }
      if (end === 0) continue;
      for (let k = end; k >= 1; k--) {
        const fr = r + dr * k, fc = c + dc * k;
        const mr = r + dr * (k + 1), mc = c + dc * (k + 1);
        const stones = nb[fr][fc];
        nb[fr][fc] = null;
        const copy = stones.map((s) => ({ color: s.color, size: s.size }));
        if (inBounds(mr, mc)) {
          nb[mr][mc] = stones;
          pushed.push({ fr, fc, tr: mr, tc: mc, stones: copy });
        } else {
          fellCount += stones.length;
          pushed.push({ fr, fc, tr: null, tc: null, stones: copy });
        }
      }
    }
  }
  return { ok: true, board: nb, pushed, fellCount, from: top.size, to: newSize };
}

/* ---------------------------- 알까기 물리 ---------------------------- */

const DT = 1 / 60;
const FRICTION_PER_TICK = 0.975; /* 나무 바닥 마찰 */
const RESTITUTION = 0.9;
const STOP_SPEED = 0.12; /* 칸/초 — 이보다 느리면 정지 */
export const MAX_FLICK_SPEED = 17; /* 칸/초 */
const OUT_LIMIT = 0.58; /* 보드 가장자리(-0.5, 14.5)에서 이만큼 더 넘어가면 낙하 */
const MAX_FLICK_TIME = 20;
const UNCOVER_DIST = 0.16;

function clampInt(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function hasRoomAt(grid, r, c) {
  const cell = grid[r][c];
  return !cell || cell.length < 2;
}

export function validateFlickSource(board, r, c, color) {
  if (!inBounds(r, c)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  const t = topStone(board[r][c]);
  if (!t) return { ok: false, code: "empty", message: "그 자리에 돌이 없어요!" };
  if (t.color !== color) return { ok: false, code: "notyours", message: "내 돌만 알까기 할 수 있어요!" };
  return { ok: true };
}

export function clampFlickVelocity(vx, vy) {
  let x = Number(vx), y = Number(vy);
  if (!isFinite(x) || !isFinite(y)) return { vx: 0, vy: 0 };
  const sp = Math.hypot(x, y);
  if (sp > MAX_FLICK_SPEED) {
    x = (x / sp) * MAX_FLICK_SPEED;
    y = (y / sp) * MAX_FLICK_SPEED;
  }
  return { vx: x, vy: y };
}

/* 결정론적 고정 타임스텝(dt=1/60) 물리 시뮬레이션.
   - 보드의 모든 돌이 바디. 2층 스택의 바닥 돌은 꼭대기 돌이 떠나기 전까지 가려져(covered) 충돌하지 않는다.
   - 꼭대기 돌은 충돌로 튕겨 나갈 수 있고(팝), 떠나면 바닥 돌이 드러나 다음부터 참여한다.
   - 모든 돌이 멈추면 그리드에 자동 정렬(_finish) → resultBoard / snaps. */
export class FlickSim {
  constructor(board, from, vx, vy) {
    this.from = { r: from.r, c: from.c };
    this.initVx = vx;
    this.initVy = vy;
    this.time = 0;
    this.done = false;
    this.bodies = [];
    this.falls = []; /* 낙하한 돌: {x,y,color,size} */
    this.snaps = []; /* 정렬 결과: {id,color,size,fromX,fromY,toR,toC} */
    this.resultBoard = null;
    this.lastCollisions = 0;
    this.error = null;
    this.srcBody = null;

    let id = 0;
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const cell = board[r][c];
        if (!cell || !cell.length) continue;
        let bottom = null;
        if (cell.length === 2) {
          bottom = this._makeBody(id++, cell[0], c, r);
          bottom.covered = true;
        }
        const top = this._makeBody(id++, cell[cell.length - 1], c, r);
        if (bottom) {
          bottom.cover = top;
          top.stackBottom = bottom;
          top.stacked = true;
        }
        if (r === from.r && c === from.c) this.srcBody = top;
      }
    }
    if (!this.srcBody) {
      this.error = "empty";
      this.done = true;
      return;
    }
    /* 발사: 2층 스택이면 바닥 돌이 즉시 드러난다 */
    if (this.srcBody.stackBottom) {
      const b = this.srcBody.stackBottom;
      b.covered = false;
      b.cover = null;
      this.srcBody.stackBottom = null;
      this.srcBody.stacked = false;
    }
    this.srcBody.vx = vx;
    this.srcBody.vy = vy;
    /* 발사한 돌이 아무것도 못 맞히고 스스로 멈춘 경우까지 시간 제한 내 처리 */
  }

  _makeBody(id, s, x, y) {
    const spec = SIZES[s.size] || SIZES.M;
    const body = {
      id,
      color: s.color,
      size: s.size,
      rad: spec.radius,
      mass: spec.mass,
      x,
      y,
      vx: 0,
      vy: 0,
      covered: false,
      cover: null,
      stackBottom: null,
      stacked: false,
      fallen: false,
    };
    this.bodies.push(body);
    return body;
  }

  step() {
    if (this.done) return;
    const dt = DT;
    this.time += dt;

    /* 이동 + 마찰 */
    for (const b of this.bodies) {
      if (b.fallen || b.covered) continue;
      if (b.vx !== 0 || b.vy !== 0) {
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.vx *= FRICTION_PER_TICK;
        b.vy *= FRICTION_PER_TICK;
        if (Math.hypot(b.vx, b.vy) < STOP_SPEED) {
          b.vx = 0;
          b.vy = 0;
        }
      }
    }

    /* 충돌 (안정성을 위해 2회) */
    let colTick = 0;
    for (let pass = 0; pass < 2; pass++) colTick += this._collide(pass === 0);
    this.lastCollisions = colTick;

    /* 보드 밖 낙하 */
    for (const b of this.bodies) {
      if (b.fallen || b.covered) continue;
      if (b.x < -OUT_LIMIT || b.x > N - 1 + OUT_LIMIT || b.y < -OUT_LIMIT || b.y > N - 1 + OUT_LIMIT) {
        b.fallen = true;
        b.vx = 0;
        b.vy = 0;
        this.falls.push({ x: b.x, y: b.y, color: b.color, size: b.size });
      }
    }

    /* 가려져 있던 바닥 돌 드러내기 */
    for (const b of this.bodies) {
      if (!b.covered || b.fallen) continue;
      const t = b.cover;
      if (!t || t.fallen) {
        b.covered = false;
        b.cover = null;
        continue;
      }
      const dx = t.x - b.x, dy = t.y - b.y;
      if (dx * dx + dy * dy > UNCOVER_DIST * UNCOVER_DIST) {
        b.covered = false;
        b.cover = null;
      }
    }

    /* 정지 판정 */
    let moving = false;
    for (const b of this.bodies) {
      if (b.fallen || b.covered) continue;
      if (b.vx !== 0 || b.vy !== 0) {
        moving = true;
        break;
      }
    }
    if (!moving || this.time >= MAX_FLICK_TIME) {
      this.done = true;
      this._finish();
    }
  }

  _collide(countSound) {
    const bs = this.bodies;
    let hits = 0;
    for (let i = 0; i < bs.length; i++) {
      const a = bs[i];
      if (a.fallen || a.covered) continue;
      for (let j = i + 1; j < bs.length; j++) {
        const b = bs[j];
        if (b.fallen || b.covered) continue;
        let dx = b.x - a.x, dy = b.y - a.y;
        const minD = a.rad + b.rad;
        if (dx >= minD || dx <= -minD || dy >= minD || dy <= -minD) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD) continue;
        let dist = Math.sqrt(d2);
        let nx, ny;
        if (dist < 1e-6) {
          nx = 1;
          ny = 0;
          dist = 0;
        } else {
          nx = dx / dist;
          ny = dy / dist;
        }
        const overlap = minD - dist;
        const invA = 1 / a.mass, invB = 1 / b.mass;
        const invSum = invA + invB;
        /* 위치 겹침 보정 (질량 반비례) */
        const corr = overlap * 0.9;
        a.x -= nx * corr * (invA / invSum);
        a.y -= ny * corr * (invA / invSum);
        b.x += nx * corr * (invB / invSum);
        b.y += ny * corr * (invB / invSum);
        /* 탄성 충격량 */
        const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn < 0) {
          const jimp = (-(1 + RESTITUTION) * vn) / invSum;
          a.vx -= jimp * nx * invA;
          a.vy -= jimp * ny * invA;
          b.vx += jimp * nx * invB;
          b.vy += jimp * ny * invB;
          if (countSound && jimp > 0.6) hits++;
        }
      }
    }
    return hits;
  }

  run() {
    let guard = 0;
    while (!this.done && guard++ < 2000) this.step();
    return this;
  }

  _finish() {
    const list = [];
    for (const b of this.bodies) {
      if (b.fallen) continue;
      const nx = clampInt(Math.round(b.x), 0, N - 1);
      const ny = clampInt(Math.round(b.y), 0, N - 1);
      const d = Math.hypot(b.x - nx, b.y - ny);
      list.push({ b, nx, ny, d });
    }
    /* 목표 칸에 더 가까운 돌이 먼저 그 칸을 차지한다 */
    list.sort((p, q) => p.d - q.d || p.b.id - q.b.id);
    const grid = emptyBoard();
    const snaps = [];
    for (const it of list) {
      let r = it.ny, c = it.nx;
      if (!hasRoomAt(grid, r, c)) {
        let best = null;
        for (let rr = 0; rr < N; rr++) {
          for (let cc = 0; cc < N; cc++) {
            if (!hasRoomAt(grid, rr, cc)) continue;
            const dd = (rr - it.b.y) * (rr - it.b.y) + (cc - it.b.x) * (cc - it.b.x);
            if (
              !best ||
              dd < best.dd - 1e-12 ||
              (Math.abs(dd - best.dd) <= 1e-12 && (rr < best.r || (rr === best.r && cc < best.c)))
            ) {
              best = { r: rr, c: cc, dd };
            }
          }
        }
        r = best.r;
        c = best.c;
      }
      if (!grid[r][c]) grid[r][c] = [];
      grid[r][c].push({ color: it.b.color, size: it.b.size });
      snaps.push({
        id: it.b.id,
        color: it.b.color,
        size: it.b.size,
        fromX: it.b.x,
        fromY: it.b.y,
        toR: r,
        toC: c,
      });
    }
    this.snaps = snaps;
    this.resultBoard = grid;
  }
}

export function applyFlick(board, from, vx, vy) {
  const v = clampFlickVelocity(vx, vy);
  const sim = new FlickSim(board, from, v.vx, v.vy);
  if (sim.error) return { ok: false, code: sim.error, message: "그 자리에 돌이 없어요!" };
  sim.run();
  return {
    ok: true,
    board: sim.resultBoard,
    snaps: sim.snaps,
    falls: sim.falls,
    eliminated: sim.falls.length,
    vx: v.vx,
    vy: v.vy,
  };
}
