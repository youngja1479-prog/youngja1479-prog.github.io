# gkc-chat-room Worker (채팅방 서버)

- 주소: `https://gkc-chat-room.youngja1479.workers.dev`
- `worker.js` 한 파일(ES module). 방 하나 = Durable Object `Room` 하나.
- 저장: Durable Object 스토리지 — 메시지 `m:<seq>`, 파일 정보 `fm:<fileId>`, 파일 내용 `f:<fileId>:<조각번호>`(64KiB 조각), 통계 `fstat`.
- 인증: 방 PIN(`X-Room-Pin` 헤더 · `?pin=` · 본문 `pin`) 또는 입장 토큰(`Authorization: Bearer`). 업로드·다운로드·삭제 모두 같은 인증이 필요하다.

## API 요약

| 용도 | 요청 |
|---|---|
| 방 만들기 | `POST /api/rooms` `{roomId, pin, sender}` |
| 입장(토큰) | `POST /api/rooms/:id/enter` `{pin}` |
| 메시지 읽기 | `GET /api/rooms/:id/messages?after=<seq>` / `?latest=<N>` |
| 메시지 쓰기 | `POST /api/rooms/:id/messages` `{sender, text, pin}` |
| 파일·사진 업로드 | `POST /api/rooms/:id/upload` — multipart(`file`, `sender`, `caption`, `type`(선택), `pin`(선택)) · JSON `{filename, type, data(base64), sender, caption, pin}` · 원시 바이트(`Content-Type: <형식>`, `X-File-Name`, `X-Sender`) |
| 파일 받기 | `GET /api/rooms/:id/files/:fileId` (`?dl=1` 이면 첨부로) |
| 파일·메시지 삭제 | `DELETE /api/rooms/:id/files/:fileId` |
| 대화 비우기 | `DELETE /api/rooms/:id/messages` (첨부 파일까지) |

업로드 응답: `201 {ok:true, message:{seq, sender, text, at, attachments:[{id, name, type, size, kind}]}, file:{…}}`

## 제한

- 허용 형식: `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/pdf`, `text/plain`, `text/markdown`, `text/csv`, `application/json`, `…wordprocessingml.document`(docx), `…spreadsheetml.sheet`(xlsx), `…presentationml.presentation`(pptx)
- 크기: 이미지 5MB · 문서 10MB · 방당 200MB/200개
- 이미지는 머리말 바이트(PNG/JPEG/GIF/WebP)와 PDF(`%PDF-`)로 실제 내용을 확인하고, 텍스트는 NUL 바이트를 거부한다. `.txt`로 위장한 HTML은 이름이 `.txt`로 보정되고 `text/plain` + `attachment` + `nosniff` 로만 내려간다.
- 내려받기 응답 헤더: `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Disposition`(이미지 inline · 문서 attachment, 파일 이름은 RFC 5987).
- HTML·SVG·JS·실행 파일은 415 로 거부한다.

## 배포

Cloudflare API 토큰(`CLOUDFLARE_API_TOKEN`, Workers Scripts 편집 권한)이 있을 때
`python3 work/chat-room/deploy_worker.py` (저장소 밖 작업 사본) 또는 wrangler 로 배포한다.
PIN·API 토큰은 저장소에 넣지 않는다.
