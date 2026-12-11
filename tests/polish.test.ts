import { expect, test } from "bun:test";
import { mkdtemp, rm, readFile, writeFile, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@synonymdev/pubky";
import { backupData, readBackup } from "../src/backup";
import { BackupLockedError } from "../src/backup-crypto";
import { Store } from "../src/store";
import { readMedia } from "../src/media";
import { profileDraft, type ProfileSnapshot } from "../src/profile";
import { browseFiles } from "../src/file-browser";
import { GikeTui } from "../src/tui";
import { createTestRenderer } from "@opentui/core/testing";
const root = () => mkdtemp(join(tmpdir(), "gike-polish-"));
const snapshot = (): ProfileSnapshot => ({
  owner: Keypair.random().publicKey.z32(),
  path: "/pub/pubky.app/profile.json",
  legacy: null,
  documents: {
    "/pub/pubky.app/profile.json": {
      name: "Alice",
      bio: "Original",
      links: [],
      image: "",
      status: "",
    },
    "/pub/social/v1/profile.json": null,
    "/pub/mypubky.com/card.json": null,
  },
});

test("private backup ciphertext hides manifest and payload, authenticates password and detects modified blobs", async () => {
  const dir = await root(),
    p = snapshot(),
    pass = { passphrase: "backup passphrase for this test" };
  const storage = {
    async list(path: string, cursor?: string) {
      return cursor ? [] : [`${path}sensitive.txt`];
    },
    async get() {
      return new Response("PRIVATE PAYLOAD MUST NOT APPEAR");
    },
  };
  try {
    await expect(backupData(p.owner, join(dir, "unsafe"), storage, true)).rejects.toThrow(
      "passphrase",
    );
    await backupData(p.owner, join(dir, "archive"), storage, true, undefined, undefined, pass);
    expect(await readdir(join(dir, "archive"))).not.toContain("manifest.json");
    for (const file of [join(dir, "archive/encrypted.json"), join(dir, "archive/files/0.bin")]) {
      const raw = await readFile(file);
      expect(raw.includes(Buffer.from("PRIVATE PAYLOAD"))).toBe(false);
      expect(raw.includes(Buffer.from(p.owner))).toBe(false);
    }
    await expect(readBackup(join(dir, "archive"))).rejects.toBeInstanceOf(BackupLockedError);
    await expect(readBackup(join(dir, "archive"), { passphrase: "wrong" })).rejects.toThrow(
      "Wrong backup passphrase",
    );
    const result = await readBackup(join(dir, "archive"), pass);
    expect(result.manifest.entries).toHaveLength(2);
    expect(Buffer.from(result.files[0]!).toString()).toContain("PRIVATE PAYLOAD");
    const blob = await readFile(join(dir, "archive/files/0.bin"));
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 1;
    await writeFile(join(dir, "archive/files/0.bin"), blob);
    await expect(readBackup(join(dir, "archive"), pass)).rejects.toThrow("damaged encrypted data");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("draft snapshot, text and staged media survive database reopen even when the source image is removed", async () => {
  const dir = await root(),
    p = snapshot();
  let store = new Store(dir);
  try {
    const file = join(dir, "avatar.png");
    await writeFile(file, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
    const upload = await readMedia(file, "avatar"),
      draft = profileDraft(p);
    draft.bio = "Unsaved revision";
    store.saveProfileDraft(p, draft, [upload]);
    store.close();
    await unlink(file);
    store = new Store(dir);
    const saved = store.profileDraft(p.owner)!;
    expect(saved.draft.bio).toBe("Unsaved revision");
    expect(saved.snapshot.documents[p.path]?.bio).toBe("Original");
    expect(saved.uploads[0]?.bytes).toEqual(upload.bytes);
    store.clearProfileDraft(p.owner);
    expect(store.profileDraft(p.owner)).toBeNull();
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("TUI restores an unfinished field across restart without reading the network", async () => {
  const dir = await root(),
    p = snapshot();
  let store = new Store(dir);
  store.setIdentity(p.owner);
  const client = { async logout() {}, async close() {}, cancelAuthentication() {} };
  const make = async (profiles: { load: (owner: string) => Promise<ProfileSnapshot> }) => {
    const view = await createTestRenderer({ width: 110, height: 42 });
    const ui = new GikeTui(
      view.renderer,
      store,
      client,
      async () => {},
      undefined,
      "profile",
      profiles,
      client,
    );
    await ui.initialize();
    await view.renderOnce();
    return { view, ui };
  };
  try {
    const first = await make({
      async load() {
        return p;
      },
    });
    await first.view.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await first.view.renderOnce();
    await first.view.mockInput.pressKeys(["END"]);
    await first.view.mockInput.typeText(" while typing");
    first.ui.dispose();
    await first.ui.close();
    await first.view.dispose();
    store.close();
    store = new Store(dir);
    const second = await make({
      async load() {
        throw new Error("Offline: draft must load locally");
      },
    });
    expect(second.view.captureCharFrame()).toContain("DRAFT RESTORED");
    expect(second.view.captureCharFrame()).toContain("Original while typing");
    second.ui.dispose();
    await second.ui.close();
    await second.view.dispose();
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("media browser filters unsupported files and lists directories before media", async () => {
  const dir = await root();
  try {
    await writeFile(join(dir, "photo.png"), "x");
    await writeFile(join(dir, "payload.html"), "x");
    await writeFile(join(dir, "clip.mp4"), "x");
    expect((await browseFiles(dir, "avatar")).entries.map((e) => e.name)).toEqual(["photo.png"]);
    expect((await browseFiles(dir, "background")).entries.map((e) => e.name)).toEqual([
      "clip.mp4",
      "photo.png",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Esc stops a pending operation after its current request without navigating to stale results", async () => {
  const dir = await root(),
    store = new Store(dir);
  let resolve!: (value: any) => void;
  const client = { async logout() {}, async close() {}, cancelAuthentication() {} };
  const people = {
    async search() {
      return new Promise<any>((r) => {
        resolve = r;
      });
    },
    async list() {
      throw new Error("Unexpected");
    },
    async profile() {
      throw new Error("Unexpected");
    },
  };
  const view = await createTestRenderer({ width: 110, height: 42 });
  const ui = new GikeTui(view.renderer, store, client, async () => {}, people);
  try {
    await ui.initialize();
    await view.mockInput.pressKeys(["RETURN"]);
    await view.renderOnce();
    await view.mockInput.typeText("Ali");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitFor(() => !!resolve);
    await view.mockInput.pressKeys(["ESCAPE"]);
    await Bun.sleep(35);
    resolve({ people: [], skip: 0, more: false, cached: false });
    await view.waitForFrame((frame) => frame.includes("CANCELLED"));
    expect(view.captureCharFrame()).toContain("YOUR PUBKY NETWORK");
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
