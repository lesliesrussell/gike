import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import { Keypair } from "@synonymdev/pubky";
import { createTestRenderer } from "@opentui/core/testing";
import { Store } from "../src/store";
import { GikeTui, type IdentityClient } from "../src/tui";
import { appUrl } from "../src/apps";
import { passportUrl } from "../src/passport";

test("launcher opens the native profile editor without launching a browser", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gike-launcher-"));
  const store = new Store(directory),
    key = Keypair.random().publicKey.z32();
  const client: IdentityClient = {
    async logout() {},
    async close() {},
    cancelAuthentication() {},
  };
  store.setIdentity(key);
  const opened: string[] = [];
  const view = await createTestRenderer({ width: 110, height: 36 });
  const ui = new GikeTui(
    view.renderer,
    store,
    client,
    async (url) => {
      opened.push(url);
    },
    undefined,
    "home",
    {
      async load() {
        return {
          owner: key,
          path: "/pub/pubky.app/profile.json",
          documents: {
            "/pub/pubky.app/profile.json": { name: "Leslie", bio: "My bio" },
            "/pub/social/v1/profile.json": null,
            "/pub/mypubky.com/card.json": null,
          },
          legacy: null,
        };
      },
    },
    client,
  );
  try {
    await ui.initialize();
    await view.renderOnce();
    const frame = view.captureCharFrame();
    expect(frame).toContain("My Pubky card");
    expect(frame).not.toContain("Edit your card");
    expect(frame).not.toContain("Publish your card");
    expect(frame).not.toContain("Withdraw");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitForFrame((frame) => frame.includes("YOUR EXISTING PUBKY PROFILE"));
    expect(opened).toEqual([]);
    await view.renderOnce();
    await view.mockInput.pressKeys(["ESCAPE"]);
    await Bun.sleep(35);
    await view.renderOnce();
    await view.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("YOUR PUBKY NETWORK");
    expect(opened).toHaveLength(0); // Profile and People stay inside Gike.
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("existing prototype data is preserved and can be exported privately", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gike-legacy-"));
  let store = new Store(directory);
  store.close();
  const db = new Database(join(directory, "gike.sqlite"));
  const original = JSON.stringify({ schema: "gike.contact.v1", name: "Old draft" });
  db.query("INSERT INTO state VALUES ('draft', ?)").run(original);
  db.query("INSERT INTO contacts VALUES (?, ?, ?, ?, ?)").run(
    "old-key",
    "Private alias",
    "Private note",
    original,
    "2026-12-10T00:00:00.000Z",
  );
  db.close();
  store = new Store(directory);
  try {
    expect(store.hasLegacyData()).toBe(true);
    const path = join(directory, "legacy.json");
    await store.exportLocal(path);
    const exported = await Bun.file(path).json();
    expect(exported.contacts[0].notes).toBe("Private note");
    expect(exported.state[0].value).toBe(original);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    await expect(store.exportLocal(path)).rejects.toThrow();
    expect(store.hasLegacyData()).toBe(true);
  } finally {
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("app routes use existing services and reject arbitrary identity URLs", () => {
  expect(appUrl("card")).toBe("https://mypubky.com/");
  expect(appUrl("identity")).toBe("https://passport.pubky.app/");
  expect(appUrl("backup")).toBe("https://github.com/pubky/pubky-backup/releases/latest");
  expect(() => appUrl("social")).toThrow("in-app screen");
  expect(() => appUrl("card", "https://evil.example/")).toThrow();
  expect(() => passportUrl("javascript:alert(1)")).toThrow();
  expect(() => passportUrl("pubkyauth://signup_grant?caps=/pub/:rw")).toThrow();
  const request = "pubkyauth://signin?caps=%2Fpub%2Fpubky.app%2F%3Arw&secret=example";
  expect(new URLSearchParams(new URL(passportUrl(request)).hash.slice(1)).get("d")).toBe(request);
});

test("retired CLI commands cannot publish or overwrite anything", async () => {
  const proc = Bun.spawn([process.execPath, "src/cli.ts", "publish", "--yes"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, error] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  expect(code).toBe(1);
  expect(error).toContain("custom card workflow was retired");
});

test("public startup never restores authorization and exposes no Gike login", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gike-no-login-")),
    store = new Store(directory);
  let credentialReads = 0,
    authCalls = 0,
    browserCalls = 0;
  const client = {
    async restore() {
      credentialReads++;
      throw new Error("Startup must not read credentials");
    },
    async connect() {
      authCalls++;
      throw new Error("There is no Gike login");
    },
    async setFollowing() {
      authCalls++;
      throw new Error("Not selected");
    },
    async logout() {},
    async close() {},
    cancelAuthentication() {},
  };
  const view = await createTestRenderer({ width: 110, height: 36 });
  const ui = new GikeTui(view.renderer, store, client, async () => {
    browserCalls++;
  });
  try {
    await ui.initialize();
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("YOUR PUBKY NETWORK");
    expect(view.captureCharFrame()).not.toContain("Connect your identity");
    await view.mockInput.pressKeys(["ESCAPE"]);
    await Bun.sleep(35);
    await view.renderOnce();
    expect(view.captureCharFrame()).not.toContain("Sign out of Gike");
    expect(view.captureCharFrame()).toContain("Settings");
    expect(credentialReads).toBe(0);
    expect(authCalls).toBe(0);
    expect(browserCalls).toBe(0);
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("the old connect command cannot launch a standalone sign-in", async () => {
  const proc = Bun.spawn([process.execPath, "src/cli.ts", "connect"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, error] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  expect(code).toBe(1);
  expect(error).toContain("There is no Gike login");
});
