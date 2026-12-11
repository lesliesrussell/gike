import { test, expect } from "bun:test";
import { Pubky, Keypair, AuthFlowKind } from "@synonymdev/pubky";
import { PubkyNetwork, FOLLOW_CAPABILITIES, type SessionPort, type SdkPort } from "../src/network";
import type { CredentialVault } from "../src/credentials";

function fixture() {
  const key = Keypair.random().publicKey.z32(),
    target = Keypair.random().publicKey.z32();
  let secret: string | null = null,
    revocations = 0,
    flows = 0,
    credentialReads = 0;
  let granted = FOLLOW_CAPABILITIES.split(","),
    approval = FOLLOW_CAPABILITIES.split(",");
  const files = new Map<string, Uint8Array>(),
    notices: string[] = [];
  const session: SessionPort = {
    get info() {
      return { publicKey: { z32: () => key }, capabilities: granted };
    },
    async exportLocalSecret() {
      return "private-session";
    },
    async signout() {
      revocations++;
    },
    free() {},
    storage: {
      async exists(path) {
        return files.has(path);
      },
      async putBytes(path, data) {
        files.set(path, data);
      },
      async delete(path) {
        files.delete(path);
      },
    },
  };
  const vault: CredentialVault = {
    async get() {
      credentialReads++;
      return secret;
    },
    async set(value) {
      secret = value;
    },
    async delete() {
      secret = null;
    },
  };
  const sdk: SdkPort = {
    async restoreSession() {
      return session;
    },
    async startGrantAuthFlow(requested, _kind, options) {
      expect(requested).toBe(FOLLOW_CAPABILITIES);
      expect(options.approvalFormat).toBe("signedApprovalV1");
      flows++;
      granted = approval;
      return {
        authorizationUrl: "pubkyauth://signin_grant?af=v1",
        async tryPollOnce() {
          return session;
        },
        free() {},
      };
    },
  };
  const make = () =>
    new PubkyNetwork(() => {}, undefined, {
      sdk,
      vault,
      open: async () => {},
      notice: (m) => notices.push(m),
      pollMs: 1,
    });
  return {
    key,
    target,
    session,
    sdk,
    make,
    notices,
    counts: () => ({ revocations, flows, credentialReads }),
    secret: () => secret,
    seed(caps: string[]) {
      granted = caps;
      secret = JSON.stringify({ version: 1, key, secret: "private-session" });
    },
    approve(caps: string[]) {
      approval = caps;
    },
  };
}

test("creating and closing a client never reads credentials or starts authentication", async () => {
  const f = fixture();
  await f.make().close();
  expect(f.counts()).toEqual({ revocations: 0, flows: 0, credentialReads: 0 });
});

test("Pubky authorization happens on follow, and a later action restores it without a login", async () => {
  const f = fixture(),
    first = f.make();
  expect(f.counts().flows).toBe(0);
  await first.setFollowing(f.target, true);
  await first.close();
  expect(f.counts().revocations).toBe(0);
  const reopened = f.make();
  await reopened.setFollowing(f.target, false);
  expect(f.counts().flows).toBe(1);
  await reopened.logout();
  expect(f.secret()).toBeNull();
  expect(f.counts().revocations).toBe(1);
});

test("legacy card-writing grants are retired only when an action needs authorization", async () => {
  const f = fixture();
  f.seed(["/pub/gike/card.json:rw"]);
  await f.make().close();
  expect(f.counts().credentialReads).toBe(0);
  expect(f.counts().revocations).toBe(0);
  await f.make().setFollowing(f.target, true);
  expect(f.counts().revocations).toBe(1);
  expect(f.counts().flows).toBe(1);
  expect(f.notices.join(" ")).toContain("old card-writing authorization was retired");
});

test("action authorization cannot grant profile or card-writing permissions", async () => {
  const f = fixture();
  f.approve(["/pub/:rw"]);
  await expect(f.make().setFollowing(f.target, true)).rejects.toThrow(
    "only accepts identity and follow",
  );
  expect(f.secret()).toBeNull();
  expect(f.counts().revocations).toBe(1);
});

test("real SDK creates a signed Pubky follow-action request", async () => {
  const sdk = new Pubky();
  const flow = await sdk.startGrantAuthFlow(FOLLOW_CAPABILITIES, AuthFlowKind.signin(), {
    clientId: "gike",
    approvalFormat: "signedApprovalV1",
  });
  try {
    const url = new URL(flow.authorizationUrl);
    expect(url.searchParams.get("caps")).toBe(FOLLOW_CAPABILITIES);
    expect(url.searchParams.get("af")).toBe("v1");
    expect(url.searchParams.has("epk")).toBe(true);
    expect(url.searchParams.has("secret")).toBe(false);
  } finally {
    flow.free();
  }
});

test("cancelled action revokes late approval without saving it", async () => {
  const f = fixture();
  let deliver!: (value: SessionPort) => void;
  f.sdk.startGrantAuthFlow = async () => ({
    authorizationUrl: "pubkyauth://signin_grant?af=v1",
    tryPollOnce: () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
    free() {},
  });
  const client = f.make(),
    pending = client.setFollowing(f.target, true);
  while (!deliver) await Bun.sleep(1);
  client.cancelAuthentication();
  await expect(pending).rejects.toThrow("cancelled");
  deliver(f.session);
  await Bun.sleep(1);
  expect(f.secret()).toBeNull();
  expect(f.counts().revocations).toBe(1);
});
