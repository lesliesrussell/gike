// Read-only acceptance against the real public API. No credentials or follows.
import { createTestRenderer } from "@opentui/core/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/store";
import { GikeTui, type IdentityClient } from "../src/tui";
import { NexusPeople } from "../src/people";

const query = process.argv[2]?.trim();
const expectedName = process.argv[3];
if (!query) throw new Error("Pass a search query and, optionally, an expected display name");

const directory = mkdtempSync(join(tmpdir(), "gike-live-people-"));
const store = new Store(directory);
const view = await createTestRenderer({ width: 110, height: 40 });
const client: IdentityClient = {
  async logout() {},
  async close() {},
  cancelAuthentication() {},
  async setFollowing() {
    throw new Error("This read-only acceptance must not follow anyone");
  },
};
let browserCalls = 0;
const ui = new GikeTui(
  view.renderer,
  store,
  client,
  async () => {
    browserCalls++;
    throw new Error("Unexpected browser launch");
  },
  new NexusPeople(store),
  "people",
);
try {
  await ui.initialize();
  await view.renderOnce();
  await view.mockInput.pressKeys(["RETURN"]);
  await view.renderOnce();
  await view.mockInput.typeText(query);
  await view.mockInput.pressKeys(["RETURN"]);
  let frame = "";
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await Bun.sleep(100);
    await view.renderOnce();
    frame = view.captureCharFrame();
    if (frame.includes("profiles · page")) break;
  }
  if (!frame.includes("profiles · page") || (expectedName && !frame.includes(expectedName)))
    throw new Error(`Live results did not appear:\n${frame}`);
  await view.mockInput.pressKeys(["RETURN"]);
  const cardDeadline = Date.now() + 30_000;
  while (Date.now() < cardDeadline) {
    await Bun.sleep(100);
    await view.renderOnce();
    frame = view.captureCharFrame();
    if (frame.includes("Contact methods")) break;
  }
  if (!frame.includes("Their following") || !frame.includes("followers"))
    throw new Error("Live profile did not render");
  if (browserCalls) throw new Error("People unexpectedly opened a browser");
  if (process.env.GIKE_PEOPLE_CAPTURE) await Bun.write(process.env.GIKE_PEOPLE_CAPTURE, frame);
  console.log(
    "PASS: real search and profile rendered inside Gike; no browser, sign-in, or public writes.",
  );
} finally {
  ui.dispose();
  await ui.close();
  await view.dispose();
  store.close();
  rmSync(directory, { recursive: true });
}
