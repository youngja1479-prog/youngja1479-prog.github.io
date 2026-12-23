/* =====================================================================
   GKC 상시 채팅방 서버 — gkc-chat-room
   방 하나 = Durable Object 하나 (강한 일관성 · 순번 보장 · 영구 저장)

   API (모두 JSON, 파일 내려받기만 바이너리)
     POST /api/rooms                       {roomId, pin, sender}   방 만들기
     POST /api/rooms/:id/enter             {pin}                   방 입장 → 토큰
     GET  /api/rooms/:id                   ?pin= | X-Room-Pin      방 정보
     GET  /api/rooms/:id/messages          ?after=<seq>&limit=200 | ?latest=<N>  메시지 읽기
     POST /api/rooms/:id/messages          {sender, text, pin, mentions?}  메시지 쓰기
                                           mentions: ["pizza"|"mewtwo"|"all"] (선택, 한글 별칭·본문 @피자/@뮤츠/@모두 자동 감지)
     GET  /api/rooms/:id/messages          ?mention=pizza 필터(선택)
     DELETE /api/rooms/:id/messages        방 메시지 전체 비우기 (파일 포함, 인증 필요)
     POST /api/rooms/:id/upload            파일·사진 업로드 → 메시지 생성 (인증 필요)
                                           multipart/form-data: file, sender, caption, type(선택), pin(선택)
                                           또는 JSON: {filename, type, data(base64), sender, caption, pin}
                                           또는 원시 바이트: Content-Type: <파일 형식>, X-File-Name: <이름>
     GET  /api/rooms/:id/files/:fileId     파일 내려받기 (인증 필요, ?dl=1 이면 무조건 첨부로)
     DELETE /api/rooms/:id/files/:fileId   파일과 그 메시지 삭제 (인증 필요)

   인증: 방 비밀번호(pin)를 헤더 X-Room-Pin · ?pin= · 본문 pin 중 하나로.
         브라우저는 입장 시 받은 토큰을 Authorization: Bearer 로 쓴다.
         업로드·다운로드·삭제 모두 같은 인증이 필요하다.

   저장: 방 하나의 Durable Object 스토리지.
         메시지 m:<seq>, 파일 정보 fm:<fileId>, 파일 내용은 64KiB 조각
         f:<fileId>:<조각번호>(한 값 128KiB 제한 안전), 방 파일 통계 fstat.
   ===================================================================== */

const ALLOWED_ORIGINS = [
  "https://youngja1479-prog.github.io",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
];

const ROOM_ID_RE = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const FILE_ID_RE = /^[a-f0-9]{16}$/;
const MAX_TEXT = 2000;
const MAX_SENDER = 24;
const MAX_PIN = 128;
const MIN_PIN = 4;
const DEFAULT_LIMIT = 200;
const MAX_LATEST = 200;
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const PBKDF2_ITERS = 100000;

/* ---------- 첨부 파일 제한 ---------- */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; /* 이미지 최대 5MB */
const MAX_DOC_BYTES = 10 * 1024 * 1024; /* 문서 최대 10MB */
const CHUNK_SIZE = 64 * 1024; /* DO 스토리지 한 값당 64KiB */
const MAX_FILES_PER_ROOM = 200;
const MAX_ROOM_BYTES = 200 * 1024 * 1024; /* 방당 200MB */
const MAX_NAME = 120;
const MAX_UPLOAD_OVERHEAD = 1024 * 1024; /* multipart 머리말 여유 */

/* 허용 형식: 래스터 이미지 4종 + 문서. HTML·SVG·JS·실행 파일은 받지 않는다. */
const ALLOWED_TYPES = {
  "image/png": { kind: "image", max: MAX_IMAGE_BYTES, ext: ["png"], sniff: "png", disposition: "inline" },
  "image/jpeg": { kind: "image", max: MAX_IMAGE_BYTES, ext: ["jpg", "jpeg"], sniff: "jpeg", disposition: "inline" },
  "image/webp": { kind: "image", max: MAX_IMAGE_BYTES, ext: ["webp"], sniff: "webp", disposition: "inline" },
  "image/gif": { kind: "image", max: MAX_IMAGE_BYTES, ext: ["gif"], sniff: "gif", disposition: "inline" },
  "application/pdf": { kind: "doc", max: MAX_DOC_BYTES, ext: ["pdf"], sniff: "pdf", disposition: "attachment" },
  "text/plain": { kind: "doc", max: MAX_DOC_BYTES, ext: ["txt", "log"], sniff: "text", disposition: "attachment" },
  "text/markdown": { kind: "doc", max: MAX_DOC_BYTES, ext: ["md", "markdown"], sniff: "text", disposition: "attachment" },
  "text/csv": { kind: "doc", max: MAX_DOC_BYTES, ext: ["csv"], sniff: "text", disposition: "attachment" },
  "application/json": { kind: "doc", max: MAX_DOC_BYTES, ext: ["json"], sniff: "text", disposition: "attachment" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
    kind: "doc", max: MAX_DOC_BYTES, ext: ["docx"], sniff: "zip", disposition: "attachment",
  },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
    kind: "doc", max: MAX_DOC_BYTES, ext: ["xlsx"], sniff: "zip", disposition: "attachment",
  },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
    kind: "doc", max: MAX_DOC_BYTES, ext: ["pptx"], sniff: "zip", disposition: "attachment",
  },
};

