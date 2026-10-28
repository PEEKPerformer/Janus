/**
 * An unsigned JWT carrying `claims`, for tests that need a token_v2. Never
 * commit a live token: Reddit's are real credentials.
 *
 * The header lists `typ` first, so a test token never starts like a real
 * one (`eyJhbGci`, i.e. `{"alg"`) and a grep for leaked tokens stays clean.
 */
export function testJwt(claims: Record<string, unknown>): string {
  const part = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ typ: "JWT", alg: "none" })}.${part(claims)}.unsigned`;
}
