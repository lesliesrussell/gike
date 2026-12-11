import { test, expect } from "bun:test";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Keypair, Pubky } from "@synonymdev/pubky";
import { LocalIdentity } from "../src/local-identity";
import { readMedia } from "../src/media";
import { bitcoinMethod } from "../src/payments";
import { backupPublic, readBackup, publicPath } from "../src/backup";
import { PubkyNetwork, type SessionPort, type SdkPort } from "../src/network";
import { profileDraft, type ProfileSnapshot } from "../src/profile";
import { createTestRenderer } from "@opentui/core/testing";
import { Store } from "../src/store";
import { GikeTui } from "../src/tui";

const memoryVault = () => {
  let value: string | null = null;
  return {
    async get() {
      return value;
    },
    async set(v: string) {
      value = v;
    },
    async delete() {
      value = null;
    },
  };
};
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

test("encrypted SDK recovery files roundtrip through isolated secure storage without key replacement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gike-recovery-")),
    kp = Keypair.random(),
    vault = memoryVault(),
    pass = "correct horse battery staple";
  try {
    await writeFile(join(dir, "input"), kp.createRecoveryFile(pass));
    const local = new LocalIdentity(vault, undefined, () => kp.publicKey.z32());
    expect(await local.importRecovery(join(dir, "input"), pass)).toBe(kp.publicKey.z32());
    await local.exportRecovery(join(dir, "output"), pass);
    expect((await stat(join(dir, "output"))).mode & 0o777).toBe(0o600);
    const recovered = Keypair.fromRecoveryFile(
      new Uint8Array(await readFile(join(dir, "output"))),
      pass,
    );
    expect(recovered.publicKey.z32()).toBe(kp.publicKey.z32());
    recovered.free();
    await expect(local.exportRecovery(join(dir, "output"), pass)).rejects.toThrow();
    const wrong = new LocalIdentity(memoryVault(), undefined, () =>
      Keypair.random().publicKey.z32(),
    );
    await expect(wrong.importRecovery(join(dir, "input"), pass)).rejects.toThrow(
      "different identity",
    );
    const saved = await vault.get();
    await expect(local.importRecovery(join(dir, "input"), "wrong password")).rejects.toThrow();
    expect(await vault.get()).toBe(saved);
  } finally {
    kp.free();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native signup saves the key before provider registration and retains it after a failure", async () => {
  const vault = memoryVault(),
    host = Keypair.random(),
    seen: string[] = [];
  let fail = true;
  const sdk = {
    signer(key: Keypair) {
      return {
        async signup() {
          expect(await vault.get()).not.toBeNull();
          seen.push(key.publicKey.z32());
          if (fail) throw new Error("Provider unavailable");
        },
        free() {},
      };
    },
  } as unknown as Pubky;
  const local = new LocalIdentity(vault, sdk);
  try {
    await expect(
      local.register(`pubkyauth://direct_signup?hs=${host.publicKey.z32()}`),
    ).rejects.toThrow("Provider unavailable");
    const owner = await local.owner();
    fail = false;
    expect(await local.register(`pubkyauth://direct_signup?hs=${host.publicKey.z32()}`)).toBe(
      owner!,
    );
    expect(seen[0]).toBe(seen[1]);
    const blocked = new LocalIdentity(
      {
        async get() {
          return null;
        },
        async set() {
          throw new Error("Keychain unavailable");
        },
        async delete() {},
      },
      sdk,
    );
    await expect(
      blocked.register(`pubkyauth://direct_signup?hs=${host.publicKey.z32()}`),
    ).rejects.toThrow("Keychain unavailable");
    expect(seen).toHaveLength(2);
  } finally {
    host.free();
  }
});