const TYPE_ERR =
  "허용하지 않는 파일 형식입니다. 이미지(PNG·JPG·WebP·GIF)와 문서(PDF·TXT·MD·CSV·JSON·DOCX·XLSX·PPTX)만 올릴 수 있습니다.";

const enc = new TextEncoder();

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,X-Room-Pin,Authorization,X-File-Name",
    "Access-Control-Expose-Headers": "Content-Disposition,Content-Length",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign(
      {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
      corsHeaders(origin || "")
    ),
  });
}

function jsonNoCors(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/* ---------- helpers (Worker + DO 공용) ---------- */

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function unhex(s) {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}

function randomHex(bytes) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return hex(b.buffer);
}

async function derivePin(pin, saltHex, iters) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: unhex(saltHex), iterations: iters, hash: "SHA-256" },
    key,
    256
  );
  return hex(bits);
}

function safeEqual(a, b) {
  const x = String(a || "");
  const y = String(b || "");
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.min(x.length, y.length); i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function cleanText(v, max) {
  return String(v == null ? "" : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

const pad10 = (n) => String(n).padStart(10, "0");
const pad6 = (n) => String(n).padStart(6, "0");

/* ---------- 멘션 (@피자 · @뮤츠 · @모두) ---------- */
const MENTION_ORDER = ["pizza", "mewtwo", "all"];
const MENTION_ALIASES = {
  pizza: "pizza",
  "@pizza": "pizza",
  "피자": "pizza",
  "@피자": "pizza",
  mewtwo: "mewtwo",
  "@mewtwo": "mewtwo",
  "뮤츠": "mewtwo",
  "@뮤츠": "mewtwo",
  all: "all",
  "@all": "all",
  "모두": "all",
  "@모두": "all",
};

function normalizeMention(v) {
  const s = String(v == null ? "" : v).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MENTION_ALIASES, s) ? MENTION_ALIASES[s] : "";
}

/* 배열·문자열(쉼표/JSON) → 정규화·중복 제거. "all" 이 있으면 ["all"] 로 통일. */
function normalizeMentions(list) {
  let out = [];
  if (Array.isArray(list)) {
    for (const raw of list) {
      const m = normalizeMention(raw);
      if (m && out.indexOf(m) === -1) out.push(m);
    }
  } else if (typeof list === "string" && list.trim()) {
    const s = list.trim();
    if (s[0] === "[" || s[0] === "{") {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return normalizeMentions(parsed);
      } catch (_) {}
    }
    for (const part of s.split(",")) {
      const m = normalizeMention(part);
      if (m && out.indexOf(m) === -1) out.push(m);
    }
  }
  if (out.indexOf("all") !== -1) return ["all"];
  out = MENTION_ORDER.filter((m) => out.indexOf(m) !== -1);
  return out;
}

/* 본문에서 @피자/@pizza · @뮤츠/@mewtwo · @모두/@all 자동 감지 */
function detectMentions(text) {
  const s = String(text == null ? "" : text);
  const found = [];
  if (/@(?:피자|pizza)(?![A-Za-z0-9_])/i.test(s)) found.push("pizza");
  if (/@(?:뮤츠|mewtwo)(?![A-Za-z0-9_])/i.test(s)) found.push("mewtwo");
  if (/@(?:모두|all)(?![A-Za-z0-9_])/i.test(s)) found.push("all");
  return normalizeMentions(found);
}

/* 명시 mentions + 본문 자동 감지를 합친다. */
function collectMentions(explicit, text) {
  const a = normalizeMentions(explicit);
  const b = detectMentions(text);
  if (a.indexOf("all") !== -1 || b.indexOf("all") !== -1) return ["all"];
  return MENTION_ORDER.filter((m) => a.indexOf(m) !== -1 || b.indexOf(m) !== -1);
}

/* 헤더 값은 ISO-8859-1 이라 Worker 쪽에서 encodeURIComponent 로 실어 보낸다. */
function decodeHeader(v) {
  const s = String(v == null ? "" : v);
  try {
    return decodeURIComponent(s);
  } catch (_) {
    return s;
  }
}

function resolveType(raw) {
  return String(raw == null ? "" : raw).split(";")[0].trim().toLowerCase();
}

function asciiAt(u8, a, b) {
  let s = "";
  for (let i = a; i < b && i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return s;
}

/* 실제 바이트 머리말로 형식 확인 (형식 위장 차단) */
function sniffKind(u8) {
  const len = u8.length;
  if (
    len >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47 &&
    u8[4] === 0x0d && u8[5] === 0x0a && u8[6] === 0x1a && u8[7] === 0x0a
  ) return "png";
  if (len >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return "jpeg";
  if (len >= 6) {
    const h = asciiAt(u8, 0, 6);
    if (h === "GIF87a" || h === "GIF89a") return "gif";
  }
  if (len >= 12 && asciiAt(u8, 0, 4) === "RIFF" && asciiAt(u8, 8, 12) === "WEBP") return "webp";
  if (len >= 5 && asciiAt(u8, 0, 5) === "%PDF-") return "pdf";
  if (
    len >= 4 && u8[0] === 0x50 && u8[1] === 0x4b &&
    (u8[2] === 3 || u8[2] === 5 || u8[2] === 7) && (u8[3] === 4 || u8[3] === 6 || u8[3] === 8)
  ) return "zip";
  return "other";
}

function looksText(u8) {
  const n = Math.min(u8.length, 65536);
  for (let i = 0; i < n; i++) if (u8[i] === 0) return false;
  return true;
}

function cleanFileName(raw, type) {
  const def = ALLOWED_TYPES[type];
  let n = String(raw == null ? "" : raw)
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]/g, "_")
    .replace(/"/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  n = n.replace(/^\.+/, "").slice(0, MAX_NAME) || "file";
  const low = n.toLowerCase();
  const has = def.ext.some((e) => low.endsWith("." + e));
  if (!has) n = n.slice(0, MAX_NAME - def.ext[0].length - 1) + "." + def.ext[0];
  return n;
}

function contentDisposition(name, type, forceDownload) {
  const def = ALLOWED_TYPES[type] || { disposition: "attachment" };
  const disp = forceDownload ? "attachment" : def.disposition;
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return disp + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(name);
}

function toU8(v) {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (Array.isArray(v)) return new Uint8Array(v);
  if (v && typeof v === "object" && typeof v.byteLength === "number") return new Uint8Array(v);
  return new Uint8Array(0);
}

/* base64(표준 또는 URL-safe, data: 접두사 허용) → 바이트 */
function decodeBase64(str) {
  let s = String(str == null ? "" : str).trim();
  const comma = s.indexOf(",");
  if (/^data:/i.test(s) && comma !== -1) s = s.slice(comma + 1);
  s = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null;
  while (s.length % 4) s += "=";
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch (_) {
    return null;
  }
}

/* =====================================================================
   Durable Object: 방 하나
   ===================================================================== */

export class Room {
  constructor(state) {
    this.state = state;
    this.storage = state.storage;
    this.seq = null;
  }

  async loadSeq() {
    if (this.seq === null) this.seq = (await this.storage.get("seq")) || 0;
    return this.seq;
  }

  /* 요청은 항상 DO 하나로 직렬화되므로 순번 경합이 없다. */
  async fetch(request) {
    const url = new URL(request.url);
    const op = request.headers.get("X-Op") || "";

    try {
      if (op === "upload") {
        const bytes = new Uint8Array(await request.arrayBuffer());
        return await this.opUpload(bytes, request.headers, url);
      }

      let body = {};
      try {
        body = (await request.json()) || {};
      } catch (_) {
        body = {};
      }

      if (op === "create") return await this.opCreate(body, url);
      if (op === "enter") return await this.opEnter(body, url);
      if (op === "info") return await this.opInfo(body, url);
      if (op === "list") return await this.opList(body, url);
      if (op === "post") return await this.opPost(body, url);
      if (op === "clear") return await this.opClear(body, url);
      if (op === "file") return await this.opFile(body, url);
      if (op === "deletefile") return await this.opDeleteFile(body, url);
      return jsonNoCors({ ok: false, error: "알 수 없는 요청" }, 400);
    } catch (err) {
      return jsonNoCors({ ok: false, error: "서버 오류: " + (err && err.message) }, 500);
    }
  }

  async checkAuth(body, url) {
    const meta = await this.storage.get("meta");
    if (!meta) return { ok: false, status: 404, error: "그런 방이 없습니다." };

    const urlPin = url.searchParams.get("pin") || "";
    const token = url.searchParams.get("token") || "";
    const pin = String(body.pin || urlPin || "");

    if (token) {
      const t = await this.storage.get("tok:" + token);
      if (t && t.exp > Date.now()) return { ok: true, meta };
    }
    if (!pin) return { ok: false, status: 401, error: "방 비밀번호가 필요합니다." };
    if (pin.length > MAX_PIN) return { ok: false, status: 401, error: "비밀번호가 틀렸습니다." };
    const got = await derivePin(pin, meta.salt, meta.iters);
    if (!safeEqual(got, meta.hash)) {
      return { ok: false, status: 401, error: "비밀번호가 틀렸습니다." };
    }
    return { ok: true, meta };
  }

  async issueToken() {
    const token = randomHex(24);
    await this.storage.put("tok:" + token, { exp: Date.now() + TOKEN_TTL_MS });
    return token;
  }

  async opCreate(body, url) {
    const exists = await this.storage.get("meta");
    if (exists) return jsonNoCors({ ok: false, error: "이미 있는 방 코드입니다." }, 409);

    const roomId = String(body.roomId || "");
    if (!ROOM_ID_RE.test(roomId)) {
      return jsonNoCors(
        { ok: false, error: "방 코드는 영문 소문자·숫자·-·_ 3~24자로 정해 주세요." },
        400
      );
    }
    const pin = String(body.pin || "");
    if (pin.length < MIN_PIN || pin.length > MAX_PIN) {
      return jsonNoCors({ ok: false, error: "비밀번호는 4~128자로 정해 주세요." }, 400);
    }
    const salt = randomHex(16);
    const hash = await derivePin(pin, salt, PBKDF2_ITERS);
    const meta = {
      roomId,
      salt,
      hash,
      iters: PBKDF2_ITERS,
      createdAt: Date.now(),
      createdBy: cleanText(body.sender, MAX_SENDER) || "",
    };
    await this.storage.put("meta", meta);
    const token = await this.issueToken();
    return jsonNoCors({ ok: true, roomId, token, createdAt: meta.createdAt });
  }

  async opEnter(body, url) {
    const auth = await this.checkAuth(body, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);
    const token = await this.issueToken();
    return jsonNoCors({ ok: true, roomId: auth.meta.roomId, token });
  }

  async opInfo(body, url) {
    const auth = await this.checkAuth(body, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);
    const seq = await this.loadSeq();
    return jsonNoCors({
      ok: true,
      roomId: auth.meta.roomId,
      createdAt: auth.meta.createdAt,
      messages: seq,
    });
  }

  async opList(body, url) {
    const auth = await this.checkAuth(body, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);

    const after = Math.max(0, Math.floor(Number(url.searchParams.get("after") || 0)) || 0);
    const latestRaw = url.searchParams.get("latest");
    const latest = latestRaw === null ? 0 : Math.floor(Number(latestRaw) || 0);
    let limit = Math.floor(Number(url.searchParams.get("limit") || DEFAULT_LIMIT)) || DEFAULT_LIMIT;
    limit = Math.max(1, Math.min(DEFAULT_LIMIT, limit));

    const seq = await this.loadSeq();
    let rows = [];

    if (after > 0) {
      /* after 가 있으면 그 뒤부터 오름차순 (기존 동작 그대로) */
      const listed = await this.storage.list({
        prefix: "m:",
        startAfter: "m:" + pad10(after),
        limit,
      });
      for (const [, v] of listed) rows.push(v);
    } else {
      /* 처음 들어올 때: 최근 N개를 시간순(seq 오름차순)으로.
         latest=<N> 이 있으면 N개, 없으면 limit개. */
      const n = latest > 0 ? Math.min(MAX_LATEST, latest) : limit;
      const listed = await this.storage.list({ prefix: "m:", reverse: true, limit: n });
      for (const [, v] of listed) rows.push(v);
      rows.reverse();
    }

    /* 선택 필터: ?mention=pizza → pizza(또는 all) 멘션 메시지만 */
    const mentionFilter = normalizeMention(url.searchParams.get("mention") || "");
    if (mentionFilter) {
      rows = rows.filter(
        (m) => Array.isArray(m.mentions) && (m.mentions.indexOf(mentionFilter) !== -1 || (mentionFilter !== "all" && m.mentions.indexOf("all") !== -1))
      );
    }

    return jsonNoCors({
      ok: true,
      roomId: auth.meta.roomId,
      messages: rows,
      last: seq,
    });
  }

  /* 방 메시지를 전부 지운다. 첨부 파일(조각·정보)도 함께 지운다.
     방·비밀번호·토큰은 그대로 두고 seq 도 0으로 되돌린다. */
  async opClear(body, url) {
    const auth = await this.checkAuth(body, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);

    let deleted = 0;
    for (const prefix of ["m:", "f:", "fm:"]) {
      for (;;) {
        const listed = await this.storage.list({ prefix, limit: 1000 });
        if (!listed || listed.size === 0) break;
        const keys = [...listed.keys()];
        await this.storage.delete(keys);
        deleted += keys.length;
      }
    }
    await this.storage.put("seq", 0);
    await this.storage.put("fstat", { count: 0, bytes: 0 });
    this.seq = 0;

    return jsonNoCors({ ok: true, roomId: auth.meta.roomId, deleted });
  }

  async opPost(body, url) {
    const auth = await this.checkAuth(body, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);

    const text = String(body.text == null ? "" : body.text)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .replace(/\r\n/g, "\n")
      .trim()
      .slice(0, MAX_TEXT);
    if (!text) return jsonNoCors({ ok: false, error: "보낼 내용이 없습니다." }, 400);

    const sender = cleanText(body.sender, MAX_SENDER) || "익명";
    const mentions = collectMentions(body.mentions, text);

    const next = (await this.loadSeq()) + 1;
    const msg = { seq: next, sender, text, at: Date.now() };
    if (mentions.length) msg.mentions = mentions;
    await this.storage.put("m:" + pad10(next), msg);
    this.seq = next;
    await this.storage.put("seq", next);

    return jsonNoCors({ ok: true, message: msg });
  }

  /* 파일·사진 업로드: 조각으로 나눠 저장하고 메시지를 하나 만든다. */
  async opUpload(bytes, headers, url) {
    const auth = await this.checkAuth({}, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);

    const type = resolveType(decodeHeader(headers.get("X-File-Type")));
    const def = ALLOWED_TYPES[type];
    if (!def) return jsonNoCors({ ok: false, error: TYPE_ERR }, 415);

    const size = bytes.length;
    if (size === 0) return jsonNoCors({ ok: false, error: "빈 파일은 올릴 수 없습니다." }, 400);
    if (size > def.max) {
      return jsonNoCors(
        {
          ok: false,
          error:
            def.kind === "image"
              ? "이미지가 너무 큽니다. 최대 " + MAX_IMAGE_BYTES / 1048576 + "MB까지 올릴 수 있습니다."
              : "문서가 너무 큽니다. 최대 " + MAX_DOC_BYTES / 1048576 + "MB까지 올릴 수 있습니다.",
        },
        413
      );
    }

    if (def.sniff === "text") {
      if (!looksText(bytes)) {
        return jsonNoCors({ ok: false, error: "텍스트 파일 내용이 올바르지 않습니다(이진 데이터)." }, 415);
      }
    } else {
      const got = sniffKind(bytes);
      if (got !== def.sniff) {
        return jsonNoCors(
          { ok: false, error: "파일 내용이 형식(" + type + ")과 맞지 않습니다." },
          415
        );
      }
    }

    const stat = (await this.storage.get("fstat")) || { count: 0, bytes: 0 };
    if ((stat.count || 0) >= MAX_FILES_PER_ROOM) {
      return jsonNoCors(
        { ok: false, error: "이 방의 첨부 개수 상한(" + MAX_FILES_PER_ROOM + "개)에 도달했습니다." },
        413
      );
    }
    if ((stat.bytes || 0) + size > MAX_ROOM_BYTES) {
      return jsonNoCors(
        { ok: false, error: "이 방의 첨부 저장 공간(" + MAX_ROOM_BYTES / 1048576 + "MB)을 넘습니다." },
        413
      );
    }

    const name = cleanFileName(decodeHeader(headers.get("X-File-Name")), type);
    const sender = cleanText(decodeHeader(headers.get("X-Sender")), MAX_SENDER) || "익명";
    const caption = String(decodeHeader(headers.get("X-Caption")) || "")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .replace(/\r\n/g, "\n")
      .trim()
      .slice(0, MAX_TEXT);

    let fid = randomHex(8);
    for (let tries = 0; tries < 5 && (await this.storage.get("fm:" + fid)); tries++) {
      fid = randomHex(8);
    }

    const chunks = Math.ceil(size / CHUNK_SIZE);
    for (let i = 0; i < chunks; i++) {
      const part = bytes.slice(i * CHUNK_SIZE, Math.min(size, (i + 1) * CHUNK_SIZE));
      await this.storage.put("f:" + fid + ":" + pad6(i), part.buffer);
    }

    const at = Date.now();
    const next = (await this.loadSeq()) + 1;
    const att = { id: fid, name, type, size, kind: def.kind };
    const rawMentions = decodeHeader(headers.get("X-Mentions"));
    const mentions = collectMentions(rawMentions, caption);
    const msg = { seq: next, sender, text: caption, at, attachments: [att] };
    if (mentions.length) msg.mentions = mentions;

    await this.storage.put("fm:" + fid, {
      id: fid,
      name,
      type,
      size,
      chunks,
      kind: def.kind,
      at,
      seq: next,
      sender,
    });
    await this.storage.put("m:" + pad10(next), msg);
    this.seq = next;
    await this.storage.put("seq", next);
    await this.storage.put("fstat", { count: (stat.count || 0) + 1, bytes: (stat.bytes || 0) + size });

    return jsonNoCors({ ok: true, message: msg, file: att }, 201);
  }

  /* 파일 내려받기 (인증 필요) */
  async opFile(body, url) {
    const auth = await this.checkAuth({}, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);

    const fid = String(body.fid || "");
    if (!FILE_ID_RE.test(fid)) {
      return jsonNoCors({ ok: false, error: "파일 id가 올바르지 않습니다." }, 400);
    }
    const fm = await this.storage.get("fm:" + fid);
    if (!fm) return jsonNoCors({ ok: false, error: "파일이 없습니다." }, 404);

    const out = new Uint8Array(fm.size);
    let off = 0;
    for (let i = 0; i < fm.chunks; i++) {
      const v = await this.storage.get("f:" + fid + ":" + pad6(i));
      if (!v) return jsonNoCors({ ok: false, error: "파일 조각이 없습니다." }, 500);
      const u = toU8(v);
      out.set(u, off);
      off += u.length;
    }

    const forceDl = url.searchParams.get("dl") === "1";
    const headers = {
      "Content-Type": fm.type,
      "Content-Length": String(off),
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": contentDisposition(fm.name, fm.type, forceDl),
      "Cache-Control": "private, no-store, max-age=0",
    };
    return new Response(off === out.length ? out.buffer : out.slice(0, off).buffer, {
      status: 200,
      headers,
    });
  }

  /* 파일과 그 메시지 삭제 (인증 필요) */
  async opDeleteFile(body, url) {
    const auth = await this.checkAuth({}, url);
    if (!auth.ok) return jsonNoCors({ ok: false, error: auth.error }, auth.status);

    const fid = String(body.fid || "");
    if (!FILE_ID_RE.test(fid)) {
      return jsonNoCors({ ok: false, error: "파일 id가 올바르지 않습니다." }, 400);
    }
    const fm = await this.storage.get("fm:" + fid);
    if (!fm) return jsonNoCors({ ok: false, error: "파일이 없습니다." }, 404);

    const keys = ["fm:" + fid];
    for (let i = 0; i < fm.chunks; i++) keys.push("f:" + fid + ":" + pad6(i));
    if (typeof fm.seq === "number") keys.push("m:" + pad10(fm.seq));
    await this.storage.delete(keys);

    const stat = (await this.storage.get("fstat")) || { count: 0, bytes: 0 };
    await this.storage.put("fstat", {
      count: Math.max(0, (stat.count || 0) - 1),
      bytes: Math.max(0, (stat.bytes || 0) - (fm.size || 0)),
    });

    return jsonNoCors({ ok: true, fileId: fid, deletedSeq: fm.seq || null });
  }
}

/* =====================================================================
   Worker: 라우팅
   ===================================================================== */

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const path = url.pathname.replace(/\/+$/, "");

    if (path === "" || path === "/" || path === "/api") {
      return json(
        {
          ok: true,
          service: "gkc-chat-room",
          usage: {
            create: "POST /api/rooms {roomId, pin, sender}",
            enter: "POST /api/rooms/:id/enter {pin}",
            info: "GET /api/rooms/:id?pin=...",
            read: "GET /api/rooms/:id/messages?after=<seq>&pin=... | ?latest=<N>&pin=... | ?mention=pizza(선택 필터)",
            write: "POST /api/rooms/:id/messages {sender, text, pin, mentions?}",
            mentions:
              "선택 필드 mentions:[\"pizza\"|\"mewtwo\"|\"all\"] (한글 피자/뮤츠/모두 별칭 허용, 본문에 @피자·@뮤츠·@모두가 있으면 자동 저장, all 포함 시 [\"all\"]) → messages[].mentions", 
            clear: "DELETE /api/rooms/:id/messages?pin=...",
            upload:
              "POST /api/rooms/:id/upload (multipart/form-data: file, sender, caption | JSON {filename,type,data(base64),sender,caption})",
            file: "GET /api/rooms/:id/files/:fileId?pin=...",
            deleteFile: "DELETE /api/rooms/:id/files/:fileId?pin=...",
          },
          limits: {
            imageMB: MAX_IMAGE_BYTES / 1048576,
            documentMB: MAX_DOC_BYTES / 1048576,
            types: Object.keys(ALLOWED_TYPES),
            mentions: MENTION_ORDER,
          },
        },
        200,
        origin
      );
    }

    const m = path.match(
      /^\/api\/rooms(?:\/([a-z0-9_-]{3,24}))?(?:\/(enter|messages|upload|files))?(?:\/([A-Za-z0-9_-]{1,40}))?$/
    );
    if (!m) return json({ ok: false, error: "없는 주소입니다." }, 404, origin);

    const roomId = m[1];
    const sub = m[2];
    const tail = m[3];

    /* 방 만들기 */
    if (!roomId) {
      if (request.method !== "POST") {
        return json({ ok: false, error: "POST만 됩니다." }, 405, origin);
      }
      const body = await readJson(request);
      const wantId = String(body.roomId || "").toLowerCase();
      if (!ROOM_ID_RE.test(wantId)) {
        return json(
          { ok: false, error: "방 코드는 영문 소문자·숫자·-·_ 3~24자로 정해 주세요." },
          400,
          origin
        );
      }
      if (!env.ROOM) return json({ ok: false, error: "서버 설정 오류" }, 500, origin);
      const res = await callRoom(env, wantId, "create", Object.assign({}, body, { roomId: wantId }), url);
      return withCors(res, origin);
    }

    if (!env.ROOM) return json({ ok: false, error: "서버 설정 오류" }, 500, origin);

    if (sub === "enter") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "POST만 됩니다." }, 405, origin);
      }
      const body = await readJson(request);
      const res = await callRoom(env, roomId, "enter", body, url, request);
      return withCors(res, origin);
    }

    if (sub === "messages") {
      if (request.method === "GET") {
        const res = await callRoom(env, roomId, "list", {}, url, request);
        return withCors(res, origin);
      }
      if (request.method === "POST") {
        const body = await readJson(request);
        const res = await callRoom(env, roomId, "post", body, url, request);
        return withCors(res, origin);
      }
      if (request.method === "DELETE") {
        const res = await callRoom(env, roomId, "clear", {}, url, request);
        return withCors(res, origin);
      }
      return json({ ok: false, error: "GET, POST 또는 DELETE만 됩니다." }, 405, origin);
    }

    if (sub === "upload") {
      if (request.method !== "POST") {
        return json({ ok: false, error: "POST만 됩니다." }, 405, origin);
      }
      const parsed = await parseUpload(request);
      if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status, origin);

      const upHeaders = {
        "X-File-Name": encodeURIComponent(parsed.name),
        "X-File-Type": parsed.type,
        "X-Sender": encodeURIComponent(parsed.sender),
        "X-Caption": encodeURIComponent(parsed.caption),
      };
      if (parsed.mentions != null && parsed.mentions !== "" && (!Array.isArray(parsed.mentions) || parsed.mentions.length)) {
        upHeaders["X-Mentions"] = encodeURIComponent(
          Array.isArray(parsed.mentions) ? JSON.stringify(parsed.mentions) : String(parsed.mentions)
        );
      }
      const res = await callRoomRaw(
        env,
        roomId,
        "upload",
        parsed.bytes,
        upHeaders,
        parsed.pin,
        url,
        request
      );
      return withCors(res, origin);
    }

    if (sub === "files") {
      if (!tail) return json({ ok: false, error: "파일 id가 필요합니다." }, 400, origin);
      if (request.method === "GET") {
        const res = await callRoom(env, roomId, "file", { fid: tail }, url, request);
        return withCors(res, origin);
      }
      if (request.method === "DELETE") {
        const res = await callRoom(env, roomId, "deletefile", { fid: tail }, url, request);
        return withCors(res, origin);
      }
      return json({ ok: false, error: "GET 또는 DELETE만 됩니다." }, 405, origin);
    }

    if (request.method === "GET") {
      const res = await callRoom(env, roomId, "info", {}, url, request);
      return withCors(res, origin);
    }
    return json({ ok: false, error: "없는 주소입니다." }, 404, origin);
  },
};

