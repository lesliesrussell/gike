import { test, expect } from "bun:test";
import { Keypair } from "@synonymdev/pubky";
import { PublicContacts, lookupContact, contactMethod, contactMethods } from "../src/contact";
import { type ProfileSnapshot } from "../src/profile";
import { type Person, type PeopleApi } from "../src/people";
import { Store } from "../src/store";
import { GikeTui } from "../src/tui";
import { createTestRenderer } from "@opentui/core/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const person = (): Person => ({
  id: Keypair.random().publicKey.z32(),
  name: "Alice",
  bio: "Indexed bio",
  status: "",
  links: [{ title: "Stale site", url: "https://old.example" }],
  tags: [],
  followers: 1,
  following: 0,
  posts: 0,
  relationship: { following: false, followedBy: false },
});
function reader(p: Person) {
  const snapshot: ProfileSnapshot = {
    owner: p.id,
    path: "/pub/pubky.app/profile.json",
    legacy: null,
    documents: {
      "/pub/pubky.app/profile.json": {
        name: "Alice",
        bio: "Current bio",
        links: [{ title: "Website", url: "https://example.com" }],
      },
      "/pub/social/v1/profile.json": null,
      "/pub/mypubky.com/card.json": {
        extraLinks: [{ title: "Email", mailto: "alice@example.com" }],
        extraSocials: [{ title: "Telegram", url: "https://t.me/alice" }],
      },
    },
  };
  return new PublicContacts({
    async load(key) {
      expect(key).toBe(p.id);
      return snapshot;
    },
  });
}

test("native cards read email and extra social links from existing mypubky documents", async () => {
  const p = person(),
    card = await reader(p).load(p);
  expect(card.source).toBe("homeserver");
  expect(card.person.bio).toBe("Current bio");
  expect(card.methods.map((m) => m.url)).toEqual([
    "https://example.com",
    "mailto:alice@example.com",
    "https://t.me/alice",
  ]);
  expect(card.methods.some((m) => m.url.includes("old.example"))).toBe(false);
  expect(card.shareUrl).toBe(`https://mypubky.com/${p.id}`);
});

test("published links remain inert and reject executable schemes, credentials and mail commands", () => {
  for (const value of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://u:p@example.com",
    "mailto:a@example.com?body=hello",
    "mailto:a@example.com%0d%0aBcc:other@example.com",
    "tel:+1555;postd=999",
    "https://example.com\u001b[2J",
  ])
    expect(contactMethod("Bad", value)).toBeNull();
  expect(contactMethod("Email", "mailto:alice@example.com")?.kind).toBe("email");
  expect(contactMethod("Phone", "tel:+15555550100")?.kind).toBe("phone");
  expect(
    contactMethods([
      { title: "One", url: "https://example.com" },
      { title: "Duplicate", url: "https://example.com" },
    ]),
  ).toHaveLength(1);
});

test("offline saved contacts are labeled and cannot be rebound to a different homeserver identity", async () => {
  const p = person();
  const offline = new PublicContacts({
    async load() {
      throw new Error("Offline");
    },
  });
  expect((await offline.load(p, "saved")).source).toBe("saved");
  expect((await offline.load(p, "saved")).warning).toContain("saved contact");
  const other = person(),
    wrong = new PublicContacts({
      async load() {
        return { owner: other.id } as ProfileSnapshot;
      },
    });
  expect((await wrong.load(p)).person.id).toBe(p.id);
  expect((await wrong.load(p)).source).toBe("index");
});

test("private aliases and notes survive restart, remain keyed by identity and export locally", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gike-book-"));
  let store = new Store(dir);
  const a = person(),
    b = person();
  try {
    store.saveContact(a, "Bob Jones", "Met at the meetup");
    store.saveContact(b, "Other Bob");
    store.close();
    store = new Store(dir);
    expect(store.addressBook("bob")).toHaveLength(2);
    expect(store.contact(a.id)?.notes).toBe("Met at the meetup");
    expect(store.contact(b.id)?.id).not.toBe(a.id);
    expect(store.identity()).toBeNull();
    await store.exportLocal(join(dir, "export.json"));
    const data = await Bun.file(join(dir, "export.json")).json();
    expect(data.addressBook.find((c: { id: string }) => c.id === a.id).alias).toBe("Bob Jones");
    store.forgetContact(a.id);
    expect(store.contact(a.id)).toBeNull();
    expect(store.contact(b.id)?.alias).toBe("Other Bob");
  } finally {
    store.close();
    rmSync(dir, { recursive: true });
  }
});