test("local approval matches the SDK-signed app, identity and exact requested scopes", async () => {
  const key = Keypair.random(),
    vault = memoryVault(),
    own = new Pubky(),
    caps = "/pub/pubky.app/follows/:rw";
  let approved = 0;
  const secret = key.secret();
  await vault.set(
    JSON.stringify({
      version: 1,
      owner: key.publicKey.z32(),
      secret: Buffer.from(secret).toString("base64"),
    }),
  );
  secret.fill(0);
  const sdk = {
    signer() {
      return {
        async approveAuthWithCapabilities(_url: string, granted: string) {
          expect(granted).toBe(caps);
          approved++;
        },
        free() {},
      };
    },
  } as unknown as Pubky;
  const local = new LocalIdentity(vault, sdk, () => key.publicKey.z32());
  const { AuthFlowKind } = await import("@synonymdev/pubky");
  const flow = await own.startGrantAuthFlow(caps, AuthFlowKind.signin(), {
    clientId: "gike",
    approvalFormat: "signedApprovalV1",
    expectedSigner: key.publicKey.z32(),
  });
  try {
    expect(await local.approveOwn(flow.authorizationUrl, caps, key.publicKey.z32())).toBe(true);
    await expect(
      local.approveOwn(flow.authorizationUrl, "/pub/:rw", key.publicKey.z32()),
    ).rejects.toThrow("does not match");
    expect(await local.approveOwn(flow.authorizationUrl, caps)).toBe(false);
    expect(approved).toBe(1);
  } finally {
    flow.free();
    key.free();
  }
});