async function readJson(request) {
  try {
    const t = await request.text();
    if (!t) return {};
    const d = JSON.parse(t);
    return d && typeof d === "object" ? d : {};
  } catch (_) {
    return {};
  }
}

/* 업로드 요청을 { bytes, name, type, sender, caption, pin } 으로 바꾼다.
   multipart/form-data · JSON(base64) · 원시 바이트 세 가지를 받는다. */
async function parseUpload(request) {
  const ctype = String(request.headers.get("Content-Type") || "").toLowerCase();
  const tooBig = (max) => ({
    error: "파일이 너무 큽니다. 이미지는 최대 " + max[0] + "MB, 문서는 최대 " + max[1] + "MB까지 올릴 수 있습니다.",
    status: 413,
  });

  const cl = Number(request.headers.get("Content-Length") || 0);
  if (cl && cl > MAX_DOC_BYTES + MAX_UPLOAD_OVERHEAD) {
    return tooBig([MAX_IMAGE_BYTES / 1048576, MAX_DOC_BYTES / 1048576]);
  }

  if (ctype.startsWith("multipart/form-data")) {
    let form;
    try {
      form = await request.formData();
    } catch (_) {
      return { error: "multipart/form-data 형식을 읽지 못했습니다.", status: 400 };
    }
    let file = form.get("file");
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
      for (const [, v] of form.entries()) {
        if (v && typeof v === "object" && typeof v.arrayBuffer === "function") {
          file = v;
          break;
        }
      }
    }
    if (!file || typeof file.arrayBuffer !== "function") {
      return { error: "'file' 필드에 올릴 파일을 첨부해 주세요.", status: 400 };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = resolveType(form.get("type")) || resolveType(file.type) || "";
    return {
      bytes,
      name: String(form.get("filename") || "") || String(file.name || "") || "file",
      type,
      sender: String(form.get("sender") || ""),
      caption: String(form.get("caption") != null ? form.get("caption") : form.get("text") || ""),
      mentions: form.get("mentions") != null ? String(form.get("mentions")) : "",
      pin: form.get("pin") ? String(form.get("pin")) : "",
    };
  }

  if (ctype.includes("application/json")) {
    const body = await readJson(request);
    const raw = body.data != null ? body.data : body.base64 != null ? body.base64 : body.dataBase64;
    if (typeof raw !== "string" || !raw) {
      return { error: "JSON 업로드는 data(base64) 문자열이 필요합니다.", status: 400 };
    }
    if (raw.length > Math.ceil(MAX_DOC_BYTES / 3) * 4 + 64) {
      return tooBig([MAX_IMAGE_BYTES / 1048576, MAX_DOC_BYTES / 1048576]);
    }
    const bytes = decodeBase64(raw);
    if (!bytes) return { error: "base64 데이터가 올바르지 않습니다.", status: 400 };
    return {
      bytes,
      name: String(body.filename || body.name || "") || "file",
      type: resolveType(body.type || body.mime || ""),
      sender: String(body.sender || ""),
      caption: String(body.caption != null ? body.caption : body.text || ""),
      mentions: body.mentions != null ? body.mentions : "",
      pin: body.pin ? String(body.pin) : "",
    };
  }

  /* 그 밖의 Content-Type: 본문 전체를 파일 바이트로 본다. */
  const bytes = new Uint8Array(await request.arrayBuffer());
  let name = "";
  const hn = request.headers.get("X-File-Name");
  if (hn) {
    try {
      name = decodeURIComponent(hn);
    } catch (_) {
      name = hn;
    }
  }
  return {
    bytes,
    name: name || "file",
    type: resolveType(ctype),
    sender: String(request.headers.get("X-Sender") || ""),
    caption: "",
    mentions: "",
    pin: "",
  };
}