test("find → native card → contact action → private save → reopened address book needs no login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gike-contact-ui-")),
    p = person(),
    store = new Store(dir);
  const opened: string[] = [],
    launched: string[] = [];
  let authorized = 0;
  const client = {
    async logout() {},
    async close() {},
    cancelAuthentication() {},
    async setFollowing() {
      authorized++;
      throw new Error("No public follow requested");
    },
  };
  const api: PeopleApi = {
    async search() {
      return { people: [p], skip: 0, more: false, cached: false };
    },
    async list() {
      throw new Error("No listing expected");
    },
    async profile() {
      throw new Error("Not indexed yet");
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
    api,
    "people",
    undefined,
    client,
    reader(p),
    async (url) => {
      launched.push(url);
    },
  );
  try {
    await ui.initialize();
    await view.mockInput.pressKeys(["RETURN"]);
    await view.renderOnce();
    await view.mockInput.typeText("Ali");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitForFrame((frame) => frame.includes("1 profiles"));
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitForFrame((frame) => frame.includes("Current bio"));
    expect(view.captureCharFrame()).toContain("mailto:alice@example.com");
    expect(opened).toEqual([]);
    // Follow remains first; Contact methods follows it.
    await view.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("CONTACT Alice");
    await view.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("OPEN Email?");
    expect(launched).toEqual([]);
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitFor(() => launched.length === 1);
    expect(launched).toEqual(["mailto:alice@example.com"]);
    await view.mockInput.pressKeys(["ESCAPE"]);
    await Bun.sleep(35);
    await view.renderOnce();
    await view.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("SAVE A PRIVATE NAME");
    await view.mockInput.pressKeys(["HOME", "DELETE", "DELETE", "DELETE", "DELETE", "DELETE"]);
    await view.mockInput.typeText("Bob Jones");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.renderOnce();
    expect(store.contact(p.id)?.alias).toBe("Bob Jones");
    expect(authorized).toBe(0);
    expect(opened).toEqual([]);
    await view.mockInput.pressKeys(["ESCAPE"]);
    await Bun.sleep(35);
    await view.renderOnce();
    await view.mockInput.pressKeys(["ESCAPE"]);
    await Bun.sleep(35);
    await view.renderOnce();
    await view.mockInput.pressKeys([...Array(6).fill("ARROW_DOWN"), "RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("YOUR PRIVATE ADDRESS BOOK");
    expect(view.captureCharFrame()).toContain("Bob Jones");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitForFrame((frame) => frame.includes("Current bio"));
    expect(view.captureCharFrame()).toContain("Bob Jones");
    expect(view.captureCharFrame()).toContain("mailto:alice@example.com");
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    store.close();
    rmSync(dir, { recursive: true });
  }
});

test("a full key or existing card link resolves from the homeserver before search indexing", async () => {
  const p = person(),
    api: PeopleApi = {
      async search() {
        throw new Error("No search needed");
      },
      async list() {
        throw new Error("No list needed");
      },
      async profile() {
        throw new Error("Not indexed");
      },
    };
  const card = await lookupContact(`https://mypubky.com/${p.id}`, api, reader(p));
  expect(card.person.id).toBe(p.id);
  expect(card.person.bio).toBe("Current bio");
  expect(card.indexed).toBe(false);
  expect(card.methods.find((m) => m.kind === "email")?.url).toBe("mailto:alice@example.com");
  const other = person();
  api.profile = async () => other;
  expect((await lookupContact(p.id, api, reader(p))).person.id).toBe(p.id);
});
