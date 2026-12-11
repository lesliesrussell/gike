import {
  ENCRYPTED_FORMAT,
  KDF,
  BackupLockedError,
  deriveBackupKey,
  newBackupSalt,
  sealBackup,
  openBackup,
  type BackupProtection,
} from "./backup-crypto";
import { Pubky } from "@synonymdev/pubky";
import { mkdir, open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { normalizeKey } from "./network";
export interface BackupEntry {
  path: `/pub/${string}` | `/priv/${string}`;
  size: number;
  sha256: string;
}
export interface PublicBackup {
  format: "pubky-public-backup.v1" | "pubky-data-backup.v1";
  owner: string;
  createdAt: string;
  entries: BackupEntry[];
}
const MAX_BYTES = 250 * 1024 * 1024,
  MAX_FILE = 10 * 1024 * 1024;
export function dataPath(value: string): value is `/pub/${string}` | `/priv/${string}` {
  return (
    (value.startsWith("/pub/") || value.startsWith("/priv/")) &&
    !value.endsWith("/") &&
    value.length <= 2048 &&
    !/[\\%?#\x00-\x20\x7f]/.test(value) &&
    value
      .split("/")
      .slice(1)
      .every((s) => s && s !== "." && s !== "..")
  );
}
export function publicPath(value: string): value is `/pub/${string}` {
  return dataPath(value) && value.startsWith("/pub/");
}
async function bytes(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Backup read failed (HTTP ${response.status})`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty backup response");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("Backup size limit exceeded");
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(parts);
}
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
async function writeNew(path: string, data: Uint8Array | string) {
  const f = await open(path, "wx", 0o600);
  try {
    await f.writeFile(data);
  } finally {
    await f.close();
  }
}
async function readRegular(path: string, limit: number): Promise<Uint8Array> {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("Invalid backup file size/type");
    const data = new Uint8Array(stat.size);
    let n = 0;
    while (n < data.length) {
      const part = await f.read(data, n, data.length - n, n);
      if (!part.bytesRead) throw new Error("Backup file changed");
      n += part.bytesRead;
    }
    return data;
  } finally {
    await f.close();
  }
}
export interface BackupStorage {
  list(path: "/pub/" | "/priv/", cursor?: string): Promise<string[]>;
  get(path: BackupEntry["path"]): Promise<Response>;
}
export async function backupData(
  value: string,
  directory: string,
  storage: BackupStorage,
  includePrivate: boolean,
  progress: (count: number) => void = () => {},
  signal?: AbortSignal,
  protection?: BackupProtection,
): Promise<PublicBackup> {
  if (includePrivate && !protection) throw new Error("Private-data backups require a passphrase");
  const owner = normalizeKey(value);
  const manifest: PublicBackup = {
    format: includePrivate ? "pubky-data-backup.v1" : "pubky-public-backup.v1",
    owner,
    createdAt: new Date().toISOString(),
    entries: [],
  };
  if (protection && protection.passphrase.length < 12)
    throw new Error("Use a backup passphrase of at least 12 characters");
  const salt = protection ? newBackupSalt() : undefined;
  const key = protection ? await deriveBackupKey(protection.passphrase, salt!) : undefined;
  try {
    await mkdir(directory, { mode: 0o700 });
    await mkdir(join(directory, "files"), { mode: 0o700 });
    let total = 0;
    const seen = new Set<string>();
    for (const root of (includePrivate ? ["/pub/", "/priv/"] : ["/pub/"]) as (
      "/pub/" | "/priv/"
    )[]) {
      let cursor: string | undefined;
      while (true) {
        signal?.throwIfAborted();
        let entries: string[];
        try {
          entries = await storage.list(root, cursor);
        } catch (error) {
          if (
            [404, 410].includes((error as { data?: { statusCode?: number } }).data?.statusCode ?? 0)
          )
            break;
          throw error;
        }
        if (!entries.length) break;
        if (cursor === entries.at(-1)) throw new Error("Homeserver repeated a backup page");
        cursor = entries.at(-1);
        for (const address of entries) {
          signal?.throwIfAborted();
          const prefix = `pubky://${owner}`;
          const path = address.startsWith(prefix) ? address.slice(prefix.length) : address;
          if (!dataPath(path) || !path.startsWith(root) || seen.has(path))
            throw new Error("Invalid, foreign or duplicate backup path");
          if (manifest.entries.length >= 5000) throw new Error("Backup exceeds 5000 files");
          seen.add(path);
          const data = await bytes(await storage.get(path), Math.min(MAX_FILE, MAX_BYTES - total));
          total += data.length;
          await writeNew(
            join(directory, "files", `${manifest.entries.length}.bin`),
            key ? sealBackup(data, key, `file:${manifest.entries.length}`) : data,
          );
          manifest.entries.push({ path, size: data.length, sha256: hash(data) });
          progress(manifest.entries.length);
        }
      }
    }
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    if (manifestBytes.length > 2 * 1024 * 1024)
      throw new Error("Backup manifest exceeds 2 MiB; completed archive was not written");
    if (key)
      await writeNew(
        join(directory, "encrypted.json"),
        JSON.stringify({
          format: ENCRYPTED_FORMAT,
          kdf: KDF,
          salt: salt!.toString("base64"),
          manifest: sealBackup(manifestBytes, key, "manifest").toString("base64"),
        }),
      );
    else await writeNew(join(directory, "manifest.json"), manifestBytes);
    return manifest;
  } finally {
    key?.fill(0);
  }
}
export async function backupPublic(
  value: string,
  directory: string,
  progress: (count: number) => void = () => {},
  sdk = new Pubky(),
  signal?: AbortSignal,
  protection?: BackupProtection,
): Promise<PublicBackup> {
  const owner = normalizeKey(value),
    storage = sdk.publicStorage;
  try {
    return await backupData(
      owner,
      directory,
      {
        list: (_path, cursor) => storage.list(`pubky://${owner}/pub/`, cursor, false, 100, false),
        get: (path) => storage.get(`pubky://${owner}${path}` as `pubky://${string}/pub/${string}`),
      },
      false,
      progress,
      signal,
      protection,
    );
  } finally {
    storage.free();
  }
}
export async function readBackup(
  directory: string,
  protection?: BackupProtection,
  signal?: AbortSignal,
): Promise<{ manifest: PublicBackup; files: Uint8Array[] }> {
  let manifest: PublicBackup;
  let key: Buffer | undefined;
  try {
    let encrypted: Uint8Array | undefined;
    try {
      encrypted = await readRegular(join(directory, "encrypted.json"), 4 * 1024 * 1024);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (encrypted) {
      const header = JSON.parse(new TextDecoder().decode(encrypted));
      if (
        header.format !== ENCRYPTED_FORMAT ||
        JSON.stringify(header.kdf) !== JSON.stringify(KDF) ||
        typeof header.salt !== "string" ||
        typeof header.manifest !== "string"
      )
        throw new Error("Invalid encrypted backup header");
      if (!protection) throw new BackupLockedError();
      key = await deriveBackupKey(protection.passphrase, Buffer.from(header.salt, "base64"));
      manifest = JSON.parse(
        openBackup(Buffer.from(header.manifest, "base64"), key, "manifest").toString("utf8"),
      );
    } else
      manifest = JSON.parse(
        new TextDecoder().decode(
          await readRegular(join(directory, "manifest.json"), 2 * 1024 * 1024),
        ),
      );
    if (
      !manifest ||
      !["pubky-public-backup.v1", "pubky-data-backup.v1"].includes(manifest.format) ||
      !Array.isArray(manifest.entries) ||
      manifest.entries.length > 5000
    )
      throw new Error("Invalid data-backup manifest");
    manifest.owner = normalizeKey(manifest.owner);
    let total = 0;
    const seen = new Set<string>(),
      files: Uint8Array[] = [];
    for (const [i, entry] of manifest.entries.entries()) {
      signal?.throwIfAborted();
      if (
        !entry ||
        typeof entry.path !== "string" ||
        !dataPath(entry.path) ||
        (manifest.format === "pubky-public-backup.v1" && !publicPath(entry.path)) ||
        seen.has(entry.path) ||
        !Number.isSafeInteger(entry.size) ||
        entry.size < 0 ||
        entry.size > MAX_FILE ||
        !/^[0-9a-f]{64}$/.test(entry.sha256)
      )
        throw new Error("Invalid backup entry");
      seen.add(entry.path);
      total += entry.size;
      if (total > MAX_BYTES) throw new Error("Backup exceeds 250 MiB");
      const raw = await readRegular(join(directory, "files", `${i}.bin`), MAX_FILE + 28);
      const data = key ? openBackup(raw, key, `file:${i}`) : raw;
      if (data.length !== entry.size || hash(data) !== entry.sha256)
        throw new Error("Backup integrity check failed; nothing was restored");
      files.push(data);
    }
    return { manifest, files };
  } finally {
    key?.fill(0);
  }
}
