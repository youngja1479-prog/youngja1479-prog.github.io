/* GKC 미니게임 모음집 서비스 워커
 * - 범위는 /games/ 안쪽만. 학습 도구(/study/)나 다른 저장소 요청은 건드리지 않습니다.
 * - 화면(index.html)은 네트워크 우선, 오프라인이면 마지막으로 받아 둔 화면을 씁니다.
 * - 아이콘·매니페스트는 stale-while-revalidate 로 바로 보여 주고 뒤에서 갱신합니다.
 * - 새 미니게임을 넣을 때는 아래 VERSION 을 올리면 옛 캐시가 activate 에서 지워집니다.
 */

const VERSION = "19";
const CACHE = "gkc-games-v" + VERSION;
const SCOPE = new URL("./", self.location.href).pathname;
const OFFLINE_KEY = SCOPE + "__offline";

const SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./maker/",
  "./maker/index.html",
  "./maker/style.css",
  "./maker/engine.js",
  "./maker/app.js",
  "./pacman/",
  "./pacman/index.html",
  "./pacman/style.css",
  "./pacman/game.js",
];

const OFFLINE_HTML =
  '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
  '<meta name="theme-color" content="#1b2752"><title>미니게임</title><style>' +
  'html,body{margin:0;height:100%;background:radial-gradient(130% 60% at 50% 0%,#3b509b,#151f42);color:#eef2ff;' +
  'font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR","Segoe UI",sans-serif}' +
  'main{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100dvh;gap:12px;text-align:center;padding:24px}' +
  'h1{margin:0;font-size:1.15rem;letter-spacing:-.02em}' +
  'p{margin:0;color:#9aa9d2;font-size:.85rem;line-height:1.7}' +
  'button{margin-top:10px;min-height:42px;padding:0 20px;border:0;border-radius:14px;background:#fff;color:#1b2752;font:inherit;font-weight:700;cursor:pointer}' +
  '</style></head><body><main><h1>🎮 미니게임</h1>' +
  '<p>오프라인 상태예요.<br>연결되면 바로 다시 열립니다.</p>' +
  '<button onclick="location.reload()">다시 시도</button></main></body></html>';

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        SHELL.map((url) => cache.add(new Request(url, { cache: "reload" })).catch(() => {}))
      );
      await cache.put(OFFLINE_KEY, new Response(OFFLINE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.indexOf("gkc-games-") === 0 && k !== CACHE).map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf(SCOPE) !== 0) return;

  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          const cache = await caches.open(CACHE);
          cache.put(req, res.clone()).catch(() => {});
          return res;
        } catch (e) {
          const cached = await caches.match(req);
          if (cached) return cached;
          const off = await caches.match(OFFLINE_KEY);
          if (off) return off;
          return new Response("offline", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          if (res && res.status === 200) cache.put(req, res.clone()).catch(() => {});
          return res;
        })
        .catch(() => null);
      if (cached) return cached;
      const res = await network;
      return res || new Response("", { status: 504 });
    })()
  );
});
