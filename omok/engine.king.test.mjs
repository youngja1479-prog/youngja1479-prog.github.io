/* 병맛오목 킹 규칙 단위 테스트: node omok/engine.king.test.mjs */
import assert from "node:assert/strict";
import {
  emptyBoard, randomChessPiece, applyTransform, validateChessMove, applyChessMove,
  applyFlick, FlickSim, applyResize, hasKing, findKing,
  kingAttackers, isKingInCheck, isCheckmate, canResolveCheck, canResolveCheckByChessMove,
} from "./engine.js";

const put = (board, r, c, color, chess, size = "M") => {
  board[r][c] = [chess ? { color, size, chess } : { color, size }];
  return board;
};

/* 1. 킹은 인당 1개: 제외 목록을 주면 K가 안 나오고, 킹이 있으면 변신에서 K가 빠진다 */
for (let i = 0; i < 500; i++) assert.notEqual(randomChessPiece(["K"]), "K");
{
  const b = emptyBoard();
  put(b, 7, 7, "B", "K");
  put(b, 7, 8, "B", null);
  for (let i = 0; i < 200; i++) {
    const res = applyTransform(b, 7, 8, "B");
    assert.equal(res.ok, true);
    assert.notEqual(res.piece, "K", "킹이 이미 있으면 두 번째 킹이 나오면 안 된다");
  }
  const forced = applyTransform(b, 7, 8, "B", "K");
  assert.notEqual(forced.piece, "K", "K를 명시해도 킹이 이미 있으면 제외된다");
  const b2 = emptyBoard();
  put(b2, 7, 7, "B", null);
  assert.equal(applyTransform(b2, 7, 7, "B", "K").piece, "K", "킹이 없으면 K 변신 가능");
  /* 상대 킹은 내 킹 제한과 무관 */
  const b3 = emptyBoard();
  put(b3, 7, 7, "W", "K");
  put(b3, 7, 8, "B", null);
  assert.equal(applyTransform(b3, 7, 8, "B", "K").piece, "K");
}

/* 2. 킹은 잡을 수 없다 (킹이 든 스택 통째로 잡기도 불가) */
{
  const b = emptyBoard();
  put(b, 7, 7, "W", "K");
  put(b, 7, 10, "B", "Q");
  const v = validateChessMove(b, 7, 10, 7, 7, "B");
  assert.equal(v.ok, false);
  assert.equal(v.code, "king_immortal");
  assert.equal(applyChessMove(b, 7, 10, 7, 7, "B").ok, false);

  const b2 = emptyBoard();
  b2[7][7] = [{ color: "W", size: "M", chess: "K" }, { color: "W", size: "M" }];
  put(b2, 7, 10, "B", "Q");
  assert.equal(validateChessMove(b2, 7, 10, 7, 7, "B").code, "king_immortal");

  /* 일반 기물은 여전히 잡을 수 있다 */
  const b3 = emptyBoard();
  put(b3, 7, 7, "W", "Q");
  put(b3, 7, 10, "B", "Q");
  assert.equal(validateChessMove(b3, 7, 10, 7, 7, "B").ok, true);
}

/* 3. 킹은 알까기에 맞아도 움직이지 않고 떨어지지 않는다 */
{
  const b = emptyBoard();
  put(b, 7, 5, "B", null);
  put(b, 7, 7, "W", "K");
  const sim = new FlickSim(b, { r: 7, c: 5 }, 14, 0);
  sim.run();
  const kingBody = sim.bodies.find((x) => x.chess === "K");
  assert.equal(kingBody.x, 7);
  assert.equal(kingBody.y, 7);
  assert.equal(kingBody.moved, false);
  assert.equal(kingBody.fallen, false);
  assert.equal(sim.falls.some((f) => f.chess === "K"), false);
  assert.deepEqual(findKing(sim.resultBoard, "W"), { r: 7, c: 7 });

  /* 킹을 직접 발사해도 제자리 */
  const res = applyFlick(b, { r: 7, c: 7 }, 14, 0);
  assert.deepEqual(findKing(res.board, "W"), { r: 7, c: 7 });
}

