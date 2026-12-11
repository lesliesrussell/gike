import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@synonymdev/pubky";
import { Store } from "../src/store";
import { Posts, postPlan, POST_CAPABILITIES } from "../src/posts";
import { PubkyNetwork, type SessionPort, type SdkPort } from "../src/network";
import { GikeTui } from "../src/tui";
import { createTestRenderer } from "@opentui/core/testing";
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "gike-posts-")),
    store = new Store(dir),
    owner = Keypair.random().publicKey.z32();
  store.setIdentity(owner);
  const remote = new Map<string, string>();
  let writes = 0,
    ambiguous = false;
  const caps: string[] = [];
  const session: SessionPort = {
    info: { publicKey: { z32: () => owner }, capabilities: [POST_CAPABILITIES] },
    async exportLocalSecret() {
      return "post-scoped-test-secret";
    },
    async signout() {},
    free() {},
    storage: {
      async exists(path) {
        return remote.has(path);
      },
      async get(path) {
        return new Response(remote.get(path) ?? "", { status: remote.has(path) ? 200 : 404 });
      },
      async putBytes(path, bytes) {
        writes++;
        remote.set(path, new TextDecoder().decode(bytes));
        if (ambiguous) throw new Error("Response lost");
      },
      async delete() {
        throw new Error("Posting must never delete");
      },
    },
  };
  const sdk: SdkPort = {
    async restoreSession() {
      return session;
    },
    async startGrantAuthFlow(requested) {
      caps.push(requested);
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
    purpose: "post",
    expectedKey: () => owner,
    open: async () => {},
    vault: {
      async get() {
        return null;
      },
      async set() {},
      async delete() {},
    },
  });
  const posts = new Posts(store, client);
  return {
    dir,
    store,
    owner,
    remote,
    client,
    posts,
    caps,
    writes: () => writes,
    loseResponse() {
      ambiguous = true;
    },
    async close() {
      await client.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test("post draft revision rejects stale edits and discarded drafts cannot publish", async () => {
  const f = await fixture();
  try {
    const draft = f.posts.create("First");
    const second = f.posts.update(draft.id, "Second", draft.revision);
    expect(() => f.posts.update(draft.id, "Stale", draft.revision)).toThrow("another client");
    await expect(f.posts.publish(draft.id, draft.revision)).rejects.toThrow("another client");
    expect(f.caps).toEqual([]);
    f.posts.discard(second.id, second.revision);
    await expect(f.posts.publish(second.id, second.revision)).rejects.toThrow("not found");
    expect(f.writes()).toBe(0);
  } finally {
    await f.close();
  }
});
test("ambiguous post response, repeated publish and reopened store use one fixed verified destination", async () => {
  const f = await fixture();
  try {
    const draft = f.posts.create("Hello\n\nFrom Gike");
    f.loseResponse();
    const first = await f.posts.publish(draft.id, draft.revision);
    expect(first.verified).toBe(true);
    expect(f.writes()).toBe(1);
    expect(f.caps).toEqual([POST_CAPABILITIES]);
    const other = new Store(f.dir);
    try {
      const restarted = new Posts(other, f.client);
      expect((await restarted.publish(draft.id, draft.revision)).url).toBe(first.url);
      expect(restarted.get(draft.id).state).toBe("published");
      expect(() => restarted.update(draft.id, "Changed", draft.revision)).toThrow(
        "already been submitted",
      );
    } finally {
      other.close();
    }
    expect(f.writes()).toBe(1);
    expect(f.remote.size).toBe(1);
  } finally {
    await f.close();
  }
});
test("a crash before publication retains immutable content and retry refuses a conflicting remote object", async () => {
  const f = await fixture();
  try {
    const draft = f.posts.create("Reviewed content");
    f.store.savePostDraft({ ...draft, state: "publishing" }, draft.revision, "draft");
    expect(() => f.posts.update(draft.id, "Overwrite", draft.revision)).toThrow("submitted");
    f.remote.set(
      draft.path,
      JSON.stringify({ kind: "note", content: "Someone else", attachments: [] }),
    );
    await expect(f.posts.publish(draft.id, draft.revision)).rejects.toThrow("different post");
    expect(f.writes()).toBe(0);
    expect(f.posts.get(draft.id).state).toBe("publishing");
  } finally {
    await f.close();
  }
});
test("post validation blocks empty publish and terminal controls before authorization", async () => {
  const f = await fixture();
  try {
    const empty = f.posts.create();
    await expect(f.posts.publish(empty.id, empty.revision)).rejects.toThrow("Write a message");
    expect(() => f.posts.create("\x1b[31m")).toThrow("control");
    expect(() => f.posts.create("a".repeat(2001))).toThrow("2000");
    expect(() =>
      postPlan({ ...f.posts.create("ok"), path: "/pub/pubky.app/profile.json" }),
    ).toThrow("Invalid saved post");
    expect(f.caps).toEqual([]);
  } finally {
    await f.close();
  }
});
test("TUI composes a multiline persistent draft, reviews exact text and publishes only on selection", async () => {
  const f = await fixture(),
    view = await createTestRenderer({ width: 110, height: 42 });
  const actions = { async close() {}, async logout() {}, cancelAuthentication() {} };
  const ui = new GikeTui(
    view.renderer,
    f.store,
    actions,
    async () => {},
    undefined,
    "posts",
    undefined,
    actions,
    undefined,
    undefined,
    undefined,
    actions,
    f.client,
  );
  const screen = async () => {
    await view.renderOnce();
    return view.captureCharFrame();
  };
  const choose = async (label: string) => {
    for (let i = 0; i < 20; i++) {
      if ((await screen()).includes(`▶ ${label}`)) {
        await view.mockInput.pressKeys(["RETURN"]);
        return;
      }
      await view.mockInput.pressKeys(["ARROW_DOWN"]);
    }
    throw new Error(`Missing ${label}\n${await screen()}`);
  };
  try {
    await ui.initialize();
    await choose("New post");
    expect(await screen()).toContain("COMPOSE POST");
    await view.mockInput.typeText("TUI message");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.mockInput.typeText("Second line");
    await view.renderOnce();
    const saved = f.posts.list()[0]!;
    expect(saved.content).toBe("TUI message\nSecond line");
    expect(f.writes()).toBe(0);
    await view.mockInput.pressKey("s", { ctrl: true });
    expect(await screen()).toContain("REVIEW YOUR PUBLIC POST");
    await choose("Publish this message");
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if ((await screen()).includes("POST PUBLISHED AND VERIFIED")) break;
      await Bun.sleep(15);
    }
    expect(await screen()).toContain("POST PUBLISHED AND VERIFIED");
    expect(f.writes()).toBe(1);
    expect(f.posts.get(saved.id).state).toBe("published");
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    await f.close();
  }
});

test("verifying a published receipt never resurrects a post deleted elsewhere", async () => {
  const f = await fixture();
  try {
    const post = f.posts.create("Published once");
    await f.posts.publish(post.id, post.revision);
    f.remote.delete(post.path);
    await expect(f.posts.publish(post.id, post.revision)).rejects.toThrow("nothing was recreated");
    expect(f.writes()).toBe(1);
    expect(f.remote.size).toBe(0);
  } finally {
    await f.close();
  }
});
