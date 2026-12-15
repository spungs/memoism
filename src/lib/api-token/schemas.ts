import { z } from "zod";

export const apiTokenNameSchema = z
  .string()
  .trim()
  .transform((v) => (v === "" ? "피클" : v))
  .pipe(z.string().min(1, "토큰 이름을 입력해 주세요").max(30, "토큰 이름은 30자까지 쓸 수 있어요"));

export type ApiTokenListItem = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
};
