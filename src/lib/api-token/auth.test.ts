import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.fn();
const update = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: { apiToken: { findFirst: (...a: unknown[]) => findFirst(...a), update: (...a: unknown[]) => update(...a) } },
}));

import { authenticateApiToken } from "./auth";
import { generateApiToken } from "./token";

function req(authorization?: string) {
  return new Request("http://x/api/v1/diaries", {
    headers: authorization ? { authorization } : {},
  });
}

describe("authenticateApiToken", () => {
  beforeEach(() => {
    findFirst.mockReset();
    update.mockReset();
    update.mockResolvedValue({});
    vi.stubEnv("API_TOKEN_ALLOWED_EMAILS", "a@example.com");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("헤더가 없으면 null이고 DB를 부르지 않는다", async () => {
    expect(await authenticateApiToken(req())).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("mem_ 형식이 아니면 null이고 DB를 부르지 않는다", async () => {
    expect(await authenticateApiToken(req("Bearer abc"))).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("모르는 해시는 null", async () => {
    findFirst.mockResolvedValue(null);
    const { token, tokenHash } = generateApiToken();
    expect(await authenticateApiToken(req(`Bearer ${token}`))).toBeNull();
    expect(findFirst.mock.calls[0][0].where).toEqual({ tokenHash, revokedAt: null });
  });

  it("폐기된 토큰은 조회 조건(revokedAt: null)에서 걸러진다", async () => {
    findFirst.mockResolvedValue(null);
    const { token } = generateApiToken();
    await authenticateApiToken(req(`Bearer ${token}`));
    expect(findFirst.mock.calls[0][0].where.revokedAt).toBeNull();
  });

  it("허용 목록에 없는 주인이면 null", async () => {
    findFirst.mockResolvedValue({ id: "t1", userId: "u1", user: { email: "b@example.com" } });
    const { token } = generateApiToken();
    expect(await authenticateApiToken(req(`Bearer ${token}`))).toBeNull();
    expect(update).not.toHaveBeenCalled();
  });

  it("유효하고 허용되면 { userId, tokenId }를 주고 lastUsedAt을 갱신한다", async () => {
    findFirst.mockResolvedValue({ id: "t1", userId: "u1", user: { email: "A@example.com" } });
    const { token } = generateApiToken();
    expect(await authenticateApiToken(req(`Bearer ${token}`))).toEqual({ userId: "u1", tokenId: "t1" });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].where).toEqual({ id: "t1" });
    expect(update.mock.calls[0][0].data.lastUsedAt).toBeInstanceOf(Date);
  });

  it("lastUsedAt 갱신이 실패해도 던지지 않는다", async () => {
    findFirst.mockResolvedValue({ id: "t1", userId: "u1", user: { email: "a@example.com" } });
    update.mockRejectedValue(new Error("db down"));
    const { token } = generateApiToken();
    await expect(authenticateApiToken(req(`Bearer ${token}`))).resolves.toEqual({ userId: "u1", tokenId: "t1" });
  });
});
