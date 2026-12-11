import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { join } from "node:path";

export interface CredentialVault {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  delete(): Promise<void>;
}
// Isolate sessions belonging to separate local profiles/test directories.
export function credentialName(
  directory = process.env.GIKE_DATA_DIR ?? join(homedir(), ".local", "share", "gike"),
) {
  return createHash("sha256").update(resolve(directory)).digest("hex");
}
export function systemVault(name = credentialName()): CredentialVault {
  const address = { service: "gike.pubky.session.v1", name };
  return {
    get: () => Bun.secrets.get(address),
    set: async (value) => {
      await Bun.secrets.set({ ...address, value });
    },
    delete: async () => {
      await Bun.secrets.delete(address);
    },
  };
}
