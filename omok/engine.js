/* =====================================================================
   병맛오목게임 엔진 (순수 로직 · DOM/네트워크 없음)
   - 브라우저(omok/app.js)와 Cloudflare Worker(work/omok-room/worker.js)가
     같은 소스를 공유한다. (build_worker.py 가 이 파일을 worker.js 안에 넣는다)
   - 보드 칸(board[r][c]): null 또는 [{color:'B'|'W', size:'S'|'M'|'L'}, ...]
     배열의 앞이 바닥, 뒤가 꼭대기.
     - 소(S)가 꼭대기인 칸: 더 못 얹음
     - 중(M)만 있는 칸: 최대 2층 (돌돌 O, 돌돌돌 X)
     - 대(L)가 들어 있는 칸: 최대 3층 (돌돌돌 O, 돌돌돌돌 X)
     - 알까기 자동 정렬: 손대지 않은(안 움직인) 기존 스택은 그 자리 그대로 유지,
       움직인 돌은 가장 가까운 빈 칸(1층) 또는 1층 돌 위(2층)로 정렬 (소(S)·체스 기물 위 금지,
       중 2층 · 대 3층 한도와 대 돌 막힌 칸은 그대로)
   - 체스 변신(v8): 내 일반 꼭대기 돌 → 체스 기물 6종(K/Q/R/B/N/P) 중 랜덤 1개 (1턴)
     내 체스 기물 → 일반 돌(M)로 되돌리기 (1턴) · 몇 번이든 반복 가능
     체스 기물: 알까기 발사 불가(맞아서 튕겨 나가긴 함) · 크기 조절 불가 · 위에 얹기 불가
     이동은 1턴, 상대 돌 칸으로 가면 그 칸 스택을 통째로 제거하고 기물이 그 칸에 자리한다.
   - 킹(K) 규칙: 인당 1개만 나온다(킹이 이미 있으면 변신 후보에서 K 제외 → 나머지 5종 각 1/5).
     킹은 잡을 수 없고(킹이 든 스택 잡기도 불가), 알까기에 맞아도 움직이지 않는다(무한 질량·낙하 없음).
     체크메이트(체스 행동만으로는 체크 해소 불가)가 되면 회피할 1턴을 주고,
     그 턴이 끝날 때까지 체크를 해소하지 못하면 패배한다(턴/패배 판정은 app.js).
   돌 객체: {color:'B'|'W', size:'S'|'M'|'L'} + 체스 기물이면 chess:'K'|'Q'|'R'|'B'|'N'|'P'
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
/* 주변 8칸(상하좌우 + 대각선 4방향) — 대 돌의 막힌 칸·밀치기 기준 */
export const DIRS8 = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];

/* ---------------------------- 체스 기물 상수 ---------------------------- */
export const CHESS_PIECES = ["K", "Q", "R", "B", "N", "P"];
export const CHESS_NAMES = { K: "킹", Q: "퀸", R: "룩", B: "비숍", N: "나이트", P: "폰" };
const CHESS_ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const CHESS_DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const CHESS_KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];

export function isChess(stone) {
  return !!(stone && stone.chess);
}
export function chessName(piece) {
  return CHESS_NAMES[piece] || "";
}
/* 후보 중 하나를 균등 확률로 뽑는다. exclude 에 든 기물은 후보에서 뺀다.
   기본은 6종 각 1/6, 킹이 이미 나와 K를 빼면 나머지 5종 각 1/5.
   서버(Worker)에서는 crypto 로 서버 판정. */
export function randomChessPiece(exclude) {
  const banned = new Set(exclude || []);
  const pool = CHESS_PIECES.filter((piece) => !banned.has(piece));
  if (!pool.length) return null;
  const n = pool.length;
  const c = typeof globalThis !== "undefined" ? globalThis.crypto : null;
  if (c && typeof c.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    const limit = Math.floor(4294967296 / n) * n;
    do { c.getRandomValues(buf); } while (buf[0] >= limit);
    return pool[buf[0] % n];
  }
  return pool[Math.floor(Math.random() * n)];
}

/* 보드에 해당 색 킹이 있는지 (어느 층이든). 킹은 인당 1개만 나온다. */
export function hasKing(board, color) {
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      if (cell && cell.some((s) => s.color === color && s.chess === "K")) return true;
    }
  }
  return false;
}

/* 꼭대기에 있는 해당 색 킹의 위치 {r, c} (없으면 null). 체크 판정 대상. */
export function findKing(board, color) {
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const t = topStone(board[r][c]);
      if (t && t.color === color && t.chess === "K") return { r, c };
    }
  }
  return null;
}
function copyStone(s) {
  const o = { color: s.color, size: s.size };
  if (s.chess) o.chess = s.chess;
  return o;
}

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
      row[c] = cell && cell.length ? cell.map(copyStone) : null;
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

/* 대(L) 돌의 주변 8칸(상하좌우 + 대각선)은 '막힌 칸' — 아무도 새 돌을 놓을 수 없다.
   L 돌이 다른 돌 아래 깔려 있어도(어느 층이든) 뚱뚱한 몸집은 그대로라 후광은 유지된다. */
export function blockedMap(board) {
  const m = new Array(N);
  for (let r = 0; r < N; r++) m[r] = new Array(N).fill(false);
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      if (!cell || !cell.length || !cell.some((s) => s.size === "L")) continue;
      for (const [dr, dc] of DIRS8) {
        const rr = r + dr, cc = c + dc;
        if (inBounds(rr, cc)) m[rr][cc] = true;
      }
    }
  }
  return m;
}

/* isBlocked 와 같은 규칙(어느 층이든 L 돌 포함)을 아무 보드에나 적용하는 내부 헬퍼 */
function isBlockedCell(grid, r, c) {
  if (!inBounds(r, c)) return false;
  for (const [dr, dc] of DIRS8) {
    const rr = r + dr, cc = c + dc;
    if (!inBounds(rr, cc)) continue;
    const cell = grid[rr][cc];
    if (cell && cell.length && cell.some((s) => s.size === "L")) return true;
  }
  return false;
}

export function isBlocked(board, r, c) {
  return isBlockedCell(board, r, c);
}

