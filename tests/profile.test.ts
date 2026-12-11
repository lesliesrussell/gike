import { expect, test } from "bun:test";
import { Keypair } from "@synonymdev/pubky";
import {
  PublicProfiles,
  PROFILE_PATHS,
  prepareProfile,
  profileDraft,
  type ProfileSnapshot,
} from "../src/profile";
import { PubkyNetwork, type SdkPort, type SessionPort } from "../src/network";
import { createTestRenderer } from "@opentui/core/testing";
import { GikeTui } from "../src/tui";
import { Store } from "../src/store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function snapshot(modern = false): ProfileSnapshot {
  const path = PROFILE_PATHS[modern ? 1 : 0];
  return {
    owner: Keypair.random().publicKey.z32(),
    path,
    legacy: { category: "Engineer", preferences: "9 to 5" },
    documents: {
      [PROFILE_PATHS[0]]: null,
      [PROFILE_PATHS[1]]: null,
      [path]: {
        name: "Leslie Russell",
        bio: "Original bio",
        status: modern ? null : "",
        image: "https://example.com/avatar.png",
        links: [{ title: "Site", url: "https://example.com", future: "preserve" }],
        future: { nested: true },
      },
      [PROFILE_PATHS[2]]: {
        extraLinks: [{ title: "Email", mailto: "test@example.com" }],
        backgroundUrl: "pubky://background",
        donateEnabled: false,
        future: 7,
      },
    },
  };
}
function clientFixture(remote = snapshot()) {
  const saved = structuredClone(remote),
    writes: string[] = [],
    caps: string[] = [];
  let rejectCard = false,
    auth = 0;
  let granted: string[] = [];
  const session: SessionPort = {
    get info() {
      return { publicKey: { z32: () => remote.owner }, capabilities: granted };
    },
    async exportLocalSecret() {
      return "secret";
    },
    async signout() {},
    free() {},
    storage: {
      async exists() {
        return true;
      },
      async delete(path) {
        expect(path).toBe("/pub/gike/card.json");
        remote.legacy = null;
        writes.push(path);
      },
      async putBytes(path, bytes) {
        if (rejectCard && path === PROFILE_PATHS[2]) throw new Error("Offline");
        writes.push(path);
        remote.documents[path as keyof typeof remote.documents] = JSON.parse(
          new TextDecoder().decode(bytes),
        );
      },
    },
  };
  const sdk: SdkPort = {
    async restoreSession() {
      return session;
    },
    async startGrantAuthFlow(requested, _kind, options) {
      auth++;
      granted = requested.split(",");
      caps.push(requested);
      expect(options.expectedSigner).toBe(saved.owner);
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
    purpose: "profile",
    expectedKey: () => saved.owner,
    profiles: {
      async load() {
        return structuredClone(remote);
      },
    },
    sdk,
    open: async () => {},
    vault: {
      async get() {
        return null;
      },
      async set() {},
      async delete() {},
    },
  });
  return {
    client,
    saved,
    remote,
    writes,
    caps,
    auth: () => auth,
    failCard: (value: boolean) => (rejectCard = value),
  };
}

test("editing a bio preserves email, unknown fields, style and payment settings for both epochs", () => {
  for (const modern of [false, true]) {
    const p = snapshot(modern),
      d = profileDraft(p);
    d.bio = "New bio";
    const writes = prepareProfile(p, d);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toBe(p.path);
    expect(writes[0]?.after).toEqual({ ...p.documents[p.path], bio: "New bio" });
    expect(d.links[1]?.url).toBe("mailto:test@example.com");
    expect(prepareProfile(p, profileDraft(p))).toEqual([]);
  }
});

test("new profiles use the existing legacy profile path without initiating a migration", () => {
  const p = snapshot();
  p.documents[p.path] = null;
  const d = profileDraft(p);
  d.name = "New Person";
  expect(prepareProfile(p, d)[0]?.path).toBe("/pub/pubky.app/profile.json");
});

test("contact edits keep emails in card settings and preserve unrelated fields", () => {
  const p = snapshot(),
    d = profileDraft(p);
  d.links.push({ title: "Work email", url: "mailto:work@example.com" });
  const writes = prepareProfile(p, d),
    card = writes.find((w) => w.path === PROFILE_PATHS[2])!.after;
  expect(card.backgroundUrl).toBe("pubky://background");
  expect(card.donateEnabled).toBe(false);
  expect(card.future).toBe(7);
  expect(card.extraLinks).toEqual([
    { title: "Email", mailto: "test@example.com" },
    { title: "Work email", mailto: "work@example.com" },
  ]);
  d.links.push({ title: "Bad", url: "javascript:alert(1)" });
  expect(() => prepareProfile(p, d)).toThrow("contact link");
});

test("no-op saves never authorize; actual saves request exact file paths and retain the identity", async () => {
  const f = clientFixture(),
    d = profileDraft(f.saved);
  await f.client.saveProfile(f.saved, d);
  expect(f.auth()).toBe(0);
  d.bio = "Updated";
  await f.client.saveProfile(f.saved, d);
  expect(f.caps).toEqual([`${f.saved.path}:rw`]);
  expect(f.writes).toEqual([f.saved.path]);
  expect(f.remote.documents[f.saved.path]?.bio).toBe("Updated");
  await f.client.close();
});

