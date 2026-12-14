/* =====================================================================
   《커피&인절미 Maker》 v2 — 2D 플랫포머 엔진
   원작 《커피 & 인절미 - 사료를 찾아서》의 그래픽(캐릭터·테마 배경·사료·깃발)을
   그대로 이식하고, 스킬(뼈다귀 던지기 / 볼 빵빵 바람)과 실시간 교대를 더했다.
   타일: . 빈칸 / # 잔디 / D 흙 / B 간식박스 / ^ 가시 / S 시작 / G 깃발(골인)
         J 노란 쿠션 점프대 / C 사료(키블) / E 로봇청소기
   ===================================================================== */
(function (global) {
  "use strict";

  const TILE = 32;
  const SOLID = { "#": 1, D: 1, B: 1, F: 1 };
  const DASH_SPEED = 430;
  const FALL_DELAY = 0.8;
  const TAU = Math.PI * 2;
  const FONT = '"Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",system-ui,sans-serif';
  const LAYER_W = 1280;
  const LAYER_H = 460;

  const P = {
    ACC: 1900,
    AIR_ACC: 1100,
    FRIC: 2300,
    GRAV: 2150,
    MAX_FALL: 1250,
    CUT: -190,
    PAD: -985,
    COYOTE: 0.1,
    BUFFER: 0.13,
  };

  /* 원작 캐릭터 능력치 (픽셀/초 단위로 환산) */
  const KIND = {
    poodle: { name: "커피", w: 24, h: 30, sw: 30, sh: 34, run: 205, jump: -645, acc: 1950, desc: "푸들 강아지 · 뼈다귀 던지기" },
    guinea: { name: "인절미", w: 26, h: 24, sw: 32, sh: 26, run: 220, jump: -605, acc: 2050, desc: "기니피그 · 볼 빵빵 바람 불기" },
  };

  const SKILLS = {
    poodle: { name: "뼈다귀 던지기", short: "뼈다귀", cd: 45, key: "X" },
    guinea: { name: "볼 빵빵 바람 불기", short: "바람", cd: 70, key: "X" },
  };

  function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }
  function isSolid(ch) {
    return !!SOLID[ch];
  }
  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1;
    let t = ((px - ax) * dx + (py - ay) * dy) / len2;
    t = clamp(t, 0, 1);
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    return Math.hypot(px - cx, py - cy);
  }
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const R = (c, x, y, w, h, col) => {
    c.fillStyle = col;
    c.fillRect(x, y, w, h);
  };
  const E = (c, x, y, rx, ry, col) => {
    c.fillStyle = col;
    c.beginPath();
    c.ellipse(x, y, rx, ry, 0, 0, TAU);
    c.fill();
  };
  const PG = (c, pts, col) => {
    c.fillStyle = col;
    c.beginPath();
    c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    c.closePath();
    c.fill();
  };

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
      skill() {
        tone({ f: 300, f2: 620, dur: 0.12, type: "triangle", vol: 0.045 });
      },
      bone() {
        tone({ f: 700, f2: 420, dur: 0.08, type: "square", vol: 0.03 });
      },
      gust() {
        tone({ f: 180, f2: 760, dur: 0.28, type: "sine", vol: 0.05 });
      },
      swap() {
        tone({ f: 520, f2: 880, dur: 0.1, type: "triangle", vol: 0.05 });
        tone({ f: 880, f2: 1200, dur: 0.1, type: "triangle", vol: 0.04, delay: 0.07 });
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

  /* ------------------------------------------------------------------ 10개 테마 (원작 그대로) */
  const THEMES = [
    { id: "meadow", name: "푸른 들판", sky: ["#4fb0ff", "#d4f0ff"], part: null,
      pal: { top: "#62c84d", topD: "#3f9a3a", fill: "#a0703f", fillD: "#7e5430", speck: "#bd8c58", stone: "#a9b2bd", stoneD: "#76808c", brick: "#d0743f", brickD: "#93482a" } },
    { id: "forest", name: "깊은 숲", sky: ["#2c6a50", "#a9dcae"], part: "leaf",
      pal: { top: "#3f8f3a", topD: "#2a6a2e", fill: "#6b4a2e", fillD: "#4d3320", speck: "#8a6a44", stone: "#8f9a8f", stoneD: "#5f6c60", brick: "#a9683a", brickD: "#75441f" } },
    { id: "desert", name: "뜨거운 사막", sky: ["#ffa43a", "#ffe8ae"], part: "dust",
      pal: { top: "#f0cf7a", topD: "#d6a94c", fill: "#dcae5c", fillD: "#c1913f", speck: "#efc980", stone: "#c9a78a", stoneD: "#957a62", brick: "#c8693a", brickD: "#8a4020" } },
    { id: "cave", name: "반짝이는 동굴", sky: ["#0e0c24", "#2b2458"], part: "spark",
      pal: { top: "#7d7a9a", topD: "#55527a", fill: "#4b4868", fillD: "#37354f", speck: "#6c6990", stone: "#9a98b8", stoneD: "#6c6a8c", brick: "#6a5aa0", brickD: "#453a78" } },
    { id: "snow", name: "눈 덮인 설원", sky: ["#9dbbe9", "#f0f7ff"], part: "snow",
      pal: { top: "#f4fbff", topD: "#bfe0f5", fill: "#8bb4d6", fillD: "#6a96bd", speck: "#d6ecfb", stone: "#bcd6ea", stoneD: "#86a9c6", brick: "#7ea8d8", brickD: "#4f79ad" } },
    { id: "beach", name: "노을 해변", sky: ["#ff7a66", "#ffd9a0"], part: null,
      pal: { top: "#f6dca0", topD: "#d9b676", fill: "#e8c27c", fillD: "#c9a05a", speck: "#fbe8bd", stone: "#b8c0c8", stoneD: "#818c96", brick: "#d86a4a", brickD: "#9a3e2a" } },
    { id: "night", name: "별빛 마을의 밤", sky: ["#080c2c", "#2c326e"], part: "firefly",
      pal: { top: "#7a7f9e", topD: "#545a80", fill: "#3d4266", fillD: "#2c3050", speck: "#555b82", stone: "#8c92b4", stoneD: "#5c628a", brick: "#9a4a6a", brickD: "#6a2a48" } },
    { id: "sky", name: "구름 위 하늘", sky: ["#3d96ff", "#d6efff"], part: "cloudbit",
      pal: { top: "#ffffff", topD: "#cfe4f7", fill: "#e4f0fb", fillD: "#c4d9ee", speck: "#ffffff", stone: "#c8d8ee", stoneD: "#92a8c8", brick: "#7aa6e8", brickD: "#4e78bd" } },
    { id: "volcano", name: "불타는 화산", sky: ["#2a0707", "#d8350f"], part: "ember",
      pal: { top: "#3a2a2a", topD: "#1c1214", fill: "#2a1c1c", fillD: "#1c1214", speck: "#4a3434", stone: "#5a4848", stoneD: "#2c2222", brick: "#7a3020", brickD: "#44160e" } },
    { id: "dungeon", name: "어둠의 던전", sky: ["#0b0912", "#261d33"], part: "ember",
      pal: { top: "#7a7288", topD: "#4e4860", fill: "#3a3446", fillD: "#29242f", speck: "#4c4558", stone: "#837c92", stoneD: "#4e4860", brick: "#5e4a62", brickD: "#3a2c40" } },
  ];

  /* ----- 배경 레이어 (원작 코드) ----- */
  function layer(w, h, fn) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    fn(g);
    return c;
  }
  function wrapDraw(LW, x, wd, fn) {
    fn(x);
    if (x + wd > LW) fn(x - LW);
  }
  function cloud(g, x, y, s, col, a) {
    g.globalAlpha = a == null ? 1 : a;
    E(g, x, y, 30 * s, 12 * s, col);
    E(g, x - 18 * s, y + 3 * s, 18 * s, 9 * s, col);
    E(g, x + 20 * s, y + 3 * s, 20 * s, 10 * s, col);
    E(g, x + 4 * s, y - 8 * s, 16 * s, 10 * s, col);
    g.globalAlpha = 1;
  }
  function mountainRow(g, H, LW, base, hmin, hmax, wmin, wmax, col, rnd, snow) {
    let x = -wmin;
    while (x < LW) {
      const w = wmin + rnd() * (wmax - wmin);
      const h = hmin + rnd() * (hmax - hmin);
      wrapDraw(LW, x, w, (xx) => {
        PG(g, [xx, base, xx + w / 2, base - h, xx + w, base], col);
        if (snow)
          PG(g, [xx + w / 2 - w * 0.14, base - h + h * 0.22, xx + w / 2, base - h, xx + w / 2 + w * 0.14, base - h + h * 0.22, xx + w / 2, base - h + h * 0.14], snow);
      });
      x += w * 0.65;
    }
    R(g, 0, base - 1, LW, H - base + 1, col);
  }
  function pineShape(g, x, base, h, col, col2) {
    const w = h * 0.42;
    for (let i = 0; i < 4; i++) {
      const y0 = base - h * 0.25 - i * h * 0.2;
      const ww = w * (1 - i * 0.2);
      PG(g, [x - ww / 2, y0, x, y0 - h * 0.38, x + ww / 2, y0], i % 2 ? col2 : col);
    }
    R(g, x - 2, base - h * 0.25, 4, h * 0.25, "#3a2616");
  }
  function paintDungeonFar(g, LW, rnd, H) {
    R(g, 0, 0, LW, H, "#120e1a");
    for (let y = 0; y < H; y += 22)
      for (let x = (y / 22) % 2 ? 24 : 0; x < LW; x += 48) R(g, x + 1, y + 1, 46, 20, rnd() < 0.5 ? "#1c1626" : "#191422");
    for (let i = 0; i < 6; i++) {
      const x = (i * LW) / 6 + 40;
      g.fillStyle = "#0a0810";
      g.beginPath();
      g.moveTo(x, H);
      g.lineTo(x, 200);
      g.arc(x + 60, 200, 60, Math.PI, 0);
      g.lineTo(x + 120, H);
      g.fill();
    }
  }
  function paintDungeonNear(g, LW, rnd, H) {
    for (let i = 0; i < 8; i++) {
      const x = (i * LW) / 8 + rnd() * 40;
      R(g, x, 0, 46, H, "#241c30");
      R(g, x + 4, 0, 6, H, "#2e2440");
      for (let y = 20; y < H; y += 40) R(g, x, y, 46, 3, "#1a1424");
      g.globalAlpha = 0.18;
      const gr = g.createRadialGradient(x + 23, 210, 4, x + 23, 210, 90);
      gr.addColorStop(0, "#ffb050");
      gr.addColorStop(1, "rgba(255,150,60,0)");
      g.fillStyle = gr;
      g.fillRect(x - 70, 120, 186, 180);
      g.globalAlpha = 1;
      R(g, x + 18, 200, 10, 18, "#3a2a1a");
      E(g, x + 23, 194, 6, 9, "#ffb040");
      E(g, x + 23, 196, 3, 5, "#fff0a0");
    }
  }
  function paintFar(ti, H) {
    const rnd = mulberry32(11 + ti * 7);
    return layer(LAYER_W, H, (g) => {
      switch (ti) {
        case 0:
          mountainRow(g, H, LAYER_W, 330, 90, 170, 160, 300, "#9cc8e8", rnd, "#fff");
          for (let i = 0; i < 7; i++) cloud(g, rnd() * LAYER_W, 50 + rnd() * 130, 1 + rnd() * 0.8, "#fff", 0.9);
          break;
        case 1:
          for (let i = 0; i < 34; i++) pineShape(g, rnd() * LAYER_W, 400, 150 + rnd() * 130, "#1f5a43", "#277050");
          g.globalAlpha = 0.16;
          for (let i = 0; i < 5; i++) PG(g, [200 * i + 60, 0, 200 * i + 120, 0, 200 * i + 260, H, 200 * i + 120, H], "#fff6b0");
          g.globalAlpha = 1;
          break;
        case 2:
          E(g, 860, 110, 70, 70, "#fff0b8");
          E(g, 860, 110, 52, 52, "#fff9dc");
          for (let i = 0; i < 5; i++) {
            const x = (i * LAYER_W) / 5 + rnd() * 60;
            const w = 240 + rnd() * 120;
            wrapDraw(LAYER_W, x - w / 2, w, (xx) => {
              g.fillStyle = ["#e6b05c", "#e9bb6c"][i % 2];
              g.beginPath();
              g.ellipse(xx + w / 2, 380, w / 2, 70 + rnd() * 30, 0, Math.PI, 0);
              g.fill();
            });
          }
          R(g, 0, 378, LAYER_W, H, "#e6b05c");
          break;
        case 3:
          for (let i = 0; i < 26; i++) {
            const x = rnd() * LAYER_W;
            const w = 30 + rnd() * 50;
            const h = 60 + rnd() * 140;
            PG(g, [x - w / 2, 0, x + w / 2, 0, x, h], "#241f4c");
          }
          for (let i = 0; i < 20; i++) {
            const x = rnd() * LAYER_W;
            const w = 40 + rnd() * 70;
            const h = 50 + rnd() * 130;
            PG(g, [x - w / 2, H, x + w / 2, H, x, H - h], "#1b1740");
          }
          for (let i = 0; i < 60; i++) E(g, rnd() * LAYER_W, rnd() * H, 1 + rnd() * 1.5, 1 + rnd() * 1.5, "rgba(190,200,255,.6)");
          break;
        case 4:
          mountainRow(g, H, LAYER_W, 360, 120, 230, 200, 340, "#a9c4e6", rnd, "#ffffff");
          mountainRow(g, H, LAYER_W, 400, 70, 140, 150, 260, "#c7daf2", rnd, "#fff");
          for (let i = 0; i < 5; i++) cloud(g, rnd() * LAYER_W, 40 + rnd() * 110, 1 + rnd() * 0.7, "#fff", 0.8);
          break;
        case 5: {
          E(g, 300, 300, 80, 80, "#fff2c8");
          R(g, 0, 300, LAYER_W, H, "#2f78b0");
          g.save();
          g.beginPath();
          g.rect(0, 0, LAYER_W, 300);
          g.clip();
          E(g, 300, 300, 70, 70, "#fff4cf");
          g.restore();
          R(g, 0, 300, LAYER_W, 30, "#e8836a");
          for (let i = 0; i < 90; i++) R(g, rnd() * LAYER_W, 302 + rnd() * 160, 20 + rnd() * 34, 2, "rgba(255,230,190,.5)");
          for (let i = 0; i < 3; i++) {
            const x = rnd() * LAYER_W;
            E(g, x, 300, 50 + rnd() * 30, 16 + rnd() * 10, "#2a5f86");
          }
          for (let i = 0; i < 5; i++) cloud(g, rnd() * LAYER_W, 40 + rnd() * 100, 1 + rnd() * 0.6, "#ffd9c0", 0.8);
          break;
        }
        case 6:
          for (let i = 0; i < 60; i++) E(g, rnd() * LAYER_W, rnd() * 260, 0.8 + rnd() * 1.4, 0.8 + rnd() * 1.4, "rgba(255,255,255," + (0.4 + rnd() * 0.5) + ")");
          E(g, 980, 90, 34, 34, "#fff7d0");
          E(g, 992, 84, 30, 30, "#0b1036");
          {
            let x = 0;
            while (x < LAYER_W) {
              const w = 40 + rnd() * 60;
              const h = 90 + rnd() * 190;
              R(g, x, H - h - 60, w, h + 60, "#141a44");
              for (let wy = H - h - 48; wy < H - 70; wy += 22)
                for (let wx = x + 8; wx < x + w - 10; wx += 18) if (rnd() < 0.35) R(g, wx, wy, 8, 11, "#ffd870");
              x += w + 4;
            }
          }
          break;
        case 7:
          cloud(g, 160, 380, 3.4, "#fff", 0.55);
          cloud(g, 620, 420, 4, "#fff", 0.55);
          cloud(g, 1000, 370, 3, "#fff", 0.5);
          for (let i = 0; i < 5; i++) cloud(g, rnd() * LAYER_W, 60 + rnd() * 200, 1.2 + rnd() * 1.2, "#fff", 0.85);
          g.globalAlpha = 0.28;
          [["#ff6b6b", 130], ["#ffd36b", 118], ["#6bffa0", 106], ["#6bb6ff", 94]].forEach((a) => {
            g.strokeStyle = a[0];
            g.lineWidth = 12;
            g.beginPath();
            g.arc(760, 420, a[1] * 2.2, Math.PI * 1.1, Math.PI * 1.9);
            g.stroke();
          });
          g.globalAlpha = 1;
          break;
        case 9:
          paintDungeonFar(g, LAYER_W, rnd, H);
          break;
        case 8: {
          const vx = 420;
          PG(g, [vx - 250, H, vx - 40, 170, vx + 40, 170, vx + 250, H], "#2b0e0c");
          PG(g, [vx - 40, 170, vx - 10, 150, vx + 14, 160, vx + 40, 170, vx + 10, 182, vx - 20, 178], "#ff7a1a");
          g.globalAlpha = 0.75;
          for (let i = 0; i < 6; i++) E(g, vx + 10 + i * 14 - 30, 140 - i * 26, 22 + i * 8, 16 + i * 5, "#3a1612");
          g.globalAlpha = 1;
          PG(g, [vx - 8, 180, vx + 6, 180, vx + 40, H, vx - 26, H], "#ff5a14");
          PG(g, [vx + 520, H, vx + 640, 230, vx + 700, 260, vx + 840, H], "#2a0e0c");
          const vy = 1200;
          PG(g, [vy - 200, H, vy - 30, 210, vy + 30, 210, vy + 200, H], "#2b0e0c");
          PG(g, [vy - 30, 210, vy + 30, 210, vy + 4, 230], "#ff7a1a");
          break;
        }
      }
    });
  }
  function paintNear(ti, H) {
    const rnd = mulberry32(77 + ti * 13);
    return layer(LAYER_W, H, (g) => {
      switch (ti) {
        case 0: {
          let x = -100;
          while (x < LAYER_W) {
            const w = 220 + rnd() * 160;
            const h = 50 + rnd() * 70;
            wrapDraw(LAYER_W, x, w, (xx) => {
              g.fillStyle = rnd() < 0.5 ? "#6fc86b" : "#5ab559";
              g.beginPath();
              g.ellipse(xx + w / 2, H - 70, w / 2, h, 0, Math.PI, 0);
              g.fill();
            });
            x += w * 0.6;
          }
          R(g, 0, H - 70, LAYER_W, 70, "#5ab559");
          for (let i = 0; i < 40; i++) E(g, rnd() * LAYER_W, H - 70 - rnd() * 50, 2, 2, ["#ffe14a", "#fff", "#ff8aa8"][i % 3]);
          break;
        }
        case 1:
          for (let i = 0; i < 10; i++) {
            const x = rnd() * LAYER_W;
            const w = 26 + rnd() * 20;
            R(g, x, 0, w, H, "#33241a");
            R(g, x + 4, 0, 5, H, "#4a3626");
            for (let k = 0; k < 4; k++) E(g, x + w / 2 + (k - 1.5) * 28, 40 + rnd() * 40, 40 + rnd() * 20, 28, "#1d4f3a");
          }
          for (let i = 0; i < 40; i++) E(g, rnd() * LAYER_W, 60 + rnd() * 300, 2, 2, "rgba(220,255,120,.7)");
          break;
        case 2: {
          let x = 0;
          while (x < LAYER_W) {
            const w = 130 + rnd() * 130;
            const h = 120 + rnd() * 90;
            wrapDraw(LAYER_W, x, w, (xx) => {
              R(g, xx + 10, H - h - 60, w - 20, h + 60, "#c7703a");
              R(g, xx, H - h - 60, w, 18, "#d98650");
              R(g, xx + 10, H - h - 40, w - 20, 6, "#a9582c");
              R(g, xx + 10, H - h - 10, w - 20, 5, "#b0622f");
            });
            x += w + 110 + rnd() * 120;
          }
          break;
        }
        case 3:
          for (let i = 0; i < 22; i++) {
            const x = rnd() * LAYER_W;
            const h = 40 + rnd() * 100;
            const col = ["#46e6ff", "#ff6ad8", "#8aff7a"][i % 3];
            g.globalAlpha = 0.85;
            PG(g, [x - 9, H - 60, x, H - 60 - h, x + 9, H - 60], col);
            PG(g, [x + 6, H - 60, x + 14, H - 60 - h * 0.6, x + 22, H - 60], col);
            g.globalAlpha = 0.18;
            E(g, x, H - 60 - h * 0.4, 40, h * 0.7, col);
            g.globalAlpha = 1;
          }
          R(g, 0, H - 60, LAYER_W, 60, "#2a2650");
          break;
        case 4:
          for (let i = 0; i < 16; i++) pineShape(g, rnd() * LAYER_W, H - 50, 120 + rnd() * 100, "#2d6a8a", "#3b81a4");
          for (let i = 0; i < 16; i++) {
            const x = rnd() * LAYER_W;
            const h = 90 + rnd() * 60;
            PG(g, [x - 22, H - 50, x, H - 50 - h, x + 22, H - 50], "rgba(255,255,255,.9)");
          }
          R(g, 0, H - 50, LAYER_W, 50, "#e6f2fb");
          break;
        case 5:
          for (let i = 0; i < 7; i++) {
            const x = rnd() * LAYER_W;
            const h = 180 + rnd() * 90;
            g.strokeStyle = "#2a1a22";
            g.lineWidth = 8;
            g.beginPath();
            g.moveTo(x, H);
            g.quadraticCurveTo(x + 24, H - h * 0.6, x + 10, H - h);
            g.stroke();
            for (let k = 0; k < 6; k++) {
              g.beginPath();
              g.moveTo(x + 10, H - h);
              g.quadraticCurveTo(x + 10 + Math.cos(k * 1.05 + 3.4) * 50, H - h - 26 + Math.sin(k) * 8, x + 10 + Math.cos(k * 1.05 + 3.4) * 80, H - h + 22 + Math.sin(k * 1.05 + 3.4) * 10);
              g.lineWidth = 5;
              g.stroke();
            }
          }
          break;
        case 6: {
          let x = -20;
          while (x < LAYER_W) {
            const w = 100 + rnd() * 70;
            const h = 80 + rnd() * 80;
            wrapDraw(LAYER_W, x, w, (xx) => {
              R(g, xx, H - h - 50, w, h + 50, "#1c2056");
              PG(g, [xx - 8, H - h - 50, xx + w / 2, H - h - 95, xx + w + 8, H - h - 50], "#2a2f78");
              for (let wy = H - h - 30; wy < H - 80; wy += 34)
                for (let wx = xx + 14; wx < xx + w - 20; wx += 34) R(g, wx, wy, 16, 18, rnd() < 0.55 ? "#ffd05a" : "#2c3270");
            });
            x += w + 30 + rnd() * 90;
          }
          break;
        }
        case 7:
          for (let i = 0; i < 7; i++) {
            const x = rnd() * LAYER_W;
            const y = 210 + rnd() * 190;
            const w = 90 + rnd() * 100;
            E(g, x, y + 12, w / 2, 16, "#9a6b3c");
            PG(g, [x - w / 2, y + 8, x + w / 2, y + 8, x + w / 4, y + 50, x - w / 4, y + 50], "#8a5c33");
            E(g, x, y + 4, w / 2 + 4, 12, "#6fd05e");
            if (rnd() < 0.6) {
              R(g, x - 2, y - 30, 4, 30, "#6a4a2a");
              E(g, x, y - 34, 16, 14, "#3eae4a");
            }
          }
          break;
        case 8:
          for (let i = 0; i < 20; i++) {
            const x = rnd() * LAYER_W;
            const w = 30 + rnd() * 50;
            const h = 70 + rnd() * 180;
            PG(g, [x - w / 2, H, x - w * 0.12, H - h, x + w * 0.1, H - h + 10, x + w / 2, H], "#1d1214");
            g.globalAlpha = 0.45;
            PG(g, [x - w * 0.08, H - 30, x - w * 0.12, H - h, x, H - h + 6], "#ff6a1a");
            g.globalAlpha = 1;
          }
          R(g, 0, H - 24, LAYER_W, 24, "#1a0f10");
          break;
        case 9:
          paintDungeonNear(g, LAYER_W, rnd, H);
          break;
      }
    });
  }

  /* ----- 타일 (테마별) ----- */
  function mkTile(fn) {
    const c = document.createElement("canvas");
    c.width = c.height = TILE * 2;
    const g = c.getContext("2d");
    g.scale(2, 2);
    fn(g);
    return c;
  }
  function paw(g, x, y, s, col) {
    g.fillStyle = col;
    E(g, x, y + 3 * s, 5 * s, 4 * s, col);
    E(g, x - 5 * s, y - 2 * s, 2.2 * s, 2.8 * s, col);
    E(g, x - 1.8 * s, y - 5 * s, 2.2 * s, 2.8 * s, col);
    E(g, x + 1.8 * s, y - 5 * s, 2.2 * s, 2.8 * s, col);
    E(g, x + 5 * s, y - 2 * s, 2.2 * s, 2.8 * s, col);
  }
  const tileCache = {};
  function buildTiles(ti) {
    if (tileCache[ti]) return tileCache[ti];
    const th = THEMES[ti] || THEMES[0];
    const p = th.pal;
    const rnd = mulberry32(5 + ti);
    const o = {};
    o.fill = [0, 1].map((v) =>
      mkTile((g) => {
        R(g, 0, 0, TILE, TILE, p.fill);
        R(g, 0, TILE - 3, TILE, 3, p.fillD);
        for (let i = 0; i < 7; i++) R(g, rnd() * 28, rnd() * 26, 3 + rnd() * 3, 2 + rnd() * 2, p.speck);
        if (ti === 8) {
          g.globalAlpha = 0.8;
          for (let i = 0; i < 2; i++) R(g, 4 + rnd() * 20, 6 + rnd() * 18, 6 + rnd() * 6, 2, "#ff6a1a");
          g.globalAlpha = 1;
        }
        if (ti === 7) R(g, 0, TILE - 3, TILE, 3, "#cfe0f1");
      })
    );
    o.top = mkTile((g) => {
      R(g, 0, 0, TILE, TILE, p.fill);
      R(g, 0, TILE - 3, TILE, 3, p.fillD);
      for (let i = 0; i < 5; i++) R(g, rnd() * 28, 12 + rnd() * 16, 3 + rnd() * 3, 2 + rnd() * 2, p.speck);
      switch (ti) {
        case 0:
        case 1:
          R(g, 0, 0, TILE, 9, p.top);
          R(g, 0, 7, TILE, 3, p.topD);
          for (let i = 0; i < 8; i++) PG(g, [i * 4, 9, i * 4 + 2, 13 + (i % 3), i * 4 + 4, 9], p.top);
          break;
        case 2:
          R(g, 0, 0, TILE, 8, p.top);
          R(g, 0, 7, TILE, 2, p.topD);
          for (let i = 0; i < 4; i++) R(g, i * 8 + 2, 3, 5, 1, "#fbe3a0");
          break;
        case 3:
          R(g, 0, 0, TILE, 8, p.top);
          R(g, 0, 6, TILE, 3, p.topD);
          R(g, 5, 2, 6, 2, "#46e6ff");
          R(g, 20, 3, 5, 2, "#ff6ad8");
          break;
        case 4:
          R(g, 0, 0, TILE, 10, p.top);
          R(g, 0, 9, TILE, 2, p.topD);
          E(g, 6, 10, 6, 4, p.top);
          E(g, 18, 11, 7, 5, p.top);
          E(g, 28, 10, 5, 4, p.top);
          break;
        case 5:
          R(g, 0, 0, TILE, 8, p.top);
          R(g, 0, 7, TILE, 2, p.topD);
          for (let i = 0; i < 5; i++) E(g, 4 + i * 6, 4, 1.5, 1, "#fff8e0");
          break;
        case 6:
          R(g, 0, 0, TILE, 8, p.top);
          R(g, 0, 7, TILE, 2, p.topD);
          R(g, 15, 0, 1, 8, p.topD);
          R(g, 0, 3, TILE, 1, "#9aa0c4");
          break;
        case 7:
          E(g, 5, 6, 8, 6, "#fff");
          E(g, 15, 5, 9, 7, "#fff");
          E(g, 26, 6, 8, 6, "#fff");
          R(g, 0, 6, TILE, 6, "#fff");
          R(g, 0, 10, TILE, 3, "#d4e6f8");
          break;
        case 8:
          R(g, 0, 0, TILE, 8, p.top);
          R(g, 0, 7, TILE, 2, "#120b0c");
          R(g, 4, 3, 10, 2, "#ff7a1a");
          R(g, 20, 5, 7, 2, "#ff5a14");
          g.globalAlpha = 0.4;
          R(g, 0, 8, TILE, 3, "#ff5a14");
          g.globalAlpha = 1;
          break;
        case 9:
          R(g, 0, 0, TILE, 6, p.top);
          R(g, 0, 5, TILE, 2, p.topD);
          R(g, 10, 1, 8, 1, "#a49cb4");
          R(g, 15, 6, 1, 10, "#29242f");
          break;
      }
    });
    o.stone = mkTile((g) => {
      R(g, 0, 0, TILE, TILE, p.stone);
      R(g, 0, 0, TILE, 3, "rgba(255,255,255,.35)");
      R(g, 0, TILE - 4, TILE, 4, p.stoneD);
      R(g, TILE - 4, 0, 4, TILE, p.stoneD);
      R(g, 4, 4, TILE - 12, TILE - 12, "rgba(255,255,255,.12)");
      g.strokeStyle = "rgba(0,0,0,.35)";
      g.lineWidth = 1.5;
      g.strokeRect(0.75, 0.75, TILE - 1.5, TILE - 1.5);
      if (ti === 8) R(g, 6, 12, 12, 2, "#ff7a1a");
    });
    o.brick = mkTile((g) => {
      R(g, 0, 0, TILE, TILE, p.brick);
      g.fillStyle = p.brickD;
      g.fillRect(0, 10, TILE, 2);
      g.fillRect(0, 21, TILE, 2);
      g.fillRect(0, 31, TILE, 1);
      g.fillRect(15, 0, 2, 10);
      g.fillRect(7, 12, 2, 9);
      g.fillRect(23, 12, 2, 9);
      g.fillRect(15, 23, 2, 9);
      R(g, 0, 0, TILE, 2, "rgba(255,255,255,.3)");
      g.strokeStyle = "rgba(0,0,0,.4)";
      g.lineWidth = 1.5;
      g.strokeRect(0.75, 0.75, TILE - 1.5, TILE - 1.5);
    });
    o.q = mkTile((g) => {
      R(g, 0, 0, TILE, TILE, "#ffc933");
      R(g, 0, 0, TILE, 3, "#ffe68a");
      R(g, 0, TILE - 4, TILE, 4, "#d99a12");
      R(g, TILE - 4, 0, 4, TILE, "#d99a12");
      g.strokeStyle = "#8a5a00";
      g.lineWidth = 2;
      g.strokeRect(1, 1, TILE - 2, TILE - 2);
      paw(g, 16, 17, 1.15, "#8a5200");
      R(g, 3, 3, 3, 3, "#8a5a00");
      R(g, TILE - 6, 3, 3, 3, "#8a5a00");
      R(g, 3, TILE - 6, 3, 3, "#8a5a00");
      R(g, TILE - 6, TILE - 6, 3, 3, "#8a5a00");
    });
    o.spike = mkTile((g) => {
      R(g, 0, 0, TILE, TILE, p.fill);
      R(g, 0, 10, TILE, 4, "#4a4458");
      for (let i = 0; i < 4; i++) {
        PG(g, [i * 8, 12, i * 8 + 4, 0, i * 8 + 8, 12], "#d8d4e4");
        PG(g, [i * 8 + 4, 12, i * 8 + 4, 0, i * 8 + 8, 12], "#9a96aa");
      }
    });
    o.used = mkTile((g) => {
      R(g, 0, 0, TILE, TILE, "#9a8c78");
      R(g, 0, TILE - 4, TILE, 4, "#6e6250");
      R(g, TILE - 4, 0, 4, TILE, "#6e6250");
      g.strokeStyle = "#4a4234";
      g.lineWidth = 2;
      g.strokeRect(1, 1, TILE - 2, TILE - 2);
      paw(g, 16, 17, 1.1, "#7c6f5b");
    });
    tileCache[ti] = o;
    return o;
  }

  /* ----- 캐릭터 (원작 그대로) ----- */
  function drawChar(c, kind, x, y, dir, bob) {
    if (kind === "poodle") {
      const cream = "#8b5a2b", ear = "#6e4220";
      c.fillStyle = cream;
      c.fillRect(x + 8, y + 16 + bob, 14, 12);
      c.beginPath();
      c.ellipse(x + 15, y + 10 + bob, 12, 11, 0, 0, TAU);
      c.fill();
      c.beginPath();
      c.ellipse(x + 10, y + 4 + bob, 6, 6, 0, 0, TAU);
      c.ellipse(x + 20, y + 4 + bob, 6, 6, 0, 0, TAU);
      c.fill();
      c.fillStyle = ear;
      c.beginPath();
      c.ellipse(x + (dir > 0 ? 3 : 27), y + 12 + bob, 5, 8, 0, 0, TAU);
      c.fill();
      c.fillStyle = cream;
      c.fillRect(x + 8, y + 26 + bob, 6, 8);
      c.fillRect(x + 16, y + 26 + bob, 6, 8);
      c.fillStyle = "#5c3a1c";
      c.fillRect(x + 8, y + 32 + bob, 6, 3);
      c.fillRect(x + 16, y + 32 + bob, 6, 3);
      c.beginPath();
      c.ellipse(x + (dir > 0 ? 26 : 4), y + 22 + bob, 3, 4, 0, 0, TAU);
      c.fill();
      c.fillStyle = "#fff";
      c.beginPath();
      c.arc(x + 12 + dir * 2, y + 10 + bob, 3.2, 0, TAU);
      c.arc(x + 19 + dir * 2, y + 10 + bob, 3.2, 0, TAU);
      c.fill();
      c.fillStyle = "#1a1a1a";
      c.beginPath();
      c.arc(x + 13 + dir * 3, y + 10 + bob, 1.4, 0, TAU);
      c.arc(x + 20 + dir * 3, y + 10 + bob, 1.4, 0, TAU);
      c.fill();
      c.fillStyle = "#2a1810";
      c.beginPath();
      c.ellipse(x + 15 + dir * 4, y + 14 + bob, 3.2, 2.2, 0, 0, TAU);
      c.fill();
    } else {
      c.fillStyle = "#c9863a";
      c.beginPath();
      c.ellipse(x + 16, y + 15 + bob, 15, 11, 0, 0, TAU);
      c.fill();
      c.fillStyle = "#e8b86a";
      c.beginPath();
      c.ellipse(x + 16, y + 18 + bob, 10, 6, 0, 0, TAU);
      c.fill();
      c.fillStyle = "#c9863a";
      c.beginPath();
      c.ellipse(x + 16 + dir * 8, y + 10 + bob, 8, 7, 0, 0, TAU);
      c.fill();
      c.fillStyle = "#a86a28";
      c.beginPath();
      c.ellipse(x + 16 - dir * 10, y + 8 + bob, 4, 5, 0, 0, TAU);
      c.ellipse(x + 16 + dir * 12, y + 8 + bob, 4, 5, 0, 0, TAU);
      c.fill();
      c.fillStyle = "#fff";
      c.beginPath();
      c.arc(x + 14 + dir * 4, y + 9 + bob, 2.6, 0, TAU);
      c.arc(x + 20 + dir * 4, y + 9 + bob, 2.6, 0, TAU);
      c.fill();
      c.fillStyle = "#1a1a1a";
      c.beginPath();
      c.arc(x + 15 + dir * 5, y + 9 + bob, 1.2, 0, TAU);
      c.arc(x + 21 + dir * 5, y + 9 + bob, 1.2, 0, TAU);
      c.fill();
      c.fillStyle = "#3e2723";
      c.beginPath();
      c.ellipse(x + 17 + dir * 7, y + 12 + bob, 2.4, 1.8, 0, 0, TAU);
      c.fill();
      c.fillStyle = "#f5c6c6";
      c.beginPath();
      c.ellipse(x + 12 + dir * 3, y + 13 + bob, 2.2, 1.4, 0, 0, TAU);
      c.ellipse(x + 22 + dir * 3, y + 13 + bob, 2.2, 1.4, 0, 0, TAU);
      c.fill();
    }
  }
  function drawBonePic(c, x, y, r, s) {
    c.save();
    c.translate(x, y);
    c.rotate(r);
    c.scale(s, s);
    R(c, -9, -2.5, 18, 5, "#f6eedb");
    E(c, -9, -3, 3.4, 3.4, "#f6eedb");
    E(c, -9, 3, 3.4, 3.4, "#f6eedb");
    E(c, 9, -3, 3.4, 3.4, "#f6eedb");
    E(c, 9, 3, 3.4, 3.4, "#f6eedb");
    c.restore();
  }
  function drawKibble(c, x, y, sc, spin) {
    const w = Math.abs(Math.cos(spin)) * 7 + 1.2;
    c.save();
    c.translate(x, y);
    c.scale(sc, sc);
    E(c, 0, 0, w, 8, "#a8602a");
    E(c, 0, 0, Math.max(w - 1.6, 0.5), 6.4, "#e29a4a");
    E(c, -w * 0.2, -2.5, Math.max(w * 0.35, 0.3), 2.2, "#ffd9a0");
    c.restore();
  }
  function drawBowl(c, x, y, s) {
    c.save();
    c.translate(x, y);
    c.scale(s, s);
    c.fillStyle = "#e8503a";
    c.beginPath();
    c.moveTo(-13, -2);
    c.lineTo(13, -2);
    c.lineTo(9, 10);
    c.lineTo(-9, 10);
    c.closePath();
    c.fill();
    R(c, -14, -4, 28, 3, "#ff7a60");
    for (let i = 0; i < 6; i++) E(c, -9 + i * 3.6, -5 - (i % 2) * 2, 3.2, 3.2, "#d08a3a");
    E(c, 0, -9, 3.2, 3.2, "#e29a4a");
    c.restore();
  }

  /* ------------------------------------------------------------------ 레벨 */
  function parseRows(rows) {
    const h = rows.length;
    const w = rows[0] ? rows[0].length : 0;
    return { w: w, h: h, grid: rows.map((r) => r.split("")) };
  }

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
      this.fallers = [];
      this.firebars = [];
      this.dashPads = [];
      for (let y = 0; y < this.h; y++) {
        for (let x = 0; x < this.w; x++) {
          const c = this.grid[y][x];
          if (c === "S") this.spawn = { cx: x, cy: y };
          else if (c === "G") this.goal = { cx: x, cy: y };
          else if (c === "E") this.enemies.push(makeEnemy(x, y));
          else if (c === "C") this.coinList.push({ cx: x, cy: y, taken: false });
          else if (c === "F")
            this.fallers.push({ cx: x, cy: y, state: "idle", t: 0, yOff: 0, vy: 0, seed: (x * 37 + y) % 7 });
          else if (c === "V") this.dashPads.push({ cx: x, cy: y, cd: 0, flash: 0 });
          else if (c === "R")
            this.firebars.push({ cx: x, cy: y, ang: ((x * 1.7 + y * 0.9) % 6.28), speed: 1.9, len: TILE * 1.7 });
        }
      }
      if (!this.spawn) this.spawn = { cx: 1, cy: Math.max(0, this.h - 2) };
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
      t: Math.random() * 6,
      push: 0,
    };
  }

  /* ------------------------------------------------------------------ 게임 */
  class Game {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.opts = opts || {};
      this.kind = this.opts.character === "guinea" ? "guinea" : "poodle";
      this.theme = clamp(parseInt(this.opts.theme, 10) || 0, 0, THEMES.length - 1);
      this.running = false;
      this.paused = false;
      this.raf = 0;
      this.last = 0;
      this.keys = { left: false, right: false, jump: false };
      this.jumpHeld = false;
      this.particles = [];
      this.bones = [];
      this.gusts = [];
      this.ms = 0;
      this.coins = 0;
      this.stomps = 0;
      this.dead = false;
      this.won = false;
      this.time = 0;
      this.shake = 0;
      this.camX = 0;
      this.camY = 0;
      this.cd = { poodle: 0, guinea: 0 };
      this.puff = 0;
      this.boostT = 0;
      this.amb = [];
      for (let i = 0; i < 44; i++) this.amb.push({ x: Math.random(), y: Math.random(), s: Math.random(), v: Math.random() });
      this.resize();
    }

    setTheme(ti) {
      this.theme = clamp(parseInt(ti, 10) || 0, 0, THEMES.length - 1);
      this.layers = { far: paintFar(this.theme, LAYER_H), near: paintNear(this.theme, LAYER_H) };
      this.tiles = buildTiles(this.theme);
    }

    load(mapRows, character, theme) {
      if (character) this.kind = character === "guinea" ? "guinea" : "poodle";
      if (theme != null) this.setTheme(theme);
      else if (!this.layers) this.setTheme(this.theme);
      this.level = new Level(mapRows);
      this.tiles = buildTiles(this.theme);
      const s = this.level.spawn;
      const k = KIND[this.kind];
      this.player = {
        kind: this.kind,
        w: k.w,
        h: k.h,
        x: s.cx * TILE + (TILE - k.w) / 2,
        y: (s.cy + 1) * TILE - k.h,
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
      this.bones = [];
      this.gusts = [];
      this.puff = 0;
      this.boostT = 0;
      this.cd = { poodle: 0, guinea: 0 };
      this.camX = 0;
      this.camY = 0;
      this.followCam(1);
      this.resize();
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const cssW = Math.max(160, rect.width || this.canvas.clientWidth || 320);
      const cssH = Math.max(140, rect.height || this.canvas.clientHeight || 240);
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      this.dpr = dpr;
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
      if (on && !this.keys.jump) this.player.buffer = P.BUFFER;
      if (!on && this.keys.jump) this.jumpHeld = false;
      this.keys.jump = !!on;
    }

    /* ----- 교대 ----- */
    swap() {
      if (!this.player || this.dead || this.won) return false;
      const p = this.player;
      const nk = p.kind === "poodle" ? "guinea" : "poodle";
      const k = KIND[nk];
      const bottom = p.y + p.h;
      p.kind = nk;
      p.w = k.w;
      p.h = k.h;
      p.x = clamp(p.x + (KIND[p.kind === "poodle" ? "guinea" : "poodle"].w - k.w) / 2, 0, this.level.w * TILE - k.w);
      p.y = bottom - k.h;
      this.kind = nk;
      this.puff = 0;
      Sfx.swap();
      this.burst(p.x + p.w / 2, p.y + p.h / 2, "#ffe9a8", 14, 170);
      return true;
    }

    /* ----- 스킬 ----- */
    useSkill() {
      const p = this.player;
      if (!p || this.dead || this.won) return false;
      const kind = p.kind;
      if (this.cd[kind] > 0) return false;
      if (kind === "poodle") {
        if (this.bones.filter((b) => b.life > 0).length >= 3) return false;
        this.bones.push({
          x: p.x + p.w / 2 + p.face * 10,
          y: p.y + p.h * 0.45,
          vx: p.face * 340 + p.vx * 0.3,
          vy: -150,
          rot: 0,
          life: 2.6,
        });
        this.cd.poodle = SKILLS.poodle.cd / 60;
        Sfx.bone();
        return true;
      }
      if (this.puff > 0) return false;
      this.puff = 16 / 60;
      this.cd.guinea = SKILLS.guinea.cd / 60;
      Sfx.skill();
      return true;
    }

    releaseGust() {
      const p = this.player;
      this.gusts.push({
        x: p.x + p.w / 2 + p.face * 14,
        y: p.y - 8,
        dir: p.face,
        life: 26 / 60,
        w: 56,
        h: 58,
      });
      this.burst(p.x + p.w / 2 + p.face * 20, p.y + p.h / 2, "#ffffff", 10, 130);
      Sfx.gust();
    }

    /* ---------------------------------------------------------- 물리 */
    update(dt) {
      this.time += dt;
      if (this.dead || this.won) {
        this.updateParticles(dt);
        this.shake *= 0.9;
        this.updateBones(dt);
        return;
      }
      const p = this.player;
      const k = KIND[p.kind];
      this.ms = Math.round(this.time * 1000);
      this.cd.poodle = Math.max(0, this.cd.poodle - dt);
      this.cd.guinea = Math.max(0, this.cd.guinea - dt);

      if (this.puff > 0) {
        this.puff -= dt;
        if (this.puff <= 0) {
          this.puff = 0;
          this.releaseGust();
        }
      }

      const dir = (this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0);
      const acc = p.onGround ? k.acc : P.AIR_ACC;
      if (this.boostT > 0) {
        this.boostT -= dt;
      } else if (dir !== 0) {
        p.vx += dir * acc * dt;
        p.face = dir;
        if (Math.abs(p.vx) > k.run) p.vx = k.run * Math.sign(p.vx);
      } else {
        const f = (p.onGround ? P.FRIC : P.FRIC * 0.35) * dt;
        if (Math.abs(p.vx) <= f) p.vx = 0;
        else p.vx -= f * Math.sign(p.vx);
      }

      p.buffer = Math.max(0, p.buffer - dt);
      p.coyote = Math.max(0, p.coyote - dt);
      if (p.buffer > 0 && (p.onGround || p.coyote > 0)) {
        p.vy = k.jump;
        p.onGround = false;
        p.coyote = 0;
        p.buffer = 0;
        this.jumpHeld = true;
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
        this.burst(p.x + p.w / 2, p.y + p.h, "#ffffffaa", 3, 40);
      }
      if (wasGround && !p.onGround && p.vy >= 0 && p.coyote === 0 && !this.jumpHeld) p.coyote = P.COYOTE;

      p.anim += Math.abs(p.vx) * dt * 0.09;

      if (p.y > this.level.h * TILE + 120) this.die("fall");
      this.checkHazards();
      this.updateGimmicks(dt);
      this.updateEnemies(dt);
      this.updateBones(dt);
      this.updateGusts(dt);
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
          if (p.x + p.w / 2 < cellX + TILE / 2) p.x = cellX - p.w;
          else p.x = cellX + TILE;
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
        if (aheadSolid || !groundAhead || Math.abs(nx - e.homeX) > 78) e.dir *= -1;
        else e.x = nx;

        const p = this.player;
        if (p.x < e.x + e.w && p.x + p.w > e.x && p.y < e.y + e.h && p.y + p.h > e.y) {
          const fromTop = p.vy > 40 && p.y + p.h - e.y <= 22;
          if (fromTop) this.killEnemy(e, "stomp");
          else this.die("enemy");
        }
      }
    }

    killEnemy(e, how) {
      if (e.dead) return;
      e.dead = true;
      if (how === "stomp") {
        this.stomps++;
        const p = this.player;
        p.vy = -430;
        this.jumpHeld = true;
        Sfx.stomp();
        this.shake = 4;
      }
      this.burst(e.x + e.w / 2, e.y + 8, "#9aa7c7", 9, 150);
    }

    updateBones(dt) {
      const lv = this.level;
      for (const b of this.bones) {
        if (b.life <= 0) continue;
        b.life -= dt;
        b.vy += 1500 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.rot += dt * 12;
        const cx = Math.floor((b.x + 4) / TILE);
        const cy = Math.floor((b.y + 4) / TILE);
        const cyFeet = Math.floor((b.y + 8) / TILE);
        if (isSolid(lv.ch(cx, cyFeet)) && b.vy > 0) {
          b.vy = -Math.abs(b.vy) * 0.42;
          b.y = cyFeet * TILE - 8;
          if (Math.abs(b.vy) < 90) b.life = Math.min(b.life, 0.25);
        }
        if (isSolid(lv.ch(cx, cy))) {
          b.life = 0;
          this.burst(b.x, b.y, "#d9c9a8", 6, 90);
        }
        for (const e of lv.enemies) {
          if (e.dead) continue;
          if (b.x > e.x - 6 && b.x < e.x + e.w + 6 && b.y > e.y - 6 && b.y < e.y + e.h + 6) {
            this.killEnemy(e, "bone");
            b.life = 0;
            this.bones.pop;
            break;
          }
        }
      }
      this.bones = this.bones.filter((b) => b.life > 0);
    }

    updateGusts(dt) {
      const lv = this.level;
      for (const g of this.gusts) {
        if (g.life <= 0) continue;
        g.life -= dt;
        g.x += g.dir * 210 * dt;
        for (const e of lv.enemies) {
          if (e.dead) continue;
          if (e.x + e.w > g.x - g.w / 2 && e.x < g.x + g.w / 2 && Math.abs(e.y + e.h / 2 - (g.y + g.h / 2)) < g.h) {
            this.killEnemy(e, "gust");
          }
        }
      }
      this.gusts = this.gusts.filter((g) => g.life > 0);
    }

    updateGimmicks(dt) {
      const p = this.player;
      const lv = this.level;

      // 1) 무너지는 발판: 밟고 0.8초 뒤 떨어진다
      for (const f of lv.fallers) {
        const fx = f.cx * TILE;
        const fy = f.cy * TILE;
        if (f.state === "idle") {
          const onIt = p.onGround && Math.abs(p.y + p.h - fy) < 6 && p.x + p.w > fx + 2 && p.x < fx + TILE - 2;
          if (onIt) {
            f.state = "shake";
            f.t = 0;
            Sfx.box();
          }
        } else if (f.state === "shake") {
          f.t += dt;
          if (f.t >= FALL_DELAY) {
            f.state = "fall";
            f.vy = 30;
            lv.set(f.cx, f.cy, ".");
            this.burst(fx + TILE / 2, fy + TILE / 2, "#9a8c78", 8, 120);
          }
        } else if (f.state === "fall") {
          f.vy += 1200 * dt;
          f.yOff += f.vy * dt;
          if (f.yOff > 24 * TILE) f.state = "gone";
        }
      }

      // 2) 가속 대시 패드
      for (const d of lv.dashPads) {
        d.cd = Math.max(0, d.cd - dt);
        d.flash = Math.max(0, d.flash - dt * 3);
        const dx = d.cx * TILE;
        const dy = d.cy * TILE;
        if (p.x < dx + TILE && p.x + p.w > dx && p.y < dy + TILE && p.y + p.h > dy && d.cd <= 0) {
          const dir = p.face || 1;
          p.vx = dir * DASH_SPEED;
          p.face = dir;
          this.boostT = 0.4;
          d.cd = 0.55;
          d.flash = 1;
          Sfx.pad();
          this.burst(dx + TILE / 2, dy + TILE / 2, "#7de3ff", 8, 170);
        }
      }

      // 3) 회전 파이어바
      for (const fb of lv.firebars) {
        fb.ang += fb.speed * dt;
        const cxp = fb.cx * TILE + TILE / 2;
        const cyp = fb.cy * TILE + TILE / 2;
        const tx = cxp + Math.cos(fb.ang) * fb.len;
        const ty = cyp + Math.sin(fb.ang) * fb.len;
        const pcx = p.x + p.w / 2;
        const pcy = p.y + p.h / 2;
        if (segDist(pcx, pcy, cxp, cyp, tx, ty) < 15) this.die("fire");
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
        if (this.opts.onWin) this.opts.onWin({ ms: Math.max(1, this.ms), coins: this.coins, stomps: this.stomps });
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
      if (this.vh >= worldH) targetY = worldH - this.vh;
      else targetY = clamp(p.y + p.h / 2 - this.vh * 0.58, 0, worldH - this.vh);
      const k = dt >= 1 ? 1 : Math.min(1, dt * 9);
      this.camX += (targetX - this.camX) * k;
      this.camY += (targetY - this.camY) * k;
    }

    burst(x, y, color, n, sp) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = sp * (0.4 + Math.random() * 0.8);
        this.particles.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40, life: 0.4 + Math.random() * 0.5, max: 0.9, color: color, r: 2 + Math.random() * 3 });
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
      if (!this.level) return;
      const lv = this.level;
      const th = THEMES[this.theme] || THEMES[0];
      const worldH = lv.h * TILE;

      // 하늘
      const g = ctx.createLinearGradient(0, this.camY - 60, 0, this.camY + this.vh + 60);
      g.addColorStop(0, th.sky[0]);
      g.addColorStop(1, th.sky[1]);
      ctx.fillStyle = g;
      ctx.fillRect(this.camX - 40, this.camY - 120, this.vw + 80, this.vh + 240);

      // 원경/근경 (원작 레이어, 바닥에 맞춰 그림)
      if (this.layers) {
        const baseY = worldH - LAYER_H + (this.vh >= worldH ? this.vh - worldH : 0);
        const o1 = -((this.camX * 0.16) % LAYER_W);
        const o2 = -((this.camX * 0.42) % LAYER_W);
        for (let k = 0; k < 2; k++) ctx.drawImage(this.layers.far, Math.round(o1) + LAYER_W * k, baseY);
        for (let k = 0; k < 2; k++) ctx.drawImage(this.layers.near, Math.round(o2) + LAYER_W * k, baseY);
      }
      if (this.theme === 8) {
        ctx.globalAlpha = 0.14 + Math.sin(this.time * 3) * 0.04;
        ctx.fillStyle = "#ff4a10";
        ctx.fillRect(this.camX - 40, this.camY - 120, this.vw + 80, this.vh + 240);
        ctx.globalAlpha = 1;
      }

      const x0 = Math.max(0, Math.floor(this.camX / TILE) - 1);
      const x1 = Math.min(lv.w - 1, Math.ceil((this.camX + this.vw) / TILE) + 1);
      const y0 = Math.max(0, Math.floor(this.camY / TILE) - 1);
      const y1 = Math.min(lv.h - 1, Math.ceil((this.camY + this.vh) / TILE) + 1);
      const tc = this.tiles || buildTiles(this.theme);

      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const c = lv.ch(cx, cy);
          if (c === "." || c === "S") continue;
          const px = cx * TILE;
          const py = cy * TILE;
          if (c === "#") {
            const above = lv.ch(cx, cy - 1);
            const img = cy === 0 || above === "." ? tc.top : tc.fill[(cx + cy) & 1];
            ctx.drawImage(img, px, py, TILE, TILE);
          } else if (c === "D") {
            ctx.drawImage(tc.fill[(cx + cy) & 1], px, py, TILE, TILE);
          } else if (c === "B") {
            ctx.drawImage(tc.brick, px, py, TILE, TILE);
          } else if (c === "^") {
            ctx.drawImage(tc.spike, px, py, TILE, TILE);
          } else if (c === "J") {
            this.drawPad(ctx, px, py, th);
          } else if (c === "G") {
            this.drawFlag(ctx, px, py, lv, cx, cy);
          } else if (c === "C") {
            drawKibble(ctx, px + TILE / 2, py + TILE / 2 + Math.sin(this.time * 3 + cx * 0.5) * 2.5, 1.5, this.time * 6 + cx * 0.4);
          }
        }
      }

      // 무너지는 발판
      for (const f of lv.fallers) {
        if (f.state === "gone") continue;
        const sh = f.state === "shake" ? Math.sin(f.t * 55) * 1.8 : 0;
        ctx.globalAlpha = f.yOff > 40 ? Math.max(0.12, 1 - f.yOff / (8 * TILE)) : 1;
        this.drawFallPlate(ctx, f.cx * TILE, f.cy * TILE + f.yOff + sh, th);
        ctx.globalAlpha = 1;
      }
      // 가속 대시 패드
      for (const d of lv.dashPads) this.drawDashPad(ctx, d.cx * TILE, d.cy * TILE, th, d);
      // 회전 파이어바
      for (const fb of lv.firebars) this.drawFirebar(ctx, fb, th);

      for (const e of lv.enemies) if (!e.dead) this.drawEnemy(ctx, e);
      // 뼈다귀 / 바람
      for (const b of this.bones) drawBonePic(ctx, b.x, b.y, b.rot, 1.35);
      for (const gu of this.gusts) {
        const a = gu.life / (26 / 60);
        ctx.save();
        ctx.globalAlpha = 0.55 * a + 0.1;
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 4;
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          const yy = gu.y + 8 + i * 20;
          ctx.moveTo(gu.x - gu.dir * 22, yy);
          ctx.quadraticCurveTo(gu.x, yy - 8, gu.x + gu.dir * 20, yy + Math.sin(this.time * 8 + i) * 5);
          ctx.stroke();
        }
        ctx.restore();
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
      this.drawAmbient(ctx, th);
    }

    drawPad(ctx, px, py, th) {
      ctx.fillStyle = "#f6d34a";
      ctx.beginPath();
      ctx.moveTo(px + 2, py + 14);
      ctx.lineTo(px + TILE - 2, py + 14);
      ctx.lineTo(px + TILE - 4, py + TILE - 2);
      ctx.lineTo(px + 4, py + TILE - 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#ffe98c";
      ctx.fillRect(px + 5, py + 16, TILE - 10, 6);
      ctx.strokeStyle = "#c9a422";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px + 2, py + 14);
      ctx.lineTo(px + TILE - 2, py + 14);
      ctx.lineTo(px + TILE - 4, py + TILE - 2);
      ctx.lineTo(px + 4, py + TILE - 2);
      ctx.closePath();
      ctx.stroke();
      ctx.strokeStyle = "#8f7413";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(px + 12, py + 10);
      ctx.lineTo(px + 16, py + 3);
      ctx.lineTo(px + 20, py + 10);
      ctx.stroke();
    }

    /* --- 신규 기믹 그리기 --- */
    drawFallPlate(ctx, px, py, th) {
      R(ctx, px + 1, py + 1, TILE - 2, TILE - 2, "#b9a98a");
      R(ctx, px + 1, py + 1, TILE - 2, 5, "#d8cbae");
      R(ctx, px + 1, py + TILE - 7, TILE - 2, 6, "#8f8068");
      ctx.strokeStyle = "#7d6f58";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px + 9, py + 2);
      ctx.lineTo(px + 14, py + 12);
      ctx.lineTo(px + 8, py + 20);
      ctx.moveTo(px + 22, py + 4);
      ctx.lineTo(px + 19, py + 15);
      ctx.lineTo(px + 25, py + 26);
      ctx.stroke();
      ctx.strokeStyle = "rgba(0,0,0,.35)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 1.5, py + 1.5, TILE - 3, TILE - 3);
    }

    drawDashPad(ctx, px, py, th, d) {
      const f = d ? d.flash : 0;
      ctx.fillStyle = f > 0 ? "#bff0ff" : "#3fb6e8";
      ctx.beginPath();
      ctx.moveTo(px + 2, py + TILE - 6);
      ctx.lineTo(px + TILE - 2, py + TILE - 6);
      ctx.lineTo(px + TILE - 2, py + TILE - 12);
      ctx.lineTo(px + 2, py + TILE - 12);
      ctx.closePath();
      ctx.fill();
      R(ctx, px + 2, py + TILE - 8, TILE - 4, 4, "#1d7fa8");
      // 화살표
      ctx.fillStyle = f > 0 ? "#ffffff" : "#e8fbff";
      for (let i = 0; i < 2; i++) {
        const ax = px + 7 + i * 11;
        ctx.beginPath();
        ctx.moveTo(ax, py + 8);
        ctx.lineTo(ax + 7, py + TILE - 14);
        ctx.lineTo(ax + 7, py + TILE - 17);
        ctx.lineTo(ax, py + TILE - 20);
        ctx.lineTo(ax - 7, py + TILE - 17);
        ctx.lineTo(ax - 7, py + TILE - 14);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = "rgba(0,0,0,.25)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 2.5, py + TILE - 21, TILE - 5, 16);
    }

    drawFirebar(ctx, fb, th) {
      const cxp = fb.cx * TILE + TILE / 2;
      const cyp = fb.cy * TILE + TILE / 2;
      const tx = cxp + Math.cos(fb.ang) * fb.len;
      const ty = cyp + Math.sin(fb.ang) * fb.len;
      // 축
      E(ctx, cxp, cyp, 7, 7, "#3a3446");
      E(ctx, cxp, cyp, 4.5, 4.5, "#8a8296");
      E(ctx, cxp, cyp, 2, 2, "#ffd08a");
      // 막대
      ctx.strokeStyle = "#5a5468";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(cxp, cyp);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      // 불꽃
      const n = 5;
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const bx = cxp + (tx - cxp) * t;
        const by = cyp + (ty - cyp) * t;
        const r = 6 + Math.sin(this.time * 14 + i * 1.7) * 1.6;
        ctx.globalAlpha = 0.35;
        E(ctx, bx, by, r * 1.7, r * 1.7, "rgba(255,120,30,.55)");
        ctx.globalAlpha = 1;
        E(ctx, bx, by, r, r, "#ff7a1a");
        E(ctx, bx, by - 1.5, r * 0.55, r * 0.55, "#ffe9a0");
      }
      E(ctx, cxp, cyp, 3, 3, "#ff7a1a");
    }

    drawFlag(ctx, px, py, lv, cx, cy) {      // 원작 엔딩의 깃발 + 사료 그릇
      const baseX = px + TILE / 2;
      const baseY = py + TILE;
      R(ctx, baseX - 2, baseY - 5 * TILE, 4, 5 * TILE, "#e8e8f0");
      R(ctx, baseX - 2, baseY - 5 * TILE, 2, 5 * TILE, "#ffffff");
      E(ctx, baseX, baseY - 5 * TILE - 4, 5, 5, "#ffd54a");
      const fl = Math.sin(this.time * 3) * 3;
      PG(ctx, [baseX + 2, baseY - 5 * TILE + 6, baseX + 34, baseY - 5 * TILE + 18 + fl, baseX + 2, baseY - 5 * TILE + 30], "#ff5a5a");
      E(ctx, baseX + 14, baseY - 5 * TILE + 18, 5, 4, "#fff");
      drawBowl(ctx, baseX, baseY - 6, 0.8);
    }

    drawEnemy(ctx, e) {
      const bob = Math.sin(e.t * 8) * 1.5;
      ctx.save();
      ctx.translate(e.x + e.w / 2, e.y + e.h / 2 + bob);
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = "#000";
      ctx.beginPath();
      ctx.ellipse(0, e.h / 2 - 1, e.w / 2, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#4a5570";
      ctx.beginPath();
      ctx.ellipse(0, 2, e.w / 2, e.h / 2 - 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#5d6b8c";
      ctx.beginPath();
      ctx.ellipse(0, -1, e.w / 2 - 3, e.h / 2 - 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#8de3ff";
      ctx.beginPath();
      ctx.arc(0, -5, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#bff4ff";
      ctx.beginPath();
      ctx.arc(-5, 0, 2.2, 0, Math.PI * 2);
      ctx.arc(5, 0, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#2c3448";
      ctx.beginPath();
      ctx.arc(-e.w / 4, e.h / 2 - 3, 3.2, 0, Math.PI * 2);
      ctx.arc(e.w / 4, e.h / 2 - 3, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    drawPlayer(ctx) {
      const p = this.player;
      const k = KIND[p.kind];
      const run = p.onGround && Math.abs(p.vx) > 20;
      const bob = run ? Math.sin(p.anim * 0.9) * 1.6 : 0;
      const sx = p.x + p.w / 2 - k.sw / 2;
      const sy = p.y + p.h - k.sh;
      ctx.save();
      // 그림자
      if (p.onGround) {
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = "#000";
        ctx.beginPath();
        ctx.ellipse(p.x + p.w / 2, p.y + p.h + 1, 13, 3.5, 0, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      if (this.puff > 0 && p.kind === "guinea") {
        const kk = 1 - this.puff / (16 / 60);
        const d = p.face;
        E(ctx, sx + 16 + d * 12, sy + 13, 6 + kk * 8, 6 + kk * 7, "#d89a50");
        E(ctx, sx + 16 + d * 14, sy + 14, 3 + kk * 3, 2 + kk * 2, "rgba(255,170,170,.7)");
        E(ctx, sx + 16 + d * 6, sy + 13, 5 + kk * 5, 5 + kk * 5, "#d89a50");
      }
      drawChar(ctx, p.kind, sx, sy, p.face, bob);
      ctx.restore();
    }

    drawAmbient(ctx, th) {
      const kind = th.part;
      if (!kind) return;
      const t = this.time;
      const W = this.vw;
      const Hh = this.vh;
      for (const a of this.amb) {
        let x, y;
        const ax = a.x * W;
        const ay = a.y * Hh;
        switch (kind) {
          case "snow":
            y = this.camY + ((ay + t * (14 + a.s * 20)) % Hh);
            x = this.camX + ((ax + Math.sin(t * 0.6 + a.v * 9) * 20 - this.camX * 0.3) % W + W) % W;
            E(ctx, x, y, 1.5 + a.s * 2, 1.5 + a.s * 2, "rgba(255,255,255,.85)");
            break;
          case "ember":
            y = this.camY + Hh - ((ay + t * (18 + a.s * 26)) % Hh);
            x = this.camX + (((ax + Math.sin(t * 0.8 + a.v * 9) * 18) % W) + W) % W;
            E(ctx, x, y, 1 + a.s * 2, 1 + a.s * 2, "rgba(255," + ((120 + a.s * 100) | 0) + ",40,.85)");
            break;
          case "leaf":
            y = this.camY + ((ay + t * (12 + a.s * 16)) % Hh);
            x = this.camX + (((ax + Math.sin(t * 0.9 + a.v * 9) * 30) % W) + W) % W;
            E(ctx, x, y, 3, 1.6, "rgba(150,220,90,.75)");
            break;
          case "dust":
            x = this.camX + (((ax - t * (20 + a.s * 30)) % W) + W) % W;
            y = this.camY + ay;
            E(ctx, x, y, 1.5, 1, "rgba(255,230,170,.5)");
            break;
          case "spark":
            if (a.s > 0.5) {
              x = this.camX + (((ax - this.camX * 0.2) % W) + W) % W;
              y = this.camY + ay;
              const r = 1.2 + Math.sin(t * 2 + a.v * 20) * 0.8;
              E(ctx, x, y, r, r, "rgba(170,230,255,.8)");
            }
            break;
          case "firefly":
            if (a.s > 0.4) {
              x = this.camX + (((ax + Math.sin(t * 0.5 + a.v * 9) * 30) % W) + W) % W;
              y = this.camY + ay * 0.8 + Math.cos(t * 0.4 + a.v * 7) * 14 + 60;
              E(ctx, x, y, 2, 2, "rgba(255,240,130," + (0.4 + 0.5 * Math.sin(t * 1.6 + a.v * 10)) + ")");
            }
            break;
          case "cloudbit":
            if (a.s > 0.75) {
              x = this.camX + (((ax - t * (12 + a.s * 10)) % W) + W) % W;
              y = this.camY + ay;
              E(ctx, x, y, 22, 6, "rgba(255,255,255,.25)");
            }
            break;
        }
      }
    }
  }

  global.MK = {
    TILE: TILE,
    Game: Game,
    Level: Level,
    Sfx: Sfx,
    THEMES: THEMES,
    KIND: KIND,
    SKILLS: SKILLS,
    buildTiles: buildTiles,
    drawChar: drawChar,
    isSolid: isSolid,
    chars: ["poodle", "guinea"],
    blankRows: function (w, h) {
      const rows = [];
      for (let y = 0; y < h; y++) rows.push(".".repeat(w));
      return rows;
    },
  };
})(window);