/* 막힌 칸(대 돌의 주변 8칸)에 돌이 들어가 있는 위반 칸 목록 — 불변식 검증용 */
export function blockedViolations(board) {
  const out = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (topStone(board[r][c]) && isBlockedCell(board, r, c)) out.push({ r, c });
    }
  }
  return out;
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

/* 칸의 최대 층수: 대(L) 돌이 하나라도 들어 있으면 3층, 중(M)만 있으면 2층 */
export function maxStackHeight(cell) {
  if (!cell || !cell.length) return 0;
  return cell.some((s) => s.size === "L") ? 3 : 2;
}

/* 얹기 규칙
   - 빈 칸: 항상 가능
   - 꼭대기 돌이 소(S): 위에 못 얹음 (small_top)
   - 칸에 대(L) 돌이 있으면(어느 층이든): 최대 3층, 4층째는 stack3
   - 중(M)만 있는 칸: 최대 2층, 3층째는 stack2
   - 내 돌·상대 돌 구분 없이 얹을 수 있다. 대 돌 주변 8칸(막힌 칸)은 주인 포함 아무도 못 놓는다. */
export function canPlace(board, r, c, color) {
  if (!inBounds(r, c)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  if (isBlocked(board, r, c)) return { ok: false, code: "blocked", message: "너무 뚱뚱해서 놓을 수 없어" };
  const cell = board[r][c];
  if (!cell || cell.length === 0) return { ok: true };
  const top = cell[cell.length - 1];
  if (top.chess) return { ok: false, code: "chess_top", message: "체스 기물 위에는 못 얹어요!" };
  if (top.size === "S") return { ok: false, code: "small_top", message: "너무 작아서 위에 못 올려요!" };
  const hasL = cell.some((s) => s.size === "L");
  const maxH = hasL ? 3 : 2;
  if (cell.length >= maxH) {
    return hasL
      ? { ok: false, code: "stack3", message: "돌돌돌돌은 안 돼요! 대 돌은 3층까지!" }
      : { ok: false, code: "stack2", message: "돌돌돌은 안 돼요! 2층까지!" };
  }
  return { ok: true, stack: true, own: cell[0].color === color, layer: cell.length + 1 };
}

export function applyPlace(board, r, c, color, size) {
  const nb = cloneBoard(board);
  nb[r][c] = nb[r][c] || [];
  nb[r][c].push({ color, size: size || PLACE_SIZE });
  return nb;
}

/* 크기 조절 (1턴 소모). layerIdx 로 칸 안의 어느 층 돌을 바꿀지 고른다(0=바닥, 생략 시 꼭대기).
   내 돌이면 다른 돌 아래 깔려 있어도 바꿀 수 있다.
   대로 커지면 주변 8칸(상하좌우·대각선)의 돌을 바깥으로 1칸씩 연쇄 밀치고(대각선은 대각선 방향으로 1칸),
   보드 밖으로 밀려난 돌은 떨어져 제거된다. 막힌 칸은 별도 계산(blockedMap). */
export function applyResize(board, r, c, color, newSize, layerIdx) {
  if (!inBounds(r, c)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  const cell = board[r][c];
  if (!cell || !cell.length) return { ok: false, code: "empty", message: "그 자리에 돌이 없어요!" };
  let idx;
  if (layerIdx === undefined || layerIdx === null || layerIdx === "") idx = cell.length - 1;
  else {
    idx = Number(layerIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= cell.length) {
      return { ok: false, code: "badlayer", message: "그 층에는 돌이 없어요!" };
    }
  }
  const target = cell[idx];
  if (target.color !== color) return { ok: false, code: "notyours", message: "내 돌만 크기를 바꿀 수 있어요!" };
  if (target.chess) return { ok: false, code: "chess_noresize", message: "체스 기물은 크기 조절 못 해!" };
  if (!SIZES[newSize]) return { ok: false, code: "badsize", message: "알 수 없는 크기예요." };
  if (target.size === newSize) return { ok: false, code: "same", message: "이미 그 크기예요!" };

  const nb = cloneBoard(board);
  nb[r][c][idx].size = newSize;
  const pushed = [];
  const toppled = [];
  let fellCount = 0;

  /* 받침돌이 소(S)로 작아지면 그 위에 있던 돌들은 받쳐 줄 수 없어 굴러 떨어진다.
     소 돌과 아래층 돌들은 그대로 있고, 떨어진 돌들은 각자 가장 가까운 빈·안 막힌 칸(1층)으로
     흩어진다(다른 돌 위에 얹지 않음). 빈 칸이 보드에 하나도 없으면 보드 밖으로 떨어져 제거. */
  if (newSize === "S" && nb[r][c].length > idx + 1) {
    const upper = nb[r][c].splice(idx + 1);
    for (let k = upper.length - 1; k >= 0; k--) {
      const st = upper[k];
      const dest = nearestToppleCell(nb, r, c, st.size === "L");
      if (dest) {
        nb[dest.r][dest.c] = [copyStone(st)];
        toppled.push(Object.assign(copyStone(st), { from: [r, c], to: [dest.r, dest.c] }));
      } else {
        fellCount += 1;
        toppled.push(Object.assign(copyStone(st), { from: [r, c], to: null }));
      }
    }
  }

  if (newSize === "L") {
    for (const [dr, dc] of DIRS8) {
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
        const copy = stones.map(copyStone);
        if (inBounds(mr, mc)) {
          nb[mr][mc] = stones;
          pushed.push({ fr, fc, tr: mr, tc: mc, stones: copy });
        } else {
          fellCount += stones.length;
          pushed.push({ fr, fc, tr: null, tc: null, stones: copy });
        }
      }
    }
    /* 밀려난 돌이 다른 대 돌의 막힌 칸에 걸리면 가장 가까운 빈·안 막힌 칸으로 재배치 */
    relocateBlockedStones(nb, pushed);
  }
  /* 킹은 죽일 수 없다 — 크기 조절로 킹이 보드 밖으로 밀려나거나 떨어져 사라지는 수는 불가 */
  for (const col of ["B", "W"]) {
    if (hasKing(board, col) && !hasKing(nb, col)) {
      return { ok: false, code: "king_immortal", message: "킹은 죽일 수 없어요! 체크메이트로 노려보세요!" };
    }
  }
  return { ok: true, board: nb, pushed, toppled, fellCount, from: target.size, to: newSize, layer: idx };
}

/* ---------- 막힌 칸 불변식: 대 돌의 주변 8칸(3×3)에는 아무 돌도 없어야 한다 ---------- */

/* 재배치할 돌 묶음(moved)이 (r,c)에 놓여도 되는지.
   moved 안에 대(L) 돌이 있으면 이 묶음이 새 대 돌이 된다(빈 칸 + 주변 8칸 비어야).
   noStack 이면 빈 칸에만(알까기 자동 정렬 안전망 — 2층 금지). */
function canHostRelocated(board, r, c, moved, noStack) {
  if (!inBounds(r, c)) return false;
  if (isBlockedCell(board, r, c)) return false;
  const cell = board[r][c];
  const len = cell ? cell.length : 0;
  const movedHasL = moved.some((s) => s.size === "L");
  if (movedHasL) {
    if (len > 0) return false; /* 대 돌은 빈 칸에만 */
    for (const [dr, dc] of DIRS8) {
      const rr = r + dr, cc = c + dc;
      if (inBounds(rr, cc) && board[rr][cc] && board[rr][cc].length) return false; /* 새 대 돌의 주변 8칸도 비어야 */
    }
    return true;
  }
  if (len === 0) return true;
  if (noStack) return false;
  const top = cell[len - 1];
  if (top.chess) return false; /* 체스 기물 위엔 못 얹음 */
  if (top.size === "S") return false; /* 소 돌 위엔 못 얹음 */
  const hostHasL = cell.some((s) => s.size === "L");
  const maxH = hostHasL ? 3 : 2;
  if (len + moved.length > maxH) return false;
  return true;
}

/* grid 안의 막힌 칸 위반 돌을 바깥쪽 가장 가까운 빈·안 막힌 칸으로 옮긴다(결정론).
   pushed 배열이 주어지면 이미 밀린 돌의 이동 이벤트 목적지를 이어 붙인다. */
function relocateBlockedStones(grid, pushed, opts) {
  const noStack = !!(opts && opts.noStack);
  const byTarget = new Map();
  if (pushed) for (const ev of pushed) if (ev.tr !== null && ev.tc !== null) byTarget.set(ev.tr + "," + ev.tc, ev);
  for (let guard = 0; guard < N * N; guard++) {
    let vr = -1, vc = -1;
    for (let r = 0; r < N && vr < 0; r++) {
      for (let c = 0; c < N; c++) {
        if (topStone(grid[r][c]) && isBlockedCell(grid, r, c)) { vr = r; vc = c; break; }
      }
    }
    if (vr < 0) break;
    const stones = grid[vr][vc];
    /* 이 칸을 막고 있는 대 돌(있으면) — 그 반대 방향(바깥쪽)을 우선한다 */
    let br = -1, bc = -1;
    for (const [dr, dc] of DIRS8) {
      const rr = vr + dr, cc = vc + dc;
      if (!inBounds(rr, cc)) continue;
      const nb = grid[rr][cc];
      if (nb && nb.some((s) => s.size === "L")) { br = rr; bc = cc; break; }
    }
    grid[vr][vc] = null;
    let best = null;
    for (let rr = 0; rr < N; rr++) {
      for (let cc = 0; cc < N; cc++) {
        if (rr === vr && cc === vc) continue;
        if (!canHostRelocated(grid, rr, cc, stones, noStack)) continue;
        const occupied = grid[rr][cc] && grid[rr][cc].length ? 1 : 0; /* 빈 칸 우선 */
        const dd = (rr - vr) * (rr - vr) + (cc - vc) * (cc - vc);
        const away = br >= 0 ? (rr - br) * (rr - br) + (cc - bc) * (cc - bc) : 0; /* 막은 대 돌에서 먼 쪽 우선 */
        if (
          !best ||
          occupied < best.occupied ||
          (occupied === best.occupied && dd < best.dd) ||
          (occupied === best.occupied && dd === best.dd && away > best.away) ||
          (occupied === best.occupied && dd === best.dd && away === best.away && (rr < best.r || (rr === best.r && cc < best.c)))
        ) {
          best = { r: rr, c: cc, occupied, dd, away };
        }
      }
    }
    if (!best) { grid[vr][vc] = stones; break; } /* 빈 자리가 전혀 없는 이론상 예외 */
    grid[best.r][best.c] = stones;
    const key = vr + "," + vc;
    const ev = byTarget.get(key);
    if (ev) {
      byTarget.delete(key);
      ev.tr = best.r;
      ev.tc = best.c;
      byTarget.set(best.r + "," + best.c, ev);
    } else {
      const ev2 = { fr: vr, fc: vc, tr: best.r, tc: best.c, stones: stones.map(copyStone) };
      if (pushed) pushed.push(ev2);
      byTarget.set(best.r + "," + best.c, ev2);
    }
  }
}

/* 자동 정렬 목적지 후보 */
function canSnapBig(grid, r, c) {
  if (!inBounds(r, c)) return false;
  const cell = grid[r][c];
  if (cell && cell.length) return false; /* 대 돌은 빈 칸에만 */
  if (isBlockedCell(grid, r, c)) return false; /* 다른 대 돌의 주변 8칸 금지 */
  for (const [dr, dc] of DIRS8) {
    if (!inBounds(r + dr, c + dc)) continue;
    if (grid[r + dr][c + dc] && grid[r + dr][c + dc].length) return false; /* 새 대 돌의 주변 8칸도 비어야 (대끼리 체비쇼프 거리 ≥ 2) */
  }
  return true;
}

/* 자동 정렬 빈 칸 전용 — 받침돌 소(S) 토플·비상용 (기존 v6 규칙: 빈 칸 1층으로만) */
function canSnapEmpty(grid, r, c) {
  if (!inBounds(r, c)) return false;
  const cell = grid[r][c];
  if (cell && cell.length) return false;
  if (isBlockedCell(grid, r, c)) return false; /* 대 돌의 주변 8칸 막힌 칸 금지 */
  return true;
}

/* v8 자동 정렬 목적지: 빈 칸(1층) 또는 1층 돌 위(2층) — 움직인 돌만 대상.
   - 막힌 칸(대 돌 주변 8칸) 금지
   - 꼭대기가 소(S)인 칸 금지 (small_top)
   - 꼭대기가 체스 기물인 칸 금지 (no stacking on chess)
   - 층수 한도: 중(M)만 있는 칸 2층까지 · 대(L) 포함 칸 3층까지 (넘으면 금지)
   - 대(L) 돌은 빈 칸에만 (canSnapBig) */
function canSnapMoved(grid, r, c, stone) {
  if (!inBounds(r, c)) return false;
  if (isBlockedCell(grid, r, c)) return false;
  const cell = grid[r][c];
  if (!cell || !cell.length) return true;
  if (stone && stone.size === "L") return false;
  const top = cell[cell.length - 1];
  if (top.size === "S") return false;
  if (top.chess) return false;
  const maxH = cell.some((s) => s.size === "L") ? 3 : 2;
  if (cell.length >= maxH) return false;
  return true;
}

/* 소(S)로 작아진 받침돌 위에서 굴러떨어질 돌의 목적지.
   8칸 이웃(체비쇼프 거리 1)부터 바깥 링으로 넓혀 가며 가장 가까운 빈·안 막힌 칸을 찾는다.
   대(L) 돌은 주변 8칸까지 비어 있어야 한다(canSnapBig). 같은 링 안에서는 유클리드 거리 → 행·열 오름차순. */
function nearestToppleCell(grid, r0, c0, isBig) {
  const ok = isBig ? canSnapBig : canSnapEmpty;
  for (let ring = 1; ring < N; ring++) {
    let best = null;
    for (let rr = r0 - ring; rr <= r0 + ring; rr++) {
      for (let cc = c0 - ring; cc <= c0 + ring; cc++) {
        if (Math.max(Math.abs(rr - r0), Math.abs(cc - c0)) !== ring) continue;
        if (!ok(grid, rr, cc)) continue;
        const dd = (rr - r0) * (rr - r0) + (cc - c0) * (cc - c0);
        if (
          !best ||
          dd < best.dd ||
          (dd === best.dd && (rr < best.r || (rr === best.r && cc < best.c)))
        ) {
          best = { r: rr, c: cc, dd };
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/* (bx,by)에서 가장 가까운 허용 칸. 거리 동률이면 행·열 오름차순으로 결정론적. */
function nearestSnapCell(bx, by, ok) {
  let best = null;
  for (let rr = 0; rr < N; rr++) {
    for (let cc = 0; cc < N; cc++) {
      if (!ok(rr, cc)) continue;
      const dd = (rr - by) * (rr - by) + (cc - bx) * (cc - bx);
      if (
        !best ||
        dd < best.dd - 1e-12 ||
        (Math.abs(dd - best.dd) <= 1e-12 && (rr < best.r || (rr === best.r && cc < best.c)))
      ) {
        best = { r: rr, c: cc, dd };
      }
    }
  }
  return best;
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
  if (!cell || !cell.length) return true;
  const top = cell[cell.length - 1];
  if (top.chess) return false;
  if (top.size === "S") return false;
  return cell.length < maxStackHeight(cell);
}

export function validateFlickSource(board, r, c, color) {
  if (!inBounds(r, c)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  const t = topStone(board[r][c]);
  if (!t) return { ok: false, code: "empty", message: "그 자리에 돌이 없어요!" };
  if (t.color !== color) return { ok: false, code: "notyours", message: "내 돌만 알까기 할 수 있어요!" };
  if (t.chess) return { ok: false, code: "chess_noflick", message: "넘어져서 알까기 못 해!" };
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
    this.stackPairs = new Set(); /* 같은 칸에서 함께 출발한 스택 돌 쌍 — 막 떨어져 나올 때 초기 겹침 무시 */

    let id = 0;
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const cell = board[r][c];
        if (!cell || !cell.length) continue;
        /* 1~3층 스택: 꼭대기 아래 돌들은 위 돌에 가려진 채로 차례로 깨어난다 */
        const made = [];
        for (let i = 0; i < cell.length; i++) made.push(this._makeBody(id++, cell[i], c, r));
        for (let i = 0; i < made.length; i++) {
          made[i].stackSize = made.length;
          made[i].stackLayer = i + 1; /* 1 = 바닥 */
          if (i < made.length - 1) {
            made[i].covered = true;
            made[i].cover = made[i + 1];
          }
        }
        for (let i = 0; i < made.length; i++) {
          for (let j = i + 1; j < made.length; j++) this.stackPairs.add(made[i].id + "," + made[j].id);
        }
        const top = made[made.length - 1];
        if (made.length > 1) {
          top.stackBottom = made[made.length - 2];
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
    /* 발사: 스택이면 발사한 돌 바로 아래 돌이 즉시 드러난다 */
    if (this.srcBody.stackBottom) {
      const b = this.srcBody.stackBottom;
      b.covered = false;
      b.cover = null;
      this.srcBody.stackBottom = null;
      this.srcBody.stacked = false;
    }
    this.srcBody.moved = true; /* 알까기로 튕겨 나간 돌 — 자동 정렬 대상 */
    /* 킹은 알까기로 날릴 수 없다 (발사 자체가 금지지만 시뮬레이션에서도 고정) */
    if (this.srcBody.chess === "K") {
      this.srcBody.moved = false;
      this.srcBody.vx = 0;
      this.srcBody.vy = 0;
    } else {
      this.srcBody.vx = vx;
      this.srcBody.vy = vy;
    }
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
      moved: false, /* 실제로 움직였거나 부딪힌 돌 = true. false 면 원래 칸·스택 그대로 보존 */
      chess: s.chess || null, /* 체스 기물은 물리 충돌·낙하·정렬된다. 단 킹은 무한 질량이라 맞아도 안 움직이고 안 떨어진다 */
      r0: y,
      c0: x,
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
      if (b.chess === "K") { b.vx = 0; b.vy = 0; continue; } /* 킹은 알까기로 날릴 수 없다 */
      if (b.vx !== 0 || b.vy !== 0) {
        b.moved = true;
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
      if (b.fallen || b.covered || b.chess === "K") continue; /* 킹은 낙하하지 않는다 */
      if (b.x < -OUT_LIMIT || b.x > N - 1 + OUT_LIMIT || b.y < -OUT_LIMIT || b.y > N - 1 + OUT_LIMIT) {
        b.fallen = true;
        b.vx = 0;
        b.vy = 0;
        this.falls.push({ x: b.x, y: b.y, color: b.color, size: b.size, chess: b.chess || null });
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
        const pkey = a.id < b.id ? a.id + "," + b.id : b.id + "," + a.id;
        const stackPair = this.stackPairs.has(pkey);
        if (dx >= minD || dx <= -minD || dy >= minD || dy <= -minD) {
          if (stackPair) this.stackPairs.delete(pkey);
          continue;
        }
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD) {
          if (stackPair) this.stackPairs.delete(pkey);
          continue;
        }
        if (stackPair) continue; /* 같은 스택에서 막 빠져나오는 돌끼리는 초기 겹침을 충돌로 치지 않는다 */
        if (a.chess === "K" && b.chess === "K") continue; /* 킹끼리는 둘 다 안 움직인다 */
        if (a.chess !== "K") a.moved = true;
        if (b.chess !== "K") b.moved = true;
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
        /* 킹은 무한 질량: 위치 보정·충격량을 전부 상대가 받는다 */
        const invA = a.chess === "K" ? 0 : 1 / a.mass;
        const invB = b.chess === "K" ? 0 : 1 / b.mass;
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
    const grid = emptyBoard();
    const snaps = [];
    const pushSnap = (b, r, c) => {
      if (!grid[r][c]) grid[r][c] = [];
      grid[r][c].push(copyStone(b));
      snaps.push({
        id: b.id,
        color: b.color,
        size: b.size,
        chess: b.chess || null,
        fromX: b.x,
        fromY: b.y,
        toR: r,
        toC: c,
      });
    };

    /* 1) 손대지 않은(움직이지도, 부딪히지도 않은) 돌은 원래 칸에 그대로 둔다.
       같은 칸의 스택 돌들은 층 순서(바닥→꼭대기) 그대로 유지 → 안 건드린 2·3층 스택은 그대로 남는다.
       스택 꼭대기만 튕겨 나갔으면 남은 아래층 돌들은 원래 높이 그대로(1~2층). */
    const stationary = [];
    const movers = [];
    for (const b of this.bodies) {
      if (b.fallen) continue;
      (b.moved ? movers : stationary).push(b);
    }
    stationary.sort((p, q) => p.r0 - q.r0 || p.c0 - q.c0 || p.stackLayer - q.stackLayer);
    for (const b of stationary) pushSnap(b, b.r0, b.c0);

    /* 2) 움직인 돌만 자동 정렬 — 가장 가까운 빈 칸(1층) 또는 1층 돌 위(2층).
       소(S)·체스 기물 위, 막힌 칸, 층수 한도(중 2층 · 대 3층)를 넘으면 그 칸은 못 쓴다. */
    const list = [];
    for (const b of movers) {
      const nx = clampInt(Math.round(b.x), 0, N - 1);
      const ny = clampInt(Math.round(b.y), 0, N - 1);
      const d = Math.hypot(b.x - nx, b.y - ny);
      list.push({ b, nx, ny, d });
    }
    /* 목표 칸에 더 가까운 돌이 먼저 그 칸을 차지한다 */
    list.sort((p, q) => p.d - q.d || p.b.id - q.b.id);
    const placeAt = (it, r, c) => pushSnap(it.b, r, c);
    /* 대 돌을 먼저 자리 잡는다 — 막힌 칸 규칙이 대 돌 기준이므로, 대 돌이 서로 주변 8칸 안에
       들어오거나(체비쇼프 거리 < 2) 다른 돌 위에 얹히지 않게 한 다음, 나머지 돌이 대 돌의
       주변 8칸(막힌 칸)을 피해 정렬한다.
       ★ v8: 움직인 돌의 자동 정렬은 빈 칸(1층) 또는 1층 돌 위(2층)까지 허용 — 3층은 기존 한도(대 포함 칸) 안에서만. */
    const bigs = list.filter((it) => it.b.size === "L");
    const others = list.filter((it) => it.b.size !== "L");
    for (const it of bigs) {
      let r = it.ny, c = it.nx;
      if (!canSnapBig(grid, r, c)) {
        const best = nearestSnapCell(it.b.x, it.b.y, (rr, cc) => canSnapBig(grid, rr, cc));
        if (best) {
          r = best.r;
          c = best.c;
        } else {
          /* 이론상 예외: 빈·안 막힌 칸이라도 */
          const alt = nearestSnapCell(it.b.x, it.b.y, (rr, cc) => canSnapEmpty(grid, rr, cc));
          if (alt) {
            r = alt.r;
            c = alt.c;
          } else {
            const last = nearestSnapCell(it.b.x, it.b.y, (rr, cc) => hasRoomAt(grid, rr, cc));
            if (last) {
              r = last.r;
              c = last.c;
            }
          }
        }
      }
      placeAt(it, r, c);
    }
    for (const it of others) {
      let r = it.ny, c = it.nx;
      if (!canSnapMoved(grid, r, c, it.b)) {
        const best = nearestSnapCell(it.b.x, it.b.y, (rr, cc) => canSnapMoved(grid, rr, cc, it.b));
        if (best) {
          r = best.r;
          c = best.c;
        } else {
          /* 이론상 예외: 빈·안 막힌 칸이 하나도 없을 때 — 빈 칸이라도 찾아 안전망 재배치에 맡긴다 */
          const anyEmpty = nearestSnapCell(it.b.x, it.b.y, (rr, cc) => canSnapEmpty(grid, rr, cc));
          if (anyEmpty) {
            r = anyEmpty.r;
            c = anyEmpty.c;
          } else {
            /* 보드가 돌로 완전히 꽉 찬 이론상 최후 예외 */
            const last = nearestSnapCell(it.b.x, it.b.y, (rr, cc) => hasRoomAt(grid, rr, cc));
            if (last) {
              r = last.r;
              c = last.c;
            }
          }
        }
      }
      placeAt(it, r, c);
    }
    /* 안전망: 그래도 막힌 칸에 돌이 남았으면 스냅 결과와 함께 바깥으로 밀어낸다.
       칸 전체(보존된 스택 포함)를 묶음 그대로 빈·안 막힌 칸으로 옮겨 스택은 유지하고 새 스택은 만들지 않는다. */
    if (blockedViolations(grid).length) {
      const fixed = [];
      relocateBlockedStones(grid, fixed, { noStack: true });
      for (const ev of fixed) {
        if (ev.tr === null || ev.tc === null) continue;
        for (const s of snaps) {
          if (s.toR === ev.fr && s.toC === ev.fc) {
            s.toR = ev.tr;
            s.toC = ev.tc;
          }
        }
      }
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

/* =====================================================================
   체스 변신 (v8)
   - 변신: 내 일반 꼭대기 돌 → 체스 기물 6종 중 랜덤 1개 (1턴)
   - 되돌리기: 내 체스 기물 → 일반 돌(M) (1턴) · 몇 번이든 반복 가능 (잠금 없음)
   - 이미 체스 기물이면 다시 변신하는 게 아니라 되돌리기가 된다.
   ===================================================================== */
export function validateTransform(board, r, c, color) {
  if (!inBounds(r, c)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  const t = topStone(board[r][c]);
  if (!t) return { ok: false, code: "empty", message: "그 자리에 돌이 없어요!" };
  if (t.color !== color) return { ok: false, code: "notyours", message: "내 돌만 변신할 수 있어요!" };
  return { ok: true, action: t.chess ? "revert" : "transform", prevPiece: t.chess || null };
}

/* piece 를 생략/null 로 부르면 랜덤. 기본 6종 각 1/6이지만, 해당 색 킹이 이미
   보드에 있으면 K를 빼고 나머지 5종 각 1/5로 뽑는다(킹 인당 1개).
   piece 로 K를 명시해도 킹이 이미 있으면 나머지 5종 중 랜덤으로 바꾼다.
   Worker 서버 판정은 이 경로를 쓴다. */
export function applyTransform(board, r, c, color, piece) {
  const v = validateTransform(board, r, c, color);
  if (!v.ok) return v;
  const nb = cloneBoard(board);
  const cell = nb[r][c];
  const top = cell[cell.length - 1];
  const layer = cell.length;
  if (top.chess) {
    const prevPiece = top.chess;
    cell[cell.length - 1] = { color: top.color, size: "M" };
    return { ok: true, action: "revert", board: nb, piece: null, prevPiece, color, r, c, layer };
  }
  const exclude = hasKing(board, color) ? ["K"] : [];
  const p = CHESS_PIECES.includes(piece) && !exclude.includes(piece) ? piece : randomChessPiece(exclude);
  cell[cell.length - 1] = { color: top.color, size: "M", chess: p };
  return { ok: true, action: "transform", board: nb, piece: p, prevPiece: null, color, r, c, layer };
}

/* =====================================================================
   체스 기물 이동 (1턴)
   - K: 8방향 1칸 · Q: 8방향 레이 · R: 상하좌우 레이 · B: 대각선 레이
   - N: (±2,±1)/(±1,±2) L자 — 돌을 뛰어넘음
   - P: 상하좌우 4방향 1칸 빈 칸으로 이동, 대각선 4방향 1칸의 상대 꼭대기 돌만 잡기 (색 구분 없음)
   - 목적지: 빈 칸(막힌 칸이면 불가) 또는 상대 꼭대기 돌이 있는 칸(잡기 — 막힌 칸이라도 가능)
   - 잡으면 그 칸 스택을 통째로 제거하고 기물이 그 칸에 단독으로 자리한다.
   - 기물이 깔린 돌 위에 있었으면 기물만 떠나고 아래 돌(들)은 남는다.
   ===================================================================== */
export function validateChessMove(board, r, c, tr, tc, color) {
  if (!inBounds(r, c) || !inBounds(tr, tc)) return { ok: false, code: "out", message: "보드 밖이에요!" };
  const t = topStone(board[r][c]);
  if (!t || !t.chess) return { ok: false, code: "notchess", message: "움직일 체스 기물이 없어요!" };
  if (t.color !== color) return { ok: false, code: "notyours", message: "내 체스 기물만 움직일 수 있어요!" };
  if (tr === r && tc === c) return { ok: false, code: "same", message: "같은 칸이에요!" };
  const piece = t.chess;
  const dr = tr - r, dc = tc - c;
  const adr = Math.abs(dr), adc = Math.abs(dc);

  if (piece === "K") {
    if (Math.max(adr, adc) !== 1) return { ok: false, code: "bad_move", message: "킹은 주변 8칸 1칸만 갈 수 있어요!" };
  } else if (piece === "Q") {
    if (!(dr === 0 || dc === 0 || adr === adc)) return { ok: false, code: "bad_move", message: "퀸은 가로·세로·대각선으로만 가요!" };
  } else if (piece === "R") {
    if (!(dr === 0 || dc === 0)) return { ok: false, code: "bad_move", message: "룩은 가로·세로로만 가요!" };
  } else if (piece === "B") {
    if (!(adr === adc)) return { ok: false, code: "bad_move", message: "비숍은 대각선으로만 가요!" };
  } else if (piece === "N") {
    if (!((adr === 1 && adc === 2) || (adr === 2 && adc === 1))) return { ok: false, code: "bad_move", message: "나이트는 L자(2·1칸)로만 뛰어요!" };
  } else if (piece === "P") {
    /* 폰: 상하좌우 4방향 1칸 빈 칸 이동 · 대각선 4방향 1칸 상대 돌 잡기 (색 구분 없음) */
    if (adr + adc === 1) {
      if (topStone(board[tr][tc])) return { ok: false, code: "bad_move", message: "폰은 상하좌우 빈 칸으로만 1칸 이동해요!" };
    } else if (adr === 1 && adc === 1) {
      const tt = topStone(board[tr][tc]);
      if (!tt || tt.color === color) return { ok: false, code: "bad_move", message: "폰은 대각선 1칸의 상대 돌만 잡아요!" };
    } else {
      return { ok: false, code: "bad_move", message: "폰은 상하좌우 1칸 이동·대각선 1칸 잡기만 해요!" };
    }
  } else {
    return { ok: false, code: "bad_move", message: "알 수 없는 기물이에요!" };
  }

  /* 레이 기물 경로: 목적지 전까지의 칸은 비어 있어야 (첫 점유 칸에서 멈춤) */
  if (piece === "Q" || piece === "R" || piece === "B") {
    const sr = Math.sign(dr), sc = Math.sign(dc);
    let rr = r + sr, cc = c + sc;
    while (rr !== tr || cc !== tc) {
      if (topStone(board[rr][cc])) return { ok: false, code: "blocked_path", message: "가로막는 돌이 있어서 못 지나가요!" };
      rr += sr;
      cc += sc;
    }
  }

  const tCell = board[tr][tc];
  const tTop = topStone(tCell);
  if (tTop) {
    if (tTop.color === color) return { ok: false, code: "own", message: "내 돌이 있는 칸으로는 못 가요!" };
    /* 킹은 잡을 수 없다 — 킹이 든 스택을 통째로 잡는 것도 불가 */
    if (tCell.some((s) => s.chess === "K")) {
      return { ok: false, code: "king_immortal", message: "킹은 잡을 수 없어요! 체크메이트로 노려보세요!" };
    }
    /* 잡기: 막힌 칸이라도 상대 돌이 있는 자기 칸이면 가능 — 잡힌 칸 스택은 통째로 사라진다 */
    return { ok: true, piece, capture: true, wholeStack: tCell.length >= 2, stackSize: tCell.length, color, fromR: r, fromC: c, toR: tr, toC: tc };
  }
  if (isBlocked(board, tr, tc)) return { ok: false, code: "blocked", message: "막힌 칸으로는 못 가요!" };
  return { ok: true, piece, capture: false, wholeStack: false, stackSize: 0, color, fromR: r, fromC: c, toR: tr, toC: tc };
}

/* 기물의 합법 이동 목록: [{r, c, capture, wholeStack}] (UI 하이라이트 · AI 공용) */
export function chessLegalMoves(board, r, c, color) {
  if (!inBounds(r, c)) return [];
  const t = topStone(board[r][c]);
  if (!t || !t.chess || t.color !== color) return [];
  const piece = t.chess;
  const cand = [];
  const add = (rr, cc) => { if (inBounds(rr, cc)) cand.push([rr, cc]); };
  if (piece === "K") {
    for (const [a, b] of DIRS8) add(r + a, c + b);
  } else if (piece === "N") {
    for (const [a, b] of CHESS_KNIGHT) add(r + a, c + b);
  } else if (piece === "P") {
    for (const [a, b] of CHESS_ORTHO) add(r + a, c + b); /* 이동 4방향 */
    for (const [a, b] of CHESS_DIAG) add(r + a, c + b); /* 잡기 4방향 */
  } else {
    const dirs = piece === "R" ? CHESS_ORTHO : piece === "B" ? CHESS_DIAG : DIRS8;
    for (const [a, b] of dirs) {
      for (let k = 1; ; k++) {
        const rr = r + a * k, cc = c + b * k;
        if (!inBounds(rr, cc)) break;
        cand.push([rr, cc]);
        if (topStone(board[rr][cc])) break; /* 첫 점유 칸에서 멈춤 (그 칸이 잡기 후보) */
      }
    }
  }
  const out = [];
  for (const [rr, cc] of cand) {
    const v = validateChessMove(board, r, c, rr, cc, color);
    if (v.ok) out.push({ r: rr, c: cc, capture: v.capture, wholeStack: v.wholeStack });
  }
  return out;
}

export function applyChessMove(board, r, c, tr, tc, color) {
  const v = validateChessMove(board, r, c, tr, tc, color);
  if (!v.ok) return v;
  const nb = cloneBoard(board);
  const srcCell = nb[r][c];
  const stone = srcCell.pop(); /* 꼭대기 기물만 떠난다 — 아래 돌(들)은 남는다 */
  const leftBehind = srcCell.length;
  if (!srcCell.length) nb[r][c] = null;
  const dstCell = nb[tr][tc];
  const captured = dstCell && dstCell.length ? dstCell.map(copyStone) : [];
  nb[tr][tc] = [stone]; /* 상대 스택은 통째로 제거, 기물이 그 칸에 단독으로 */
  return {
    ok: true,
    board: nb,
    piece: stone.chess,
    color,
    fromR: r,
    fromC: c,
    toR: tr,
    toC: tc,
    capture: captured.length > 0,
    captured,
    capturedCount: captured.length,
    wholeStack: captured.length >= 2,
    leftBehind,
  };
}

/* =====================================================================
   킹 체크 / 체크메이트
   - 체크: 상대 체스 기물이 킹 칸을 잡을 수 있는 위치에 있다.
     (킹 자체는 잡을 수 없으므로 validateChessMove 가 아니라 공격 가능 여부로 본다.)
   - 체크메이트: 체크 상태이고, 체스 행동(킹 이동 · 공격 기물 잡기 ·
     기물 이동으로 경로 차단)만으로는 체크를 해소할 수 없다.
   - 체크메이트가 되면 바로 끝나지 않고 회피할 1턴을 준다. 회피 턴에는
     돌 놓기/얹기 · 알까기 · 크기 조절 · 변신/되돌리기 같은 병맛 행동까지
     전부 쓸 수 있고, 그 턴이 끝날 때까지 체크를 해소하지 못하면 패배한다.
     (회피 턴 부여와 패배 판정은 app.js 가 한다.)
   ===================================================================== */

/* (r,c)의 체스 기물이 (tr,tc) 칸을 공격하는지 — 목적지 돌의 종류와 무관하게
   이동 규칙과 경로만 본다. 폰은 대각선 1칸만 공격한다. */
function chessAttacksSquare(board, r, c, tr, tc) {
  const t = topStone(board[r][c]);
  if (!t || !t.chess) return false;
  if (r === tr && c === tc) return false;
  const piece = t.chess;
  const dr = tr - r, dc = tc - c;
  const adr = Math.abs(dr), adc = Math.abs(dc);
  if (piece === "K") return Math.max(adr, adc) === 1;
  if (piece === "N") return (adr === 1 && adc === 2) || (adr === 2 && adc === 1);
  if (piece === "P") return adr === 1 && adc === 1;
  if (piece === "R" && !(dr === 0 || dc === 0)) return false;
  if (piece === "B" && adr !== adc) return false;
  if (piece === "Q" && !(dr === 0 || dc === 0 || adr === adc)) return false;
  if (piece === "Q" || piece === "R" || piece === "B") {
    const sr = Math.sign(dr), sc = Math.sign(dc);
    let rr = r + sr, cc = c + sc;
    while (rr !== tr || cc !== tc) {
      if (topStone(board[rr][cc])) return false; /* 경로가 막혀 있으면 공격 불가 */
      rr += sr;
      cc += sc;
    }
    return true;
  }
  return false;
}

/* color 킹을 공격 중인 상대 기물 목록 [{r, c, piece}] (킹이 없거나 체크가 아니면 빈 배열) */
export function kingAttackers(board, color) {
  const king = findKing(board, color);
  if (!king) return [];
  const opp = color === "B" ? "W" : "B";
  const out = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const t = topStone(board[r][c]);
      if (!t || !t.chess || t.color !== opp) continue;
      if (chessAttacksSquare(board, r, c, king.r, king.c)) out.push({ r, c, piece: t.chess });
    }
  }
  return out;
}

export function isKingInCheck(board, color) {
  return kingAttackers(board, color).length > 0;
}

/* 체스 행동만으로 체크를 해소할 수 있는지.
   내 모든 체스 기물의 합법 이동(킹 이동 · 공격자 잡기 · 경로 차단)을 실제로 적용해 본다. */
export function canResolveCheckByChessMove(board, color) {
  if (!isKingInCheck(board, color)) return true;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const t = topStone(board[r][c]);
      if (!t || !t.chess || t.color !== color) continue;
      for (const m of chessLegalMoves(board, r, c, color)) {
        const res = applyChessMove(board, r, c, m.r, m.c, color);
        if (res.ok && !isKingInCheck(res.board, color)) return true;
      }
    }
  }
  return false;
}

/* 체크메이트: 체크 상태이고 체스 행동만으로는 해소 불가.
   바로 패배가 아니라 회피할 1턴을 먼저 준다(app.js). */
export function isCheckmate(board, color) {
  return isKingInCheck(board, color) && !canResolveCheckByChessMove(board, color);
}

/* 병맛 행동까지 포함해 1턴 안에 체크를 해소할 수단이 있는지 (회피 턴 참고용).
   체스 이동 · 돌 놓기/얹기(경로 차단) · 크기 조절(밀치기/토플) ·
   변신/되돌리기(킹 되돌리면 체크 자체가 사라진다) · 알까기(공격자/경로 겨냥)를 검사한다. */
export function canResolveCheck(board, color) {
  if (!isKingInCheck(board, color)) return true;
  if (canResolveCheckByChessMove(board, color)) return true;

  /* 돌 놓기/얹기로 레이 경로 차단 */
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!canPlace(board, r, c, color).ok) continue;
      if (!isKingInCheck(applyPlace(board, r, c, color, PLACE_SIZE), color)) return true;
    }
  }

  /* 변신/되돌리기 + 크기 조절 */
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const cell = board[r][c];
      if (!cell || !cell.length) continue;
      const top = topStone(cell);
      if (top.color === color) {
        const tr = applyTransform(board, r, c, color);
        if (tr.ok && !isKingInCheck(tr.board, color)) return true;
      }
      for (let layer = 0; layer < cell.length; layer++) {
        if (cell[layer].color !== color || cell[layer].chess) continue;
        for (const size of SIZE_ORDER) {
          if (size === cell[layer].size) continue;
          const res = applyResize(board, r, c, color, size, layer);
          if (res.ok && !isKingInCheck(res.board, color)) return true;
        }
      }
    }
  }

  /* 알까기: 공격자 칸과 레이 경로 칸을 겨냥한 소수 시뮬레이션만 검사한다(실용적 근사).
     여기서 못 찾아도 회피 턴에 실제로 성공하면 app.js 가 체크 해소로 인정한다. */
  const king = findKing(board, color);
  const targets = [];
  for (const a of kingAttackers(board, color)) {
    targets.push({ r: a.r, c: a.c });
    if (a.piece === "Q" || a.piece === "R" || a.piece === "B") {
      const sr = Math.sign(king.r - a.r), sc = Math.sign(king.c - a.c);
      let rr = a.r + sr, cc = a.c + sc;
      while (rr !== king.r || cc !== king.c) {
        targets.push({ r: rr, c: cc });
        rr += sr;
        cc += sc;
      }
    }
  }
  let sims = 0;
  for (let r = 0; r < N && sims < 240; r++) {
    for (let c = 0; c < N && sims < 240; c++) {
      if (!validateFlickSource(board, r, c, color).ok) continue;
      for (const tg of targets) {
        const dx = tg.c - c, dy = tg.r - r;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.5) continue;
        for (const speed of [6, 10, 14]) {
          if (sims >= 240) break;
          sims += 1;
          const res = applyFlick(board, { r, c }, (dx / dist) * speed, (dy / dist) * speed);
          if (res.ok && !isKingInCheck(res.board, color)) return true;
        }
      }
    }
  }
  return false;
}

/* 킹 상태 요약: { king, attackers, inCheck, checkmate } */
export function kingStatus(board, color) {
  const king = findKing(board, color);
  const attackers = kingAttackers(board, color);
  const inCheck = attackers.length > 0;
  return {
    king,
    attackers,
    inCheck,
    checkmate: inCheck && !canResolveCheckByChessMove(board, color),
  };
}
