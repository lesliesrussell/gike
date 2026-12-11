import { POST_CAPABILITIES, postPlan, type PostDraft } from "./posts";
import type { BackupProtection } from "./backup-crypto";
import { createHash } from "node:crypto";
import { Pubky, PublicKey, AuthFlowKind, type GrantAuthFlowOptions } from "@synonymdev/pubky";
import { systemVault, credentialName, type CredentialVault } from "./credentials";
import { passportUrl, openBrowser } from "./passport";
import {
  PROFILE_PATHS,
  PublicProfiles,
  profileDraft as profileDraftForPayments,
  prepareProfile,
  sameDocument,
  type ProfileSnapshot,
  type ProfileDraft,
  type ProfileReader,
} from "./profile";
import { readBackup, backupData, type PublicBackup } from "./backup";
import type { MediaUpload } from "./media";
import { bitcoinMethod } from "./payments";
import { buildFollow, deletionPaths } from "pubky-social-specs";

// Public browsing never authenticates. Following asks for only these paths.
export const FOLLOW_CAPABILITIES = "/pub/social/v1/follows/:rw,/pub/pubky.app/follows/:rw";
export function publicCardUrl(key: string) {
  return `https://mypubky.com/${normalizeKey(key)}`;
}
export function normalizeKey(value: string): string {
  if (value.startsWith("https://")) {
    const url = new URL(value);
    if (
      url.hostname !== "mypubky.com" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error("Expected a mypubky.com contact-card link");
    value = url.pathname.replace(/^\//, "").replace(/\/$/, "");
  }
  const raw = value.startsWith("pubky") ? value.slice(5) : value;
  if (!/^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/.test(raw))
    throw new Error(
      "Expected a Pubky public key (52-character z-base-32, optionally prefixed with pubky)",
    );
  return PublicKey.from(raw).z32();
}
// Small ports keep the real SDK replaceable in tests without mocking WASM internals.
export interface SessionPort {
  info: { publicKey: { z32(): string }; capabilities: string[] };
  exportLocalSecret(): Promise<string>;
  signout(): Promise<void>;
  free(): void;
  storage?: {
    list?(
      path: `/pub/${string}` | `/priv/${string}`,
      cursor?: string | null,
      reverse?: boolean | null,
      limit?: number | null,
      shallow?: boolean | null,
    ): Promise<string[]>;
    get?(path: `/pub/${string}` | `/priv/${string}`): Promise<Response>;
    exists(path: `/pub/${string}` | `/priv/${string}`): Promise<boolean>;
    putBytes(path: `/pub/${string}` | `/priv/${string}`, bytes: Uint8Array): Promise<void>;
    delete(path: `/pub/${string}` | `/priv/${string}`): Promise<void>;
    free?(): void;
  };
}
export interface AuthFlowPort {
  authorizationUrl: string;
  tryPollOnce(): Promise<SessionPort | undefined>;
  free(): void;
}
export interface SdkPort {
  publicStorage?: { exists(address: string): Promise<boolean> };
  startGrantAuthFlow(
    caps: string,
    kind: AuthFlowKind,
    options: GrantAuthFlowOptions,
  ): Promise<AuthFlowPort>;
  restoreSession(secret: string): Promise<SessionPort>;
}
export interface NetworkOptions {
  sdk?: SdkPort;
  vault?: CredentialVault;
  purpose?: "profile" | "backup" | "post";
  profiles?: ProfileReader;
  approveLocal?: (url: string, caps: string, expected?: string | null) => Promise<boolean>;
  open?: (url: string) => Promise<void>;
  expectedKey?: () => string | null;
  relay?: string;
  signer?: "passport" | "ring";
  timeoutMs?: number;
  pollMs?: number;
  notice?: (message: string) => void;
}
const errorInfo = (error: unknown) =>
  error && typeof error === "object"
    ? (error as { name?: string; data?: { statusCode?: number } })
    : {};
const isAuthError = (error: unknown) => {
  const e = errorInfo(error);
  return (
    e.name === "AuthenticationError" ||
    (["CredentialRefreshError", "RequestError"].includes(e.name ?? "") &&
      [401, 403].includes(e.data?.statusCode ?? 0))
  );
};
function covers(granted: string[], requested: string): boolean {
  return (
    !requested ||
    requested.split(",").every((required) => {
      const [path, actions] = required.split(":");
      return granted.some((cap) => {
        const [scope, allowed] = cap.split(":");
        return scope === path && [...actions!].every((action) => allowed?.includes(action));
      });
    })
  );
}
function allowedCapabilities(caps: string[], purpose?: "profile" | "backup" | "post") {
  return caps.every((cap) => {
    const [path, actions] = cap.split(":");
    return (
      (purpose === "post"
        ? ["/pub/social/v1/posts/"]
        : purpose === "backup"
          ? ["/pub/", "/"]
          : purpose === "profile"
            ? ([
                ...PROFILE_PATHS,
                "/pub/gike/card.json",
                "/pub/mypubky.com/files/",
                "/pub/paykit/v0/",
              ] as string[])
            : ["/pub/social/v1/follows/", "/pub/pubky.app/follows/"]
      ).includes(path!) &&
      !!actions &&
      [...actions].every((a) => a === "r" || a === "w")
    );
  });
}
async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

export class PubkyNetwork {
  private sdk: SdkPort;
  private session?: SessionPort;
  private vault: CredentialVault;
  private pending?: Promise<string>;
  private attempt?: AbortController;
  private persisted = false;
  constructor(
    private showAuth: (url: string) => void,
    private signal?: AbortSignal,
    private options: NetworkOptions = {},
  ) {
    this.sdk = options.sdk ?? new Pubky();
    this.vault =
      options.vault ??
      systemVault(options.purpose ? `${credentialName()}.${options.purpose}` : undefined);
  }
  get identity() {
    return this.session?.info.publicKey.z32() ?? null;
  }
  get remembered() {
    return this.persisted;
  }
  cancelAuthentication() {
    this.attempt?.abort(new Error("Sign-in cancelled"));
  }
  private checkSession(session: SessionPort, expected?: string | null) {
    const key = normalizeKey(session.info.publicKey.z32());
    if (expected && key !== normalizeKey(expected))
      throw new Error(
        "The approved identity differs from your saved identity. Sign in with the original identity.",
      );
    if (!allowedCapabilities(session.info.capabilities, this.options.purpose))
      throw new Error(
        this.options.purpose === "backup"
          ? "Backups only accept reviewed storage scopes"
          : this.options.purpose === "profile"
            ? "Profile editing only accepts profile, card, media and Paykit scopes"
            : "Gike only accepts identity and follow permissions, not profile/card access",
      );
    return key;
  }
  async restore(): Promise<string | null> {
    if (this.session) return this.identity;
    let stored: string | null;
    try {
      stored = await this.vault.get();
    } catch {
      this.options.notice?.(
        "Secure storage is unavailable. Pubky can authorize this action for this session only; credentials will not be written to disk.",
      );
      return null;
    }
    if (!stored) return null;
    let envelope: { version?: number; key?: string; secret?: string; expiresAt?: number };
    try {
      envelope = JSON.parse(stored);
    } catch {
      throw new Error(
        "Saved Pubky authorization is invalid. Clear it under Settings → Forget saved Pubky access, then retry this action.",
      );
    }
    if (
      !envelope ||
      envelope.version !== 1 ||
      typeof envelope.key !== "string" ||
      typeof envelope.secret !== "string"
    )
      throw new Error(
        "Saved Pubky authorization is invalid. Clear it under Settings → Forget saved Pubky access, then retry this action.",
      );
    let session: SessionPort;
    try {
      session = await this.sdk.restoreSession(envelope.secret);
    } catch (error) {
      if (!isAuthError(error))
        throw new Error(
          "Could not restore saved Pubky access. Check the network and retry this action; your authorization has been kept.",
        );
      await this.vault.delete();
      this.options.notice?.(
        "Saved Pubky access expired or was revoked. Pubky will ask to authorize this action again.",
      );
      return null;
    }
    try {
      if (!allowedCapabilities(session.info.capabilities, this.options.purpose)) {
        const key = normalizeKey(session.info.publicKey.z32());
        if (
          key !== envelope.key ||
          (this.options.expectedKey?.() && key !== this.options.expectedKey())
        )
          throw new Error("Saved identity mismatch");
        await session.signout();
        await this.vault.delete();
        session.free();
        this.options.notice?.(
          "The old card-writing authorization was retired. Pubky will ask for follow-list access for this action.",
        );
        return null;
      }
      if (this.options.purpose === "backup") {
        await this.vault.delete();
        if (envelope.expiresAt && Date.now() > envelope.expiresAt) {
          await session.signout();
          throw new Error("One-use backup authorization expired. Request approval again.");
        }
      }
      const key = this.checkSession(session, this.options.expectedKey?.() ?? envelope.key);
      if (key !== envelope.key) throw new Error("Saved identity mismatch");
      this.session = session;
      this.persisted = true;
      await this.remember();
      return key;
    } catch (error) {
      session.free();
      throw error;
    }
  }
  private async remember() {
    if (!this.session) return;
    if (this.options.purpose === "backup") {
      this.persisted = false;
      return;
    }
    try {
      const secret = await this.session.exportLocalSecret();
      await this.vault.set(JSON.stringify({ version: 1, key: this.identity, secret }));
      this.persisted = true;
    } catch {
      this.persisted = false;
      this.options.notice?.(
        "Pubky access lasts for this session only: the OS credential store could not save authorization.",
      );
    }
  }
  private authenticate(
    capabilities: string,
    expectedOwner?: string,
    operationSignal?: AbortSignal,
  ): Promise<string> {
    if (operationSignal?.aborted) return Promise.reject(operationSignal.reason);
    if (!allowedCapabilities(capabilities ? capabilities.split(",") : [], this.options.purpose))
      return Promise.reject(new Error("Requested permissions are outside this action"));
    if (this.pending)
      return this.pending.then((key) =>
        covers(this.session?.info.capabilities ?? [], capabilities)
          ? key
          : this.authenticate(capabilities, expectedOwner, operationSignal),
      );
    this.pending = this.authenticateOnce(capabilities, expectedOwner, operationSignal).finally(
      () => {
        this.pending = undefined;
      },
    );
    return this.pending;
  }
  private async authenticateOnce(
    capabilities: string,
    expectedOwner?: string,
    operationSignal?: AbortSignal,
  ): Promise<string> {
    this.signal?.throwIfAborted();
    if (!this.session) await this.restore();
    operationSignal?.throwIfAborted();
    if (expectedOwner && this.identity && expectedOwner !== this.identity)
      throw new Error("Profile identity mismatch");
    if (this.session && covers(this.session.info.capabilities, capabilities)) return this.identity!;
    const expected = expectedOwner ?? this.identity ?? this.options.expectedKey?.();
    this.attempt = new AbortController();
    const signal = AbortSignal.any([
      this.attempt.signal,
      AbortSignal.timeout(this.options.timeoutMs ?? 300_000),
      ...(this.signal ? [this.signal] : []),
      ...(operationSignal ? [operationSignal] : []),
    ]);
    const flow = await this.sdk.startGrantAuthFlow(capabilities, AuthFlowKind.signin(), {
      clientId: "gike",
      relay: this.options.relay,
      approvalFormat: "signedApprovalV1",
      expectedSigner: expected,
    });
    let accepted: SessionPort | undefined;
    let poll: Promise<SessionPort | undefined> | undefined;
    try {
      signal.throwIfAborted();
      const url =
        this.options.signer === "ring" ? flow.authorizationUrl : passportUrl(flow.authorizationUrl);
      const local = await this.options.approveLocal?.(
        flow.authorizationUrl,
        capabilities,
        expected,
      );
      if (!local) this.showAuth(url);
      if (!local && this.options.signer !== "ring") {
        try {
          await (this.options.open ?? openBrowser)(url);
        } catch {
          this.options.notice?.(
            "Browser could not open. Open the displayed Passport link to continue.",
          );
        }
      }
      const deadline = Date.now() + (this.options.timeoutMs ?? 300_000);
      while (!accepted && Date.now() < deadline) {
        signal.throwIfAborted();
        poll = flow.tryPollOnce();
        accepted = await abortable(poll, signal);
        poll = undefined;
        if (!accepted)
          await new Promise<void>((resolve, reject) => {
            const done = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", abort);
              resolve();
            };
            const abort = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", abort);
              reject(signal.reason);
            };
            const timer = setTimeout(done, this.options.pollMs ?? 500);
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
          });
      }
      signal.throwIfAborted();
      if (!accepted) throw new Error("Pubky authorization timed out. Retry the action when ready.");
      const key = this.checkSession(accepted, expected);
      if (
        accepted.info.capabilities.some((cap) => {
          const [path, actions] = cap.split(":");
          return !capabilities.split(",").some((request) => {
            const [scope, allowed] = request.split(":");
            return scope === path && [...actions!].every((a) => allowed?.includes(a));
          });
        })
      )
        throw new Error("The approval includes permissions beyond this action");
      if (!covers(accepted.info.capabilities, capabilities))
        throw new Error("Follow access was not approved. Your saved Pubky access is unchanged.");
      const previous = this.session;
      this.session = accepted;
      accepted = undefined;
      await this.remember();
      if (previous) {
        await previous.signout().catch(() => {});
        previous.free();
      }
      return key;
    } finally {
      if (accepted) {
        await accepted.signout().catch(() => {});
        accepted.free();
      }
      if (poll) {
        // WASM still owns this request. Dispose after it settles, and revoke
        // any approval arriving after cancellation rather than signing it in.
        void poll
          .then(async (late) => {
            if (late) {
              await late.signout().catch(() => {});
              late.free();
            }
          })
          .catch(() => {})
          .finally(() => flow.free());
      } else flow.free();
      this.attempt = undefined;
    }
  }
  async connectIdentity(): Promise<string> {
    return this.authenticate("");
  }
  async setFollowing(
    value: string,
    following: boolean,
  ): Promise<{ owner: string; changed: boolean }> {
    if (this.options.purpose) throw new Error("Use follow-list authorization for following");
    const target = normalizeKey(value);
    if (target === (this.identity ?? this.options.expectedKey?.()))
      throw new Error("You cannot follow yourself");
    const owner = await this.authenticate(FOLLOW_CAPABILITIES);
    if (owner === target) throw new Error("You cannot follow yourself");
    const storage = this.session!.storage;
    if (!storage) throw new Error("This session cannot access follow records");
    const paths = deletionPaths({ kind: "follow", id: target }) as `/pub/${string}`[];
    let changed = false;
    try {
      if (following) {
        // Nexus gates records by the owner profile epoch. A v1-only copy
        // must not suppress the canonical legacy record for a v0 owner.
        const publicStorage = this.sdk.publicStorage;
        const legacy =
          publicStorage &&
          !(await publicStorage.exists(`pubky://${owner}/pub/social/v1/profile.json`)) &&
          (await publicStorage.exists(`pubky://${owner}/pub/pubky.app/profile.json`));
        const record = buildFollow(owner, target);
        const path = (legacy ? paths[0]! : record.path) as `/pub/${string}`;
        if (!(await storage.exists(path))) {
          // The upstream legacy PubkyAppFollow uses the same created_at body.
          this.signal?.throwIfAborted();
          await storage.putBytes(path, record.body);
          changed = true;
        }
      } else
        for (const path of paths) {
          this.signal?.throwIfAborted();
          if (await storage.exists(path)) {
            await storage.delete(path);
            changed = true;
          }
        }
      return { owner, changed };
    } finally {
      storage.free?.();
    }
  }
  async profileIdentity(): Promise<string> {
    if (this.options.purpose !== "profile") throw new Error("Profile authorization required");
    return this.authenticate(PROFILE_PATHS.map((path) => `${path}:rw`).join(","));
  }
  async archiveLegacy(snapshot: ProfileSnapshot): Promise<void> {
    if (this.options.purpose !== "profile") throw new Error("Profile authorization required");
    if (!snapshot.legacy) return;
    const owner = await this.authenticate("/pub/gike/card.json:rw", snapshot.owner);
    if (owner !== snapshot.owner) throw new Error("Profile identity mismatch");
    const current = await (this.options.profiles ?? new PublicProfiles()).load(owner);
    if (!sameDocument(current.legacy, snapshot.legacy))
      throw new Error("The old card changed. Reload before archiving it.");
    const storage = this.session!.storage;
    if (!storage) throw new Error("This session cannot archive the old card");
    try {
      this.signal?.throwIfAborted();
      await storage.delete("/pub/gike/card.json");
      snapshot.legacy = null;
    } finally {
      storage.free?.();
    }
  }
  async backupAll(
    directory: string,
    progress?: (count: number) => void,
    protection?: BackupProtection,
    operationSignal?: AbortSignal,
  ): Promise<PublicBackup> {
    if (this.options.purpose !== "backup") throw new Error("Data-backup authorization required");
    if (!protection || protection.passphrase.length < 12)
      throw new Error("Private-data backups require a passphrase of at least 12 characters");
    const expected = this.options.expectedKey?.();
    if (!expected) throw new Error("Choose the identity to back up first");
    const owner = await this.authenticate("/:r", expected, operationSignal);
    const storage = this.session!.storage;
    if (!storage?.list || !storage.get)
      throw new Error("This session cannot read the full storage tree");
    try {
      return await backupData(
        owner,
        directory,
        {
          list: (path, cursor) => storage.list!(path, cursor, false, 100, false),
          get: (path) => storage.get!(path),
        },
        true,
        progress,
        operationSignal ?? this.signal,
        protection,
      );
    } finally {
      storage.free?.();
      await this.logout();
    }
  }
  async restorePublic(
    directory: string,
    reviewed?: PublicBackup,
    protection?: BackupProtection,
    operationSignal?: AbortSignal,
  ): Promise<number> {
    if (this.options.purpose !== "backup") throw new Error("Backup restore authorization required");
    const backup = await readBackup(directory, protection, operationSignal);
    if (reviewed && !sameDocument(backup.manifest, reviewed))
      throw new Error("Backup changed after review. Review it again before restoring.");
    if (this.options.expectedKey?.() && backup.manifest.owner !== this.options.expectedKey())
      throw new Error("Backup belongs to a different identity");
    const owner = await this.authenticate(
      backup.manifest.format === "pubky-data-backup.v1" ? "/:rw" : "/pub/:rw",
      backup.manifest.owner,
      operationSignal,
    );
    if (owner !== backup.manifest.owner) throw new Error("Backup identity mismatch");
    const storage = this.session!.storage;
    if (!storage) throw new Error("No restore storage");
    let count = 0;
    try {
      for (const [i, entry] of backup.manifest.entries.entries()) {
        (operationSignal ?? this.signal)?.throwIfAborted();
        await storage.putBytes(entry.path, backup.files[i]!);
        count++;
      }
      return count;
    } catch {
      throw new Error(
        `Restore stopped after ${count} acknowledged files. Retry to write the same files again. Other files were not deleted.`,
      );
    } finally {
      storage.free?.();
      await this.logout();
    }
  }
  async saveProfile(
    snapshot: ProfileSnapshot,
    draft: ProfileDraft,
    uploads: MediaUpload[] = [],
    operationSignal?: AbortSignal,
  ): Promise<string> {
    if (this.options.purpose !== "profile")
      throw new Error("Profile editing requires separate profile authorization");
    const planned = structuredClone(draft);
    const kinds = new Set<string>();
    for (const upload of uploads) {
      if (
        kinds.has(upload.kind) ||
        !/^\/pub\/mypubky.com\/files\/(avatar|background)-[0-9a-f]{64}\.(png|jpg|gif|webp|avif|mp4|mov|webm|ogg)$/.test(
          upload.path,
        ) ||
        upload.bytes.length < 8 ||
        upload.bytes.length > 10 * 1024 * 1024 ||
        !upload.path.includes(
          `/${upload.kind}-${createHash("sha256").update(upload.bytes).digest("hex")}.`,
        )
      )
        throw new Error("Invalid media upload");
      kinds.add(upload.kind);
      const uri = `pubky://${snapshot.owner}${upload.path}`;
      if (upload.kind === "avatar") planned.image = uri;
      else {
        planned.backgroundUrl = uri;
        planned.backgroundType = upload.type;
        planned.backgroundId = "custom";
      }
    }
    const writes = prepareProfile(snapshot, planned);
    if (!writes.length) return snapshot.owner;
    if (this.options.expectedKey?.() && snapshot.owner !== this.options.expectedKey())
      throw new Error("Profile identity mismatch");
    const paymentChanged =
      draft.donateEnabled !== profileDraftForPayments(snapshot).donateEnabled ||
      draft.bitcoinAddress !== profileDraftForPayments(snapshot).bitcoinAddress;
    const caps = [
      ...writes.map((w) => `${w.path}:rw`),
      ...(uploads.length ? ["/pub/mypubky.com/files/:rw"] : []),
      ...(paymentChanged ? ["/pub/paykit/v0/:rw"] : []),
    ].join(",");
    const owner = await this.authenticate(caps, snapshot.owner, operationSignal);
    if (owner !== snapshot.owner)
      throw new Error("The approved identity differs from the profile being edited");
    // Re-read after approval, which can take minutes. Refuse a stale editor.
    const current = await (this.options.profiles ?? new PublicProfiles()).load(owner);
    if (
      current.path !== snapshot.path ||
      writes.some((w) => !sameDocument(current.documents[w.path], w.before))
    )
      throw new Error(
        "Your profile changed in another app. Reload it before saving; your draft has been kept.",
      );
    const storage = this.session!.storage;
    if (!storage) throw new Error("This session cannot save profiles");
    try {
      for (const upload of uploads) {
        (operationSignal ?? this.signal)?.throwIfAborted();
        if (!(await storage.exists(upload.path))) await storage.putBytes(upload.path, upload.bytes);
      }
      if (paymentChanged) {
        // Publish the new receiver before advertising it in the card. Shared
        // endpoints are not deleted here; another application may own them.
        if (planned.donateEnabled && planned.bitcoinAddress) {
          const method = bitcoinMethod(planned.bitcoinAddress);
          await storage.putBytes(
            `/pub/paykit/v0/${method}`,
            new TextEncoder().encode(JSON.stringify({ value: planned.bitcoinAddress })),
          );
        }
      }
      for (const write of writes) {
        (operationSignal ?? this.signal)?.throwIfAborted();
        await storage.putBytes(write.path, new TextEncoder().encode(JSON.stringify(write.after)));
        // Acknowledged progress survives a failed second write in this editor.
        snapshot.documents[write.path] = structuredClone(write.after);
      }
    } catch (error) {
      throw new Error(
        `The save did not finish. Some changes may be saved; your draft is kept. Retry or reload to check. ${error instanceof Error ? error.message : ""}`,
      );
    } finally {
      storage.free?.();
    }
    Object.assign(draft, planned);
    return owner;
  }
  async publishPost(
    post: PostDraft,
    operationSignal?: AbortSignal,
  ): Promise<{ url: string; uri: string; verified: true }> {
    const plan = postPlan(post);
    if (this.options.purpose !== "post")
      throw new Error("Posting requires a dedicated post authorization");
    if (this.options.expectedKey?.() !== plan.owner)
      throw new Error("Post identity differs from selected identity");
    await this.authenticate(POST_CAPABILITIES, plan.owner, operationSignal);
    const storage = this.session!.storage;
    if (!storage?.get) throw new Error("Post storage cannot verify writes");
    const check = async () => {
      const response = await storage.get!(plan.path);
      try {
        if (!response.ok) throw new Error(`Could not verify post (HTTP ${response.status})`);
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Empty post response");
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > 65536) throw new Error("Existing post is too large");
            chunks.push(value);
          }
        } finally {
          await reader.cancel();
        }
        const value = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
        if (!sameDocument(value, JSON.parse(new TextDecoder().decode(plan.body))))
          throw new Error("Destination already contains a different post; nothing was overwritten");
      } finally {
        await response.body?.cancel().catch(() => {});
      }
    };
    try {
      (operationSignal ?? this.signal)?.throwIfAborted();
      if (await storage.exists(plan.path)) await check();
      else {
        if (post.state === "published")
          throw new Error("Previously published post is missing; nothing was recreated");
        try {
          await storage.putBytes(plan.path, plan.body);
        } catch (error) {
          try {
            await check();
          } catch {
            throw error;
          }
        }
        await check();
      }
      return { url: plan.url, uri: plan.uri, verified: true };
    } finally {
      storage.free?.();
    }
  }
  async logout() {
    this.cancelAuthentication();
    if (!this.session) {
      const stored = await this.vault.get();
      if (stored) {
        let secret: string;
        try {
          const value = JSON.parse(stored);
          if (typeof value?.secret !== "string") throw new Error("Invalid saved access");
          secret = value.secret;
        } catch {
          await this.vault.delete();
          this.persisted = false;
          this.options.notice?.(
            "Invalid local authorization removed. Review any remaining app grants in Passport.",
          );
          return;
        }
        try {
          this.session = await this.sdk.restoreSession(secret);
        } catch (error) {
          if (!isAuthError(error)) throw error;
          await this.vault.delete();
          this.persisted = false;
          return;
        }
      }
    }
    if (this.session) {
      try {
        await this.session.signout();
      } catch (error) {
        if (!isAuthError(error)) throw error;
      }
      this.session.free();
      this.session = undefined;
    }
    await this.vault.delete();
    this.persisted = false;
  }
  async close() {
    this.cancelAuthentication();
    if (this.pending) await this.pending.catch(() => {});
    if (this.session) {
      if (!this.persisted) await this.session.signout().catch(() => {});
      this.session.free();
      this.session = undefined;
    }
  }
}
