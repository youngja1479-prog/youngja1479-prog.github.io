/* 👻 팩맨 vs 유령 — 방 코드 1:1 실시간 술래잡기 팩맨
 * ------------------------------------------------------------------
 * · 온라인 1:1: PeerJS(WebRTC DataChannel) + 4자리 방 코드. 방장이 시뮬레이션을 갖고,
 *   게스트는 입력만 보내고 상태(snapshot)를 받아 그립니다.
 * · 혼자 AI 연습: 내가 팩맨(vs AI 유령 1) / 내가 유령(vs AI 팩맨 1)
 * · 온라인은 순수 1:1 — AI 보조 유령 없음(유령은 항상 1마리)
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  /* ================= 미로 ================= */
  // # 벽  . 일반 점  o 파워 쿠키  D 유령집 문  (공백) 유령집 안  _ 터널(점 없음)
  // 오락실 원조 팩맨처럼 — 1칸 폭 통로 + 얇은 벽선, 시원하게 뻗은 직선 + 순환 루프,
  // 좌우 워프 터널(가운데 줄), 중앙 유령집. 좌우·상하 대칭입니다.
  const MAZE = [
    '#################',
    '#o.............o#',
    '#.###.##.##.###.#',
    '#.###.##.##.###.#',
    '#.###.##.##.###.#',
    '#...............#',
    '#.###.##.##.###.#',
    '#.###.##.##.###.#',
    '#...............#',
    '#.###.##D##.###.#',
    '_.....#   #....._',
    '#.###.#####.###.#',
    '#...............#',
    '#.###.##.##.###.#',
    '#.###.##.##.###.#',
    '#...............#',
    '#.###.##.##.###.#',
    '#.###.##.##.###.#',
    '#.###.##.##.###.#',
    '#o.............o#',
    '#################',
  ];
  const COLS = MAZE[0].length;
  const ROWS = MAZE.length;
  const TILE = MAZE.map((r) => r.split(''));
  const TUNNEL_Y = 10;         // 좌우 워프 터널이 지나는 줄
  const PAC_START = { x: 8, y: 12 };
  const HOUSE = { x: 8, y: 10 };
  const EXIT_Y = 8; // 유령이 집에서 빠져나오면 서는 줄

  const DIRS = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };
  const OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };

  // 1:1 밸런스 — 유령이 살짝 빠르고, 대신 파워 쿠키·코너링으로 팩맨이 뒤집습니다.
  const SPD = { pac: 6.0, ghost: 6.35, fright: 4.2, dash: 1.75 };
  const LIVES = 3;
  const FRIGHT_TIME = 6;      // 파워 쿠키 지속(초)
  const GHOST_BACK = 3;       // 유령이 잡힌 뒤 집에서 돌아오는 시간(초)
  const CAUGHT_FREEZE = 2;    // 팩맨이 잡힌 뒤 리스폰까지(초)
  const DASH_CD = 4;          // 유령 돌진 쿨타임(초)
  const DASH_TIME = 0.45;     // 유령 돌진 지속(초)

  function wrapX(x) { return ((x % COLS) + COLS) % COLS; }
  function tileAt(x, y) {
    if (y < 0 || y >= ROWS) return '#';
    return TILE[y][wrapX(x)];
  }
  function pacOpen(x, y) {
    const t = tileAt(x, y);
    return t !== '#' && t !== 'D' && t !== ' ';
  }
  function ghostOpen(x, y) { return tileAt(x, y) !== '#'; }
  // 집 밖 유령은 유령집 안으로 다시 들어갈 수 없습니다(부활해 나갈 때만 허용).
  function ghostFree(x, y) {
    const t = tileAt(x, y);
    return t !== '#' && t !== 'D' && t !== ' ';
  }

  const BASE_PELLETS = MAZE.map((row) =>
    row.split('').map((ch) => (ch === '.' ? 1 : ch === 'o' ? 2 : 0))
  );
  // 팩맨이 서서 출발하는 칸은 빈 칸으로(클래식처럼) — 시작부터 점을 먹은 것으로 치지 않습니다.
  BASE_PELLETS[PAC_START.y][PAC_START.x] = 0;
  BASE_PELLETS[HOUSE.y][HOUSE.x] = 0;
  let TOTAL_PELLETS = 0;
  BASE_PELLETS.forEach((r) => r.forEach((v) => { if (v) TOTAL_PELLETS += 1; }));

  /* ================= 효과음 ================= */
  const Snd = {
    on: true,
    ctx: null,
    init() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); return; }
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      } catch (e) { this.ctx = null; }
    },
    tone(freq, dur, type, vol, slideTo) {
      if (!this.on) return;
      this.init();
      const c = this.ctx;
      if (!c) return;
      try {
        const t = c.currentTime;
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = type || 'square';
        o.frequency.setValueAtTime(freq, t);
        if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t + dur);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(vol || 0.05, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g).connect(c.destination);
        o.start(t); o.stop(t + dur + 0.02);
      } catch (e) { /* 무시 */ }
    },
    waka(n) { this.tone(n % 2 ? 384 : 296, 0.055, 'square', 0.035); },
    power() { this.tone(300, 0.32, 'sawtooth', 0.05, 720); },
    eatGhost() { this.tone(620, 0.14, 'square', 0.06, 1100); setTimeout(() => this.tone(900, 0.12, 'square', 0.05, 1320), 110); },
    death() { this.tone(420, 0.5, 'sawtooth', 0.06, 80); },
    ready() { this.tone(660, 0.09, 'triangle', 0.05); },
    go() { this.tone(880, 0.14, 'triangle', 0.055, 1180); },
    win() { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.tone(f, 0.16, 'triangle', 0.05), i * 110)); },
    lose() { [392, 330, 262, 196].forEach((f, i) => setTimeout(() => this.tone(f, 0.2, 'sawtooth', 0.05), i * 130)); },
    ui() { this.tone(520, 0.05, 'triangle', 0.035); },
    dash() { this.tone(200, 0.18, 'sawtooth', 0.045, 540); },
  };
  try { Snd.on = localStorage.getItem('gkc_pac_sound') !== '0'; } catch (e) { /* 무시 */ }

  /* ================= 상태 ================= */
  const S = {
    online: false,
    isHost: false,
    myRole: 'pac',        // 'pac' | 'ghost'
    hostRole: 'pac',
    guestRole: 'ghost',
    phase: 'idle',        // idle | ready | play | caught | over
    result: null,         // 'pac' | 'ghost'
    countdown: 0,
    caughtT: 0,
    fright: 0,
    ghostOut: 0,
    lives: LIVES,
    time: 0,
    pellets: [],
    pelletsLeft: 0,
    pac: null,
    ghost: null,
    aiGhost: false,
    aiPac: false,
    active: false,
    eatenTotal: 0,
    roomCode: '',
  };

  function mkEnt(x, y) {
    return {
      cx: x, cy: y,
      dir: { x: 0, y: 0 },
      next: null,
      prog: 0,
      speed: 0,
      dashT: 0, dashCd: 0,
      exit: 0,
      think: 0,
      alive: true,
    };
  }

  /* ================= 화면 ================= */
  function showScreen(name) {
    ['scrMenu', 'scrRoom', 'scrJoin', 'scrPlay'].forEach((id) => {
      $(id).classList.toggle('on', id === 'scr' + name);
    });
    if (name === 'Play') { resize(); }
    if (name !== 'Play') { hideCount(); }
  }

  let toastT = 0;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    el.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => { el.classList.remove('show'); setTimeout(() => { el.hidden = true; }, 220); }, 2200);
  }

  let bannerT = 0;
  function banner(msg, ms) {
    const el = $('banner');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(bannerT);
    bannerT = setTimeout(() => { el.hidden = true; }, ms || 1500);
  }
  function hideCount() { $('count').hidden = true; $('count').textContent = ''; }

  /* ================= 엔티티 이동 ================= */
  function canPassFor(e) {
    if (e === S.ghost) return (x, y) => (e.exit > 0 ? ghostOpen(x, y) : ghostFree(x, y));
    return pacOpen;
  }

  function chooseDir(e) {
    const open = canPassFor(e);
    const n = e.next;
    if (n && open(e.cx + n.x, e.cy + n.y)) { e.dir = { x: n.x, y: n.y }; return; }
    if ((e.dir.x || e.dir.y) && open(e.cx + e.dir.x, e.cy + e.dir.y)) return;
    e.dir = { x: 0, y: 0 };
  }

  // 입력 버퍼: 갈림길에 닿는 순간 저장해 둔 방향으로 꺾입니다(코너링 선입력).
  function setInput(e, d) {
    if (!d) return;
    e.next = d;
    const open = canPassFor(e);
    if (!e.dir.x && !e.dir.y) {
      if (open(e.cx + d.x, e.cy + d.y)) e.dir = { x: d.x, y: d.y };
      return;
    }
    const back = (d.x && d.x === -e.dir.x) || (d.y && d.y === -e.dir.y);
    if (back && e.prog > 0) {
      const nx = wrapX(e.cx + e.dir.x);
      const ny = e.cy + e.dir.y;
      if (!open(nx, ny)) return;
      e.cx = nx; e.cy = ny;
      e.prog = 1 - e.prog;
      e.dir = { x: d.x, y: d.y };
    }
  }

  function stepEnt(e, dt, onArrive) {
    const open = canPassFor(e);
    // 멈춰 있다가 입력을 받은 경우 바로 출발
    if (!e.dir.x && !e.dir.y && e.next && open(e.cx + e.next.x, e.cy + e.next.y)) {
      e.dir = { x: e.next.x, y: e.next.y };
    }
    let dist = e.speed * dt;
    let guard = 0;
    while (dist > 1e-6 && guard < 8) {
      guard += 1;
      if (!e.dir.x && !e.dir.y) break;
      if (e.prog === 0 && !open(e.cx + e.dir.x, e.cy + e.dir.y)) break;
      const remain = 1 - e.prog;
      if (dist < remain) { e.prog += dist; dist = 0; break; }
      dist -= remain;
      e.cx = wrapX(e.cx + e.dir.x);
      e.cy += e.dir.y;
      e.prog = 0;
      if (onArrive) onArrive(e);
      chooseDir(e);
    }
  }

  function cellPos(e) {
    return { x: e.cx + e.dir.x * e.prog, y: e.cy + e.dir.y * e.prog };
  }

  /* ================= 판 초기화 ================= */
  function resetMatch() {
    S.pellets = BASE_PELLETS.map((r) => r.slice());
    S.pelletsLeft = TOTAL_PELLETS;
    S.lives = LIVES;
    S.time = 0;
    S.fright = 0;
    S.ghostOut = 0;
    S.caughtT = 0;
    S.eatenTotal = 0;
    S.result = null;
    S.phase = 'ready';
    S.countdown = 3;
    S.pac = mkEnt(PAC_START.x, PAC_START.y);
    S.ghost = mkEnt(HOUSE.x, HOUSE.y);
    S.ghost.exit = 1;
    S.ghost.think = 0;
    S.aiGhost = !S.online && S.myRole === 'pac';
    S.aiPac = !S.online && S.myRole === 'ghost';
    view.init = false;
    $('banner').hidden = true;
    hideOverlay();
    updateHud();
    syncDashBtn();
  }

  function startMatch() {
    resetMatch();
    S.active = true;
    showScreen('Play');
    if (S.online && S.isHost) {
      netSend({ t: 'start', host: S.hostRole });
      startNetLoop();
    }
    lastTick = performance.now();
    if (!rafOn) { rafOn = true; requestAnimationFrame(loop); }
  }

  /* ================= 게임 진행 ================= */
  let lastTick = 0;
  let rafOn = false;

  function loop(ts) {
    rafOn = true;
    const dt = Math.min(0.05, Math.max(0, (ts - lastTick) / 1000));
    lastTick = ts;
    update(dt);
    draw(ts);
    if (S.active) requestAnimationFrame(loop);
    else rafOn = false;
  }

  function update(dt) {
    if (!S.active) return;
    const isGuest = S.online && !S.isHost;
    if (S.phase === 'ready') {
      if (isGuest) { showCount(Math.max(1, Math.ceil(S.countdown))); updateHud(); return; }
      const before = Math.ceil(S.countdown);
      S.countdown -= dt;
      const n2 = Math.ceil(S.countdown);
      if (n2 !== before && n2 > 0) Snd.ready();
      if (S.countdown <= 0) {
        S.phase = 'play';
        Snd.go();
        hideCount();
        // 준비 중에 눌러 둔 방향으로 바로 출발
        const startDir = (e) => {
          if (!e.dir.x && !e.dir.y && e.next && canPassFor(e)(e.cx + e.next.x, e.cy + e.next.y)) {
            e.dir = { x: e.next.x, y: e.next.y };
          }
        };
        startDir(S.pac);
        if (S.ghost.alive) startDir(S.ghost);
      } else showCount(n2);
      updateHud();
      return;
    }
    if (S.phase === 'caught') {
      if (isGuest) { updateHud(); return; }
      S.caughtT -= dt;
      if (S.caughtT <= 0) {
        S.pac = mkEnt(PAC_START.x, PAC_START.y);
        S.ghost = mkEnt(HOUSE.x, HOUSE.y);
        S.ghost.exit = 1;
        S.ghost.alive = true;
        S.fright = 0;
        S.phase = 'play';
        banner('다시! 미로에 풀려났다');
      }
      updateHud();
      return;
    }
    if (S.phase !== 'play') return;

    // 게스트는 방장 상태를 그대로 받아 그리므로 시뮬레이션하지 않습니다.
    if (isGuest) return;

    S.time += dt;
    if (S.fright > 0) { S.fright = Math.max(0, S.fright - dt); }

    // 유령이 잡혀 집에 돌아가는 중
    if (!S.ghost.alive) {
      S.ghostOut -= dt;
      if (S.ghostOut <= 0) {
        S.ghost = mkEnt(HOUSE.x, HOUSE.y);
        S.ghost.exit = 1;
        S.ghost.alive = true;
        banner('유령 부활!');
      }
    }

    // 속도
    S.pac.speed = SPD.pac;
    let gs = S.fright > 0 ? SPD.fright : SPD.ghost;
    if (S.ghost.dashT > 0) { S.ghost.dashT -= dt; gs *= SPD.dash; }
    if (S.ghost.dashCd > 0) S.ghost.dashCd = Math.max(0, S.ghost.dashCd - dt);
    S.ghost.speed = gs;

    // AI
    if (S.aiGhost) aiGhost(dt);
    if (S.aiPac) aiPacThink(dt);

    // 유령이 집에서 빠져나오기
    if (S.ghost.alive && S.ghost.exit > 0) {
      if (S.ghost.cy <= EXIT_Y) { S.ghost.exit = 0; S.ghost.next = null; }
      else S.ghost.next = DIRS.up;
    }

    if (S.ghost.alive) stepEnt(S.ghost, dt, null);
    stepEnt(S.pac, dt, onPacArrive);

    checkCollide();
    updateHud();
    syncDashBtn();
  }

  function onPacArrive(e) {
    const p = S.pellets[e.cy] && S.pellets[e.cy][e.cx];
    if (!p) return;
    S.pellets[e.cy][e.cx] = 0;
    S.pelletsLeft -= 1;
    S.eatenTotal += 1;
    if (S.online && S.isHost) pendingEaten.push([e.cx, e.cy]);
    if (p === 2) {
      S.fright = FRIGHT_TIME;
      S.ghost.dashT = 0;
      Snd.power();
      banner('파워 쿠키! 6초 동안 유령이 겁먹었다', 1600);
    } else {
      Snd.waka(S.eatenTotal);
    }
    if (S.pelletsLeft <= 0) endMatch('pac');
  }

  function checkCollide() {
    if (S.phase === 'over' || !S.ghost.alive) return;
    const p = cellPos(S.pac);
    const g = cellPos(S.ghost);
    let dx = p.x - g.x;
    const dy = p.y - g.y;
    if (Math.abs(dx) > COLS / 2) dx -= Math.sign(dx) * COLS;
    if (Math.hypot(dx, dy) > 0.62) return;

    if (S.fright > 0) {
      S.ghost.alive = false;
      S.ghostOut = GHOST_BACK;
      S.ghost.dashT = 0;
      Snd.eatGhost();
      banner('유령을 잡았다! 3초 뒤 집에서 부활', 1600);
      return;
    }
    S.lives -= 1;
    Snd.death();
    if (S.lives <= 0) { endMatch('ghost'); return; }
    S.phase = 'caught';
    S.caughtT = CAUGHT_FREEZE;
    banner('잡혔다! 목숨 -1', 1800);
  }

  function tryDash() {
    if (!S.active || S.phase !== 'play') return;
    if (S.myRole !== 'ghost') return;
    if (S.online && !S.isHost) { netSend({ t: 'dash' }); return; }
    const g = S.ghost;
    if (!g.alive || g.dashCd > 0 || S.fright > 0 || g.exit > 0) return;
    g.dashT = DASH_TIME;
    g.dashCd = DASH_CD;
    Snd.dash();
    syncDashBtn();
  }

  function updateHud() {
    const el = $('hudRole');
    const isPac = S.myRole === 'pac';
    el.textContent = isPac ? '😄 팩맨' : '👻 유령';
    el.className = 'role ' + (isPac ? 'pac' : 'ghost');
    let hearts = '';
    for (let i = 0; i < LIVES; i += 1) hearts += i < S.lives ? '❤' : '♡';
    $('hudLives').textContent = hearts;
    $('hudDots').textContent = (TOTAL_PELLETS - S.pelletsLeft) + '/' + TOTAL_PELLETS;
    const t = Math.max(0, S.time);
    $('hudTime').textContent = Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
    $('hudLives').style.opacity = S.myRole === 'pac' ? '1' : '.45';
  }

  function showCount(n) {
    const el = $('count');
    el.hidden = false;
    el.textContent = String(n);
  }

  function syncDashBtn() {
    const b = $('dashBtn');
    const show = S.active && S.myRole === 'ghost';
    b.hidden = !show;
    if (!show) return;
    const cd = S.ghost && S.ghost.dashCd > 0 ? S.ghost.dashCd : 0;
    b.classList.toggle('cool', cd > 0 || S.fright > 0 || !S.ghost.alive);
    b.classList.toggle('live', cd <= 0 && S.fright <= 0 && S.ghost.alive);
    $('dashState').textContent = S.fright > 0 ? '겁먹음' : cd > 0 ? cd.toFixed(1) + 's' : '준비';
  }

  /* ================= 결과 ================= */
  function endMatch(winner) {
    if (S.phase === 'over') return;
    S.phase = 'over';
    S.result = winner;
    if (S.online && S.isHost) netSend({ t: 'end', r: winner });
    if ((winner === 'pac') === (S.myRole === 'pac')) Snd.win(); else Snd.lose();
    showOverlay();
  }

  let overlayOpen = false;
  function showOverlay() {
    overlayOpen = true;
    const iWin = (S.result === 'pac') === (S.myRole === 'pac');
    const pacWin = S.result === 'pac';
    $('ovTitle').textContent = (iWin ? '🎉 승리!' : '💀 패배') + ' · ' + (pacWin ? '팩맨' : '유령') + ' 승';
    let sub = pacWin ? '미로의 점을 전부 먹었습니다' : '팩맨의 목숨을 모두 빼앗았습니다';
    if (S.online) sub += ' · ' + (S.myRole === 'pac' ? '내가 팩맨' : '내가 유령');
    $('ovSub').textContent = sub;
    const t = Math.max(0, S.time);
    $('ovStats').innerHTML =
      '<div><span>남은 점</span><b>' + S.pelletsLeft + '</b></div>' +
      '<div><span>목숨</span><b>' + Math.max(0, S.lives) + '</b></div>' +
      '<div><span>시간</span><b>' + Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0') + '</b></div>';

    const btns = $('ovBtns');
    btns.innerHTML = '';
    if (S.online) {
      const swap = document.createElement('button');
      swap.type = 'button';
      swap.className = 'btn primary';
      swap.textContent = '🔄 공수 교대 재경기';
      swap.addEventListener('click', () => requestRematch(true));
      btns.appendChild(swap);
      const again = document.createElement('button');
      again.type = 'button';
      again.className = 'btn';
      again.textContent = '🔁 다시 하기 (같은 역할)';
      again.addEventListener('click', () => requestRematch(false));
      btns.appendChild(again);
    } else {
      const again = document.createElement('button');
      again.type = 'button';
      again.className = 'btn primary';
      again.textContent = '🔁 다시 하기';
      again.addEventListener('click', () => { Snd.ui(); hideOverlay(); startMatch(); });
      btns.appendChild(again);
      const menu = document.createElement('button');
      menu.type = 'button';
      menu.className = 'btn';
      menu.textContent = '🎮 모드 선택';
      menu.addEventListener('click', () => { Snd.ui(); leaveToMenu(); });
      btns.appendChild(menu);
    }
    const lobby = document.createElement('a');
    lobby.className = 'btn ghost';
    lobby.href = '../';
    lobby.style.cssText = 'display:grid;place-items:center;text-decoration:none';
    lobby.textContent = '🏠 로비로';
    btns.appendChild(lobby);

    $('overlay').hidden = false;
  }

  function hideOverlay() { overlayOpen = false; $('overlay').hidden = true; }

  function requestRematch(swap) {
    Snd.ui();
    if (S.online) {
      if (!connReady()) { toast('친구 연결이 끊어졌어요'); leaveToMenu(); return; }
      if (S.isHost) doRematch(swap);
      else netSend({ t: 'reReq', swap: !!swap });
      return;
    }
    hideOverlay();
    startMatch();
  }

  function doRematch(swap) {
    if (swap) {
      const h = S.hostRole;
      S.hostRole = S.guestRole;
      S.guestRole = h;
    }
    S.myRole = S.hostRole;
    hideOverlay();
    startMatch();
    syncRoomRoles();
  }

  function leaveToMenu() {
    S.active = false;
    S.phase = 'idle';
    if (S.online) { if (connReady()) netSend({ t: 'bye' }); cleanupNet(); S.online = false; }
    stopNetLoop();
    hideOverlay();
    showScreen('Menu');
    $('brandSub').textContent = '1:1 실시간 술래잡기';
  }

  /* ================= AI ================= */
  function bfsFrom(sx, sy, ghost) {
    const dist = new Int16Array(COLS * ROWS).fill(-1);
    const prev = new Int16Array(COLS * ROWS).fill(-1);
    const q = [sy * COLS + sx];
    dist[sy * COLS + sx] = 0;
    let head = 0;
    while (head < q.length) {
      const cur = q[head++];
      const cx = cur % COLS;
      const cy = (cur - cx) / COLS;
      for (const k in DIRS) {
        const d = DIRS[k];
        const nx = wrapX(cx + d.x);
        const ny = cy + d.y;
        if (ny < 0 || ny >= ROWS) continue;
        const ok = ghost ? ghostFree(nx, ny) : pacOpen(nx, ny);
        if (!ok) continue;
        const ni = ny * COLS + nx;
        if (dist[ni] !== -1) continue;
        dist[ni] = dist[cur] + 1;
        prev[ni] = cur;
        q.push(ni);
      }
    }
    return { dist, prev };
  }

  function firstStep(fromX, fromY, toX, toY, ghost) {
    const r = bfsFrom(fromX, fromY, ghost);
    let cur = toY * COLS + toX;
    if (r.dist[cur] === -1 || cur === fromY * COLS + fromX) return null;
    while (r.prev[cur] !== -1 && r.prev[cur] !== fromY * COLS + fromX) cur = r.prev[cur];
    const cx = cur % COLS;
    const cy = (cur - cx) / COLS;
    let dx = cx - fromX;
    if (dx > 1) dx -= COLS;
    if (dx < -1) dx += COLS;
    const dy = cy - fromY;
    if (dx === 1) return DIRS.right;
    if (dx === -1) return DIRS.left;
    if (dy === 1) return DIRS.down;
    if (dy === -1) return DIRS.up;
    return null;
  }

  function randomStep(e, open) {
    const opts = [];
    for (const k in DIRS) {
      const d = DIRS[k];
      if (open(e.cx + d.x, e.cy + d.y)) opts.push(d);
    }
    if (!opts.length) return null;
    return opts[Math.floor(Math.random() * opts.length)];
  }

  // AI 유령: 팩맨을 BFS로 추격하되 갈림길에서 가끔 흔들립니다(사람이 이길 여지를 남김).
  function aiGhost(dt) {
    const g = S.ghost;
    if (!g.alive || g.exit > 0) return;
    g.think -= dt;
    if (g.think > 0) return;
    g.think = 0.2;
    const open = canPassFor(g);
    if (S.fright > 0) {
      // 겁먹으면 도망: 팩맨과 가장 먼 칸 쪽으로
      let best = null; let bestD = -1;
      for (const k in DIRS) {
        const d = DIRS[k];
        if (!open(g.cx + d.x, g.cy + d.y)) continue;
        const nx = wrapX(g.cx + d.x); const ny = g.cy + d.y;
        let dx = nx - S.pac.cx; if (Math.abs(dx) > COLS / 2) dx -= Math.sign(dx) * COLS;
        const dd = Math.hypot(dx, ny - S.pac.cy);
        if (dd > bestD) { bestD = dd; best = d; }
      }
      if (best) setInput(g, best);
      return;
    }
    if (Math.random() < 0.14) {
      const r = randomStep(g, open);
      if (r) { setInput(g, r); return; }
    }
    const step = firstStep(g.cx, g.cy, S.pac.cx, S.pac.cy, true);
    if (step) setInput(g, step);
  }

  // AI 팩맨: 가까운 점을 먹으러 가고, 유령이 가까우면 파워 쿠키/먼 점으로 도망.
  function aiPacThink(dt) {
    const p = S.pac;
    p.think -= dt;
    if (p.think > 0) return;
    p.think = 0.16;
    const ghostNear = S.ghost.alive && (() => {
      let dx = S.ghost.cx - p.cx; if (Math.abs(dx) > COLS / 2) dx -= Math.sign(dx) * COLS;
      return Math.hypot(dx, S.ghost.cy - p.cy) < 4.5;
    })();
    const b = bfsFrom(p.cx, p.cy, false);
    const gB = bfsFrom(p.cx, p.cy, true).dist;
    let target = null;
    let bestScore = ghostNear ? -1e9 : 1e9;
    for (let y = 0; y < ROWS; y += 1) {
      for (let x = 0; x < COLS; x += 1) {
        const v = S.pellets[y][x];
        if (!v) continue;
        if (x === p.cx && y === p.cy) continue;
        const i = y * COLS + x;
        let d = b.dist[i];
        if (d < 0) d = gB[i] >= 0 ? gB[i] + 30 : 999;
        let score;
        if (S.fright > 0 && v === 2) score = d - 40;                 // 겁먹은 유령이 있으면 쿠키 먼저
        else if (ghostNear && S.fright <= 0) score = -d;             // 도망: 먼 점
        else score = d + (v === 2 ? -4 : 0);                         // 평소: 가까운 점(쿠키 살짝 선호)
        if (ghostNear && S.fright <= 0) { if (score > bestScore) { bestScore = score; target = { x, y }; } }
        else if (score < bestScore) { bestScore = score; target = { x, y }; }
      }
    }
    if (!target) return;
    const step = firstStep(p.cx, p.cy, target.x, target.y, false);
    if (step) setInput(p, step);
  }

  /* ================= 그리기 ================= */
  const cv = $('cv');
  const ctx = cv.getContext('2d');
  const mazeCv = document.createElement('canvas');
  let CS = 24;
  let dpr = 1;
  const PAD = 4; // 캔버스 가장자리 여백(벽 윤곽선·글로우가 잘리지 않게)
  const view = { init: false, pacX: 0, pacY: 0, gX: 0, gY: 0 };

  // 미로는 '화면 높이 - 머리말(HUD) - 십자키 줄' 만큼만 쓴다.
  // (stage 는 캔버스에 딱 맞게 줄어들므로 stage 높이로는 여유 공간을 알 수 없다)
  function availHeight() {
    const scr = $('scrPlay');
    const hudEl = scr.querySelector('.hud');
    const padEl = scr.querySelector('.pad');
    const used = (hudEl ? hudEl.offsetHeight : 0) + (padEl ? padEl.offsetHeight : 0);
    return Math.max(120, (scr.clientHeight || 400) - used - 4);
  }

  function resize() {
    const st = $('stage');
    const w = st.clientWidth || 360;
    const h = availHeight();
    CS = Math.max(8, Math.floor(Math.min((w - PAD * 2) / COLS, (h - PAD * 2) / ROWS)));
    const cw = CS * COLS + PAD * 2;
    const chh = CS * ROWS + PAD * 2;
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    cv.style.width = cw + 'px';
    cv.style.height = chh + 'px';
    cv.width = Math.round(cw * dpr);
    cv.height = Math.round(chh * dpr);
    buildMaze(cw, chh);
    view.init = false;
  }

  function rr(c, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rad, y);
    c.lineTo(x + w - rad, y);
    c.quadraticCurveTo(x + w, y, x + w, y + rad);
    c.lineTo(x + w, y + h - rad);
    c.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    c.lineTo(x + rad, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - rad);
    c.lineTo(x, y + rad);
    c.quadraticCurveTo(x, y, x + rad, y);
    c.closePath();
  }

  // 윤곽선 계산에서는 유령집(내부·문)도 하나의 덩어리로 묶어 깔끔한 상자로 그립니다.
  function solidAt(x, y) {
    if (x < 0 || x >= COLS || y < 0 || y >= ROWS) return false;
    const t = TILE[y][x];
    return t === '#' || t === ' ' || t === 'D';
  }

  // 벽 칸들의 경계를 따라 닫힌 윤곽선(폴리곤)을 만듭니다.
  // 인접한 벽 칸은 하나의 덩어리로 이어지고, 바깥 테두리만 얇은 네온 라인으로 그려집니다.
  function mazeOutlines() {
    const segs = new Map();
    const key = (x, y) => x + ',' + y;
    const add = (x1, y1, x2, y2) => {
      const k = key(x1, y1);
      let arr = segs.get(k);
      if (!arr) { arr = []; segs.set(k, arr); }
      arr.push({ x: x2, y: y2 });
    };
    for (let y = 0; y < ROWS; y += 1) {
      for (let x = 0; x < COLS; x += 1) {
        if (!solidAt(x, y)) continue;
        if (!solidAt(x, y - 1)) add(x, y, x + 1, y);
        if (!solidAt(x + 1, y)) add(x + 1, y, x + 1, y + 1);
        if (!solidAt(x, y + 1)) add(x + 1, y + 1, x, y + 1);
        if (!solidAt(x - 1, y)) add(x, y + 1, x, y);
      }
    }
    const loops = [];
    let guardAll = 0;
    while (segs.size && guardAll < 3000) {
      guardAll += 1;
      const firstKey = segs.keys().next().value;
      const parts = firstKey.split(',');
      const sx = Number(parts[0]);
      const sy = Number(parts[1]);
      const loop = [{ x: sx, y: sy }];
      let cx = sx; let cy = sy;
      for (let i = 0; i < 3000; i += 1) {
        const outs = segs.get(key(cx, cy));
        if (!outs || !outs.length) break;
        const nxt = outs.shift();
        if (!outs.length) segs.delete(key(cx, cy));
        cx = nxt.x; cy = nxt.y;
        if (cx === sx && cy === sy) break;
        loop.push({ x: cx, y: cy });
      }
      if (loop.length >= 3) {
        // 직선 구간의 중간 꼭짓점은 지워 둥근 모서리만 남깁니다
        const corners = [];
        for (let i = 0; i < loop.length; i += 1) {
          const a = loop[(i - 1 + loop.length) % loop.length];
          const b = loop[i];
          const cc = loop[(i + 1) % loop.length];
          const cross = (b.x - a.x) * (cc.y - b.y) - (b.y - a.y) * (cc.x - b.x);
          if (cross !== 0) corners.push(b);
        }
        loops.push(corners.length >= 3 ? corners : loop);
      }
    }
    return loops;
  }

  // 꼭짓점을 둥글게 깎아 이어 그립니다(오락실 팩맨 특유의 둥근 모서리).
  function traceRounded(c, pts, radius) {
    const n = pts.length;
    const midX = (a, b) => (a.x + b.x) / 2;
    const midY = (a, b) => (a.y + b.y) / 2;
    c.moveTo(midX(pts[n - 1], pts[0]), midY(pts[n - 1], pts[0]));
    for (let i = 0; i < n; i += 1) {
      const prev = pts[(i - 1 + n) % n];
      const cur = pts[i];
      const nxt = pts[(i + 1) % n];
      const inLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const outLen = Math.hypot(nxt.x - cur.x, nxt.y - cur.y);
      const r = Math.max(0.5, Math.min(radius, inLen / 2, outLen / 2));
      c.arcTo(cur.x, cur.y, midX(cur, nxt), midY(cur, nxt), r);
    }
    c.closePath();
  }

  // 유령집을 따로 그립니다 — 안이 어두운 방, 위 가장자리에 분홍 게이트.
  function drawHouse(c) {
    let x0 = 0; let x1 = -1; let y0 = 0; let y1 = -1;
    for (let y = 0; y < ROWS; y += 1) {
      for (let x = 0; x < COLS; x += 1) {
        const t = TILE[y][x];
        if (t !== ' ' && t !== 'D') continue;
        if (x1 < 0) { x0 = x; x1 = x; y0 = y; y1 = y; }
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    if (x1 < 0) return;
    // 집 내부(빈 칸)·문의 바깥 테두리까지 포함한 실제 유령집 본체
    const bx = PAD + (x0 - 1) * CS;
    const by = PAD + y0 * CS;
    const bw = (x1 - x0 + 3) * CS;
    const bh = (y1 - y0 + 2) * CS;
    const rad = Math.max(2.5, CS * 0.26);
    const lw = Math.max(1.5, CS * 0.095);
    c.beginPath();
    rr(c, bx, by, bw, bh, rad);
    c.fillStyle = 'rgba(4,7,15,.92)';
    c.fill();
    c.lineWidth = lw * 4.6;
    c.strokeStyle = 'rgba(112,144,255,.12)';
    c.stroke();
    c.lineWidth = lw;
    c.strokeStyle = 'rgba(170,190,255,.95)';
    c.shadowColor = 'rgba(132,162,255,.8)';
    c.shadowBlur = CS * 0.4;
    c.stroke();
    c.shadowBlur = 0;
    // 게이트(유령이 나오는 문) — 위 가장자리에 붙어 있는 분홍 비임
    c.fillStyle = '#ff9db0';
    c.shadowColor = 'rgba(255,120,160,.9)';
    c.shadowBlur = CS * 0.55;
    rr(c, bx + bw / 2 - CS * 0.36, by - CS * 0.1, CS * 0.72, Math.max(2.2, CS * 0.18), Math.max(1, CS * 0.09));
    c.fill();
    c.shadowBlur = 0;
  }

  function buildMaze(cw, chh) {
    mazeCv.width = cv.width;
    mazeCv.height = cv.height;
    mazeCv.style.width = cw + 'px';
    mazeCv.style.height = chh + 'px';
    const c = mazeCv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, cw, chh);
    const bg = c.createLinearGradient(0, 0, cw, chh);
    bg.addColorStop(0, '#050a18');
    bg.addColorStop(0.55, '#080f27');
    bg.addColorStop(1, '#050a1a');
    c.fillStyle = bg;
    c.fillRect(0, 0, cw, chh);

    const loops = mazeOutlines().map((loop) => loop.map((p) => ({ x: PAD + p.x * CS, y: PAD + p.y * CS })));
    const rad = Math.max(2.5, CS * 0.26);
    const lineW = Math.max(1.5, CS * 0.095);
    c.lineJoin = 'round';
    c.lineCap = 'round';

    // 벽 내부 — 배경보다 살짝만 밝은 어두운 색(통로는 배경 그대로 = 탁 트인 느낌)
    loops.forEach((pts) => {
      c.beginPath();
      traceRounded(c, pts, rad);
      c.fillStyle = 'rgba(14,24,54,.8)';
      c.fill();
    });

    // 은은한 네온 글로우(넓게 깔고 그 위에 본선)
    loops.forEach((pts) => {
      c.beginPath();
      traceRounded(c, pts, rad);
      c.lineWidth = lineW * 5.2;
      c.strokeStyle = 'rgba(56,118,255,.09)';
      c.stroke();
      c.lineWidth = lineW * 2.4;
      c.strokeStyle = 'rgba(102,176,255,.15)';
      c.stroke();
    });

    // 벽 윤곽 본선 — 얇은 네온 라인
    const lineG = c.createLinearGradient(0, 0, cw, chh);
    lineG.addColorStop(0, '#8ad9ff');
    lineG.addColorStop(0.5, '#5a93ff');
    lineG.addColorStop(1, '#8ef0ff');
    loops.forEach((pts) => {
      c.beginPath();
      traceRounded(c, pts, rad);
      c.lineWidth = lineW;
      c.strokeStyle = lineG;
      c.shadowColor = 'rgba(92,158,255,.85)';
      c.shadowBlur = CS * 0.4;
      c.stroke();
    });
    c.shadowBlur = 0;

    // 유령집 — 어두운 방 + 분홍 게이트
    drawHouse(c);
    // 터널 입구 — 밖으로 빠져나가는 워프 표시(네온 갈매기표)
    [0, COLS - 1].forEach((x) => {
      const ty = PAD + TUNNEL_Y * CS;
      const left = x === 0;
      const tipX = left ? PAD + CS * 0.06 : cw - PAD - CS * 0.06;
      const inward = left ? 1 : -1;
      c.strokeStyle = 'rgba(140,232,255,.5)';
      c.lineWidth = Math.max(1.1, CS * 0.085);
      c.shadowColor = 'rgba(110,220,255,.75)';
      c.shadowBlur = CS * 0.3;
      c.beginPath();
      for (let i = 0; i < 2; i += 1) {
        const tx = tipX + inward * i * CS * 0.3;
        c.moveTo(tx + inward * CS * 0.18, ty + CS * 0.28);
        c.lineTo(tx, ty + CS * 0.5);
        c.lineTo(tx + inward * CS * 0.18, ty + CS * 0.72);
      }
      c.stroke();
      c.shadowBlur = 0;
    });
  }

  const now = () => performance.now() / 1000;

  function drawEntPositions(dt) {
    const p = cellPos(S.pac);
    const g = cellPos(S.ghost);
    const tp = { x: PAD + (p.x + 0.5) * CS, y: PAD + (p.y + 0.5) * CS };
    const tg = { x: PAD + (g.x + 0.5) * CS, y: PAD + (g.y + 0.5) * CS };
    if (!view.init) {
      view.pacX = tp.x; view.pacY = tp.y; view.gX = tg.x; view.gY = tg.y; view.init = true;
      return;
    }
    const smooth = S.online && !S.isHost ? Math.min(1, dt * 16) : 1;
    const step = (cur, target) => {
      if (Math.abs(target - cur) > COLS * CS * 0.5) return target;
      return cur + (target - cur) * smooth;
    };
    view.pacX = step(view.pacX, tp.x);
    view.pacY = step(view.pacY, tp.y);
    view.gX = step(view.gX, tg.x);
    view.gY = step(view.gY, tg.y);
  }

  function draw(ts) {
    const cw = CS * COLS + PAD * 2;
    const chh = CS * ROWS + PAD * 2;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, chh);
    if (mazeCv.width) ctx.drawImage(mazeCv, 0, 0, cw, chh);

    if (!S.pac || !S.ghost) return;
    const dt = 1 / 60;
    drawEntPositions(dt);

    // 점
    const t = ts / 1000;
    for (let y = 0; y < ROWS; y += 1) {
      for (let x = 0; x < COLS; x += 1) {
        const v = S.pellets[y] && S.pellets[y][x];
        if (!v) continue;
        const px = PAD + (x + 0.5) * CS;
        const py = PAD + (y + 0.5) * CS;
        if (v === 1) {
          ctx.fillStyle = 'rgba(255,231,160,.9)';
          ctx.beginPath();
          ctx.arc(px, py, Math.max(1.4, CS * 0.1), 0, Math.PI * 2);
          ctx.fill();
        } else {
          const pulse = 0.72 + 0.28 * Math.sin(t * 5 + x + y);
          ctx.save();
          ctx.shadowColor = 'rgba(255,224,138,.95)';
          ctx.shadowBlur = CS * 0.6 * pulse;
          ctx.fillStyle = 'rgba(255,238,170,' + (0.75 + 0.25 * pulse).toFixed(2) + ')';
          ctx.beginPath();
          ctx.arc(px, py, Math.max(2.2, CS * 0.2) * pulse, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    if (S.ghost.alive) drawGhost(view.gX, view.gY, t);
    drawPac(view.pacX, view.pacY, t);
  }

  function drawPac(x, y, t) {
    const r = CS * 0.42;
    const moving = S.phase === 'play' && (S.pac.dir.x || S.pac.dir.y);
    const mouth = moving ? 0.18 + 0.24 * Math.abs(Math.sin(t * 11)) : 0.16;
    let angle = 0;
    if (S.pac.dir.x < 0) angle = Math.PI;
    else if (S.pac.dir.y > 0) angle = Math.PI / 2;
    else if (S.pac.dir.y < 0) angle = -Math.PI / 2;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.shadowColor = 'rgba(255,217,59,.85)';
    ctx.shadowBlur = CS * 0.5;
    const g = ctx.createRadialGradient(-r * 0.2, -r * 0.3, r * 0.15, 0, 0, r);
    g.addColorStop(0, '#fff3a8');
    g.addColorStop(1, '#ffc400');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, r, mouth * Math.PI, (2 - mouth) * Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.restore();
  }

  function drawGhost(x, y, t) {
    const frightened = S.fright > 0;
    const blink = frightened && S.fright < 2 && Math.floor(S.fright * 6) % 2 === 0;
    const r = CS * 0.42;
    ctx.save();
    ctx.translate(x, y);
    ctx.shadowColor = frightened ? 'rgba(90,140,255,.9)' : 'rgba(255,92,122,.75)';
    ctx.shadowBlur = CS * 0.5;
    const g = ctx.createLinearGradient(0, -r, 0, r);
    if (frightened) {
      g.addColorStop(0, blink ? '#eaf1ff' : '#7aa6ff');
      g.addColorStop(1, blink ? '#9db6ff' : '#2f56d8');
    } else {
      g.addColorStop(0, '#ff8aa1');
      g.addColorStop(1, '#e22f57');
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, -r * 0.12, r, Math.PI, 0);
    ctx.lineTo(r, r * 0.62);
    const waves = 3;
    const stepW = (r * 2) / waves;
    for (let i = 0; i < waves; i += 1) {
      const x0 = r - i * stepW;
      ctx.quadraticCurveTo(x0 - stepW * 0.35, i % 2 === 0 ? r * 1.05 : r * 0.3, x0 - stepW, r * 0.62);
    }
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;

    // 눈
    if (frightened) {
      ctx.fillStyle = '#0b1740';
      ctx.beginPath(); ctx.arc(-r * 0.34, -r * 0.15, r * 0.15, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(r * 0.34, -r * 0.15, r * 0.15, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0b1740';
      ctx.lineWidth = Math.max(1, CS * 0.055);
      ctx.beginPath();
      const wy = r * 0.3;
      ctx.moveTo(-r * 0.5, wy);
      for (let i = 0; i < 4; i += 1) {
        ctx.lineTo(-r * 0.5 + (r * 0.25) * (i + 1), wy + (i % 2 === 0 ? -r * 0.14 : r * 0.1));
      }
      ctx.stroke();
    } else {
      const ex = S.ghost.dir.x * r * 0.1;
      const ey = S.ghost.dir.y * r * 0.1;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(-r * 0.32 + ex, -r * 0.18 + ey, r * 0.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(r * 0.32 + ex, -r * 0.18 + ey, r * 0.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0b1740';
      ctx.beginPath(); ctx.arc(-r * 0.32 + ex * 1.8, -r * 0.18 + ey * 1.8, r * 0.1, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(r * 0.32 + ex * 1.8, -r * 0.18 + ey * 1.8, r * 0.1, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /* ================= 입력 ================= */
  function localInput(d) {
    if (!d || !S.active) return;
    if (S.phase !== 'play' && S.phase !== 'ready') return;
    const mine = S.myRole === 'pac' ? S.pac : S.ghost;
    if (!mine) return;
    if (S.phase === 'play') setInput(mine, d);
    else mine.next = d;
    if (S.online) {
      if (S.isHost) { /* 이미 적용됨 */ }
      else {
        const name = Object.keys(DIRS).find((k) => DIRS[k].x === d.x && DIRS[k].y === d.y);
        if (name) netSend({ t: 'in', d: name });
      }
    }
  }

  function applyRemoteInput(dirName) {
    const d = DIRS[dirName];
    if (!d) return;
    const ent = S.guestRole === 'pac' ? S.pac : S.ghost;
    if (!ent) return;
    if (S.phase === 'play') setInput(ent, d);
    else ent.next = d;
  }

  function bindInput() {
    window.addEventListener('keydown', (e) => {
      if (!S.active) return;
      const k = e.key;
      let d = null;
      if (k === 'ArrowUp' || k === 'w' || k === 'W') d = DIRS.up;
      else if (k === 'ArrowDown' || k === 's' || k === 'S') d = DIRS.down;
      else if (k === 'ArrowLeft' || k === 'a' || k === 'A') d = DIRS.left;
      else if (k === 'ArrowRight' || k === 'd' || k === 'D') d = DIRS.right;
      else if (k === ' ' || k === 'Shift') { e.preventDefault(); tryDash(); return; }
      if (d) { e.preventDefault(); Snd.init(); localInput(d); }
    });

    const dpad = $('dpad');
    dpad.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('.d');
      if (!btn) return;
      e.preventDefault();
      Snd.init();
      localInput(DIRS[btn.dataset.dir]);
    });
    dpad.addEventListener('contextmenu', (e) => e.preventDefault());

    // 스와이프: 누른 채로 끌면 그 방향으로 계속 꺾습니다.
    const stage = $('stage');
    let drag = null;
    stage.addEventListener('pointerdown', (e) => {
      Snd.init();
      drag = { x: e.clientX, y: e.clientY };
      stage.setPointerCapture && stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      const th = 20;
      if (Math.abs(dx) < th && Math.abs(dy) < th) return;
      if (Math.abs(dx) > Math.abs(dy)) localInput(dx > 0 ? DIRS.right : DIRS.left);
      else localInput(dy > 0 ? DIRS.down : DIRS.up);
      drag = { x: e.clientX, y: e.clientY };
    });
    const endDrag = () => { drag = null; };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('pointerleave', endDrag);
    stage.addEventListener('touchstart', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    stage.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });

    $('dashBtn').addEventListener('pointerdown', (e) => { e.preventDefault(); Snd.init(); tryDash(); });
    $('soundBtn').addEventListener('click', () => {
      Snd.on = !Snd.on;
      $('soundBtn').classList.toggle('mute', !Snd.on);
      $('soundBtn').textContent = Snd.on ? '🔊' : '🔇';
      try { localStorage.setItem('gkc_pac_sound', Snd.on ? '1' : '0'); } catch (err) { /* 무시 */ }
      if (Snd.on) { Snd.init(); Snd.ui(); }
    });
    $('soundBtn').classList.toggle('mute', !Snd.on);
    $('soundBtn').textContent = Snd.on ? '🔊' : '🔇';

    window.addEventListener('resize', () => { if ($('scrPlay').classList.contains('on')) resize(); });
    window.addEventListener('orientationchange', () => setTimeout(() => {
      if ($('scrPlay').classList.contains('on')) resize();
    }, 250));
  }

  /* ================= 온라인 (PeerJS) ================= */
  const NET_PREFIX = 'gkcpac-';
  const NET_ICE = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:global.stun.twilio.com:3478' },
      {
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
      {
        urls: ['turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp'],
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
    ],
  };
  let peer = null;
  let conn = null;
  let netTimer = null;
  let roleChoice = 'pac';
  let peerLoading = null;

  function loadPeer() {
    if (window.Peer) return Promise.resolve(true);
    if (peerLoading) return peerLoading;
    peerLoading = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
      s.async = true;
      s.onload = () => resolve(!!window.Peer);
      s.onerror = () => { peerLoading = null; resolve(false); };
      document.head.appendChild(s);
    });
    return peerLoading;
  }

  function connReady() { return !!(conn && conn.open); }
  function netSend(d) { try { if (conn && conn.open) conn.send(d); } catch (e) { /* 무시 */ } }
  function other(role) { return role === 'pac' ? 'ghost' : 'pac'; }
  function genCode() { return String(Math.floor(1000 + Math.random() * 9000)); }

  // 방 화면 버튼 상태 (친구가 없으면 'AI 상대로 바로 시작' 노출)
  function updateRoomUi() {
    const ready = connReady();
    $('btnStart').hidden = !S.isHost;
    $('btnStart').disabled = !S.isHost || !ready;
    $('btnStart').textContent = ready ? '대전 시작' : '친구 입장을 기다리는 중…';
    $('btnAiStart').hidden = !S.isHost || ready;
    $('aiHint').hidden = !S.isHost || ready;
  }

  // 상대가 끊기면 그 역할을 AI가 이어받아 끝까지 플레이합니다.
  function handOffToAi(msg) {
    if (!S.active) return;
    S.online = false;
    S.isHost = true;
    const aiRole = other(S.myRole);
    S.guestRole = aiRole;
    S.aiPac = aiRole === 'pac';
    S.aiGhost = aiRole === 'ghost';
    if (S.phase === 'caught' && S.caughtT <= 0) S.caughtT = 1.2;
    $('dashBtn').hidden = S.myRole !== 'ghost';
    toast(msg || '연결이 끊어져 AI가 이어받아요');
    banner('🤖 AI가 이어서 플레이합니다', 2200);
    cleanupNet();
    updateHud();
    syncDashBtn();
  }

  function cleanupNet() {
    stopNetLoop();
    try { if (conn) conn.close(); } catch (e) { /* 무시 */ }
    try { if (peer) peer.destroy(); } catch (e) { /* 무시 */ }
    conn = null; peer = null;
  }

  function startNetLoop() {
    stopNetLoop();
    netTimer = setInterval(() => { if (S.isHost) sendSnapshot(); }, 50);
  }
  function stopNetLoop() { if (netTimer) { clearInterval(netTimer); netTimer = null; } }

  const pendingEaten = [];

  function sendSnapshot() {
    if (!connReady() || !S.isHost || !S.active) return;
    const pe = [];
    if (pendingEaten.length) {
      for (const k of pendingEaten) pe.push(k);
      pendingEaten.length = 0;
    }
    netSend({
      t: 'st',
      ph: S.phase,
      r: S.result,
      p: [S.pac.cx, S.pac.cy, S.pac.dir.x, S.pac.dir.y, +S.pac.prog.toFixed(3)],
      g: [S.ghost.cx, S.ghost.cy, S.ghost.dir.x, S.ghost.dir.y, +S.ghost.prog.toFixed(3)],
      ga: S.ghost.alive ? 1 : 0,
      f: +S.fright.toFixed(2),
      l: S.lives,
      pl: S.pelletsLeft,
      tm: +S.time.toFixed(2),
      cd: +Math.max(0, S.countdown).toFixed(2),
      dc: +(S.ghost.dashCd || 0).toFixed(2),
      pe,
    });
  }

  function createRoom() {
    cleanupNet();
    S.isHost = true;
    S.online = true;
    S.roomCode = genCode();
    $('roomCode').textContent = S.roomCode;
    $('roomMsg').textContent = '서버 연결 중…';
    $('peerRoleText').textContent = '대기 중…';
    syncRoomRoles();
    updateRoomUi();
    showScreen('Room');
    const my = S.roomCode;
    loadPeer().then((ok) => {
      if (S.roomCode !== my) return;
      if (!ok) { $('roomMsg').textContent = 'PeerJS를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'; return; }
      try {
        peer = new window.Peer(NET_PREFIX + my, { debug: 0, config: NET_ICE });
      } catch (e) {
        $('roomMsg').textContent = '연결 오류가 났어요';
        return;
      }
      peer.on('open', () => {
        if (S.roomCode !== my) return;
        $('roomMsg').textContent = '친구에게 방 코드를 알려주세요';
      });
      peer.on('connection', (c) => {
        c.on('open', () => {
          if (conn && conn !== c) { try { c.send({ t: 'full' }); c.close(); } catch (e) { /* 무시 */ } return; }
          conn = c;
          const hostRole = roleChoice;
          S.hostRole = hostRole;
          S.guestRole = other(hostRole);
          S.myRole = hostRole;
          syncRoomRoles();
          netSend({ t: 'roles', host: hostRole });
          $('roomMsg').textContent = '친구가 입장했어요. 시작을 눌러 주세요';
          updateRoomUi();
          Snd.ui();
        });
        c.on('data', hostData);
        c.on('close', () => onHostConnClosed(c));
        c.on('error', () => { /* 무시 */ });
      });
      peer.on('error', (err) => {
        if (!peer || S.roomCode !== my) return;
        if (err && err.type === 'unavailable-id') { createRoom(); return; }
        $('roomMsg').textContent = '오류: ' + ((err && err.type) || '연결 실패');
      });
      peer.on('disconnected', () => { try { if (peer && !peer.destroyed) peer.reconnect(); } catch (e) { /* 무시 */ } });
    });
  }

  function joinRoom(code) {
    cleanupNet();
    S.isHost = false;
    S.online = true;
    S.roomCode = code;
    $('roomCode').textContent = code;
    $('roomMsg').textContent = '접속 중…';
    $('peerRoleText').textContent = '연결 중…';
    syncRoomRoles();
    updateRoomUi();
    showScreen('Room');
    loadPeer().then((ok) => {
      if (S.roomCode !== code) return;
      if (!ok) { $('roomMsg').textContent = 'PeerJS를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'; return; }
      const to = setTimeout(() => {
        if (S.roomCode === code && !connReady()) {
          $('roomMsg').textContent = '시간 초과 — 코드를 확인해 주세요';
          $('peerRoleText').textContent = '연결 실패';
        }
      }, 14000);
      try {
        peer = new window.Peer({ debug: 0, config: NET_ICE });
      } catch (e) { $('roomMsg').textContent = '연결 오류가 났어요'; return; }
      peer.on('open', () => {
        conn = peer.connect(NET_PREFIX + code, { serialization: 'json', reliable: true });
        conn.on('open', () => {
          clearTimeout(to);
          $('roomMsg').textContent = '방에 들어왔어요. 방장이 시작하면 출발!';
          $('peerRoleText').textContent = '연결됨';
        });
        conn.on('data', clientData);
        conn.on('close', () => { clearTimeout(to); onRoomConnClosed(); });
        conn.on('error', () => { /* 무시 */ });
      });
      peer.on('error', (err) => {
        clearTimeout(to);
        const type = err && err.type;
        if (type === 'peer-unavailable') $('roomMsg').textContent = '방을 찾을 수 없어요. 코드를 확인해 주세요';
        else $('roomMsg').textContent = '오류: ' + (type || '연결 실패');
      });
    });
  }

  function onHostConnClosed(c) {
    if (conn !== c) return;
    conn = null;
    $('peerRoleText').textContent = '연결 끊김';
    if (S.active && S.online) { handOffToAi('친구와 연결이 끊어져 AI가 이어받아요'); return; }
    updateRoomUi();
  }

  function onRoomConnClosed() {
    if (S.active && S.online) { handOffToAi('방장과 연결이 끊어져 AI가 이어받아요'); return; }
    $('roomMsg').textContent = '방장과 연결이 끊어졌어요';
    $('peerRoleText').textContent = '연결 끊김';
  }

  function hostData(d) {
    if (!d || !d.t) return;
    if (d.t === 'in') applyRemoteInput(d.d);
    else if (d.t === 'dash') {
      const g = S.ghost;
      if (S.phase === 'play' && g.alive && g.dashCd <= 0 && S.fright <= 0 && g.exit <= 0) {
        g.dashT = DASH_TIME; g.dashCd = DASH_CD; Snd.dash();
      }
    } else if (d.t === 'reReq') doRematch(!!d.swap);
    else if (d.t === 'bye') { toast('친구가 나갔어요'); leaveToMenu(); }
  }

  function setEntFromArr(e, a) {
    if (!e || !a) return;
    e.cx = a[0]; e.cy = a[1];
    e.dir = { x: a[2], y: a[3] };
    e.prog = a[4];
  }

  function clientData(d) {
    if (!d || !d.t) return;
    if (d.t === 'full') { toast('방이 가득 찼어요'); $('roomMsg').textContent = '방이 가득 찼어요'; return; }
    if (d.t === 'roles') {
      S.hostRole = d.host;
      S.guestRole = other(d.host);
      S.myRole = S.guestRole;
      syncRoomRoles();
      $('roomMsg').textContent = '방장이 시작하면 출발!';
      return;
    }
    if (d.t === 'start') {
      S.hostRole = d.host;
      S.myRole = other(d.host);
      S.guestRole = S.myRole;
      resetMatch();
      S.active = true;
      $('btnStart').hidden = true;
      showScreen('Play');
      lastTick = performance.now();
      if (!rafOn) { rafOn = true; requestAnimationFrame(loop); }
      return;
    }
    if (d.t === 'st') {
      if (!S.active) return;
      const prevPhase = S.phase;
      S.phase = d.ph;
      S.result = d.r || null;
      S.fright = d.f || 0;
      S.lives = d.l;
      S.pelletsLeft = d.pl;
      S.time = d.tm;
      S.countdown = d.cd;
      S.ghost.dashCd = d.dc || 0;
      setEntFromArr(S.pac, d.p);
      setEntFromArr(S.ghost, d.g);
      S.ghost.alive = !!d.ga;
      if (d.pe && d.pe.length) {
        for (const xy of d.pe) {
          if (S.pellets[xy[1]] && S.pellets[xy[1]][xy[0]]) {
            const v = S.pellets[xy[1]][xy[0]];
            S.pellets[xy[1]][xy[0]] = 0;
            if (v === 2) Snd.power(); else Snd.waka(S.pelletsLeft);
          }
        }
      }
      if (S.phase === 'ready') showCount(Math.max(1, Math.ceil(S.countdown)));
      else if (prevPhase === 'ready' && S.phase === 'play') { Snd.go(); hideCount(); }
      if (S.phase === 'caught' && prevPhase !== 'caught') { Snd.death(); banner('잡혔다! 목숨 -1', 1800); }
      if (S.phase === 'over' && prevPhase !== 'over') {
        if ((S.result === 'pac') === (S.myRole === 'pac')) Snd.win(); else Snd.lose();
        showOverlay();
      }
      updateHud();
      syncDashBtn();
      return;
    }
    if (d.t === 'end') {
      S.result = d.r;
      showOverlay();
    }
  }

  function syncRoomRoles() {
    const mine = S.myRole === 'pac' ? '😄 팩맨' : '👻 유령';
    const peerRole = S.hostRole === 'pac' ? '👻 유령' : '😄 팩맨';
    if (S.isHost) {
      $('myRoleText').textContent = mine;
      $('peerRoleText').textContent = connReady() ? peerRole : '대기 중…';
    } else {
      if (!connReady()) { $('myRoleText').textContent = '—'; $('peerRoleText').textContent = '연결 중…'; return; }
      $('myRoleText').textContent = mine;
      $('peerRoleText').textContent = peerRole;
    }
    document.querySelectorAll('#roleChips .chip').forEach((b) => {
      b.classList.toggle('on', b.dataset.role === roleChoice);
    });
  }

  /* ================= 버튼 연결 ================= */
  function bindUi() {
    $('btnCreate').addEventListener('click', () => { Snd.init(); Snd.ui(); createRoom(); });
    $('btnJoin').addEventListener('click', () => { Snd.init(); Snd.ui(); $('joinMsg').textContent = ''; showScreen('Join'); setTimeout(() => $('joinCode').focus(), 120); });
    $('btnSoloPac').addEventListener('click', () => { Snd.init(); Snd.ui(); S.online = false; S.myRole = 'pac'; $('brandSub').textContent = 'AI 연습 · 내가 팩맨'; startMatch(); });
    $('btnSoloGhost').addEventListener('click', () => { Snd.init(); Snd.ui(); S.online = false; S.myRole = 'ghost'; $('brandSub').textContent = 'AI 연습 · 내가 유령'; startMatch(); });

    document.querySelectorAll('#roleChips .chip').forEach((b) => {
      b.addEventListener('click', () => {
        if (!S.isHost) return;
        roleChoice = b.dataset.role;
        S.hostRole = roleChoice;
        S.myRole = roleChoice;
        S.guestRole = other(roleChoice);
        Snd.ui();
        syncRoomRoles();
        netSend({ t: 'roles', host: roleChoice });
      });
    });

    $('copyCode').addEventListener('click', () => {
      const code = S.roomCode;
      if (!code) return;
      try {
        navigator.clipboard.writeText(code);
        toast('방 코드를 복사했어요: ' + code);
      } catch (e) { toast('방 코드: ' + code); }
    });

    $('btnStart').addEventListener('click', () => {
      if (!S.isHost || !connReady()) return;
      Snd.ui();
      startMatch();
    });

    // 친구가 아직 안 들어왔어도 AI를 상대로 바로 1:1 시작
    $('btnAiStart').addEventListener('click', () => {
      Snd.ui();
      cleanupNet();
      S.online = false;
      S.isHost = true;
      S.myRole = S.hostRole;
      S.guestRole = other(S.hostRole);
      S.roomCode = '';
      $('brandSub').textContent = 'AI 대전 · ' + (S.myRole === 'pac' ? '내가 팩맨' : '내가 유령');
      startMatch();
    });

    const cancel = () => {
      Snd.ui();
      if (connReady()) netSend({ t: 'bye' });
      cleanupNet();
      S.active = false;
      S.online = false;
      S.roomCode = '';
      showScreen('Menu');
      $('brandSub').textContent = '1:1 실시간 술래잡기';
    };
    $('btnCancel').addEventListener('click', cancel);
    $('btnJoinBack').addEventListener('click', () => { Snd.ui(); cleanupNet(); S.online = false; showScreen('Menu'); });

    $('joinCode').addEventListener('input', () => {
      $('joinCode').value = $('joinCode').value.replace(/[^0-9]/g, '').slice(0, 4);
    });
    $('btnJoinGo').addEventListener('click', () => {
      const code = ($('joinCode').value || '').replace(/[^0-9]/g, '');
      if (code.length !== 4) { $('joinMsg').textContent = '4자리 코드를 입력해 주세요'; return; }
      Snd.init(); Snd.ui();
      joinRoom(code);
    });
    $('joinCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnJoinGo').click(); });
    window.addEventListener('beforeunload', () => { try { if (connReady()) conn.send({ t: 'bye' }); } catch (e) { /* 무시 */ } cleanupNet(); });
  }

  /* ================= 검증용 훅 ================= */
  window.__pac = {
    state() {
      return {
        online: S.online, isHost: S.isHost, role: S.myRole, phase: S.phase, result: S.result,
        lives: S.lives, left: S.pelletsLeft, total: TOTAL_PELLETS, time: S.time, fright: S.fright,
        pac: { cx: S.pac && S.pac.cx, cy: S.pac && S.pac.cy, prog: S.pac && S.pac.prog },
        ghost: { cx: S.ghost && S.ghost.cx, cy: S.ghost && S.ghost.cy, alive: S.ghost && S.ghost.alive },
        roomCode: S.roomCode, conn: connReady(),
        aiPac: S.aiPac, aiGhost: S.aiGhost,
      };
    },
    maze: MAZE,
    cols: COLS,
    rows: ROWS,
    tunnelY: TUNNEL_Y,
    cell() { return CS; },
    dir(name) { localInput(DIRS[name]); },
    dash() { tryDash(); },
    place(who, x, y) {
      const e = who === 'ghost' ? S.ghost : S.pac;
      if (!e) return;
      e.cx = x; e.cy = y; e.prog = 0; e.dir = { x: 0, y: 0 }; e.next = null;
      view.init = false;
    },
    fright(sec) { S.fright = sec; },
    pellets() { return S.pellets.map((r) => r.slice()); },
    ate() { return TOTAL_PELLETS - S.pelletsLeft; },
    solo(role) { S.online = false; S.myRole = role; startMatch(); },
    // 자동 검증용: WebRTC 없이 '온라인 대전 중' 상태를 만들고 상대 이탈을 재현합니다.
    test: {
      fakeOnline(hostRole) {
        S.online = true; S.isHost = true;
        S.hostRole = hostRole; S.myRole = hostRole; S.guestRole = other(hostRole);
        startMatch();
      },
      dropRemote() { onHostConnClosed(conn); },
    },
  };

  /* ================= 시작 ================= */
  bindUi();
  bindInput();
  showScreen('Menu');
  updateHud();
})();
