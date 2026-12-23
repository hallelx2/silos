const enc = new TextEncoder();
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

export function newId(prefix: string, now: number): string {
  let rand = "";
  for (const b of crypto.getRandomValues(new Uint8Array(14))) rand += ALPHABET[b & 31];
  return `${prefix}_${now.toString(36).padStart(9, "0")}${rand}`;
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Claim links and codes are derived, never stored: a copy of the database claims nothing.
export const claimToken = async (secret: string, sendId: string) => (await hmacHex(secret, `claim:${sendId}`)).slice(0, 48);
export const claimCode = async (secret: string, codeId: string) =>
  String(Number(BigInt(`0x${(await hmacHex(secret, `code:${codeId}`)).slice(0, 15)}`) % 1_000_000n)).padStart(6, "0");
export const claimSession = (secret: string, sendId: string, expires: number) => hmacHex(secret, `session:${sendId}:${expires}`);
