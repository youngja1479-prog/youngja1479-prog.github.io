/* 병맛오목게임 서비스 워커
 * - 범위는 /omok/ 안쪽만. 다른 앱(/study/, /games/, /chat/)과 Worker API(다른 도메인)는 건드리지 않습니다.
 * - 네트워크 우선: 항상 최신 파일을 받고, 받은 걸 캐시에 저장. 오프라인이면 캐시로 동작.
 */
const VERSION = "11";
const CACHE = "gkc-omok-v" + VERSION;
const SCOPE = new URL("./", self.location.href).pathname;
const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./engine.js",
  "./manifest.json",
  "./icons/icon-192.png?v=1",
  "./icons/icon-512.png?v=1",
  "./icons/icon-maskable-512.png?v=1",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("gkc-omok-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE)) return;
  if (url.pathname.endsWith("/sw.js")) return;

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: true });
        if (hit) return hit;
        if (req.mode === "navigate") {
          const shell = await caches.match("./index.html");
          if (shell) return shell;
        }
        return new Response("오프라인 상태예요.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      })
  );
});