/* 4. 크기 조절로 킹을 보드 밖으로 밀어 죽일 수 없다 */
{
  const b = emptyBoard();
  put(b, 0, 0, "W", "K");
  put(b, 0, 1, "B", null);
  const res = applyResize(b, 0, 1, "B", "L", 0);
  assert.equal(res.ok, false);
  assert.equal(res.code, "king_immortal");
  assert.equal(hasKing(b, "W"), true);
}

/* 5. 체크 판정: 레이/나이트/폰 공격, 경로 차단 시 체크 아님 */
{
  const b = emptyBoard();
  put(b, 7, 7, "W", "K");
  put(b, 7, 12, "B", "R");
  assert.equal(isKingInCheck(b, "W"), true);
  assert.deepEqual(kingAttackers(b, "W"), [{ r: 7, c: 12, piece: "R" }]);
  put(b, 7, 9, "W", null); /* 경로 차단 */
  assert.equal(isKingInCheck(b, "W"), false);

  const b2 = emptyBoard();
  put(b2, 7, 7, "W", "K");
  put(b2, 5, 6, "B", "N");
  assert.equal(isKingInCheck(b2, "W"), true, "나이트 체크");

  const b3 = emptyBoard();
  put(b3, 7, 7, "W", "K");
  put(b3, 6, 6, "B", "P");
  assert.equal(isKingInCheck(b3, "W"), true, "폰 대각선 체크");
  const b4 = emptyBoard();
  put(b4, 7, 7, "W", "K");
  put(b4, 6, 7, "B", "P");
  assert.equal(isKingInCheck(b4, "W"), false, "폰은 직선으로 공격하지 않는다");
}

/* 6. 체크지만 킹이 피할 수 있으면 체크메이트가 아니다 */
{
  const b = emptyBoard();
  put(b, 0, 0, "W", "K");
  put(b, 2, 2, "B", "Q");
  assert.equal(isKingInCheck(b, "W"), true);
  assert.equal(canResolveCheckByChessMove(b, "W"), true);
  assert.equal(isCheckmate(b, "W"), false);
}

/* 7. 체크메이트: 구석 킹 + 보호받는 퀸. 체스 행동으로는 못 풀지만
      회피 턴의 병맛 행동(킹 되돌리기 등)으로는 풀 수 있다 */
{
  const b = emptyBoard();
  put(b, 0, 0, "W", "K");
  put(b, 1, 1, "B", "Q");
  put(b, 1, 5, "B", "R"); /* 퀸 보호 + 1행 커버 */
  assert.equal(isKingInCheck(b, "W"), true);
  assert.equal(canResolveCheckByChessMove(b, "W"), false);
  assert.equal(isCheckmate(b, "W"), true);
  assert.equal(canResolveCheck(b, "W"), true, "킹 되돌리기 등 병맛 행동으로는 해소 가능");
}

/* 8. 체크메이트여도 돌 놓기로 경로를 막으면 회피 성공 */
{
  const b = emptyBoard();
  put(b, 0, 0, "W", "K");
  put(b, 0, 5, "B", "R"); /* 체크 */
  put(b, 2, 1, "B", "Q"); /* 킹의 도망 칸 (0,1)(1,0)(1,1) 커버 */
  assert.equal(isCheckmate(b, "W"), true);
  assert.equal(canResolveCheck(b, "W"), true, "(0,2)에 돌을 놓아 룩 경로 차단 가능");
}

/* 9. 공격 기물을 잡을 수 있으면 체크메이트가 아니다 */
{
  const b = emptyBoard();
  put(b, 0, 0, "W", "K");
  put(b, 1, 1, "B", "Q"); /* 보호받지 않는 퀸 */
  assert.equal(isKingInCheck(b, "W"), true);
  assert.equal(isCheckmate(b, "W"), false, "킹이 퀸을 잡을 수 있다");
}

console.log("king rule tests: all passed");
