import { createHash, randomBytes } from "node:crypto";

export const TOKEN_PREFIX = "mem_";

/** 새 토큰 원문 + DB 저장용 해시·표시용 접두사를 만든다. 원문은 한 번만 보여준다. */
export function generateApiToken(): {
  token: string;
  tokenHash: string;
  prefix: string;
} {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    token,
    tokenHash: hashApiToken(token),
    prefix: token.slice(0, 12),
  };
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** `Authorization: Bearer mem_...`에서 토큰만 꺼낸다. 형식이 맞지 않으면 null. */
export function parseBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^bearer\s+(\S+)$/i.exec(header.trim());
  if (!match || !match[1].startsWith(TOKEN_PREFIX)) return null;
  return match[1];
}