test("media staging checks contents and size, and uses upstream-compatible content-addressed filenames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gike-media-"));
  try {
    await writeFile(join(dir, "avatar.png"), png);
    const upload = await readMedia(join(dir, "avatar.png"), "avatar");
    expect(upload.path).toMatch(/^\/pub\/mypubky.com\/files\/avatar-[a-f0-9]{64}\.png$/);
    expect(upload.bytes).toEqual(png);
    await writeFile(join(dir, "fake.png"), "<svg onload='oops'>unsafe</svg>");
    await expect(readMedia(join(dir, "fake.png"), "avatar")).rejects.toThrow("SVG/HTML");
    await expect(readMedia(dir, "avatar")).rejects.toThrow("regular media file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Bitcoin receive addresses are checksum checked before payment publication", () => {
  expect(bitcoinMethod("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa")).toBe("btc-bitcoin-p2pkh");
  expect(() => bitcoinMethod("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb")).toThrow("checksum");
  expect(() => bitcoinMethod("javascript:alert(1)")).toThrow();
});

function publicSdk(owner: string, content: Record<string, Uint8Array>) {
  return {
    publicStorage: {
      async list(_address: string, cursor?: string) {
        return cursor ? [] : Object.keys(content).map((p) => `pubky://${owner}${p}`);
      },
      async get(address: string) {
        return new Response(content[address.slice(`pubky://${owner}`.length)]!);
      },
      free() {},
    },
  } as unknown as Pubky;
}
test("public backup uses safe blobs, hashes and a completed manifest; corrupt restores fail before authorization", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gike-public-backup-")),
    key = Keypair.random(),
    owner = key.publicKey.z32();
  try {
    const target = join(dir, "backup"),
      path = "/pub/pubky.app/profile.json";
    const manifest = await backupPublic(
      owner,
      target,
      undefined,
      publicSdk(owner, { [path]: new TextEncoder().encode('{"name":"Alice"}') }),
    );
    expect(manifest.entries[0]?.path).toBe(path);
    expect((await readBackup(target)).files).toHaveLength(1);
    expect(publicPath("/pub/../private")).toBe(false);
    expect(publicPath("/priv/secret")).toBe(false);
    expect(publicPath("/pub/%2e%2e/secret")).toBe(false);
    await writeFile(join(target, "files/0.bin"), "tampered");
    let auth = 0;
    const sdk: SdkPort = {
      async restoreSession() {
        throw new Error("Unexpected");
      },
      async startGrantAuthFlow() {
        auth++;
        throw new Error("Unexpected");
      },
    };
    const client = new PubkyNetwork(() => {}, undefined, {
      purpose: "backup",
      sdk,
      vault: memoryVault(),
      expectedKey: () => owner,
    });
    await expect(client.restorePublic(target)).rejects.toThrow("integrity");
    expect(auth).toBe(0);
    await client.close();
  } finally {
    key.free();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native recovery passphrase rendering hides typed and pasted secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gike-secret-ui-")),
    store = new Store(directory),
    local = new LocalIdentity(memoryVault());
  const client = { async logout() {}, async close() {}, cancelAuthentication() {} };
  const view = await createTestRenderer({ width: 110, height: 40 });
  const ui = new GikeTui(
    view.renderer,
    store,
    client,
    async () => {
      throw new Error("Browser unexpected");
    },
    undefined,
    "identity-local",
    undefined,
    client,
    undefined,
    undefined,
    local,
  );
  try {
    await ui.initialize();
    await view.renderOnce();
    await view.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await view.renderOnce();
    await view.mockInput.typeText("/tmp/recovery.pkarr");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).toContain("UNLOCK RECOVERY FILE");
    await view.mockInput.typeText("supersecret");
    await view.renderOnce();
    expect(view.captureCharFrame()).not.toContain("supersecret");
    expect(view.captureCharFrame()).toContain("•••");
    view.renderer.keyInput.processPaste(new TextEncoder().encode("pastedsecret"));
    await view.renderOnce();
    expect(view.captureCharFrame()).not.toContain("pastedsecret");
    await view.mockInput.pressKeys(["ESCAPE"]);
    await view.renderOnce();
    expect(view.captureCharFrame()).not.toContain("supersecret");
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("native profile save publishes checked media and Paykit before advertising the references", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gike-publish-native-")),
    kp = Keypair.random(),
    owner = kp.publicKey.z32(),
    writes: string[] = [];
  const snapshot: ProfileSnapshot = {
    owner,
    path: "/pub/pubky.app/profile.json",
    legacy: null,
    documents: {
      "/pub/pubky.app/profile.json": { name: "Alice", bio: "Hi", links: [], image: "", status: "" },
      "/pub/social/v1/profile.json": null,
      "/pub/mypubky.com/card.json": {
        donateEnabled: false,
        extraLinks: [{ title: "Email", mailto: "test@example.com" }],
      },
    },
  };
  let caps: string[] = [];
  const files = new Map<string, Uint8Array>();
  let browser = 0,
    approved = 0;
  const session: SessionPort = {
    get info() {
      return { publicKey: { z32: () => owner }, capabilities: caps };
    },
    async exportLocalSecret() {
      return "session";
    },
    async signout() {},
    free() {},
    storage: {
      async exists(p) {
        return files.has(p);
      },
      async delete() {
        throw new Error("Unexpected deletion");
      },
      async putBytes(p, data) {
        writes.push(p);
        files.set(p, data);
      },
    },
  };
  const sdk: SdkPort = {
    async restoreSession() {
      return session;
    },
    async startGrantAuthFlow(requested) {
      caps = requested.split(",");
      return {
        authorizationUrl: "pubkyauth://signin_grant?af=v1",
        async tryPollOnce() {
          return session;
        },
        free() {},
      };
    },
  };
  const client = new PubkyNetwork(
    () => {
      browser++;
    },
    undefined,
    {
      purpose: "profile",
      sdk,
      vault: memoryVault(),
      expectedKey: () => owner,
      profiles: {
        async load() {
          return structuredClone(snapshot);
        },
      },
      open: async () => {
        browser++;
      },
      approveLocal: async () => {
        approved++;
        return true;
      },
    },
  );
  try {
    await writeFile(join(dir, "avatar.png"), png);
    const upload = await readMedia(join(dir, "avatar.png"), "avatar");
    const draft = profileDraft(snapshot);
    draft.donateEnabled = true;
    draft.bitcoinAddress = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
    await client.saveProfile(snapshot, draft, [upload]);
    expect(writes[0]).toBe(upload.path);
    expect(writes[1]).toBe("/pub/paykit/v0/btc-bitcoin-p2pkh");
    expect(snapshot.documents[snapshot.path]?.image).toBe(`pubky://${owner}${upload.path}`);
    expect(snapshot.documents["/pub/mypubky.com/card.json"]?.extraLinks).toEqual([
      { title: "Email", mailto: "test@example.com" },
    ]);
    expect(caps).toContain("/pub/mypubky.com/files/:rw");
    expect(caps).toContain("/pub/paykit/v0/:rw");
    expect(caps).not.toContain("/:rw");
    expect(browser).toBe(0);
    expect(approved).toBe(1);
  } finally {
    await client.close();
    kp.free();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("full storage backup and restore include private paths only with explicit root storage scopes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gike-full-backup-")),
    kp = Keypair.random(),
    owner = kp.publicKey.z32();
  const requests: string[] = [];
  const restored: string[] = [];
  let granted: string[] = [];
  const session: SessionPort = {
    get info() {
      return { publicKey: { z32: () => owner }, capabilities: granted };
    },
    async exportLocalSecret() {
      return "grant";
    },
    async signout() {},
    free() {},
    storage: {
      async exists() {
        return true;
      },
      async delete() {
        throw new Error("No deletion");
      },
      async putBytes(path) {
        restored.push(path);
      },
      async list(path, cursor) {
        return cursor ? [] : [`pubky://${owner}${path}example.bin`];
      },
      async get() {
        return new Response(new Uint8Array([1, 2, 3]));
      },
    },
  };
  const sdk: SdkPort = {
    async restoreSession() {
      return session;
    },
    async startGrantAuthFlow(caps) {
      requests.push(caps);
      granted = caps.split(",");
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
    purpose: "backup",
    sdk,
    vault: memoryVault(),
    expectedKey: () => owner,
    open: async () => {},
  });
  try {
    const manifest = await client.backupAll(join(dir, "full"), undefined, {
      passphrase: "private backup test passphrase",
    });
    expect(manifest.format).toBe("pubky-data-backup.v1");
    expect(requests).toEqual(["/:r"]);
    expect(manifest.entries.map((e) => e.path)).toEqual(["/pub/example.bin", "/priv/example.bin"]);
    await client.restorePublic(join(dir, "full"), undefined, {
      passphrase: "private backup test passphrase",
    });
    expect(restored).toEqual(["/pub/example.bin", "/priv/example.bin"]);
    expect(requests).toEqual(["/:r", "/:rw"]);
    expect(
      (await readBackup(join(dir, "full"), { passphrase: "private backup test passphrase" }))
        .manifest.owner,
    ).toBe(owner);
  } finally {
    await client.close();
    kp.free();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("restore refuses a valid archive changed after its review before requesting a grant", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gike-review-backup-")),
    key = Keypair.random(),
    owner = key.publicKey.z32();
  let auth = 0;
  try {
    const target = join(dir, "backup"),
      manifest = await backupPublic(
        owner,
        target,
        undefined,
        publicSdk(owner, { "/pub/example.txt": new Uint8Array([1]) }),
      );
    const reviewed = structuredClone(manifest);
    manifest.createdAt = "changed";
    await writeFile(join(target, "manifest.json"), JSON.stringify(manifest));
    const sdk: SdkPort = {
      async restoreSession() {
        throw new Error("Unexpected");
      },
      async startGrantAuthFlow() {
        auth++;
        throw new Error("Unexpected");
      },
    };
    const client = new PubkyNetwork(() => {}, undefined, {
      purpose: "backup",
      sdk,
      vault: memoryVault(),
      expectedKey: () => owner,
    });
    await expect(client.restorePublic(target, reviewed)).rejects.toThrow("changed after review");
    expect(auth).toBe(0);
    await client.close();
  } finally {
    key.free();
    rmSync(dir, { recursive: true, force: true });
  }
});
