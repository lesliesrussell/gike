import { POST_CAPABILITIES } from "./posts";
import { Pubky, AuthFlowKind } from "@synonymdev/pubky";
import { credentialName, systemVault, type CredentialVault } from "./credentials";
import { normalizeKey, FOLLOW_CAPABILITIES } from "./network";
import { PROFILE_PATHS } from "./profile";
import { passportUrl } from "./passport";
import type { Store } from "./store";
interface Pending {
  version: 1;
  state: string;
  owner: string | null;
  caps: string;
  purpose: "follow" | "profile" | "backup" | "post";
  createdAt: number;
}
export class AuthBroker {
  private active?: { state: string; flow: ReturnType<Pubky["resumeGrantAuthFlow"]> };
  close() {
    this.active?.flow.free();
    this.active = undefined;
  }
  constructor(
    private store: Store,
    private sdk = new Pubky(),
    private pending: CredentialVault = systemVault(`${credentialName()}.pending-auth`),
    private vaultFor = (purpose: string) =>
      systemVault(purpose === "follow" ? undefined : `${credentialName()}.${purpose}`),
    private relay?: string,
  ) {}
  async start(args: {
    purpose: Pending["purpose"];
    media: boolean;
    payments: boolean;
    access: "read" | "write";
  }) {
    if (await this.pending.get())
      throw new Error("An authorization is already pending; poll or cancel it first");
    if (args.purpose !== "profile" && (args.media || args.payments))
      throw new Error("Media/payment scopes belong to profile authorization");
    const caps =
      args.purpose === "post"
        ? POST_CAPABILITIES
        : args.purpose === "follow"
          ? FOLLOW_CAPABILITIES
          : args.purpose === "profile"
            ? [
                ...PROFILE_PATHS.map((p) => `${p}:rw`),
                ...(args.media ? ["/pub/mypubky.com/files/:rw"] : []),
                ...(args.payments ? ["/pub/paykit/v0/:rw"] : []),
              ].join(",")
            : args.access === "write"
              ? "/:rw"
              : "/:r";
    const owner = this.store.identity();
    const flow = await this.sdk.startGrantAuthFlow(caps as any, AuthFlowKind.signin(), {
      clientId: "gike",
      approvalFormat: "signedApprovalV1",
      expectedSigner: owner,
      relay: this.relay,
    });
    try {
      const state = flow.saveLocal();
      const authorizationUrl = passportUrl(flow.authorizationUrl);
      await this.pending.set(
        JSON.stringify({
          version: 1,
          state,
          owner,
          caps,
          purpose: args.purpose,
          createdAt: Date.now(),
        } satisfies Pending),
      );
      this.close();
      this.active = { state, flow };
      return {
        status: "pending",
        purpose: args.purpose,
        capabilities: caps,
        authorizationUrl,
        expiresInSeconds: 300,
      };
    } catch (error) {
      flow.free();
      throw error;
    }
  }
  async poll() {
    const value = await this.pending.get();
    if (!value) throw new Error("No authorization is pending");
    const pending = JSON.parse(value) as Pending;
    if (pending.version !== 1 || Date.now() - pending.createdAt > 300000) {
      this.close();
      await this.pending.delete();
      throw new Error("Pending authorization expired; start again");
    }
    if (pending.owner !== this.store.identity())
      throw new Error("Selected identity changed while approval was pending; cancel and restart");
    const resumed = this.active?.state !== pending.state;
    if (resumed) {
      this.close();
      this.active = { state: pending.state, flow: this.sdk.resumeGrantAuthFlow(pending.state) };
    }
    const flow = this.active!.flow;
    let session: Awaited<ReturnType<typeof flow.tryPollOnce>>;
    try {
      // A resumed SDK flow starts an asynchronous relay listener. Allow its first
      // response to arrive before a one-shot CLI process exits and frees it.
      const deadline = Date.now() + (resumed ? 1000 : 0);
      do {
        session = await flow.tryPollOnce();
        if (session || Date.now() >= deadline) break;
        await Bun.sleep(25);
      } while (true);
      if (!session) return { status: "pending" };
      const owner = normalizeKey(session.info.publicKey.z32()),
        granted = session.info.capabilities;
      if (pending.owner && owner !== pending.owner)
        throw new Error("Approval belongs to a different identity");
      const required = pending.caps.split(",");
      if (granted.some((c) => !required.includes(c)) || required.some((c) => !granted.includes(c)))
        throw new Error("Approval did not match the requested scopes");
      await this.vaultFor(pending.purpose).set(
        JSON.stringify({
          version: 1,
          key: owner,
          secret: await session.exportLocalSecret(),
          ...(pending.purpose === "backup" ? { expiresAt: Date.now() + 300000 } : {}),
        }),
      );
      this.store.setIdentity(owner);
      await this.pending.delete();
      session.free();
      session = undefined;
      this.close();
      return { status: "approved", owner, purpose: pending.purpose };
    } catch (error) {
      this.close();
      throw error;
    } finally {
      if (session) {
        await session.signout().catch(() => {});
        session.free();
      }
    }
  }
  async cancel() {
    this.close();
    await this.pending.delete();
    return { status: "cancelled" };
  }
}
