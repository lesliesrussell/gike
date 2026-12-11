import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@synonymdev/pubky";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Store } from "../src/store";
import { GikeApp } from "../src/headless";
import { createMcpServer } from "../src/mcp";
import { parseApiArgs } from "../src/headless-cli";
import { type ProfileSnapshot } from "../src/profile";

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "gike-headless-")),
    store = new Store(dir),
    other = new Store(dir);
  const owner = Keypair.random().publicKey.z32();
  store.setIdentity(owner);
  const snapshot: ProfileSnapshot = {
    owner,
    path: "/pub/pubky.app/profile.json",
    legacy: null,
    documents: {
      "/pub/social/v1/profile.json": null,
      "/pub/mypubky.com/card.json": null,
      "/pub/pubky.app/profile.json": {
        name: "Alice",
        bio: "Original",
        links: [],
        image: "",
        status: "",
      },
    },
  };
  let writes = 0;
  const actions = {
    async close() {},
    async logout() {},
    async saveProfile() {
      writes++;
      return owner;
    },
  };
  const app = new GikeApp({
    store,
    profiles: {
      async load() {
        return structuredClone(snapshot);
      },
    },
    follow: actions,
    profile: actions,
    backup: actions,
  });
  return {
    app,
    store,
    other,
    snapshot,
    writes: () => writes,
    async close() {
      await app.close();
      store.close();
      other.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test("headless draft review rejects stale revisions and preserves edits from another client", async () => {
  const f = await fixture();
  try {
    const initial = (await f.app.execute("profile.draft.get")) as any;
    const updated = (await f.app.execute("profile.draft.update", {
      revision: initial.revision,
      patch: { bio: "Headless edit" },
    })) as any;
    expect(updated.draft.bio).toBe("Headless edit");
    expect(updated.media).toEqual([]);
    await expect(
      f.app.execute("profile.publish", { revision: initial.revision, confirm: true }),
    ).rejects.toThrow("State changed");
    await expect(f.app.execute("profile.publish", { revision: updated.revision })).rejects.toThrow(
      "confirm",
    );
    expect(f.writes()).toBe(0);
    const saved = f.store.profileDraft(f.snapshot.owner)!;
    const draft = { ...saved.draft, bio: "Other client" };
    f.other.saveProfileDraft(saved.snapshot, draft, [], saved.revision);
    expect(() => f.store.saveProfileDraft(saved.snapshot, saved.draft, [], saved.revision)).toThrow(
      "another client",
    );
    expect(() => f.store.clearProfileDraft(f.snapshot.owner, saved.revision)).toThrow(
      "another client",
    );
    expect(f.store.profileDraft(f.snapshot.owner)?.draft.bio).toBe("Other client");
    await expect(
      f.app.execute("profile.publish", { revision: updated.revision, confirm: true }),
    ).rejects.toThrow("State changed");
    expect(f.writes()).toBe(0);
  } finally {
    await f.close();
  }
});
test("official MCP client initializes, discovers and calls tools with structured errors", async () => {
  const f = await fixture(),
    server = createMcpServer(f.app),
    client = new Client({ name: "test", version: "1" }),
    [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(a);
    await client.connect(b);
    const listed = await client.listTools();
    expect(listed.tools.some((t) => t.name === "gike_profile_publish")).toBe(true);
    const result = await client.callTool({ name: "gike_status", arguments: {} });
    expect(result.structuredContent).toEqual({
      ok: true,
      result: { identity: f.snapshot.owner, contacts: 0, hasDraft: false },
    });
    const invalid = await client.callTool({
      name: "gike_profile_publish",
      arguments: { confirm: true, revision: "0".repeat(64) },
    });
    expect(invalid.isError).toBe(true);
    expect((invalid.structuredContent as any).error.code).toBe("REVISION_CONFLICT");
    await client.ping();
  } finally {
    await client.close();
    await server.close();
    await f.close();
  }
});
test("read-only MCP omits all mutation tools", async () => {
  const f = await fixture(),
    server = createMcpServer(f.app, true),
    client = new Client({ name: "test", version: "1" }),
    [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(a);
    await client.connect(b);
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    expect(tools.some((t) => t.name === "gike_profile_publish")).toBe(false);
  } finally {
    await client.close();
    await server.close();
    await f.close();
  }
});
test("CLI supports typed flags and rejects unknown flags and direct passphrases", async () => {
  expect(
    await parseApiArgs(["profile.draft.update", "--revision", "0".repeat(64), "--bio", "My bio"]),
  ).toEqual({
    name: "profile.draft.update",
    args: { revision: "0".repeat(64), patch: { bio: "My bio" } },
  });
  expect(
    (
      await parseApiArgs([
        "follow.set",
        "--key",
        Keypair.random().publicKey.z32(),
        "--following=false",
        "--confirm",
      ])
    ).args.following,
  ).toBe(false);
  await expect(parseApiArgs(["status", "--surprise"])).rejects.toThrow("Unknown flag");
  await expect(parseApiArgs(["backup.create", "--passphrase", "secret"])).rejects.toThrow(
    "Unknown flag",
  );
});

test("stdio MCP subprocess speaks protocol without TUI output and exits cleanly", async () => {
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const dir = await mkdtemp(join(tmpdir(), "gike-stdio-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["src/cli.ts", "mcp", "--read-only", "--data-dir", dir],
    stderr: "pipe",
  });
  const client = new Client({ name: "stdio-test", version: "1" });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: "gike_status", arguments: {} });
    expect(result.structuredContent).toEqual({
      ok: true,
      result: { identity: null, contacts: 0, hasDraft: false },
    });
    await client.ping();
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

test("authorization broker retains a resumed relay listener across pending polls and frees it on cancel", async () => {
  const { AuthBroker } = await import("../src/auth-broker");
  const f = await fixture();
  let resumes = 0,
    frees = 0;
  let stored: string | null = JSON.stringify({
    version: 1,
    state: "private-test-state",
    owner: f.snapshot.owner,
    caps: "/pub/social/v1/follows/:rw",
    purpose: "follow",
    createdAt: Date.now(),
  });
  const vault = {
    async get() {
      return stored;
    },
    async set(value: string) {
      stored = value;
    },
    async delete() {
      stored = null;
    },
  };
  const sdk = {
    resumeGrantAuthFlow() {
      resumes++;
      return {
        async tryPollOnce() {
          return undefined;
        },
        free() {
          frees++;
        },
      };
    },
  };
  const broker = new AuthBroker(f.store, sdk as any, vault, () => vault);
  try {
    expect(await broker.poll()).toEqual({ status: "pending" });
    expect(await broker.poll()).toEqual({ status: "pending" });
    expect(resumes).toBe(1);
    expect(frees).toBe(0);
    await broker.cancel();
    expect(frees).toBe(1);
    expect(stored).toBeNull();
  } finally {
    broker.close();
    await f.close();
  }
});
