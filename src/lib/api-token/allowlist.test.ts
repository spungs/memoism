import { afterEach, describe, expect, it, vi } from "vitest";
import { isApiTokenAllowed } from "./allowlist";

describe("API 토큰 허용 목록", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("목록에 있으면 true (대소문자·공백 무시)", () => {
    expect(
      isApiTokenAllowed("A@Example.com", " a@example.com , b@example.com"),
    ).toBe(true);
  });

  it("목록에 없으면 false", () => {
    expect(isApiTokenAllowed("c@example.com", "a@example.com")).toBe(false);
  });

  it("환경 변수가 비었거나 없으면 아무도 못 쓴다", () => {
    vi.stubEnv("API_TOKEN_ALLOWED_EMAILS", "");
    expect(isApiTokenAllowed("a@example.com", "")).toBe(false);
    expect(isApiTokenAllowed("a@example.com", undefined)).toBe(false);
  });
});
