/* GKC 채팅방 서비스 워커
 * - 범위는 /chat/ 안쪽만. 학습 도구(/study/)·게임(/games/)·채팅 서버(다른 도메인)는 건드리지 않습니다.
 * - 화면은 네트워크 우선(항상 최신), 오프라인이면 마지막에 받아 둔 화면을 씁니다.
 * - 아이콘·매니페스트는 stale-while-revalidate.
 * - /api/ 와 sw.js 자신은 절대 캐시하지 않습니다.
 */

const VERSION = "6";
const CACHE = "gkc-chat-v" + VERSION;
const SCOPE = new URL("./", self.location.href).pathname;
const SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icons/icon-192.png?v=4",
  "./icons/icon-512.png?v=4",
  "./icons/icon-maskable-512.png?v=4",
  "./icons/apple-touch-icon.png?v=4",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("gkc-chat-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function putCache(req, res) {
  if (!res || !res.ok) return;
  const copy = res.clone();
  caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE)) return;
  /* API 응답과 서비스 워커 스크립트는 캐시하지 않는다 */
  if (url.pathname.indexOf("/api/") !== -1 || url.pathname.endsWith("/sw.js")) return;

  const isDoc = req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith("index.html");

  if (isDoc) {
    e.respondWith(
      fetch(req).then((res) => {
        putCache(req, res);
        return res;
      }).catch(() => caches.match(req).then((r) => r || caches.match(SCOPE) || caches.match("./index.html")))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        putCache(req, res);
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