test("another app's edit blocks stale writes and preserves the draft", async () => {
  const f = clientFixture(),
    d = profileDraft(f.saved);
  d.bio = "My edit";
  f.remote.documents[f.remote.path]!.bio = "Other app edit";
  await expect(f.client.saveProfile(f.saved, d)).rejects.toThrow("another app");
  expect(f.writes).toEqual([]);
  expect(d.bio).toBe("My edit");
  await f.client.close();
});

test("partial saves retain acknowledged progress and can retry the remaining card write", async () => {
  const f = clientFixture(),
    d = profileDraft(f.saved);
  d.bio = "Updated";
  d.showTags = false;
  f.failCard(true);
  await expect(f.client.saveProfile(f.saved, d)).rejects.toThrow("Some changes may be saved");
  expect(f.saved.documents[f.saved.path]?.bio).toBe("Updated");
  f.failCard(false);
  await f.client.saveProfile(f.saved, d);
  expect(f.writes).toEqual([f.saved.path, PROFILE_PATHS[2]]);
  await f.client.close();
});

test("native profile opens existing data and edits a prefilled field without a browser or publication", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gike-profile-")),
    store = new Store(directory),
    p = snapshot();
  store.setIdentity(p.owner);
  const opened: string[] = [],
    saves: unknown[] = [];
  const client = {
    async logout() {},
    async close() {},
    cancelAuthentication() {},
    async saveProfile(...args: unknown[]) {
      saves.push(args);
      return p.owner;
    },
  };
  const view = await createTestRenderer({ width: 110, height: 44 });
  const ui = new GikeTui(
    view.renderer,
    store,
    client,
    async (url) => {
      opened.push(url);
    },
    undefined,
    "profile",
    {
      async load() {
        return p;
      },
    },
    client,
  );
  try {
    await ui.initialize();
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("YOUR EXISTING PUBKY PROFILE");
    expect(view.captureCharFrame()).toContain("Original bio");
    await view.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("EDIT BIO");
    expect(view.captureCharFrame()).toContain("Original bio");
    await view.mockInput.pressKeys(["END"]);
    await view.mockInput.typeText(" updated");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("Original bio updated");
    expect(opened).toEqual([]);
    expect(saves).toEqual([]);
    // Thirteen choices precede Review when an old Gike card exists.
    await view.mockInput.pressKeys([...Array(12).fill("ARROW_DOWN"), "RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("REVIEW YOUR PUBLIC PROFILE");
    expect(view.captureCharFrame()).toContain("mailto:test@example.com");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitFor(() => saves.length === 1);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("PROFILE SAVED");
    expect(opened).toEqual([]);
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("legacy cleanup only removes the reviewed obsolete file and leaves standard records intact", async () => {
  const f = clientFixture(),
    before = structuredClone(f.remote.documents);
  await f.client.archiveLegacy(f.saved);
  expect(f.caps).toEqual(["/pub/gike/card.json:rw"]);
  expect(f.writes).toEqual(["/pub/gike/card.json"]);
  expect(f.remote.documents).toEqual(before);
  expect(f.remote.legacy).toBeNull();
  await f.client.close();
});

test("legacy cleanup refuses a card changed since review", async () => {
  const f = clientFixture();
  f.remote.legacy!.preferences = "Changed";
  await expect(f.client.archiveLegacy(f.saved)).rejects.toThrow("old card changed");
  expect(f.writes).toEqual([]);
  await f.client.close();
});

test("profile reads distinguish missing documents from outages and bound untrusted bodies", async () => {
  const owner = Keypair.random().publicKey.z32();
  let freed = 0;
  const missing = new PublicProfiles(() => ({
    async get() {
      return new Response("", { status: 404 });
    },
    free() {
      freed++;
    },
  }));
  expect((await missing.load(owner)).documents[PROFILE_PATHS[0]]).toBeNull();
  expect(freed).toBe(1);
  const outage = new PublicProfiles(() => ({
    async get() {
      return new Response("", { status: 503 });
    },
    free() {},
  }));
  await expect(outage.load(owner)).rejects.toThrow("HTTP 503");
  const huge = new PublicProfiles(() => ({
    async get() {
      return new Response("a".repeat(262145));
    },
    free() {},
  }));
  await expect(huge.load(owner)).rejects.toThrow("256 KiB");
  const corrupt = new PublicProfiles(() => ({
    async get() {
      return Response.json([]);
    },
    free() {},
  }));
  await expect(corrupt.load(owner)).rejects.toThrow("Invalid profile document");
});

test("extra social links are editable and removed methods do not reappear from card settings", () => {
  const p = snapshot();
  p.documents[PROFILE_PATHS[2]]!.extraSocials = [
    { title: "Telegram", key: "telegram", url: "https://t.me/alice", future: true },
  ];
  const d = profileDraft(p);
  expect(d.links.some((l) => l.url === "https://t.me/alice")).toBe(true);
  d.links = d.links.filter((l) => l.url !== "https://t.me/alice");
  const writes = prepareProfile(p, d);
  expect(writes.find((w) => w.path === PROFILE_PATHS[2])?.after.extraSocials).toEqual([]);
});
