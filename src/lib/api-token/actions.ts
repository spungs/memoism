"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { isApiTokenAllowed } from "./allowlist";
import { apiTokenNameSchema, type ApiTokenListItem } from "./schemas";
import { generateApiToken } from "./token";

const MAX_ACTIVE_TOKENS = 5;

export async function createApiTokenAction(
  name: string,
): Promise<{ ok: true; token: string; item: ApiTokenListItem } | { ok: false; error: string }> {
  const session = await getSession();
  if (!session) return { ok: false, error: "로그인이 필요합니다" };
  if (!isApiTokenAllowed(session.email)) {
    return { ok: false, error: "이 계정은 API 토큰을 만들 수 없어요" };
  }

  const parsed = apiTokenNameSchema.safeParse(name ?? "");
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "잘못된 요청" };
  }

  const active = await prisma.apiToken.count({
    where: { userId: session.userId, revokedAt: null },
  });
  if (active >= MAX_ACTIVE_TOKENS) {
    return { ok: false, error: "토큰은 5개까지 만들 수 있어요. 안 쓰는 토큰을 폐기해 주세요." };
  }

  const { token, tokenHash, prefix } = generateApiToken();
  const row = await prisma.apiToken.create({
    data: { userId: session.userId, name: parsed.data, tokenHash, prefix },
  });

  revalidatePath("/settings");
  return {
    ok: true,
    token,
    item: {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: null,
    },
  };
}

export async function revokeApiTokenAction(
  id: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await getSession();
  if (!session) return { ok: false, error: "로그인이 필요합니다" };
  if (!isApiTokenAllowed(session.email)) {
    return { ok: false, error: "이 계정은 API 토큰을 만들 수 없어요" };
  }
  if (typeof id !== "string" || !id) return { ok: false, error: "잘못된 요청" };

  const res = await prisma.apiToken.updateMany({
    where: { id, userId: session.userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (res.count === 0) return { ok: false, error: "토큰을 찾을 수 없어요" };

  revalidatePath("/settings");
  return { ok: true };
}
