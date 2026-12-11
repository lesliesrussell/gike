import packageInfo from "../package.json";
import { basename } from "node:path";
import { lookupContact } from "./contact";
import { createInterface } from "node:readline/promises";
import { apps, appUrl, safe, type AppId } from "./apps";
import { PubkyNetwork, publicCardUrl } from "./network";
import { openBrowser, passportUrl } from "./passport";
import { Store } from "./store";
import { NexusPeople } from "./people";

const help = `gike — your front door to Pubky

  bun start api schema            List headless JSON operations and argument schemas
  bun start api <operation> [...]  Run a headless operation with named flags or --input JSON
  bun start mcp [--read-only]      Run the stdio MCP server; no terminal/browser
  bun start                       Browse people immediately; no login required
  bun start setup                 Guided identity and first-post setup
  bun start posts                 Compose and publish posts inside Gike
  bun start card                  Edit your Pubky profile inside Gike
  bun start social                Browse Pubky people inside Gike
  bun start book                  Open your private address book
  bun start search <name>         Search public Pubky profiles
  bun start person <public-key>  Read a public profile
  bun start identity              Native identity creation and encrypted recovery
  bun start backup                Native public/private data backup and restore
  bun start share                 Print the link to your mypubky card
  bun start approve <auth-link>    Approve another app's Pubky sign-in in Passport
  bun start status                Show the saved Pubky identity, without signing in
  bun start forget-identity       Revoke saved Pubky access and forget its identity
  bun start export-local <file>   Preserve local data from the old prototype

Profile editing uses your existing Pubky profile and mypubky card settings.
Each app controls its own sign-in. Gike does not copy credentials between apps.
GIKE_DATA_DIR selects a separate local profile.`;

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "--version") {
    console.log(`gike ${packageInfo.version}`);
    return;
  }
  if (command === "setup") {
    if (!process.stdin.isTTY) throw new Error("Run gike setup in an interactive terminal");
    const { runTui } = await import("./tui");
    await runTui("welcome");
    return;
  }
  if (command === "api") {
    const { runApi } = await import("./headless-cli");
    await runApi(args);
    return;
  }
  if (command === "mcp") {
    const { dataDirectory } = await import("./headless-cli");
    const flags = dataDirectory(args);
    if (flags.some((f) => f !== "--read-only"))
      throw new Error("mcp accepts only --data-dir and --read-only");
    const { runMcp } = await import("./mcp");
    await runMcp(flags.includes("--read-only"));
    return;
  }
  if (!command && process.stdin.isTTY) {
    const { runTui } = await import("./tui");
    await runTui();
    return;
  }
  if (!command || ["help", "--help", "-h"].includes(command)) {
    console.log(
      help.replaceAll("bun start", /^bun/.test(basename(process.execPath)) ? "bun start" : "gike"),
    );
    return;
  }
  if (command === "connect")
    throw new Error(
      "There is no Gike login. Run bun start to browse; Pubky requests authorization when you follow someone.",
    );
  if (command === "identity" || command === "backup") {
    if (!process.stdin.isTTY)
      throw new Error(`Run bun start ${command} in an interactive terminal`);
    const { runTui } = await import("./tui");
    await runTui(command === "identity" ? "identity-local" : "backup");
    return;
  }
  if (command === "posts") {
    if (!process.stdin.isTTY)
      throw new Error("Use api post.draft.create or run posts in an interactive terminal");
    const { runTui } = await import("./tui");
    await runTui("posts");
    return;
  }
  if (command === "card") {
    if (!process.stdin.isTTY) throw new Error("Run bun start card in an interactive terminal");
    const { runTui } = await import("./tui");
    await runTui("profile");
    return;
  }
  if (command === "book" && process.stdin.isTTY) {
    const { runTui } = await import("./tui");
    await runTui("address-book");
    return;
  }
  if (["social", "people"].includes(command)) {
    if (!process.stdin.isTTY)
      throw new Error("Run bun start social in a terminal, or use bun start search <name>");
    const { runTui } = await import("./tui");
    await runTui("people");
    return;
  }
  if (
    [
      "init",
      "edit",
      "preview",
      "import",
      "export",
      "vcard",
      "publish",
      "unpublish",
      "read",
      "save",
      "contacts",
      "forget",
      "restore",
    ].includes(command)
  ) {
    throw new Error(
      "The custom card workflow was retired. Run bun start card to use mypubky. Old local data is preserved; use export-local to save it.",
    );
  }
  const store = new Store();
  const client = new PubkyNetwork(
    (url) => console.error(`Continue in Passport:\n${url}\n`),
    undefined,
    { expectedKey: () => store.identity(), notice: (message) => console.error(message) },
  );
  try {
    if (apps.some((app) => app.id === command)) {
      await openBrowser(appUrl(command as AppId, store.identity()));
      return;
    }
    switch (command) {
      case "book":
        for (const c of store.addressBook(args.join(" ")))
          console.log(`${safe(c.alias)}\n${c.id}\n${safe(c.person.name)}\n`);
        break;
      case "search": {
        const page = await new NexusPeople(store).search(args.join(" "));
        for (const p of page.people)
          console.log(
            `${safe(p.name)}\n${p.id}\n${safe(p.bio)}\n${p.followers} followers · ${p.following} following\n`,
          );
        if (!page.people.length) console.log("No matching people found.");
        if (page.cached) console.log("Cached copy: live search was unavailable.");
        break;
      }
      case "person": {
        if (!args[0]) throw new Error("Choose a public key");
        const card = await lookupContact(args[0], new NexusPeople(store));
        const p = card.person;
        if (card.warning) console.log(safe(card.warning));
        console.log(
          `${safe(p.name)}\n${p.id}\n${safe(p.status)}\n${safe(p.bio)}\n${p.followers} followers · ${p.following} following · ${p.posts} posts`,
        );
        for (const link of p.links) console.log(`${safe(link.title)}: ${safe(link.url)}`);
        break;
      }
      case "status":
        console.log(
          store.identity()
            ? `Saved Pubky identity: ${store.identity()}`
            : "Browsing publicly. Pubky authorization is requested only when you act.",
        );
        break;
      case "signout":
      case "forget-identity": {
        const postClient = new PubkyNetwork(() => {}, undefined, {
          purpose: "post",
          expectedKey: () => store.identity(),
        });
        try {
          await postClient.logout();
        } finally {
          await postClient.close();
        }
        const backupClient = new PubkyNetwork(() => {}, undefined, {
          purpose: "backup",
          expectedKey: () => store.identity(),
        });
        try {
          await backupClient.logout();
        } finally {
          await backupClient.close();
        }
        const profileClient = new PubkyNetwork(() => {}, undefined, {
          purpose: "profile",
          expectedKey: () => store.identity(),
        });
        try {
          await profileClient.logout();
        } finally {
          await profileClient.close();
        }
        await client.logout();
        store.clearIdentity();
        console.log("Saved Pubky access forgotten. Public browsing remains available.");
        break;
      }
      case "share": {
        const key = store.identity();
        if (!key)
          throw new Error(
            "No saved Pubky identity yet. Open your card with bun start card; public browsing does not require an identity.",
          );
        console.log(publicCardUrl(key));
        break;
      }
      case "export-local": {
        if (!args[0]) throw new Error("Choose an export filename");
        await store.exportLocal(args[0]);
        console.log("Local prototype data exported privately. No remote data was changed.");
        break;
      }
      case "approve": {
        if (!args[0]) throw new Error("Paste the pubkyauth:// link supplied by the app you opened");
        const url = passportUrl(args[0]);
        const requested = new URL(args[0]).searchParams.get("caps") || "Identity only";
        console.log(
          `Requested permissions: ${safe(requested)}\nOnly continue for an app you opened and trust.`,
        );
        if (!args.includes("--yes")) {
          if (!process.stdin.isTTY)
            throw new Error("Review the request and pass --yes, or use the terminal launcher");
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          try {
            if ((await rl.question("Open this request in Passport? Type yes: ")).trim() !== "yes")
              return;
          } finally {
            rl.close();
          }
        }
        await openBrowser(url);
        break;
      }
      default:
        throw new Error(`Unknown command: ${safe(command)}. Run bun start --help`);
    }
  } finally {
    await client.close();
    store.close();
  }
}
if (import.meta.main)
  main().catch((error) => {
    console.error(`Error: ${safe(error instanceof Error ? error.message : error)}`);
    process.exitCode = 1;
  });
