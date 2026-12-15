import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "./middleware";

// 미들웨어가 요청 헤더를 바꾸면 Next는 남길 헤더 목록을 x-middleware-override-headers에 싣는다.
// 바꾸지 않으면(NextResponse.next()) 이 헤더가 없고 클라이언트가 보낸 헤더가 그대로 라우트에 간다.
function forwardedHeaderNames(res: Response): string[] | null {
  const list = res.headers.get("x-middleware-override-headers");
  return list === null ? null : list.split(",");
}

describe("middleware: 스스로 인증하는 API 경로", () => {
  it.each(["/api/v1/diaries", "/api/v1/diaries/2026-12-15", "/api/cron/reminder"])(
    "%s 는 클라이언트가 보낸 x-user-* 헤더를 넘기지 않는다",
    async (path) => {
      const req = new NextRequest(`http://localhost${path}`, {
        headers: {
          "x-user-id": "spoofed",
          "x-user-email": "a@example.com",
          "x-user-token-version": "0",
          authorization: "Bearer mem_x",
        },
      });
      const res = await middleware(req);
      const names = forwardedHeaderNames(res);
      expect(names).not.toBeNull();
      expect(names).not.toContain("x-user-id");
      expect(names).not.toContain("x-user-email");
      expect(names).not.toContain("x-user-token-version");
      // 라우트가 쓰는 Authorization은 그대로 간다.
      expect(names).toContain("authorization");
    },
  );
});
