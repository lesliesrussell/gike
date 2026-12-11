import { test, expect } from "bun:test";
import { Keypair } from "@synonymdev/pubky";
import { NexusPeople, parsePerson, type PeopleApi } from "../src/people";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTestRenderer } from "@opentui/core/testing";
import { Store } from "../src/store";
import { GikeTui, type IdentityClient } from "../src/tui";

const key = () => Keypair.random().publicKey.z32();
const raw = (id = key(), name = "Alice") => ({
  details: {
    id,
    name,
    bio: "Building useful things",
    links: [{ title: "Website", url: "https://example.com" }],
    status: "Available",
  },
  counts: { followers: 12, following: 8, posts: 3 },
  tags: [{ label: "rust" }],
  relationship: { following: false, followed_by: true },
});

test("name search uses Pubky's v1 ID lookup then bulk profile hydration", async () => {
  const id = key(),
    requests: { url: string; init?: RequestInit }[] = [];
  const api = new NexusPeople(undefined, async (url, init) => {
    requests.push({ url, init });
    return requests.length === 1 ? Response.json([id]) : Response.json([raw(id)]);
  });
  const viewer = key();
  const page = await api.search("Ali", 10, viewer);
  expect(requests[0]?.url).toBe(
    "https://nexus.pubky.app/v1/search/users/by_name/Ali?limit=10&skip=10",
  );
  expect(requests[1]?.url).toBe("https://nexus.pubky.app/v1/stream/users/by_ids");
  expect(JSON.parse(String(requests[1]?.init?.body))).toEqual({
    user_ids: [id],
    viewer_id: viewer,
  });
  expect(page.people[0]?.name).toBe("Alice");
  expect(page.skip).toBe(10);
  expect(page.people[0]?.relationship.followedBy).toBe(true);
});

test("relationship lists and direct profile reads use public API endpoints", async () => {
  const id = key(),
    urls: string[] = [];
  const api = new NexusPeople(undefined, async (url) => {
    urls.push(url);
    return url.includes("/user/") ? Response.json(raw(id)) : Response.json([raw(id)]);
  });
  await api.list("following", id);
  await api.profile(id);
  expect(urls[0]).toContain("source=following");
  expect(urls[0]).toContain(`user_id=${id}`);
  expect(urls[1]).toBe(`https://nexus.pubky.app/v1/user/${id}?`);
  await expect(api.list("recommended")).rejects.toThrow("No saved Pubky identity");
});

test("profile text is inert and executable/credential-bearing links are omitted", () => {
  const r = raw();
  r.details.name = "Alice\u001b[2J";
  r.details.links.push(
    { title: "Bad", url: "javascript:alert(1)" },
    { title: "Secret", url: "https://user:pass@example.com/" },
  );
  const p = parsePerson(r);
  expect(p.name).not.toContain("\u001b");
  expect(p.links).toHaveLength(1);
  expect(p.links[0]?.url).toBe("https://example.com");
});

test("rate limits, invalid IDs and oversized responses fail without opening another URL", async () => {
  const limited = new NexusPeople(
    undefined,
    async () => new Response(null, { status: 429, headers: { "retry-after": "30" } }),
  );
  await expect(limited.search("Ali")).rejects.toThrow("30 seconds");
  await expect(limited.profile("https://localhost/admin")).rejects.toThrow();
  const large = new NexusPeople(undefined, async () => new Response("x".repeat(1_048_577)));
  await expect(large.search("Ali")).rejects.toThrow("1 MiB");
});

test("cached search results survive a temporary outage and are marked as cached", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gike-people-cache-"));
  const store = new Store(directory);
  try {
    store.savePeople([parsePerson(raw())]);
    const api = new NexusPeople(store, async () => {
      throw new Error("Offline");
    });
    const result = await api.search("Ali");
    expect(result.cached).toBe(true);
    expect(result.people[0]?.name).toBe("Alice");
  } finally {
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("People → search → profile → confirmed follow stays inside Gike", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gike-people-ui-"));
  const store = new Store(directory);
  const owner = key(),
    alice = parsePerson(raw());
  const followed: [string, boolean][] = [],
    opened: string[] = [];
  const client: IdentityClient = {
    async logout() {},
    async close() {},
    cancelAuthentication() {},
    async setFollowing(id, value) {
      followed.push([id, value]);
      return { owner, changed: true };
    },
  };
  const api: PeopleApi = {
    async search(query) {
      expect(query).toBe("Ali");
      return { people: [alice], skip: 0, more: false, cached: false };
    },
    async list() {
      return { people: [], skip: 0, more: false, cached: false };
    },
    async profile() {
      return alice;
    },
  };
  const view = await createTestRenderer({ width: 110, height: 40 });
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
    undefined,
    {
      async load(person) {
        return {
          person,
          methods: [],
          source: "index",
          shareUrl: `https://mypubky.com/${person.id}`,
        };
      },
    },
  );
  try {
    await ui.initialize();
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("YOUR PUBKY NETWORK");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.renderOnce();
    await view.mockInput.typeText("Ali");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitForFrame((frame) => frame.includes("Alice"));
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitForFrame((frame) => frame.includes("Building useful things"));
    expect(view.captureCharFrame()).toContain("Building useful things");
    expect(view.captureCharFrame()).toContain("12 followers");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("FOLLOW Alice?");
    expect(followed).toHaveLength(0);
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitFor(() => followed.length === 1);
    await view.renderOnce();
    expect(followed).toEqual([[alice.id, true]]);
    expect(opened).toHaveLength(0);
    expect(view.captureCharFrame()).toContain("SAVED TO YOUR HOMESERVER");
    expect(view.captureCharFrame()).toContain("Unfollow");
    if (process.env.GIKE_PEOPLE_CAPTURE)
      await Bun.write(process.env.GIKE_PEOPLE_CAPTURE, view.captureCharFrame());
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("following survives a new client while the index omits the saved relationship", async () => {
  const owner = key(),
    target = key(),
    unindexed = key();
  const reader = async () => [target, unindexed];
  for (let restart = 0; restart < 2; restart++) {
    const api = new NexusPeople(
      undefined,
      async (url) =>
        url.includes(unindexed) ? new Response("", { status: 404 }) : Response.json(raw(target)),
      "https://nexus.pubky.app",
      undefined,
      reader,
    );
    const page = await api.list("following", owner, 0, owner);
    expect(page.homeserver).toBe(true);
    expect(page.people.map((p) => p.id)).toEqual([target, unindexed]);
    expect(page.people.every((p) => p.relationship.following)).toBe(true);
  }
});
