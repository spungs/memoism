import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { authenticateApiToken } from "@/lib/api-token/auth";
import { parseSaveForm } from "@/lib/api-diary/schemas";
import { saveDiaryFromApi } from "@/lib/api-diary/save";
import { apiError, apiUnauthorized, withApiV1Errors } from "@/lib/http/api-v1";

async function handlePOST(req: NextRequest) {
  const auth = await authenticateApiToken(req);
  if (!auth) return apiUnauthorized();

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return apiError(
      400,
      "INVALID_INPUT",
      "요청 형식이 올바르지 않아요. multipart/form-data로 보내주세요",
    );
  }

  const parsed = parseSaveForm(form, new Date());
  if (!parsed.ok) return apiError(400, "INVALID_INPUT", parsed.error);

  const out = await saveDiaryFromApi(auth.userId, parsed.input, req.nextUrl.origin);
  if (out.status !== 200) return apiError(out.status, out.code, out.error, out.extra);

  revalidatePath("/diary");
  revalidatePath(`/diary/${out.body.diaryId}`);
  return NextResponse.json(out.body);
}

export const POST = withApiV1Errors(handlePOST);
