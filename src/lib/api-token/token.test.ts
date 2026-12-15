import { describe, expect, it } from "vitest";
import {
  generateApiToken,
  hashApiToken,
  parseBearerToken,
} from "./token";

describe("API 토큰 생성·해시·헤더 파싱", () => {
  it("mem_ 접두사 + 43자 base64url, prefix는 앞 12자", () => {
    const t = generateApiToken();
    expect(t.token).toMatch(/^mem_[A-Za-z0-9_-]{43}$/);
    expect(t.prefix).toBe(t.token.slice(0, 12));
    expect(t.tokenHash).toBe(hashApiToken(t.token));
    expect(t.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("두 번 만들면 다르다", () => {
    expect(generateApiToken().token).not.toBe(generateApiToken().token);
  });

  it.each([
    ["Bearer mem_abc", "mem_abc"],
    ["bearer mem_abc", "mem_abc"],
    ["  Bearer   mem_abc  ", "mem_abc"],
    ["Bearer abc", null],
    ["mem_abc", null],
    ["", null],
    [null, null],
  ])("parseBearerToken(%j) → %j", (h, want) => {
    expect(parseBearerToken(h)).toBe(want);
  });
});
