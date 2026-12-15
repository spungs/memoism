/** `API_TOKEN_ALLOWED_EMAILS`(쉼표 구분)에 이메일이 있는지. 비어 있으면 아무도 못 쓴다. */
export function isApiTokenAllowed(
  email: string,
  allowedEnv = process.env.API_TOKEN_ALLOWED_EMAILS,
): boolean {
  const allowed = (allowedEnv ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(email.trim().toLowerCase());
}