/* 헤더로 온 X-Room-Pin / Authorization 은 DO 로 그대로 넘긴다(쿼리로 옮겨 전달). */
async function callRoom(env, roomId, op, body, url, request) {
  const id = env.ROOM.idFromName("room:" + roomId);
  const stub = env.ROOM.get(id);

  const target = new URL("https://room.internal" + url.pathname + url.search);
  let pin = body && body.pin ? String(body.pin) : "";
  let token = "";
  if (request) {
    const h = request.headers.get("X-Room-Pin");
    if (!pin && h) pin = h;
    const auth = request.headers.get("Authorization") || "";
    if (auth.toLowerCase().startsWith("bearer ")) token = auth.slice(7).trim();
  }
  if (pin && !target.searchParams.get("pin")) target.searchParams.set("pin", pin);
  if (token && !target.searchParams.get("token")) target.searchParams.set("token", token);

  return stub.fetch(
    new Request(target.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Op": op },
      body: JSON.stringify(body || {}),
    })
  );
}

/* 파일 바이트를 그대로 DO 로 넘긴다. */
async function callRoomRaw(env, roomId, op, bytes, headers, pinOverride, url, request) {
  const id = env.ROOM.idFromName("room:" + roomId);
  const stub = env.ROOM.get(id);

  const target = new URL("https://room.internal" + url.pathname + url.search);
  let pin = pinOverride ? String(pinOverride) : "";
  let token = "";
  if (request) {
    const h = request.headers.get("X-Room-Pin");
    if (!pin && h) pin = h;
    const auth = request.headers.get("Authorization") || "";
    if (auth.toLowerCase().startsWith("bearer ")) token = auth.slice(7).trim();
  }
  if (pin && !target.searchParams.get("pin")) target.searchParams.set("pin", pin);
  if (token && !target.searchParams.get("token")) target.searchParams.set("token", token);

  const h = new Headers();
  h.set("Content-Type", "application/octet-stream");
  h.set("X-Op", op);
  for (const k of Object.keys(headers || {})) h.set(k, headers[k]);

  return stub.fetch(
    new Request(target.toString(), {
      method: "POST",
      headers: h,
      body: bytes,
    })
  );
}

function withCors(res, origin) {
  const headers = new Headers(res.headers);
  const c = corsHeaders(origin);
  for (const k of Object.keys(c)) headers.set(k, c[k]);
  return new Response(res.body, { status: res.status, headers });
}
