/* =====================================================================
   《커피&인절미 Maker》 — 2D 플랫포머 엔진 (canvas, 모바일 친화)
   타일: . 빈칸 / # 잔디 / D 흙 / B 간식박스 / ^ 가시 / S 시작 / G 골인
         J 노란 쿠션 점프대 / C 간식 / E 로봇청소기
   ===================================================================== */
(function (global) {
  "use strict";

  const TILE = 32;
  const SOLID = { "#": 1, D: 1, B: 1 };

  const P = {
    W: 22,
    H: 26,
    RUN: 200,
    ACC: 1900,
    AIR_ACC: 1100,
    FRIC: 2300,
    GRAV: 2150,
    MAX_FALL: 1250,
    JUMP: -600,
    CUT: -190,
    PAD: -985,
    COYOTE: 0.1,
    BUFFER: 0.13,
  };

  function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }
  function isSolid(ch) {
    return !!SOLID[ch];
  }

  /* ------------------------------------------------------------------ 사운드 */
  const Sfx = (function () {
    let ac = null;
    let muted = false;
    try {
      muted = localStorage.getItem("gkc_maker_muted") === "1";
    } catch (e) {}
    function ctx() {
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ac = new AC();
      }
      if (ac.state === "suspended") ac.resume();
      return ac;
    }
    function tone(o) {
      if (muted) return;
      const c = ctx();
      if (!c) return;
      const t0 = c.currentTime + (o.delay || 0);
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = o.type || "triangle";
      osc.frequency.setValueAtTime(o.f, t0);
      if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t0 + (o.dur || 0.1));
      const vol = o.vol == null ? 0.05 : o.vol;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + (o.dur || 0.1));
      osc.connect(g);
      g.connect(c.destination);
      osc.start(t0);
      osc.stop(t0 + (o.dur || 0.1) + 0.02);
    }
    return {
      unlock() {
        ctx();
      },
      jump() {
        tone({ f: 520, f2: 760, dur: 0.1, type: "square", vol: 0.03 });
      },
      pad() {
        tone({ f: 380, f2: 1100, dur: 0.2, type: "sine", vol: 0.05 });
      },
      coin() {
        tone({ f: 880, dur: 0.06, type: "sine", vol: 0.04 });
        tone({ f: 1320, dur: 0.07, type: "sine", vol: 0.03, delay: 0.05 });
      },
      box() {
        tone({ f: 260, f2: 90, dur: 0.11, type: "sawtooth", vol: 0.04 });
      },
      stomp() {
        tone({ f: 200, f2: 90, dur: 0.1, type: "square", vol: 0.04 });
      },
      die() {
        [440, 350, 260, 170].forEach((f, i) => tone({ f, dur: 0.14, type: "sawtooth", vol: 0.05, delay: i * 0.08 }));
      },
      win() {
        [523, 659, 784, 1046, 1318].forEach((f, i) => tone({ f, dur: 0.15, type: "triangle", vol: 0.055, delay: i * 0.085 }));
      },
      get muted() {
        return muted;
      },
      toggle() {
        muted = !muted;
        try {
          localStorage.setItem("gkc_maker_muted", muted ? "1" : "0");
        } catch (e) {}
        if (!muted) tone({ f: 660, dur: 0.08 });
        return muted;
      },
    };
  })();

  /* ------------------------------------------------------------------ 맵 도우미 */
  function parseRows(rows) {
    const h = rows.length;
    const w = rows[0] ? rows[0].length : 0;
    const grid = rows.map((r) => r.split(""));
    return { w: w, h: h, grid: grid, rows: rows };
  }

  /* ------------------------------------------------------------------ 세계 */
  class Level {
    constructor(mapRows) {
      const m = parseRows(mapRows);
      this.w = m.w;
      this.h = m.h;
      this.grid = m.grid;
      this.spawn = null;
      this.goal = null;
      this.enemies = [];
      this.coinList = [];
      this.startEnemies();
    }
    ch(cx, cy) {
      if (cx < 0 || cx >= this.w) return "#";
      if (cy < 0 || cy >= this.h) return ".";
      return this.grid[cy][cx];
    }
    set(cx, cy, c) {
      if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return;
      this.grid[cy][cx] = c;
    }
    startEnemies() {
      this.enemies = [];
      this.coinList = [];
      this.spawn = null;
      this.goal = null;
      for (let y = 0; y < this.h; y++) {
        for (let x = 0; x < this.w; x++) {
          const c = this.grid[y][x];
          if (c === "S") this.spawn = { cx: x, cy: y };
          else if (c === "G") this.goal = { cx: x, cy: y };
          else if (c === "E") this.enemies.push(makeEnemy(x, y));
          else if (c === "C") this.coinList.push({ cx: x, cy: y });
        }
      }
      if (!this.spawn) this.spawn = { cx: 1, cy: Math.max(0, this.h - 2) };
    }
  }

  function makeEnemy(cx, cy) {
    return {
      cx: cx,
      cy: cy,
      x: cx * TILE + 3,
      y: (cy + 1) * TILE - 22,
      w: 26,
      h: 22,
      homeX: cx * TILE + 3,
      dir: -1,
      dead: false,
      t: 0,
    };
  }

  /* ------------------------------------------------------------------ 게임 */
  class Game {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.opts = opts || {};
      this.character = this.opts.character === "injeolmi" ? "injeolmi" : "coffee";
      this.viewTiles = 15;
      this.running = false;
      this.paused = false;
      this.raf = 0;
      this.last = 0;
      this.keys = { left: false, right: false, jump: false };
      this.jumpHeld = false;
      this.particles = [];
      this.ms = 0;
      this.coins = 0;
      this.stomps = 0;
      this.dead = false;
      this.won = false;
      this.time = 0;
      this.shake = 0;
      this.camX = 0;
      this.camY = 0;
      this.dpr = 1;
      this.resize();
    }

    load(mapRows, character) {
      if (character) this.character = character === "injeolmi" ? "injeolmi" : "coffee";
      this.level = new Level(mapRows);
      const s = this.level.spawn;
      this.player = {
        x: s.cx * TILE + (TILE - P.W) / 2,
        y: (s.cy + 1) * TILE - P.H,
        w: P.W,
        h: P.H,
        vx: 0,
        vy: 0,
        onGround: false,
        coyote: 0,
        buffer: 0,
        face: 1,
        anim: 0,
        squash: 0,
      };
      this.ms = 0;
      this.coins = 0;
      this.stomps = 0;
      this.dead = false;
      this.won = false;
      this.time = 0;
      this.particles = [];
      this.camX = 0;
      this.camY = 0;
      this.followCam(1);
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const cssW = Math.max(160, rect.width || this.canvas.clientWidth || 320);
      const cssH = Math.max(140, rect.height || this.canvas.clientHeight || 240);
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      this.dpr = dpr;
      // 맵 높이가 화면 높이의 72% 를 차지하도록 맞추고, 보이는 폭은 10~16칸으로 제한
      const rows = this.level ? this.level.h : 12;
      let scale = this.canvas.height / ((rows * TILE) / 0.72);
      scale = clamp(scale, this.canvas.width / (16 * TILE), this.canvas.width / (10 * TILE));
      this.scale = scale;
      this.vw = this.canvas.width / scale;
      this.vh = this.canvas.height / scale;
      if (this.level) this.followCam(1);
    }

    start() {
      if (this.running) return;
      this.running = true;
      this.paused = false;
      this.last = 0;
      const step = (ts) => {
        if (!this.running) return;
        if (!this.last) this.last = ts;
        let dt = (ts - this.last) / 1000;
        this.last = ts;
        if (dt > 1 / 24) dt = 1 / 24;
        if (!this.paused) this.update(dt);
        this.render();
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }

    stop() {
      this.running = false;
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
    }

    pause() {
      this.paused = true;
    }
    resume() {
      this.paused = false;
      this.last = 0;
    }

    setDir(dir, on) {
      if (dir < 0) this.keys.left = !!on;
      if (dir > 0) this.keys.right = !!on;
    }
    setJump(on) {
      if (on && !this.keys.jump) {
        this.player.buffer = P.BUFFER;
      }
      if (!on && this.keys.jump) this.jumpHeld = false;
      this.keys.jump = !!on;
    }

    /* ---------------------------------------------------------- 물리 */
    update(dt) {
      if (this.dead || this.won) {
        this.updateParticles(dt);
        this.shake *= 0.9;
        return;
      }
      const p = this.player;
      this.time += dt;
      this.ms = Math.round(this.time * 1000);

      const dir = (this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0);
      const acc = p.onGround ? P.ACC : P.AIR_ACC;
      if (dir !== 0) {
        p.vx += dir * acc * dt;
        p.face = dir;
        if (Math.abs(p.vx) > P.RUN) p.vx = P.RUN * Math.sign(p.vx);
      } else {
        const f = (p.onGround ? P.FRIC : P.FRIC * 0.35) * dt;
        if (Math.abs(p.vx) <= f) p.vx = 0;
        else p.vx -= f * Math.sign(p.vx);
      }

      // 점프 버퍼 · 코요테
      p.buffer = Math.max(0, p.buffer - dt);
      p.coyote = Math.max(0, p.coyote - dt);
      if (p.buffer > 0 && (p.onGround || p.coyote > 0)) {
        p.vy = P.JUMP;
        p.onGround = false;
        p.coyote = 0;
        p.buffer = 0;
        this.jumpHeld = true;
        p.squash = -0.25;
        Sfx.jump();
        this.burst(p.x + p.w / 2, p.y + p.h, "#e8f0ff", 5, 60);
      }
      if (!this.keys.jump && p.vy < P.CUT && this.jumpHeld) {
        p.vy = P.CUT;
        this.jumpHeld = false;
      }

      p.vy += P.GRAV * dt;
      if (p.vy > P.MAX_FALL) p.vy = P.MAX_FALL;

      const wasGround = p.onGround;
      this.moveX(p, p.vx * dt);
      this.moveY(p, p.vy * dt);
      if (!wasGround && p.onGround) {
        p.squash = 0.3;
        this.burst(p.x + p.w / 2, p.y + p.h, "#ffffffaa", 3, 40);
      }
      if (wasGround && !p.onGround && p.vy >= 0 && p.coyote === 0 && !this.jumpHeld) p.coyote = P.COYOTE;

      p.anim += Math.abs(p.vx) * dt * 0.055;
      p.squash *= 0.86;

      if (p.y > this.level.h * TILE + 120) this.die("fall");
      this.checkHazards();

      this.updateEnemies(dt);
      this.collectCoins();
      this.checkGoal();
      this.followCam(dt);
      this.updateParticles(dt);
      this.shake *= 0.88;
    }

    moveX(p, dx) {
      p.x += dx;
      const lv = this.level;
      const x0 = Math.floor(p.x / TILE);
      const x1 = Math.floor((p.x + p.w - 1) / TILE);
      const y0 = Math.floor(p.y / TILE);
      const y1 = Math.floor((p.y + p.h - 1) / TILE);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          if (!isSolid(lv.ch(cx, cy))) continue;
          const cellX = cx * TILE;
          if (p.x + p.w / 2 < cellX + TILE / 2) {
            p.x = cellX - p.w;
          } else {
            p.x = cellX + TILE;
          }
          p.vx = 0;
        }
      }
      if (p.x < 0) {
        p.x = 0;
        p.vx = 0;
      }
      if (p.x + p.w > lv.w * TILE) {
        p.x = lv.w * TILE - p.w;
        p.vx = 0;
      }
    }

    moveY(p, dy) {
      p.y += dy;
      const lv = this.level;
      const x0 = Math.floor(p.x / TILE);
      const x1 = Math.floor((p.x + p.w - 1) / TILE);
      const y0 = Math.floor(p.y / TILE);
      const y1 = Math.floor((p.y + p.h - 1) / TILE);
      p.onGround = false;
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const ch = lv.ch(cx, cy);
          if (!isSolid(ch)) continue;
          const cellY = cy * TILE;
          if (p.y + p.h / 2 < cellY + TILE / 2) {
            p.y = cellY - p.h;
            if (p.vy > 0) {
              if (ch === "J") {
                p.vy = P.PAD;
                this.jumpHeld = true;
                Sfx.pad();
                this.burst(p.x + p.w / 2, p.y + p.h, "#ffe066", 8, 130);
                p.onGround = false;
                return;
              }
              p.onGround = true;
              p.coyote = P.COYOTE;
              p.vy = 0;
            } else {
              // 머리 박기 — 간식 박스는 부서진다
              if (ch === "B") {
                lv.set(cx, cy, ".");
                Sfx.box();
                this.burst(cx * TILE + TILE / 2, cy * TILE + TILE / 2, "#d9a441", 10, 170);
                this.shake = 3;
              }
              p.vy = 30;
            }
          } else {
            p.y = cellY + TILE;
            p.vy = 0;
          }
        }
      }
    }

    checkHazards() {
      const p = this.player;
      const lv = this.level;
      const inset = 4;
      const x0 = Math.floor((p.x + inset) / TILE);
      const x1 = Math.floor((p.x + p.w - inset - 1) / TILE);
      const y0 = Math.floor((p.y + inset) / TILE);
      const y1 = Math.floor((p.y + p.h - 2) / TILE);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          if (lv.ch(cx, cy) === "^") {
            // 가시는 위쪽 1/3 만 아프다
            const sy = cy * TILE + TILE * 0.42;
            if (p.y + p.h > sy) {
              this.die("spike");
              return;
            }
          }
        }
      }
    }

    updateEnemies(dt) {
      const lv = this.level;
      for (const e of lv.enemies) {
        if (e.dead) continue;
        e.t += dt;
        const speed = 52;
        const nx = e.x + e.dir * speed * dt;
        const probeX = e.dir > 0 ? nx + e.w + 2 : nx - 2;
        const footY = e.y + e.h + 4;
        const headY = e.y + e.h / 2;
        const aheadSolid = isSolid(lv.ch(Math.floor(probeX / TILE), Math.floor(headY / TILE)));
        const groundAhead = isSolid(lv.ch(Math.floor(probeX / TILE), Math.floor(footY / TILE)));
        if (aheadSolid || !groundAhead || Math.abs(nx - e.homeX) > 78) {
          e.dir *= -1;
        } else {
          e.x = nx;
        }
        // 밟기 / 부딪힘
        const p = this.player;
        if (p.x < e.x + e.w && p.x + p.w > e.x && p.y < e.y + e.h && p.y + p.h > e.y) {
          const fromTop = p.vy > 40 && p.y + p.h - e.y <= 22;
          if (fromTop) {
            e.dead = true;
            this.stomps++;
            p.vy = -430;
            this.jumpHeld = true;
            Sfx.stomp();
            this.shake = 4;
            this.burst(e.x + e.w / 2, e.y + 6, "#9aa7c7", 9, 150);
          } else {
            this.die("enemy");
          }
        }
      }
    }

    collectCoins() {
      const p = this.player;
      const lv = this.level;
      for (let i = lv.coinList.length - 1; i >= 0; i--) {
        const c = lv.coinList[i];
        if (c.taken) continue;
        const cx = c.cx * TILE + TILE / 2;
        const cy = c.cy * TILE + TILE / 2;
        if (p.x < cx + 12 && p.x + p.w > cx - 12 && p.y < cy + 13 && p.y + p.h > cy - 13) {
          c.taken = true;
          lv.set(c.cx, c.cy, ".");
          this.coins++;
          Sfx.coin();
          this.burst(cx, cy, "#ffd84d", 6, 90);
        }
      }
    }

    checkGoal() {
      const p = this.player;
      const g = this.level.goal;
      if (!g) return;
      const gx = g.cx * TILE;
      const gy = g.cy * TILE;
      if (p.x < gx + TILE && p.x + p.w > gx && p.y < gy + TILE && p.y + p.h > gy) {
        if (this.won || this.dead) return;
        this.won = true;
        Sfx.win();
        this.burst(gx + TILE / 2, gy + TILE / 2, "#ffe066", 22, 220);
        const ms = Math.max(1, this.ms);
        if (this.opts.onWin) this.opts.onWin({ ms: ms, coins: this.coins, stomps: this.stomps });
      }
    }

    die(reason) {
      if (this.dead || this.won) return;
      this.dead = true;
      this.shake = 8;
      Sfx.die();
      this.burst(this.player.x + this.player.w / 2, this.player.y + this.player.h / 2, "#ff9d9d", 16, 200);
      if (this.opts.onDeath) this.opts.onDeath(reason || "hit");
    }

    followCam(dt) {
      if (!this.level) return;
      const p = this.player;
      const worldW = this.level.w * TILE;
      const worldH = this.level.h * TILE;
      const targetX = clamp(p.x + p.w / 2 - this.vw / 2, 0, Math.max(0, worldW - this.vw));
      let targetY;
      if (this.vh >= worldH) {
        // 화면이 맵보다 높으면 바닥에 붙이고 위를 하늘로 채운다
        targetY = worldH - this.vh;
      } else {
        targetY = clamp(p.y + p.h / 2 - this.vh * 0.58, 0, worldH - this.vh);
      }
      const k = dt >= 1 ? 1 : Math.min(1, dt * 9);
      this.camX += (targetX - this.camX) * k;
      this.camY += (targetY - this.camY) * k;
    }

    burst(x, y, color, n, sp) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = sp * (0.4 + Math.random() * 0.8);
        this.particles.push({
          x: x,
          y: y,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v - 40,
          life: 0.4 + Math.random() * 0.5,
          max: 0.9,
          color: color,
          r: 2 + Math.random() * 3,
        });
      }
    }

    updateParticles(dt) {
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const q = this.particles[i];
        q.life -= dt;
        q.x += q.vx * dt;
        q.y += q.vy * dt;
        q.vy += 900 * dt;
        if (q.life <= 0) this.particles.splice(i, 1);
      }
    }

    /* ---------------------------------------------------------- 렌더 */
    render() {
      const ctx = this.ctx;
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      const s = this.scale;
      const shx = (Math.random() - 0.5) * this.shake * s;
      const shy = (Math.random() - 0.5) * this.shake * s;
      ctx.setTransform(s, 0, 0, s, -this.camX * s + shx, -this.camY * s + shy);

      this.drawSky(ctx, cw / s, ch / s);
      if (!this.level) return;

      const lv = this.level;
      const x0 = Math.max(0, Math.floor(this.camX / TILE) - 1);
      const x1 = Math.min(lv.w - 1, Math.ceil((this.camX + this.vw) / TILE) + 1);
      const y0 = Math.max(0, Math.floor(this.camY / TILE) - 1);
      const y1 = Math.min(lv.h - 1, Math.ceil((this.camY + this.vh) / TILE) + 1);

      // 뒤쪽 장식
      this.drawHills(ctx);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const c = lv.ch(cx, cy);
          if (c === "." || c === "S") continue;
          this.drawTile(ctx, c, cx * TILE, cy * TILE, cx, cy, lv);
        }
      }
      for (const e of lv.enemies) {
        if (!e.dead) this.drawEnemy(ctx, e);
      }
      this.drawPlayer(ctx);
      for (const q of this.particles) {
        ctx.globalAlpha = Math.max(0, Math.min(1, q.life / q.max));
        ctx.fillStyle = q.color;
        ctx.beginPath();
        ctx.arc(q.x, q.y, q.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    drawSky(ctx, w, h) {
      const t = 0;
      const g = ctx.createLinearGradient(0, this.camY - 40, 0, this.camY + h + 40);
      g.addColorStop(0, "#bfe6ff");
      g.addColorStop(0.55, "#dff3ff");
      g.addColorStop(1, "#fff3dc");
      ctx.fillStyle = g;
      ctx.fillRect(this.camX - 20, this.camY - 80, w + 40, h + 160);
      // 해
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = "#ffe9a8";
      ctx.beginPath();
      ctx.arc(this.camX + w * 0.82, this.camY + 26, 30, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // 구름 ( parallax ) — 화면 전체에 퍼지게
      const px = this.camX * 0.25;
      const span = w + 260;
      for (let i = 0; i < 9; i++) {
        const bx = (((i * 197 - px) % span) + span) % span - 130;
        const by = this.camY + 40 + ((i + 0.5) / 9) * Math.max(90, h - 110);
        this.cloud(ctx, bx, by, 0.72 + (i % 3) * 0.22);
      }
    }

    cloud(ctx, x, y, s) {
      ctx.save();
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(x, y, 16 * s, 0, Math.PI * 2);
      ctx.arc(x + 18 * s, y - 6 * s, 20 * s, 0, Math.PI * 2);
      ctx.arc(x + 40 * s, y, 15 * s, 0, Math.PI * 2);
      ctx.arc(x + 20 * s, y + 8 * s, 16 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    drawHills(ctx) {
      const baseY = (this.level ? this.level.h : 12) * TILE;
      const px = this.camX * 0.45;
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = "#a7d9a0";
      for (let i = -1; i < 8; i++) {
        const x = ((i * 220 - px) % 1760 + 1760) % 1760 - 220;
        ctx.beginPath();
        ctx.arc(x, baseY - 10, 120, Math.PI, 0);
        ctx.fill();
      }
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = "#8ecb88";
      for (let i = -1; i < 9; i++) {
        const x = ((i * 150 - px * 1.6) % 1350 + 1350) % 1350 - 150;
        ctx.beginPath();
        ctx.arc(x, baseY - 4, 82, Math.PI, 0);
        ctx.fill();
      }
      ctx.restore();
    }

    drawTile(ctx, c, x, y, cx, cy, lv) {
      switch (c) {
        case "#":
          this.grass(ctx, x, y, lv.ch(cx, cy - 1) === "#" || lv.ch(cx, cy - 1) === "D", lv.ch(cx, cy + 1) === "#");
          break;
        case "D":
          this.dirt(ctx, x, y);
          break;
        case "B":
          this.box(ctx, x, y);
          break;
        case "^":
          this.spikes(ctx, x, y);
          break;
        case "J":
          this.pad(ctx, x, y);
          break;
        case "G":
          this.goalHouse(ctx, x, y);
          break;
        case "C":
          this.coin(ctx, x, y, cx, cy);
          break;
        case "E":
          break;
        default:
          break;
      }
    }

    grass(ctx, x, y, coveredTop, coveredBottom) {
      ctx.fillStyle = "#a9743f";
      ctx.fillRect(x, y, TILE, TILE);
      ctx.fillStyle = "#96602f";
      for (let i = 0; i < 3; i++) {
        const dx = x + 5 + ((i * 11) % 22);
        const dy = y + 12 + ((i * 7) % 14);
        ctx.beginPath();
        ctx.arc(dx, dy, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!coveredTop) {
        ctx.fillStyle = "#79c96b";
        ctx.fillRect(x, y, TILE, 8);
        ctx.fillStyle = "#5fb754";
        ctx.fillRect(x, y + 8, TILE, 3);
        ctx.fillStyle = "#8fdc7e";
        for (let i = 0; i < 3; i++) {
          const bx = x + 4 + i * 10;
          ctx.beginPath();
          ctx.moveTo(bx, y + 8);
          ctx.lineTo(bx + 3, y + 1);
          ctx.lineTo(bx + 6, y + 8);
          ctx.fill();
        }
      }
      ctx.strokeStyle = "rgba(90,60,32,.16)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, TILE - 1, TILE - 1);
    }

    dirt(ctx, x, y) {
      ctx.fillStyle = "#8d5a2b";
      ctx.fillRect(x, y, TILE, TILE);
      ctx.fillStyle = "#7a4c22";
      for (let i = 0; i < 3; i++) {
        const dx = x + 6 + ((i * 13) % 20);
        const dy = y + 8 + ((i * 9) % 18);
        ctx.beginPath();
        ctx.arc(dx, dy, 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = "rgba(70,45,20,.18)";
      ctx.strokeRect(x + 0.5, y + 0.5, TILE - 1, TILE - 1);
    }

    box(ctx, x, y) {
      ctx.fillStyle = "#e0b062";
      this.roundRect(ctx, x + 2, y + 2, TILE - 4, TILE - 4, 6);
      ctx.fill();
      ctx.strokeStyle = "#b8833c";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = "#c8934a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 6, y + 7);
      ctx.lineTo(x + TILE - 6, y + TILE - 7);
      ctx.moveTo(x + TILE - 6, y + 7);
      ctx.lineTo(x + 6, y + TILE - 7);
      ctx.stroke();
      ctx.fillStyle = "#8b5c22";
      ctx.beginPath();
      ctx.arc(x + 11, y + 11, 1.6, 0, Math.PI * 2);
      ctx.arc(x + 21, y + 20, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }

    spikes(ctx, x, y) {
      const n = 4;
      const w = TILE / n;
      ctx.fillStyle = "#cdd6e6";
      ctx.strokeStyle = "#8d9ab2";
      ctx.lineWidth = 1;
      for (let i = 0; i < n; i++) {
        ctx.beginPath();
        ctx.moveTo(x + i * w, y + TILE);
        ctx.lineTo(x + i * w + w / 2, y + 8);
        ctx.lineTo(x + (i + 1) * w, y + TILE);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.fillStyle = "#6b7a95";
      ctx.fillRect(x, y + TILE - 4, TILE, 4);
    }

    pad(ctx, x, y) {
      ctx.fillStyle = "#f6d34a";
      this.roundRect(ctx, x + 1, y + 12, TILE - 2, TILE - 12, 6);
      ctx.fill();
      ctx.fillStyle = "#ffe98c";
      this.roundRect(ctx, x + 4, y + 14, TILE - 8, 8, 4);
      ctx.fill();
      ctx.strokeStyle = "#c9a422";
      ctx.lineWidth = 2;
      this.roundRect(ctx, x + 1, y + 12, TILE - 2, TILE - 12, 6);
      ctx.stroke();
      ctx.strokeStyle = "#8f7413";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(x + 12, y + 10);
      ctx.lineTo(x + 16, y + 4);
      ctx.lineTo(x + 20, y + 10);
      ctx.stroke();
    }

    goalHouse(ctx, x, y) {
      // 아늑한 노란 쿠션 집
      ctx.save();
      ctx.translate(x + TILE / 2, y + TILE / 2);
      ctx.fillStyle = "#ffd95e";
      this.roundRect(ctx, -15, -6, 30, 20, 9);
      ctx.fill();
      ctx.strokeStyle = "#e0b62f";
      ctx.lineWidth = 2;
      this.roundRect(ctx, -15, -6, 30, 20, 9);
      ctx.stroke();
      ctx.fillStyle = "#ffeaa0";
      this.roundRect(ctx, -9, -12, 18, 12, 6);
      ctx.fill();
      ctx.fillStyle = "#8a5a2b";
      this.roundRect(ctx, -4, 2, 8, 12, 3);
      ctx.fill();
      ctx.fillStyle = "#fff6cf";
      ctx.beginPath();
      ctx.arc(-9, 0, 2.6, 0, Math.PI * 2);
      ctx.arc(9, 0, 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ff6b8a";
      ctx.beginPath();
      ctx.arc(0, -18, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    coin(ctx, x, y, cx, cy) {
      const t = performance.now() / 320;
      const bob = Math.sin(t + cx * 0.7 + cy) * 2.4;
      ctx.save();
      ctx.translate(x + TILE / 2, y + TILE / 2 + bob);
      if (this.character === "injeolmi") {
        // 당근
        ctx.fillStyle = "#ff9f4a";
        ctx.beginPath();
        ctx.moveTo(-5, -5);
        ctx.lineTo(6, -3);
        ctx.lineTo(0, 8);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#67c05a";
        ctx.beginPath();
        ctx.ellipse(-3, -9, 3, 5, -0.5, 0, Math.PI * 2);
        ctx.ellipse(2, -9, 3, 5, 0.4, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // 뼈다귀
        ctx.fillStyle = "#fff3dc";
        ctx.beginPath();
        ctx.arc(-6, -4, 3, 0, Math.PI * 2);
        ctx.arc(-6, 4, 3, 0, Math.PI * 2);
        ctx.arc(6, -4, 3, 0, Math.PI * 2);
        ctx.arc(6, 4, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(-6, -4, 12, 8);
        ctx.strokeStyle = "#e8d2a8";
        ctx.lineWidth = 1;
        ctx.strokeRect(-6, -3.5, 12, 7);
      }
      ctx.restore();
    }

    drawEnemy(ctx, e) {
      const bob = Math.sin(e.t * 8) * 1.5;
      ctx.save();
      ctx.translate(e.x + e.w / 2, e.y + e.h / 2 + bob);
      // 그림자
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = "#000";
      ctx.beginPath();
      ctx.ellipse(0, e.h / 2 - 1, e.w / 2, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      // 몸통(로봇청소기)
      ctx.fillStyle = "#4a5570";
      ctx.beginPath();
      ctx.ellipse(0, 2, e.w / 2, e.h / 2 - 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#5d6b8c";
      ctx.beginPath();
      ctx.ellipse(0, -1, e.w / 2 - 3, e.h / 2 - 6, 0, 0, Math.PI * 2);
      ctx.fill();
      // 센서
      ctx.fillStyle = "#8de3ff";
      ctx.beginPath();
      ctx.arc(0, -5, 3.2, 0, Math.PI * 2);
      ctx.fill();
      // 눈
      ctx.fillStyle = "#bff4ff";
      ctx.beginPath();
      ctx.arc(-5, 0, 2.2, 0, Math.PI * 2);
      ctx.arc(5, 0, 2.2, 0, Math.PI * 2);
      ctx.fill();
      // 바퀴
      ctx.fillStyle = "#2c3448";
      ctx.beginPath();
      ctx.arc(-e.w / 4, e.h / 2 - 3, 3.2, 0, Math.PI * 2);
      ctx.arc(e.w / 4, e.h / 2 - 3, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    drawPlayer(ctx) {
      const p = this.player;
      const cx = p.x + p.w / 2;
      const bottom = p.y + p.h;
      const sq = p.squash;
      const w = p.w * (1 + sq * 0.6);
      const h = p.h * (1 - sq * 0.5);
      const run = Math.abs(p.vx) > 20 && p.onGround;
      const bob = run ? Math.sin(p.anim * 2) * 1.6 : Math.sin(performance.now() / 620) * 0.9;
      const lift = p.onGround ? 0 : -2;
      ctx.save();
      ctx.translate(cx, bottom - h / 2 + bob * 0.4 + lift);
      // 그림자
      if (p.onGround) {
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = "#000";
        ctx.beginPath();
        ctx.ellipse(0, h / 2 + 1, w * 0.55, 4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.scale(p.face, 1);
      if (this.character === "injeolmi") this.drawInjeolmi(ctx, w, h, run, p);
      else this.drawCoffee(ctx, w, h, run, p);
      ctx.restore();
    }

    drawCoffee(ctx, w, h, run, p) {
      const legSwing = run ? Math.sin(p.anim * 3) * 4 : 0;
      // 다리
      ctx.fillStyle = "#6d4426";
      this.roundRect(ctx, -w / 2 + 2, h / 2 - 7, 6, 8 + legSwing, 3);
      ctx.fill();
      this.roundRect(ctx, w / 2 - 8, h / 2 - 7, 6, 8 - legSwing, 3);
      ctx.fill();
      // 몸통 (푹신한 갈색)
      ctx.fillStyle = "#8a5a34";
      ctx.beginPath();
      ctx.ellipse(0, 1, w / 2, h / 2 - 2, 0, 0, Math.PI * 2);
      ctx.fill();
      // 곱슬 털
      ctx.fillStyle = "#9a673c";
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * (w / 2 - 2), 1 + Math.sin(a) * (h / 2 - 4), 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      // 머리
      ctx.fillStyle = "#8a5a34";
      ctx.beginPath();
      ctx.arc(w * 0.16, -h / 2 + 4, w * 0.42, 0, Math.PI * 2);
      ctx.fill();
      // 귀 (폭신 갈색, 늘어짐)
      ctx.fillStyle = "#6d4426";
      ctx.beginPath();
      ctx.ellipse(-w * 0.16, -h / 2 + 5, 6.4, 9, -0.3, 0, Math.PI * 2);
      ctx.ellipse(w * 0.48, -h / 2 + 6, 6.4, 9, 0.3, 0, Math.PI * 2);
      ctx.fill();
      // 얼굴
      ctx.fillStyle = "#b98a5d";
      ctx.beginPath();
      ctx.ellipse(w * 0.24, -h / 2 + 9, 7.5, 5.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#2b1a10";
      ctx.beginPath();
      ctx.arc(w * 0.3, -h / 2 + 8, 1.8, 0, Math.PI * 2);
      ctx.fill();
      // 눈
      ctx.fillStyle = "#20140c";
      ctx.beginPath();
      ctx.arc(w * 0.1, -h / 2 + 3, 1.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(w * 0.13, -h / 2 + 2.3, 0.7, 0, Math.PI * 2);
      ctx.fill();
      // 꼬리 (곱슬)
      ctx.strokeStyle = "#8a5a34";
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(-w / 2 - 2, -2, 4.6, -0.4, Math.PI * 1.3);
      ctx.stroke();
      // 목줄
      ctx.strokeStyle = "#ff7a94";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(-2, -h / 2 + 11);
      ctx.lineTo(w * 0.34, -h / 2 + 13);
      ctx.stroke();
    }

    drawInjeolmi(ctx, w, h, run, p) {
      const legSwing = run ? Math.sin(p.anim * 3) * 3 : 0;
      // 다리
      ctx.fillStyle = "#e6cda6";
      this.roundRect(ctx, -w / 2 + 3, h / 2 - 6, 5, 7 + legSwing, 2.5);
      ctx.fill();
      this.roundRect(ctx, w / 2 - 8, h / 2 - 6, 5, 7 - legSwing, 2.5);
      ctx.fill();
      // 몸통 (둥글둥글 크림)
      ctx.fillStyle = "#f6e8cd";
      ctx.beginPath();
      ctx.ellipse(0, 2, w / 2, h / 2 - 1, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff8e7";
      ctx.beginPath();
      ctx.ellipse(0, 4, w / 2 - 3, h / 2 - 5, 0, 0, Math.PI * 2);
      ctx.fill();
      // 귀
      ctx.fillStyle = "#e9d3ac";
      ctx.beginPath();
      ctx.ellipse(w * 0.02, -h / 2 + 3, 5, 4.2, -0.4, 0, Math.PI * 2);
      ctx.ellipse(w * 0.3, -h / 2 + 4, 5, 4.2, 0.4, 0, Math.PI * 2);
      ctx.fill();
      // 볼
      ctx.fillStyle = "#ffd7d7";
      ctx.beginPath();
      ctx.arc(w * 0.32, -2, 3.4, 0, Math.PI * 2);
      ctx.fill();
      // 코 (핑크)
      ctx.fillStyle = "#ff9fb4";
      ctx.beginPath();
      ctx.arc(w * 0.42, 2, 2.8, 0, Math.PI * 2);
      ctx.fill();
      // 눈
      ctx.fillStyle = "#3a2a1c";
      ctx.beginPath();
      ctx.arc(w * 0.2, -3, 1.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.arc(w * 0.23, -3.7, 0.7, 0, Math.PI * 2);
      ctx.fill();
      // 수염
      ctx.strokeStyle = "#d8c3a0";
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(w * 0.38, 4);
      ctx.lineTo(w * 0.52, 2);
      ctx.moveTo(w * 0.38, 5);
      ctx.lineTo(w * 0.52, 6);
      ctx.stroke();
      // 꼬리(아주 짧은 크림색)
      ctx.fillStyle = "#f2e0bd";
      ctx.beginPath();
      ctx.arc(-w / 2 + 2, 4, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }

    roundRect(ctx, x, y, w, h, r) {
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
  }

  global.MK = {
    TILE: TILE,
    Game: Game,
    Level: Level,
    Sfx: Sfx,
    isSolid: isSolid,
    chars: ["coffee", "injeolmi"],
    blankRows: function (w, h) {
      const rows = [];
      for (let y = 0; y < h; y++) rows.push(".".repeat(w));
      return rows;
    },
  };
})(window);
