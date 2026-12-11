// Requires the official static Pubky testnet on localhost. Never uses mainnet SDKs.
// bun scripts/testnet-e2e.ts
import { Pubky, Keypair } from "@synonymdev/pubky";
import { createTestRenderer } from "@opentui/core/testing";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { LocalIdentity } from "../src/local-identity";
import { PubkyNetwork } from "../src/network";
import { PublicProfiles } from "../src/profile";
import { PublicContacts } from "../src/contact";
import { GikeTui } from "../src/tui";
import { Store } from "../src/store";
import { systemVault, credentialName } from "../src/credentials";
import { readBackup } from "../src/backup";
import type { PeopleApi } from "../src/people";

const sdk = Pubky.testnet("localhost");
const host = "8pinxxgqs41n4aididenw5apqp1urfmzdztr8jt4abrkdn435ewo";
const relay = "http://localhost:15412/inbox/";
const directory = await mkdtemp(join(tmpdir(), "gike-testnet-e2e-"));
const store = new Store(directory);
const vaults = ["root", "follow", "profile", "backup"].map((p) =>
  systemVault(`${credentialName(directory)}.${p}`),
);
const profiles = new PublicProfiles(() => sdk.publicStorage);
const local = new LocalIdentity(vaults[0], sdk, () => store.identity());
const denyBrowser = async () => {
  throw new Error("Browser/mainnet handoff forbidden in isolated acceptance");
};
const common = {
  sdk,
  profiles,
  relay,
  expectedKey: () => store.identity(),
  open: denyBrowser,
  timeoutMs: 20000,
  approveLocal: (url: string, caps: string, expected?: string | null) =>
    local.approveOwn(url, caps, expected),
};
const follow = new PubkyNetwork(
  () => {
    throw new Error("Unexpected external approval");
  },
  undefined,
  { ...common, vault: vaults[1] },
);
const profile = new PubkyNetwork(
  () => {
    throw new Error("Unexpected external approval");
  },
  undefined,
  { ...common, purpose: "profile", vault: vaults[2] },
);
const backup = new PubkyNetwork(
  () => {
    throw new Error("Unexpected external approval");
  },
  undefined,
  { ...common, purpose: "backup", vault: vaults[3] },
);
const noIndex: PeopleApi = {
  async search() {
    throw new Error("No production search in testnet");
  },
  async list() {
    throw new Error("No production search in testnet");
  },
  async profile() {
    throw new Error("Testnet identity is intentionally unindexed");
  },
};
const view = await createTestRenderer({ width: 125, height: 48 });
const ui = new GikeTui(
  view.renderer,
  store,
  follow,
  denyBrowser,
  noIndex,
  "identity-local",
  profiles,
  profile,
  new PublicContacts(profiles),
  denyBrowser,
  local,
  backup,
);
const stages: string[] = [];
const pass = (stage: string) => {
  stages.push(stage);
  console.log(`PASS ${stage}`);
};
async function frame() {
  await view.renderOnce();
  return view.captureCharFrame();
}
async function screen(text: string, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await frame();
    if (value.includes(text)) return value;
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for ${text}\n${await frame()}`);
}
async function choose(label: string) {
  for (let i = 0; i < 45; i++) {
    if ((await frame()).includes(`▶ ${label}`)) {
      await view.mockInput.pressKeys(["RETURN"]);
      return;
    }
    await view.mockInput.pressKeys(["ARROW_DOWN"]);
  }
  throw new Error(`Menu item missing: ${label}\n${await frame()}`);
}
async function enter(value: string) {
  await view.mockInput.typeText(value);
  await view.mockInput.pressKeys(["RETURN"]);
}
async function back() {
  await view.mockInput.pressKeys(["ESCAPE"]);
  await Bun.sleep(35);
  await frame();
}
const recovery = join(directory, "identity.pkarr");
const password = "isolated test identity recovery phrase";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/b9sAAAAASUVORK5CYII=",
  "base64",
);
const avatar = join(directory, "avatar.png"),
  background = join(directory, "background.png");
await writeFile(avatar, png);
await writeFile(background, png);
let rootSession: Awaited<ReturnType<ReturnType<typeof sdk.signer>["signin"]>> | undefined;
try {
  await ui.initialize();
  await screen("IDENTITY ON THIS DEVICE");
  await choose("Create with signup invitation");
  await screen("CREATE A PUBKY IDENTITY");
  await enter(`pubkyauth://direct_signup?hs=${host}`);
  await screen("CREATE ON THIS HOMESERVER?");
  await choose("Create identity here");
  await screen("CREATE YOUR PUBKY PROFILE");
  const owner = store.identity();
  assert(owner);
  assert.equal(await local.owner(), owner);
  pass("native TUI signup, OS secure storage and provider registration");
  await choose("Name");
  await screen("EDIT NAME");
  await enter("Isolated TUI Acceptance");
  await screen("CREATE YOUR PUBKY PROFILE");
  await choose("Bio");
  await screen("EDIT BIO");
  await enter("Temporary identity on a loopback-only Pubky testnet");
  await screen("CREATE YOUR PUBKY PROFILE");
  await choose("Contact links");
  await screen("YOUR CONTACT LINKS");
  await choose("Add contact link");
  await screen("EDIT LINK-TITLE");
  await enter("Email");
  await screen("EDIT LINK-URL");
  await enter("mailto:test@example.com");
  await screen("YOUR CONTACT LINKS");
  await choose("Back to profile");
  await choose("Avatar image");
  await screen("CHOOSE AVATAR FILE");
  await choose("Enter file path");
  await enter(avatar);
  await screen("CREATE YOUR PUBKY PROFILE");
  await choose("Background media");
  await screen("CHOOSE BACKGROUND FILE");
  await choose("Enter file path");
  await enter(background);
  await screen("CREATE YOUR PUBKY PROFILE");
  await choose("Show donations");
  await frame();
  await choose("Bitcoin receive address");
  await screen("EDIT BITCOINADDRESS");
  await enter("mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn");
  await screen("CREATE YOUR PUBKY PROFILE");
  await choose("Review and save");
  await screen("REVIEW YOUR PUBLIC PROFILE");
  assert((await frame()).includes("will be published"));
  await choose("Save public profile");
  await screen("PROFILE SAVED");
  const published = await profiles.load(owner);
  assert.equal(published.documents[published.path]?.name, "Isolated TUI Acceptance");
  const card = published.documents["/pub/mypubky.com/card.json"]!;
  assert.equal(card.backgroundId, "custom");
  assert.equal(card.donateEnabled, true);
  const avatarUri = String(published.documents[published.path]?.image);
  assert(avatarUri.includes("/pub/mypubky.com/files/avatar-"));
  const storage = sdk.publicStorage;
  try {
    assert.equal(
      (await storage.getJson(`pubky://${owner}/pub/paykit/v0/btc-testnet-p2pkh`)).value,
      "mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn",
    );
    assert.deepEqual(
      Buffer.from(await storage.getBytes(avatarUri as `pubky://${string}/pub/${string}`)),
      png,
    );
  } finally {
    storage.free();
  }
  pass(
    "native TUI profile/contact save, staged media, Paykit receiver and real local grant approval",
  );
  // Preview must read published card data, not its unsaved editor draft or Nexus.
  await choose("Preview public card");
  await screen("Contact methods");
  assert((await frame()).includes("mailto:test@example.com"));
  pass("unindexed public card resolves natively with its published email");
  await back();
  await screen("YOUR EXISTING PUBKY PROFILE");
  await back();
  await screen("ONE IDENTITY");
  await choose("Settings");
  await screen("SETTINGS");
  await choose("Identity and encrypted recovery");
  await screen("IDENTITY ON THIS DEVICE");
  await choose("Export encrypted recovery file");
  await screen("EXPORT ENCRYPTED RECOVERY FILE");
  await enter(recovery);
  await screen("CHOOSE RECOVERY PASSPHRASE");
  await enter(password);
  await screen("CONFIRM RECOVERY PASSPHRASE");
  assert(!(await frame()).includes(password));
  await enter(password);
  await screen("ENCRYPTED RECOVERY FILE EXPORTED");
  const emptyVault = systemVault(`${credentialName(directory)}.recovered`);
  vaults.push(emptyVault);
  const recoveredStore = new Store(join(directory, "recovered-profile"));
  const recovered = new LocalIdentity(emptyVault, sdk, () => recoveredStore.identity());
  const recoveryView = await createTestRenderer({ width: 125, height: 48 });
  const recoveryUi = new GikeTui(
    recoveryView.renderer,
    recoveredStore,
    follow,
    denyBrowser,
    noIndex,
    "identity-local",
    profiles,
    profile,
    new PublicContacts(profiles),
    denyBrowser,
    recovered,
    backup,
  );
  try {
    await recoveryUi.initialize();
    await recoveryView.renderOnce();
    await recoveryView.mockInput.pressKeys(["ARROW_DOWN", "RETURN"]);
    await recoveryView.renderOnce();
    assert(recoveryView.captureCharFrame().includes("IMPORT ENCRYPTED RECOVERY FILE"));
    await recoveryView.mockInput.typeText(recovery);
    await recoveryView.mockInput.pressKeys(["RETURN"]);
    await recoveryView.renderOnce();
    assert(recoveryView.captureCharFrame().includes("UNLOCK RECOVERY FILE"));
    await recoveryView.mockInput.typeText(password);
    await recoveryView.renderOnce();
    assert(!recoveryView.captureCharFrame().includes(password));
    await recoveryView.mockInput.pressKeys(["RETURN"]);
    const recoveryDeadline = Date.now() + 10000;
    while (Date.now() < recoveryDeadline) {
      await recoveryView.renderOnce();
      if (recoveryView.captureCharFrame().includes("IDENTITY IMPORTED")) break;
      await Bun.sleep(50);
    }
    assert(recoveryView.captureCharFrame().includes("IDENTITY IMPORTED"));
    assert.equal(recoveredStore.identity(), owner);
    assert.equal(await recovered.owner(), owner);
  } finally {
    recoveryUi.dispose();
    await recoveryView.dispose();
    recoveredStore.close();
  }
  pass(
    "native hidden-passphrase recovery export and TUI import into a fresh profile and OS secure-store entry",
  );
  // Seed private data through a real root test session; no private data is invented by the UI.
  const pair = Keypair.fromRecoveryFile(new Uint8Array(await readFile(recovery)), password);
  const signer = sdk.signer(pair);
  try {
    rootSession = await signer.signin("gike-e2e-fixture");
    await rootSession.storage.putBytes(
      "/priv/e2e/note.bin",
      new TextEncoder().encode("private test payload"),
    );
  } finally {
    signer.free();
    pair.free();
  }
  await choose("Back to settings");
  await screen("SETTINGS");
  await choose("Back to desk");
  await screen("ONE IDENTITY");
  await choose("Backup and restore");
  await screen("PUBKY DATA BACKUP AND RESTORE");
  const backupDir = join(directory, "full-backup");
  await choose("Back up all data, including private storage");
  await screen("CHOOSE NEW BACKUP DIRECTORY");
  await enter(backupDir);
  await screen("ENCRYPT YOUR DATA BACKUP");
  await enter(password);
  await screen("CONFIRM BACKUP PASSPHRASE");
  await enter(password);
  await screen("BACK UP PUBLIC AND PRIVATE STORAGE?");
  await choose("Create data backup");
  await screen("BACKUP COMPLETE");
  const archive = await readBackup(backupDir, { passphrase: password });
  assert(archive.manifest.entries.some((e) => e.path === "/priv/e2e/note.bin"));
  assert(archive.manifest.entries.some((e) => e.path === published.path));
  assert.equal(await vaults[3]!.get(), null);
  pass(
    `native full backup includes public/private files (${archive.manifest.entries.length}) and revokes its temporary grant`,
  );
  const rootStorage = rootSession.storage;
  try {
    await rootStorage.delete(published.path);
    await rootStorage.delete("/priv/e2e/note.bin");
  } finally {
    rootStorage.free();
  }
  await choose("Restore backed-up data");
  await screen("CHOOSE DATA BACKUP");
  await enter(backupDir);
  await screen("UNLOCK ENCRYPTED BACKUP");
  await enter(password);
  await screen("RESTORE THESE FILES?");
  await choose("Restore these files");
  await screen("RESTORE COMPLETE");
  assert.equal(
    (await profiles.load(owner)).documents[published.path]?.name,
    "Isolated TUI Acceptance",
  );
  const restored = rootSession.storage;
  try {
    assert.equal(await restored.getText("/priv/e2e/note.bin"), "private test payload");
  } finally {
    restored.free();
  }
  assert.equal(await vaults[3]!.get(), null);
  pass(
    "native verified restore recovers deliberately deleted profile and private bytes, then revokes write access",
  );
  // A replacement client must restore its saved scoped grant, not ask a browser.
  const reopened = new PubkyNetwork(
    () => {
      throw new Error("Unexpected approval after restart");
    },
    undefined,
    { ...common, purpose: "profile", vault: vaults[2] },
  );
  try {
    assert.equal(await reopened.restore(), owner);
  } finally {
    await reopened.close();
  }
  pass("scoped profile authorization restores after client restart");
  console.log(`COMPLETE ${stages.length} end-to-end stages; no production identity/services used.`);
} catch (error) {
  console.error(`ACCEPTANCE FAILED after ${stages.length} stages:`, error);
  console.error(await frame());
  process.exitCode = 1;
} finally {
  ui.dispose();
  await ui.close();
  if (rootSession) {
    await rootSession.signout().catch(() => {});
    rootSession.free();
  }
  for (const vault of vaults) await vault.delete().catch(() => {});
  store.close();
  await view.dispose();
  await rm(directory, { recursive: true, force: true });
}
