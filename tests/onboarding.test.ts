import { test, expect } from "bun:test";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { Keypair } from "@synonymdev/pubky";
import { createTestRenderer } from "@opentui/core/testing";
import { Store } from "../src/store";
import { GikeTui } from "../src/tui";
import { recovery } from "../src/recovery";
import type { ProfileSnapshot } from "../src/profile";
async function setup(offline = false) {
  const dir = await mkdtemp(join(tmpdir(), "gike-onboard-")),
    store = new Store(dir),
    owner = Keypair.random().publicKey.z32();
  let connections = 0,
    reads = 0;
  const client = {
    async connectIdentity() {
      connections++;
      return owner;
    },
    async close() {},
    async logout() {},
    cancelAuthentication() {},
  };
  const view = await createTestRenderer({ width: 115, height: 42 });
  const profiles = {
    async load(): Promise<ProfileSnapshot> {
      reads++;
      if (offline) throw new Error("Offline");
      return {
        owner,
        path: "/pub/social/v1/profile.json",
        legacy: null,
        documents: {
          "/pub/social/v1/profile.json": { name: "Existing Person", bio: "Existing public bio" },
          "/pub/pubky.app/profile.json": null,
          "/pub/mypubky.com/card.json": null,
        },
      };
    },
  };
  const ui = new GikeTui(
    view.renderer,
    store,
    client,
    async () => {
      throw new Error("Unexpected browser");
    },
    undefined,
    "welcome",
    profiles,
    client,
  );
  const frame = async () => {
    await view.renderOnce();
    return view.captureCharFrame();
  };
  const choose = async (label: string) => {
    for (let n = 0; n < 20; n++) {
      if ((await frame()).includes(`▶ ${label}`)) {
        await view.mockInput.pressKeys(["RETURN"]);
        return;
      }
      await view.mockInput.pressKeys(["ARROW_DOWN"]);
    }
    throw new Error(`Missing ${label}`);
  };
  const wait = async (text: string) => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if ((await frame()).includes(text)) return;
      await Bun.sleep(10);
    }
    throw new Error(await frame());
  };
  return {
    store,
    ui,
    frame,
    choose,
    wait,
    owner,
    counts: () => ({ connections, reads }),
    async close() {
      ui.dispose();
      await ui.close();
      await view.dispose();
      store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test("fresh setup does no authentication until explicit identity connection and shows the existing profile", async () => {
  const f = await setup();
  try {
    await f.ui.initialize();
    expect(await f.frame()).toContain("WELCOME TO GIKE");
    expect(f.counts()).toEqual({ connections: 0, reads: 0 });
    await f.choose("Use my existing Pubky identity");
    expect(await f.frame()).toContain("requests no file permissions");
    expect(f.counts().connections).toBe(0);
    await f.choose("Continue with my signer");
    await f.wait("YOUR IDENTITY IS CONNECTED");
    expect(await f.frame()).toContain("Existing Person");
    expect(f.store.identity()).toBe(f.owner);
    expect(f.store.setupComplete()).toBe(true);
    await f.choose("Write my first post");
    expect(await f.frame()).toContain("YOUR POSTS");
    expect(f.store.postDrafts(f.owner)).toEqual([]);
  } finally {
    await f.close();
  }
});
test("offline profile lookup keeps the connected identity and gives a retry without losing local access", async () => {
  const f = await setup(true);
  try {
    await f.ui.initialize();
    await f.choose("Use my existing Pubky identity");
    await f.choose("Continue with my signer");
    await f.wait("YOUR IDENTITY IS CONNECTED");
    expect(await f.frame()).toContain("could not be loaded");
    expect(await f.frame()).toContain("Reload public profile");
    expect(f.store.identity()).toBe(f.owner);
    expect(f.store.setupComplete()).toBe(true);
  } finally {
    await f.close();
  }
});
test("skip setup permits public browsing without signer or profile calls", async () => {
  const f = await setup();
  try {
    await f.ui.initialize();
    await f.choose("Browse without signing in");
    expect(await f.frame()).toContain("YOUR PUBKY NETWORK");
    expect(f.store.setupComplete()).toBe(true);
    expect(f.store.identity()).toBeNull();
    expect(f.counts()).toEqual({ connections: 0, reads: 0 });
  } finally {
    await f.close();
  }
});
test("recovery distinguishes revoked access from offline conditions and preserves useful validation errors", () => {
  expect(recovery({ data: { statusCode: 403 } }).code).toBe("AUTH_REQUIRED");
  expect(recovery({ code: "ENOTFOUND" }).code).toBe("NETWORK_UNAVAILABLE");
  expect(recovery(new Error("Offline")).message).toContain("saved access are kept");
  expect(recovery(new Error("Write a message before publishing")).message).toBe(
    "Write a message before publishing",
  );
});
async function installerFixture() {
  const dir = await mkdtemp(join(tmpdir(), "gike-install-test-")),
    files = join(dir, "files"),
    archive = join(dir, "release.tar.gz"),
    prefix = join(dir, "install with spaces");
  await mkdir(files);
  const binary = '#!/bin/sh\nprintf "gike 0.1.0\\n"\n';
  await writeFile(join(files, "gike"), binary);
  await writeFile(
    join(files, "gike.sha256"),
    createHash("sha256").update(binary).digest("hex") + "  gike\n",
  );
  const tar = Bun.spawn(["tar", "-czf", archive, "-C", files, "gike", "gike.sha256"]);
  expect(await tar.exited).toBe(0);
  await writeFile(
    archive + ".sha256",
    createHash("sha256")
      .update(await readFile(archive))
      .digest("hex") + "  release.tar.gz\n",
  );
  const run = async () => {
    const child = Bun.spawn(
      ["sh", resolve("scripts/install.sh"), "--archive", archive, "--prefix", prefix],
      { stdout: "pipe", stderr: "pipe" },
    );
    return {
      code: await child.exited,
      output: (await new Response(child.stdout).text()) + (await new Response(child.stderr).text()),
    };
  };
  return {
    dir,
    archive,
    prefix,
    run,
    async close() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}
test("installer verifies and installs without Bun, handles spaces and safely replaces an existing binary", async () => {
  const f = await installerFixture();
  try {
    expect((await f.run()).code).toBe(0);
    const binary = join(f.prefix, "bin/gike");
    expect((await readFile(binary, "utf8")).startsWith("#!/bin/sh")).toBe(true);
    expect((await f.run()).code).toBe(0);
  } finally {
    await f.close();
  }
});
test("installer checksum failure preserves an existing installation", async () => {
  const f = await installerFixture();
  try {
    await mkdir(join(f.prefix, "bin"), { recursive: true });
    await writeFile(join(f.prefix, "bin/gike"), "EXISTING BINARY");
    await writeFile(f.archive + ".sha256", "0".repeat(64) + "  release.tar.gz\n");
    const result = await f.run();
    expect(result.code).toBe(1);
    expect(result.output).toContain("Checksum mismatch");
    expect(await readFile(join(f.prefix, "bin/gike"), "utf8")).toBe("EXISTING BINARY");
  } finally {
    await f.close();
  }
});

test("expired scoped access can be removed while transport failures preserve saved authorization", async () => {
  const { PubkyNetwork } = await import("../src/network");
  const owner = Keypair.random().publicKey.z32();
  let stored: string | null = JSON.stringify({
      version: 1,
      key: owner,
      secret: "scoped-only-test-secret",
    }),
    deletes = 0,
    offline = false;
  const expired = () =>
    Object.assign(new Error("Revoked"), { name: "RequestError", data: { statusCode: 401 } });
  const sdk = {
    async restoreSession() {
      if (offline) throw new Error("Offline");
      throw expired();
    },
    async startGrantAuthFlow() {
      throw new Error("Unexpected auth");
    },
  };
  const vault = {
    async get() {
      return stored;
    },
    async set(value: string) {
      stored = value;
    },
    async delete() {
      stored = null;
      deletes++;
    },
  };
  const client = new PubkyNetwork(() => {}, undefined, {
    sdk,
    vault,
    expectedKey: () => owner,
    purpose: "post",
  });
  try {
    expect(await client.restore()).toBeNull();
    expect(deletes).toBe(1);
    stored = JSON.stringify({ version: 1, key: owner, secret: "scoped-only-test-secret" });
    offline = true;
    await expect(client.restore()).rejects.toThrow("your authorization has been kept");
    expect(deletes).toBe(1);
    expect(stored).not.toBeNull();
  } finally {
    await client.close();
  }
});
test("failed post publication returns the saved id/revision to retry and keeps the immutable draft", async () => {
  const { Posts } = await import("../src/posts");
  const { publicError } = await import("../src/headless");
  const dir = await mkdtemp(join(tmpdir(), "gike-retry-")),
    store = new Store(dir);
  store.setIdentity(Keypair.random().publicKey.z32());
  try {
    const posts = new Posts(store, {
        async publishPost() {
          throw new Error("Offline");
        },
      }),
      draft = posts.create("Keep this message");
    let failure: unknown;
    try {
      await posts.publish(draft.id, draft.revision);
    } catch (error) {
      failure = error;
    }
    const result = publicError(failure) as any;
    expect(result.code).toBe("NETWORK_UNAVAILABLE");
    expect(result.retry).toEqual({
      operation: "post.publish",
      id: draft.id,
      revision: draft.revision,
    });
    expect(result.message).toContain("do not create another copy");
    expect(posts.get(draft.id).state).toBe("publishing");
    expect(posts.get(draft.id).content).toBe("Keep this message");
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test("installer rejects an archive with a symlink even when its outer checksum matches", async () => {
  const f = await installerFixture();
  try {
    const { symlink, unlink } = await import("node:fs/promises");
    await unlink(join(f.dir, "files/gike"));
    await symlink("/bin/sh", join(f.dir, "files/gike"));
    const tar = Bun.spawn([
      "tar",
      "-czf",
      f.archive,
      "-C",
      join(f.dir, "files"),
      "gike",
      "gike.sha256",
    ]);
    expect(await tar.exited).toBe(0);
    await writeFile(
      f.archive + ".sha256",
      createHash("sha256")
        .update(await readFile(f.archive))
        .digest("hex") + "  release.tar.gz\n",
    );
    const result = await f.run();
    expect(result.code).toBe(1);
    expect(result.output).toContain("regular files only");
  } finally {
    await f.close();
  }
});
