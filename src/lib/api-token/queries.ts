import "server-only";
import { prisma } from "@/lib/db";
import type { ApiTokenListItem } from "./schemas";

export type { ApiTokenListItem };

/** 폐기 안 된 토큰만, 최신순. */
export async function listApiTokens(userId: string): Promise<ApiTokenListItem[]> {
  const rows = await prisma.apiToken.findMany({
    where: { userId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, prefix: true, createdAt: true, lastUsedAt: true },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
  }));
}
