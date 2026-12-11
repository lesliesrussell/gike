import { test, expect } from "bun:test";
import { Keypair } from "@synonymdev/pubky";
import { buildFollow, deletionPaths } from "pubky-social-specs";
import { PubkyNetwork, FOLLOW_CAPABILITIES, type SdkPort, type SessionPort } from "../src/network";

function fixture(legacy = false) {
  const owner = Keypair.random().publicKey.z32(),
    target = Keypair.random().publicKey.z32();
  const files = new Map<string, Uint8Array>();
  const writes: string[] = [],
    removals: string[] = [],
    requests: string[] = [];
  let credential: string | null = null,
    revoked = 0;
  const sessions = new Map<string, SessionPort>();
  const sdk: SdkPort = {
    publicStorage: {
      async exists(address) {
        return address.endsWith(
          legacy ? "/pub/pubky.app/profile.json" : "/pub/social/v1/profile.json",
        );
      },
    },
    async restoreSession(token) {
      return sessions.get(token)!;
    },
    async startGrantAuthFlow(caps, _kind, options) {
      requests.push(caps);
      if (requests.length > 1) expect(options.expectedSigner).toBe(owner);
      const token = `grant-${requests.length}`;
      const session: SessionPort = {
        info: { publicKey: { z32: () => owner }, capabilities: caps ? caps.split(",") : [] },
        async exportLocalSecret() {
          return token;
        },
        async signout() {
          revoked++;
        },
        free() {},
        storage: {
          async exists(path) {
            return files.has(path);
          },
          async putBytes(path, bytes) {
            files.set(path, bytes);
            writes.push(path);
          },
          async delete(path) {
            files.delete(path);
            removals.push(path);
          },
        },
      };
      sessions.set(token, session);
      return {
        authorizationUrl: "pubkyauth://signin_grant?af=v1",
        async tryPollOnce() {
          return session;
        },
        free() {},
      };
    },
  };
  const client = new PubkyNetwork(() => {}, undefined, {
    sdk,
    open: async () => {},
    expectedKey: () => owner,
    vault: {
      async get() {
        return credential;
      },
      async set(v) {
        credential = v;
      },
      async delete() {
        credential = null;
      },
    },
  });
  return { owner, target, client, files, writes, removals, requests, revoked: () => revoked };
}

test("follow upgrades only follow permissions and writes the official Pubky record idempotently", async () => {
  const f = fixture();
  expect(f.requests).toEqual([]);
  const result = await f.client.setFollowing(f.target, true);
  expect(result.changed).toBe(true);
  expect(f.requests).toEqual([FOLLOW_CAPABILITIES]);
  expect(f.revoked()).toBe(0);
  const path = buildFollow(f.owner, f.target).path;
  expect(f.writes).toEqual([path]);
  expect(JSON.parse(new TextDecoder().decode(f.files.get(path)))).toHaveProperty("created_at");
  expect((await f.client.setFollowing(f.target, true)).changed).toBe(false);
  expect(f.writes).toHaveLength(1);
  expect(f.writes.every((p) => p.startsWith("/pub/social/v1/follows/"))).toBe(true);
  await f.client.close();
});

test("unfollow removes both legacy and v1 copies so older apps cannot resurrect the follow", async () => {
  const f = fixture();
  for (const path of deletionPaths({ kind: "follow", id: f.target }))
    f.files.set(path, new Uint8Array());
  expect((await f.client.setFollowing(f.target, false)).changed).toBe(true);
  expect(f.removals).toEqual(deletionPaths({ kind: "follow", id: f.target }));
  expect(f.files.size).toBe(0);
  await f.client.close();
});

test("an invalid target cannot trigger authentication or arbitrary storage writes", async () => {
  const f = fixture();
  await expect(f.client.setFollowing("../../profile.json", true)).rejects.toThrow();
  expect(f.requests).toHaveLength(0);
  expect(f.writes).toHaveLength(0);
  await expect(f.client.setFollowing(f.owner, true)).rejects.toThrow("yourself");
  expect(f.requests).toHaveLength(0);
  await f.client.close();
});

test("declining a follow permission upgrade keeps the original identity session usable", async () => {
  const owner = Keypair.random().publicKey.z32(),
    target = Keypair.random().publicKey.z32();
  let originalRevoked = false,
    declinedRevoked = false;
  const original: SessionPort = {
    info: { publicKey: { z32: () => owner }, capabilities: [] },
    async exportLocalSecret() {
      return "original";
    },
    async signout() {
      originalRevoked = true;
    },
    free() {},
  };
  const declined: SessionPort = {
    ...original,
    async signout() {
      declinedRevoked = true;
    },
  };
  let stored: string | null = JSON.stringify({ version: 1, key: owner, secret: "original" });
  const client = new PubkyNetwork(() => {}, undefined, {
    open: async () => {},
    vault: {
      async get() {
        return stored;
      },
      async set(v) {
        stored = v;
      },
      async delete() {
        stored = null;
      },
    },
    sdk: {
      async restoreSession() {
        return original;
      },
      async startGrantAuthFlow() {
        return {
          authorizationUrl: "pubkyauth://signin_grant?af=v1",
          async tryPollOnce() {
            return declined;
          },
          free() {},
        };
      },
    },
  });
  await expect(client.setFollowing(target, true)).rejects.toThrow("Follow access was not approved");
  expect(originalRevoked).toBe(false);
  expect(declinedRevoked).toBe(true);
  expect(await client.restore()).toBe(owner);
  expect(JSON.parse(stored!).secret).toBe("original");
  await client.close();
});

test("legacy profiles repair a v1-only follow at the path their index consumes", async () => {
  const f = fixture(true);
  const modern = buildFollow(f.owner, f.target);
  f.files.set(modern.path, modern.body);
  expect((await f.client.setFollowing(f.target, true)).changed).toBe(true);
  expect(f.writes).toEqual([`/pub/pubky.app/follows/${f.target}`]);
  expect((await f.client.setFollowing(f.target, true)).changed).toBe(false);
  await f.client.close();
});
