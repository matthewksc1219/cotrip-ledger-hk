// Optional password-encrypted backup (AES-GCM + PBKDF2 via WebCrypto).
// The password is never stored anywhere.
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i += 8190) out += btoa(String.fromCharCode.apply(null, [...bytes.subarray(i, i + 8190)]));
  return out;
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFrom(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: 150_000, hash: "SHA-256" },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}
export async function encryptBackup(plain: string, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(password, salt);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, enc.encode(plain));
  return JSON.stringify({ app: "tripsplit-hk", encrypted: true, schemaVersion: 1, exportedAt: new Date().toISOString(), salt: b64(salt), iv: b64(iv), data: b64(cipher) }, null, 2);
}
export async function decryptBackup(text: string, password: string): Promise<string> {
  const obj = JSON.parse(text) as { encrypted?: boolean; salt?: string; iv?: string; data?: string };
  if (!obj.encrypted || !obj.salt || !obj.iv || !obj.data) throw new Error("not encrypted backup");
  const key = await keyFrom(password, unb64(obj.salt));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(obj.iv) as BufferSource }, key, unb64(obj.data) as BufferSource);
  return dec.decode(plain);
}
export const isEncryptedBackup = (text: string) => {
  try { return (JSON.parse(text) as { encrypted?: boolean }).encrypted === true; } catch { return false; }
};
