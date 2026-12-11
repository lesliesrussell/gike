// Actual MCP client -> stdio process -> official local Pubky services.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Pubky, Keypair, DirectSignupDeepLink } from "@synonymdev/pubky";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strict as assert } from "node:assert";
import { Store } from "../src/store";
import { PubkyNetwork } from "../src/network";
import { credentialName, systemVault } from "../src/credentials";
import { PublicProfiles } from "../src/profile";
import { profileDraft } from "../src/profile";
import { GikeTui } from "../src/tui";
import { createTestRenderer } from "@opentui/core/testing";
const dir = await mkdtemp(join(tmpdir(), "gike-mcp-live-")),
  sdk = Pubky.testnet("localhost"),
  pair = Keypair.random(),
  owner = pair.publicKey.z32(),
  signer = sdk.signer(pair);
let client: Client | undefined, transport: StdioClientTransport | undefined;
const pass = (message: string) => console.log(`PASS MCP ${message}`);
async function connect() {
  client = new Client({ name: "gike-real-acceptance", version: "1" });
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("scripts/mcp-testnet-server.ts")],
    env: { ...process.env, GIKE_MCP_TEST_DIR: dir } as Record<string, string>,
    stderr: "inherit",
  });
  await client.connect(transport);
}
async function call(name: string, args: Record<string, unknown> = {}) {
  const response = await client!.callTool({
    name: `gike_${name.replaceAll(".", "_")}`,
    arguments: args,
  });
  const body = response.structuredContent as any;
  assert(body, `Missing structured response for ${name}`);
  if (!body.ok) throw new Error(`${name}: ${JSON.stringify(body.error)}`);
  return body.result;
}
async function authorize(purpose: string, access = "read") {
  const request = await call("auth.start", { purpose, access, confirm: true });
  assert.equal((await call("auth.poll")).status, "pending");
  // Restart proves SDK private flow state and OS credentials survive process boundaries.
  await client!.close();
  await connect();
  const url = new URL(request.authorizationUrl);
  const auth = new URLSearchParams(url.hash.slice(1)).get("d");
  assert(auth);
  await signer.approveAuthWithCapabilities(auth, request.capabilities);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const result = await call("auth.poll");
    if (result.status === "approved") {
      assert.equal(result.owner, owner);
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error("Approval not received");
}
let session: Awaited<ReturnType<typeof signer.signin>> | undefined;
try {
  const invite = DirectSignupDeepLink.parse(
    "pubkyauth://direct_signup?hs=8pinxxgqs41n4aididenw5apqp1urfmzdztr8jt4abrkdn435ewo",
  );
  try {
    await signer.signup(invite.homeserver, invite.signupToken);
  } finally {
    invite.free();
  }
  session = await signer.signin("gike-mcp-fixture");
  const storage = session.storage;
  try {
    await storage.putBytes(
      "/pub/pubky.app/profile.json",
      new TextEncoder().encode(
        JSON.stringify({
          name: "MCP Test Person",
          bio: "Before MCP",
          links: [],
          image: "",
          status: "",
        }),
      ),
    );
    await storage.putBytes(
      "/priv/mcp-note.txt",
      new TextEncoder().encode("isolated private bytes"),
    );
  } finally {
    storage.free();
  }
  // Fresh-user acceptance: no selected identity, real zero-file-scope connection,
  // existing profile readback and first post from the guided TUI.
  const freshStore = new Store(join(dir, "first-run")),
    freshProfiles = new PublicProfiles(() => sdk.publicStorage),
    freshView = await createTestRenderer({ width: 118, height: 46 });
  const setupScopes: string[] = [];
  const freshCommon = {
    sdk,
    profiles: freshProfiles,
    relay: "http://localhost:15412/inbox/",
    expectedKey: () => freshStore.identity(),
    timeoutMs: 20000,
    open: async () => {
      throw new Error("No browser in isolated setup");
    },
    approveLocal: async (url: string, caps: string) => {
      setupScopes.push(caps);
      await signer.approveAuthWithCapabilities(url, caps);
      return true;
    },
  };
  const freshConnect = new PubkyNetwork(
      () => {
        throw new Error("Test signer did not approve");
      },
      undefined,
      { ...freshCommon, vault: systemVault(`${credentialName(dir)}.onboard`) },
    ),
    freshPost = new PubkyNetwork(
      () => {
        throw new Error("Test post signer did not approve");
      },
      undefined,
      {
        ...freshCommon,
        purpose: "post",
        vault: systemVault(`${credentialName(dir)}.onboard-post`),
      },
    );
  const freshActions = { async logout() {}, async close() {}, cancelAuthentication() {} };
  const freshUi = new GikeTui(
    freshView.renderer,
    freshStore,
    freshConnect,
    async () => {},
    undefined,
    "welcome",
    freshProfiles,
    freshActions,
    undefined,
    undefined,
    undefined,
    freshActions,
    freshPost,
  );
  const freshFrame = async () => {
    await freshView.renderOnce();
    return freshView.captureCharFrame();
  };
  const freshChoose = async (label: string) => {
    for (let n = 0; n < 20; n++) {
      if ((await freshFrame()).includes(`▶ ${label}`)) {
        await freshView.mockInput.pressKeys(["RETURN"]);
        return;
      }
      await freshView.mockInput.pressKeys(["ARROW_DOWN"]);
    }
    throw new Error(`Missing fresh-user menu ${label}`);
  };
  const freshWait = async (text: string) => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if ((await freshFrame()).includes(text)) return;
      await Bun.sleep(35);
    }
    throw new Error(`Fresh setup timeout ${text}\n${await freshFrame()}`);
  };
  let firstPostPath: `/pub/${string}` | undefined;
  try {
    await freshUi.initialize();
    assert((await freshFrame()).includes("WELCOME TO GIKE"));
    assert.deepEqual(setupScopes, []);
    await freshChoose("Use my existing Pubky identity");
    await freshChoose("Continue with my signer");
    await freshWait("YOUR IDENTITY IS CONNECTED");
    assert.deepEqual(setupScopes, [""]);
    assert.equal(freshStore.identity(), owner);
    assert((await freshFrame()).includes("MCP Test Person"));
    await freshChoose("Write my first post");
    await freshChoose("New post");
    await freshView.mockInput.typeText("My first post from guided Gike setup");
    await freshView.mockInput.pressKey("s", { ctrl: true });
    await freshChoose("Publish this message");
    await freshWait("POST PUBLISHED AND VERIFIED");
    assert.deepEqual(setupScopes, ["", "/pub/social/v1/posts/:rw"]);
    firstPostPath = freshStore.postDrafts(owner)[0]!.path;
    const check = sdk.publicStorage;
    try {
      assert.equal(
        (await check.getJson(`pubky://${owner}${firstPostPath}`)).content,
        "My first post from guided Gike setup",
      );
    } finally {
      check.free();
    }
    assert(freshStore.setupComplete());
  } finally {
    freshUi.dispose();
    await freshUi.close();
    await freshView.dispose();
    freshStore.close();
  }
  // Remove only this acceptance fixture so the following one-post retry assertion
  // remains precise. No production identity or published record is involved.
  if (firstPostPath) {
    const cleanupStorage = session.storage;
    try {
      await cleanupStorage.delete(firstPostPath as `/pub/${string}`);
    } finally {
      cleanupStorage.free();
    }
  }
  pass(
    "fresh guided setup -> identity-only signer approval -> existing profile -> first TUI post with separate post approval",
  );
  const store = new Store(dir);
  store.setIdentity(owner);
  store.close();
  await connect();
  assert((await client!.listTools()).tools.some((t) => t.name === "gike_profile_publish"));
  assert.equal((await call("status")).identity, owner);
  const original = await call("profile.get");
  assert.equal(profileDraft(original).bio, "Before MCP");
  assert.equal((await call("contacts.list")).contacts.length, 0);
  pass("stdio initialization and published profile/local contacts read");
  await call("contacts.save", { key: owner, alias: "Local MCP alias", notes: "Private note" });
  assert.equal((await call("contacts.list")).contacts[0].alias, "Local MCP alias");
  assert.equal((await call("contact.get", { key: owner })).person.name, "MCP Test Person");
  pass("native contact card resolution and private address-book save");
  const draft = await call("profile.draft.get");
  const edited = await call("profile.draft.update", {
    revision: draft.revision,
    patch: { bio: "Published through real MCP" },
  });
  const review = await call("profile.review");
  assert.equal(review.revision, edited.revision);
  assert(review.writes.length > 0);
  const stale = await client!.callTool({
    name: "gike_profile_publish",
    arguments: { revision: draft.revision, confirm: true },
  });
  assert.equal((stale.structuredContent as any).error.code, "REVISION_CONFLICT");
  pass("draft editing, review and rejection of stale publish");
  await authorize("profile");
  pass("external signer approval via real relay, pending flow survives MCP restart");
  const published = await call("profile.publish", { revision: review.revision, confirm: true });
  assert.equal(published.published, true);
  assert.equal(profileDraft(await call("profile.get")).bio, "Published through real MCP");
  pass("scoped authorization restored and reviewed profile published/read back");
  await client!.close();
  await connect();
  assert.equal(profileDraft(await call("profile.get")).bio, "Published through real MCP");
  assert.equal((await call("contacts.list")).contacts[0].notes, "Private note");
  pass("published data and private contacts survive MCP restart");
  const profiles = new PublicProfiles(() => sdk.publicStorage),
    tuiStore = new Store(dir),
    view = await createTestRenderer({ width: 110, height: 42 });
  const actions = { async logout() {}, async close() {}, cancelAuthentication() {} };
  const ui = new GikeTui(
    view.renderer,
    tuiStore,
    actions,
    async () => {},
    undefined,
    "profile",
    profiles,
    actions,
  );
  try {
    await ui.initialize();
    await view.renderOnce();
    assert(view.captureCharFrame().includes("Published through real MCP"));
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
    tuiStore.close();
  }
  pass("TUI displays profile published through MCP");
  // Exercise the actual CLI parser against the same local database, then use MCP to publish.
  const cli = Bun.spawn(
    [
      process.execPath,
      "src/cli.ts",
      "api",
      "post.draft.create",
      "--data-dir",
      dir,
      "--content",
      "Created with CLI",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const cliOutput = JSON.parse(await new Response(cli.stdout).text());
  assert.equal(await cli.exited, 0);
  assert(cliOutput.ok);
  const post = cliOutput.result;
  const editedPost = await call("post.draft.update", {
    id: post.id,
    revision: post.revision,
    content: "Published from Gike MCP\n\nOne stable destination across retries.",
  });
  const postReview = await call("post.review", { id: post.id });
  assert.equal(postReview.content, editedPost.content);
  const missingConfirm = await client!.callTool({
    name: "gike_post_publish",
    arguments: { id: post.id, revision: postReview.revision },
  });
  assert(missingConfirm.isError);
  await authorize("post");
  const postResult = await call("post.publish", {
    id: post.id,
    revision: postReview.revision,
    confirm: true,
  });
  assert(postResult.verified);
  const publicPosts = sdk.publicStorage;
  try {
    assert.equal((await publicPosts.getJson(postResult.uri)).content, editedPost.content);
  } finally {
    publicPosts.free();
  }
  await client!.close();
  await connect();
  assert.equal(
    (await call("post.publish", { id: post.id, revision: postReview.revision, confirm: true })).uri,
    postResult.uri,
  );
  const publicList = sdk.publicStorage;
  try {
    assert.equal(
      (await publicList.list(`pubky://${owner}/pub/social/v1/posts/`, null, false, 100, false))
        .length,
      1,
    );
  } finally {
    publicList.free();
  }
  pass(
    "CLI draft -> MCP exact review -> scoped post approval -> verified publish -> restart/retry without duplicates",
  );
  const postStore = new Store(dir),
    postView = await createTestRenderer({ width: 115, height: 44 });
  const postNetwork = new PubkyNetwork(
    () => {
      throw new Error("Existing post-scoped grant must be reused");
    },
    undefined,
    {
      sdk,
      purpose: "post",
      expectedKey: () => owner,
      vault: systemVault(`${credentialName(dir)}.post`),
      open: async () => {
        throw new Error("No browser in acceptance");
      },
    },
  );
  const postUi = new GikeTui(
    postView.renderer,
    postStore,
    actions,
    async () => {},
    undefined,
    "posts",
    profiles,
    actions,
    undefined,
    undefined,
    undefined,
    actions,
    postNetwork,
  );
  const postFrame = async () => {
    await postView.renderOnce();
    return postView.captureCharFrame();
  };
  const choosePost = async (label: string) => {
    for (let n = 0; n < 25; n++) {
      if ((await postFrame()).includes(`▶ ${label}`)) {
        await postView.mockInput.pressKeys(["RETURN"]);
        return;
      }
      await postView.mockInput.pressKeys(["ARROW_DOWN"]);
    }
    throw new Error(`Missing post item ${label}`);
  };
  try {
    await postUi.initialize();
    assert((await postFrame()).includes("PUBLISHED"));
    await choosePost("New post");
    await postView.mockInput.typeText("Published directly from the Gike TUI");
    await postView.mockInput.pressKeys(["RETURN"]);
    await postView.mockInput.typeText("Second paragraph");
    await postView.mockInput.pressKey("s", { ctrl: true });
    assert((await postFrame()).includes("REVIEW YOUR PUBLIC POST"));
    await choosePost("Publish this message");
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if ((await postFrame()).includes("POST PUBLISHED AND VERIFIED")) break;
      await Bun.sleep(30);
    }
    assert((await postFrame()).includes("POST PUBLISHED AND VERIFIED"));
    const tuiPost = postStore.postDrafts(owner).find((p) => p.id !== post.id)!;
    const reader = sdk.publicStorage;
    try {
      assert.equal(
        (await reader.getJson(`pubky://${owner}${tuiPost.path}`)).content,
        "Published directly from the Gike TUI\nSecond paragraph",
      );
    } finally {
      reader.free();
    }
  } finally {
    postUi.dispose();
    await postUi.close();
    await postView.dispose();
    postStore.close();
  }
  pass("TUI multiline compose -> exact preview -> publish -> real public storage readback");
  const secretFile = join(dir, "passphrase");
  await writeFile(secretFile, "temporary acceptance backup phrase", { mode: 0o600 });
  const archive = join(dir, "archive");
  await authorize("backup");
  await call("backup.create", { directory: archive, scope: "all", secretFile, confirm: true });
  const backupReview = await call("backup.review", { directory: archive, secretFile });
  assert(backupReview.manifest.entries.some((e: any) => e.path === "/priv/mcp-note.txt"));
  assert.equal(await systemVault(`${credentialName(dir)}.backup`).get(), null);
  pass("encrypted full backup includes private file and consumes its one-use grant");
  const deleteStorage = session.storage;
  try {
    await deleteStorage.delete("/priv/mcp-note.txt");
  } finally {
    deleteStorage.free();
  }
  await authorize("backup", "write");
  await call("backup.restore", {
    directory: archive,
    secretFile,
    revision: backupReview.revision,
    confirm: true,
  });
  const restored = session.storage;
  try {
    assert.equal(await restored.getText("/priv/mcp-note.txt"), "isolated private bytes");
  } finally {
    restored.free();
  }
  assert.equal(await systemVault(`${credentialName(dir)}.backup`).get(), null);
  pass("reviewed encrypted restore recovers deleted bytes and revokes write grant");
  console.log("MCP END-TO-END PASS: real local services, no production account changes.");
} finally {
  await client?.close();
  if (session) {
    await session.signout().catch(() => {});
    session.free();
  }
  signer.free();
  pair.free();
  for (const purpose of [
    "root",
    "follow",
    "profile",
    "backup",
    "post",
    "pending-auth",
    "onboard",
    "onboard-post",
  ])
    await systemVault(`${credentialName(dir)}.${purpose}`).delete();
  await rm(dir, { recursive: true, force: true });
}
