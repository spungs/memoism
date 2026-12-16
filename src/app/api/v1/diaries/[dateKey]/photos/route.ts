import { NextResponse, type NextRequest } from "next/server";
import { authenticateApiToken } from "@/lib/api-token/auth";
import { parseApiDateKey } from "@/lib/api-diary/schemas";
import { photosForApi } from "@/lib/api-diary/photos";
import { apiError, apiUnauthorized, withApiV1Errors } from "@/lib/http/api-v1";

async function handleGET(
  req: NextRequest,
  { params }: { params: Promise<{ dateKey: string }> },
) {
  const auth = await authenticateApiToken(req);
  if (!auth) return apiUnauthorized();

  const { dateKey } = await params;
  const parsed = parseApiDateKey(dateKey, new Date());
  if (!parsed.ok) return apiError(400, "INVALID_INPUT", parsed.error);

  return NextResponse.json(await photosForApi(auth.userId, parsed.dateKey));
}

export const GET = withApiV1Errors(handleGET);
