import "server-only";
import { prisma } from "@/lib/db";
import { isApiTokenAllowed } from "./allowlist";
import { hashApiToken, parseBearerToken } from "./token";

/**
 * `/api/v1/*` 라우트의 유일한 인증 수단. 세션(getSession)은 쓰지 않는다.
 * 토큰 원문은 로그·반환값에 남기지 않는다.
 */
export async function authenticateApiToken(
  req: Request,
): Promise<{ userId: string; tokenId: string } | null> {
  const token = parseBearerToken(req.headers.get("authorization"));
  if (!token) return null;

  const row = await prisma.apiToken.findFirst({
    where: { tokenHash: hashApiToken(token), revokedAt: null },
    select: { id: true, userId: true, user: { select: { email: true } } },
  });
  if (!row) return null;
  if (!isApiTokenAllowed(row.user.email)) return null;

  // 다음 설계(구독 검사)는 허용 목록 검사 바로 뒤, 이 한 곳에 들어간다.

  await prisma.apiToken
    .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
    .catch(() => {});

  return { userId: row.userId, tokenId: row.id };
}
