// Test-only stdio entrypoint: dependency injection, never changes production routing.
import { Pubky } from "@synonymdev/pubky";
import { GikeApp } from "../src/headless";
import { runMcp } from "../src/mcp";
import { Store } from "../src/store";
import { PubkyNetwork } from "../src/network";
import { PublicProfiles } from "../src/profile";
import { PublicContacts } from "../src/contact";
import { LocalIdentity } from "../src/local-identity";
import { AuthBroker } from "../src/auth-broker";
import { credentialName, systemVault } from "../src/credentials";
if (!process.env.GIKE_MCP_TEST_DIR) throw new Error("Isolated test directory required");
process.env.GIKE_DATA_DIR = process.env.GIKE_MCP_TEST_DIR;
await runMcp(false, (signal) => {
  const sdk = Pubky.testnet("localhost"),
    store = new Store(),
    profiles = new PublicProfiles(() => sdk.publicStorage);
  const vault = (purpose: string) => systemVault(`${credentialName()}.${purpose}`);
  const deny = () => {
    throw new Error("AUTH_REQUIRED: explicitly use auth.start/auth.poll");
  };
  const common = {
    sdk,
    profiles,
    relay: "http://localhost:15412/inbox/",
    expectedKey: () => store.identity(),
    open: async () => deny(),
    timeoutMs: 10000,
  };
  return new GikeApp({
    store,
    profiles,
    signal,
    contacts: new PublicContacts(profiles),
    local: new LocalIdentity(vault("root"), sdk, () => store.identity()),
    people: {
      async search() {
        throw new Error("No production index in isolated test");
      },
      async list() {
        return { people: [], source: "testnet" } as any;
      },
      async profile() {
        throw new Error("Unindexed test identity");
      },
    },
    follow: new PubkyNetwork(deny, signal, { ...common, vault: vault("follow") }),
    profile: new PubkyNetwork(deny, signal, {
      ...common,
      purpose: "profile",
      vault: vault("profile"),
    }),
    post: new PubkyNetwork(deny, signal, { ...common, purpose: "post", vault: vault("post") }),
    backup: new PubkyNetwork(deny, signal, {
      ...common,
      purpose: "backup",
      vault: vault("backup"),
    }),
    auth: new AuthBroker(store, sdk, vault("pending-auth"), vault, "http://localhost:15412/inbox/"),
  });
});
