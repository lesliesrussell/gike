import { randomBytes, scrypt, createCipheriv, createDecipheriv } from "node:crypto";
export interface BackupProtection {
  passphrase: string;
}
export const ENCRYPTED_FORMAT = "gike.encrypted-backup.v1";
export const KDF = { name: "scrypt", N: 32768, r: 8, p: 1 } as const;
export class BackupLockedError extends Error {
  constructor() {
    super("This backup is encrypted. Enter its passphrase to continue.");
    this.name = "BackupLockedError";
  }
}
export async function deriveBackupKey(passphrase: string, salt: Uint8Array): Promise<Buffer> {
  if (!passphrase || passphrase.length > 1024 || salt.length !== 16)
    throw new Error("Invalid backup passphrase or salt");
  return new Promise((resolve, reject) =>
    scrypt(
      passphrase,
      salt,
      32,
      { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}
export function newBackupSalt() {
  return randomBytes(16);
}
export function sealBackup(data: Uint8Array, key: Uint8Array, context: string): Buffer {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${ENCRYPTED_FORMAT}:${context}`));
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}
export function openBackup(data: Uint8Array, key: Uint8Array, context: string): Buffer {
  try {
    if (data.length < 28) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${ENCRYPTED_FORMAT}:${context}`));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  } catch {
    throw new Error("Wrong backup passphrase or damaged encrypted data; nothing was restored");
  }
}
