// Read-only public network acceptance. Private saves use a disposable directory.
// Usage: bun scripts/contact-live.ts <public-key-or-mypubky-link>
import { createTestRenderer } from "@opentui/core/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store";
import { GikeTui } from "../src/tui";
import { normalizeKey } from "../src/network";
import { NexusPeople } from "../src/people";
import { PublicContacts, lookupContact } from "../src/contact";

if (!process.argv[2]) throw new Error("Pass a public Pubky key or mypubky card link");
const key = normalizeKey(process.argv[2]);
const directory = mkdtempSync(join(tmpdir(), "gike-contact-live-"));
const deny = () => {
  throw new Error("Unexpected authorization, public write or external app launch");
};
const client = {
  async logout() {},
  async close() {},
  cancelAuthentication() {},
  setFollowing: deny,
  saveProfile: deny,
  profileIdentity: deny,
};
let store = new Store(directory);
try {
  const card = await lookupContact(key, new NexusPeople(), new PublicContacts());
  if (card.source !== "homeserver") throw new Error(`No live homeserver card: ${card.warning}`);
  store.saveContact(card.person, card.person.name);
  store.close();
  store = new Store(directory);
  const view = await createTestRenderer({ width: 110, height: 44 });
  const offline = new PublicContacts({
    async load() {
      throw new Error("Simulated offline restart");
    },
  });
  const ui = new GikeTui(
    view.renderer,
    store,
    client,
    deny,
    new NexusPeople(),
    "address-book",
    undefined,
    client,
    offline,
    deny,
  );
  try {
    await ui.initialize();
    await view.renderOnce();
    if (!view.captureCharFrame().includes(card.person.name))
      throw new Error("Saved private contact missing after restart");
    await view.mockInput.pressKeys(["RETURN"]);
    await view.waitForFrame((frame) => frame.includes("Homeserver unavailable"));
    for (const method of card.methods.slice(0, 3))
      if (!view.captureCharFrame().includes(method.url))
        throw new Error("Saved contact method missing offline");
    if (process.env.GIKE_CONTACT_CAPTURE)
      await Bun.write(process.env.GIKE_CONTACT_CAPTURE, view.captureCharFrame());
    console.log(
      `PASS: live public card (${card.methods.length} methods) → private save → restart → offline card; no authorization, browser or public writes. Temporary address book removed.`,
    );
  } finally {
    ui.dispose();
    await ui.close();
    await view.dispose();
  }
} finally {
  store.close();
  rmSync(directory, { recursive: true });
}
