import { describe, expect, it } from "vitest";
import { apiError, isSelfAuthenticatedApiPath, withApiV1Errors } from "./api-v1";

describe("api-v1", () => {
  it.each([
    ["/api/cron/reminder", true],
    ["/api/v1/diaries", true],
    ["/api/v1/diaries/2026-12-15", true],
    ["/api/v1", false],
    ["/api/diaries", false],
    ["/api/v10/x", false],
  ])("isSelfAuthenticatedApiPath(%s) → %s", (p, want) =>
    expect(isSelfAuthenticatedApiPath(p)).toBe(want),
  );
  it("apiError는 { code, error } 와 상태를 준다", async () => {
    const res = apiError(409, "DIARY_EXISTS", "x", { title: "t" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "DIARY_EXISTS", error: "x", title: "t" });
  });
  it("withApiV1Errors는 예외를 500 INTERNAL JSON으로 바꾼다", async () => {
    const res = await withApiV1Errors(async () => {
      throw new Error("boom");
    })();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      code: "INTERNAL",
      error: "잠시 문제가 생겼어요. 잠시 후 다시 시도해주세요.",
    });
  });
});
