import { recovery } from "./recovery";
import { Posts, PostPublishError, type PostPublisher } from "./posts";
import { digest, mediaSummary, DraftConflictError } from "./draft-state";
import { open } from "node:fs/promises";
import { z } from "zod";
import { operationMap, operations } from "./headless-schema";
import { Store } from "./store";
import { PubkyNetwork, normalizeKey, publicCardUrl } from "./network";
import { LocalIdentity } from "./local-identity";
import { NexusPeople, type PeopleApi } from "./people";
import {
  PublicProfiles,
  profileDraft,
  prepareProfile,
  sameDocument,
  type ProfileReader,
  type ProfileDraft,
  type ProfileSnapshot,
} from "./profile";
import { PublicContacts, lookupContact, type ContactReader } from "./contact";
import { readMedia, type MediaUpload } from "./media";
import { readBackup, backupPublic, type PublicBackup } from "./backup";
import { AuthBroker } from "./auth-broker";
import type { BackupProtection } from "./backup-crypto";

export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export const revision = digest;
export async function secretFile(filename: string): Promise<string> {
  const file = await open(filename, "r");
  const bytes = Buffer.alloc(4097);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 4096)
      throw new AppError(
        "INVALID_SECRET_FILE",
        "Secret file must be a regular file of at most 4096 bytes",
      );
    const { bytesRead } = await file.read(bytes, 0, 4097, 0);
    if (bytesRead > 4096)
      throw new AppError("INVALID_SECRET_FILE", "Secret file exceeds 4096 bytes");
    const value = new TextDecoder("utf-8", { fatal: true })
      .decode(bytes.subarray(0, bytesRead))
      .replace(/\r?\n$/, "");
    if (!value) throw new AppError("INVALID_SECRET_FILE", "Secret file is empty");
    return value;
  } finally {
    bytes.fill(0);
    await file.close();
  }
}
interface ActionClient {
  setFollowing?(key: string, value: boolean): Promise<{ owner: string; changed: boolean }>;
  saveProfile?(
    snapshot: ProfileSnapshot,
    draft: ProfileDraft,
    uploads: MediaUpload[],
    signal?: AbortSignal,
  ): Promise<string>;
  backupAll?(
    directory: string,
    progress: undefined,
    protection: BackupProtection,
    signal?: AbortSignal,
  ): Promise<PublicBackup>;
  restorePublic?(
    directory: string,
    reviewed: PublicBackup,
    protection?: BackupProtection,
    signal?: AbortSignal,
  ): Promise<number>;
  close(): Promise<void>;
  logout(): Promise<void>;
}
export interface HeadlessOptions {
  store?: Store;
  people?: PeopleApi;
  profiles?: ProfileReader;
  contacts?: ContactReader;
  local?: LocalIdentity;
  follow?: ActionClient;
  profile?: ActionClient;
  backup?: ActionClient;
  post?: ActionClient & PostPublisher;
  auth?: AuthBroker;
  signal?: AbortSignal;
}
export class GikeApp {
  readonly store: Store;
  private people: PeopleApi;
  private profiles: ProfileReader;
  private contacts: ContactReader;
  private local: LocalIdentity;
  private follow: ActionClient;
  private profile: ActionClient;
  private backup: ActionClient;
  private auth: AuthBroker;
  private ownStore: boolean;
  private post: ActionClient & PostPublisher;
  private posts: Posts;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(options: HeadlessOptions = {}) {
    this.ownStore = !options.store;
    this.store = options.store ?? new Store();
    this.people = options.people ?? new NexusPeople(this.store);
    this.profiles = options.profiles ?? new PublicProfiles();
    this.contacts = options.contacts ?? new PublicContacts(this.profiles);
    this.local =
      options.local ?? new LocalIdentity(undefined, undefined, () => this.store.identity());
    this.auth = options.auth ?? new AuthBroker(this.store);
    const common = {
      expectedKey: () => this.store.identity(),
      profiles: this.profiles,
      open: async () => {
        throw new AppError(
          "AUTH_REQUIRED",
          "Headless mode never opens a browser. Use auth.start and auth.poll, or import a local identity.",
        );
      },
      approveLocal: (url: string, caps: string, expected?: string | null) =>
        this.local.approveOwn(url, caps, expected),
    };
    const authRequired = () => {
      throw new AppError(
        "AUTH_REQUIRED",
        "Approve this scope with auth.start/auth.poll, or import a local identity. No browser was opened.",
      );
    };
    this.follow = options.follow ?? new PubkyNetwork(authRequired, options.signal, common);
    this.profile =
      options.profile ??
      new PubkyNetwork(authRequired, options.signal, { ...common, purpose: "profile" });
    this.backup =
      options.backup ??
      new PubkyNetwork(authRequired, options.signal, { ...common, purpose: "backup" });
    this.post =
      options.post ??
      new PubkyNetwork(authRequired, options.signal, { ...common, purpose: "post" });
    this.posts = new Posts(this.store, this.post);
  }
  private owner() {
    const owner = this.store.identity();
    if (!owner)
      throw new AppError(
        "IDENTITY_REQUIRED",
        "Select/create/import an identity, or authorize it with auth.start/auth.poll",
      );
    return normalizeKey(owner);
  }
  private async draft() {
    const saved = this.store.profileDraft(this.owner());
    if (saved) return { ...saved, storedRevision: saved.revision };
    const snapshot = await this.profiles.load(this.owner());
    return {
      snapshot,
      draft: profileDraft(snapshot),
      uploads: [] as MediaUpload[],
      storedRevision: null,
    };
  }
  private draftView(d: Awaited<ReturnType<GikeApp["draft"]>>) {
    const media = d.uploads.map(mediaSummary).sort((a, b) => a.kind.localeCompare(b.kind));
    return {
      owner: d.snapshot.owner,
      draft: d.draft,
      media,
      revision: revision({ snapshot: d.snapshot, draft: d.draft, media }),
    };
  }
  private checkRevision(expected: string, actual: string) {
    if (expected !== actual)
      throw new AppError(
        "REVISION_CONFLICT",
        "State changed after review. Read/review it again before applying this operation.",
      );
  }
  async execute(name: string, input: unknown = {}, signal?: AbortSignal): Promise<unknown> {
    const definition = operationMap.get(name);
    if (!definition) throw new AppError("UNKNOWN_OPERATION", `Unknown operation: ${name}`);
    const parsed = definition.schema.safeParse(input);
    if (!parsed.success)
      throw new AppError(
        "INVALID_ARGUMENTS",
        parsed.error.issues
          .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
          .join("; "),
      );
    const invoke = () => {
      signal?.throwIfAborted();
      return this.run(name, parsed.data as Record<string, any>, signal);
    };
    if (definition.readOnly) return invoke();
    const result = this.queue.then(invoke);
    this.queue = result.catch(() => {});
    return result;
  }
  private async run(name: string, a: Record<string, any>, signal?: AbortSignal): Promise<unknown> {
    switch (name) {
      case "post.draft.create":
        return this.posts.create(a.content);
      case "post.draft.list":
        return { posts: this.posts.list() };
      case "post.draft.get":
        return this.posts.get(a.id);
      case "post.draft.update":
        return this.posts.update(a.id, a.content, a.revision);
      case "post.draft.discard":
        return this.posts.discard(a.id, a.revision);
      case "post.review":
        return this.posts.review(a.id);
      case "post.publish":
        return this.posts.publish(a.id, a.revision, signal);
      case "status": {
        const owner = this.store.identity();
        return {
          identity: owner,
          contacts: this.store.addressBook().length,
          hasDraft: owner ? !!this.store.profileDraft(owner) : false,
        };
      }
      case "people.search": {
        let key: string;
        try {
          key = normalizeKey(a.query.startsWith("pk:") ? a.query.slice(3) : a.query);
        } catch (error) {
          if (a.query.startsWith("https://") || a.query.length === 52) throw error;
          return this.people.search(a.query, a.skip, this.store.identity() ?? undefined);
        }
        return lookupContact(key, this.people, this.contacts, this.store.identity() ?? undefined);
      }
      case "people.list":
        return this.people.list(
          a.source,
          a.owner ?? (a.source === "popular" ? undefined : (this.store.identity() ?? undefined)),
          a.skip,
          this.store.identity() ?? undefined,
        );
      case "contact.get":
        return lookupContact(a.key, this.people, this.contacts, this.store.identity() ?? undefined);
      case "contacts.list":
        return { contacts: this.store.addressBook(a.query) };
      case "contacts.save": {
        const card = await lookupContact(
          a.key,
          this.people,
          this.contacts,
          this.store.identity() ?? undefined,
        );
        signal?.throwIfAborted();
        const previous = this.store.contact(card.person.id);
        this.store.saveContact(card.person, a.alias, a.notes ?? previous?.notes ?? "");
        return { contact: this.store.contact(card.person.id) };
      }
      case "contacts.forget":
        this.store.forgetContact(a.key);
        return { removed: normalizeKey(a.key) };
      case "profile.get":
        return this.profiles.load(a.owner ?? this.owner());
      case "profile.draft.get":
        return this.draftView(await this.draft());
      case "profile.draft.update": {
        const d = await this.draft();
        this.checkRevision(a.revision, this.draftView(d).revision);
        const next = { ...d.draft, ...a.patch };
        prepareProfile(d.snapshot, { ...next, name: next.name || "New profile" });
        this.store.saveProfileDraft(d.snapshot, next, d.uploads, d.storedRevision);
        return this.draftView({ ...d, draft: next });
      }
      case "profile.media.stage": {
        const d = await this.draft();
        this.checkRevision(a.revision, this.draftView(d).revision);
        const upload = await readMedia(a.file, a.kind);
        signal?.throwIfAborted();
        const uploads = [...d.uploads.filter((u) => u.kind !== a.kind), upload];
        this.store.saveProfileDraft(d.snapshot, d.draft, uploads, d.storedRevision);
        return this.draftView({ ...d, uploads });
      }
      case "profile.draft.discard": {
        const d = await this.draft();
        this.checkRevision(a.revision, this.draftView(d).revision);
        this.store.clearProfileDraft(d.snapshot.owner, d.storedRevision);
        return { discarded: true, owner: d.snapshot.owner };
      }
      case "profile.review": {
        const d = await this.draft(),
          planned = structuredClone(d.draft);
        for (const upload of d.uploads) {
          const uri = `pubky://${d.snapshot.owner}${upload.path}`;
          if (upload.kind === "avatar") planned.image = uri;
          else {
            planned.backgroundId = "custom";
            planned.backgroundUrl = uri;
            planned.backgroundType = upload.type;
          }
        }
        return {
          ...this.draftView(d),
          writes: prepareProfile(d.snapshot, planned),
          payment: { enabled: planned.donateEnabled, address: planned.bitcoinAddress },
        };
      }
      case "profile.publish": {
        const d = await this.draft();
        this.checkRevision(a.revision, this.draftView(d).revision);
        if (!this.profile.saveProfile) throw new Error("Profile publishing unavailable");
        let owner: string;
        try {
          owner = await this.profile.saveProfile(d.snapshot, d.draft, d.uploads, signal);
        } catch (error) {
          try {
            this.store.saveProfileDraft(d.snapshot, d.draft, d.uploads, d.storedRevision);
          } catch (conflict) {
            if (!(conflict instanceof DraftConflictError)) throw conflict;
          }
          throw error;
        }
        this.store.setIdentity(owner);
        let newerDraftKept = false;
        try {
          if (sameDocument(d.draft, profileDraft(d.snapshot)))
            this.store.clearProfileDraft(owner, d.storedRevision);
          else this.store.saveProfileDraft(d.snapshot, d.draft, [], d.storedRevision);
        } catch (conflict) {
          if (!(conflict instanceof DraftConflictError)) throw conflict;
          newerDraftKept = true;
        }
        return { published: true, owner, newerDraftKept };
      }
      case "follow.set": {
        this.owner();
        if (!this.follow.setFollowing) throw new Error("Following unavailable");
        const result = await this.follow.setFollowing(a.key, a.following);
        return { ...result, following: a.following };
      }
      case "share":
        return { url: publicCardUrl(a.key ?? this.owner()) };
      case "backup.create": {
        const protection = { passphrase: await secretFile(a.secretFile) };
        if (protection.passphrase.length < 12)
          throw new AppError("INVALID_PASSPHRASE", "Use at least 12 characters");
        if (a.scope === "all") {
          if (!this.backup.backupAll) throw new Error("Full backup unavailable");
          return this.backup.backupAll(a.directory, undefined, protection, signal);
        }
        return backupPublic(this.owner(), a.directory, undefined, undefined, signal, protection);
      }
      case "backup.review": {
        const protection = a.secretFile
          ? { passphrase: await secretFile(a.secretFile) }
          : undefined;
        const result = await readBackup(a.directory, protection, signal);
        return { manifest: result.manifest, revision: revision(result.manifest) };
      }
      case "backup.restore": {
        const protection = a.secretFile
          ? { passphrase: await secretFile(a.secretFile) }
          : undefined;
        const { manifest } = await readBackup(a.directory, protection, signal);
        this.checkRevision(a.revision, revision(manifest));
        if (manifest.owner !== this.owner())
          throw new AppError("IDENTITY_MISMATCH", "Backup belongs to another identity");
        if (!this.backup.restorePublic) throw new Error("Restore unavailable");
        return {
          restored: await this.backup.restorePublic(a.directory, manifest, protection, signal),
          owner: manifest.owner,
        };
      }
      case "identity.status":
        return { selected: this.store.identity(), local: await this.local.owner() };
      case "identity.register": {
        const owner = await this.local.register(await secretFile(a.invitationFile));
        this.store.setIdentity(owner);
        return { owner };
      }
      case "identity.import": {
        const owner = await this.local.importRecovery(a.file, await secretFile(a.secretFile));
        this.store.setIdentity(owner);
        return { owner };
      }
      case "identity.export":
        await this.local.exportRecovery(a.file, await secretFile(a.secretFile));
        return { file: a.file, encrypted: true };
      case "auth.start":
        return this.auth.start(a as any);
      case "auth.poll": {
        const result = await this.auth.poll();
        if (result.status === "approved") {
          const action =
            result.purpose === "post"
              ? this.post
              : result.purpose === "profile"
                ? this.profile
                : result.purpose === "backup"
                  ? this.backup
                  : this.follow;
          await action.close();
        }
        return result;
      }
      case "auth.cancel":
        return this.auth.cancel();
      case "access.forget":
        await this.follow.logout();
        await this.profile.logout();
        await this.backup.logout();
        await this.post.logout();
        this.store.clearIdentity();
        return { forgotten: true, localRootKept: true };
      case "local.export":
        await this.store.exportLocal(a.file);
        return { file: a.file, encrypted: false };
      default:
        throw new AppError("UNKNOWN_OPERATION", name);
    }
  }
  async close() {
    await this.queue;
    this.auth.close();
    await this.follow.close();
    await this.profile.close();
    await this.backup.close();
    await this.post.close();
    if (this.ownStore) this.store.close();
  }
}
export function publicError(error: unknown) {
  if (error instanceof PostPublishError)
    return { code: error.code, message: error.message, retry: error.retry };
  if (error instanceof DraftConflictError)
    return { code: "REVISION_CONFLICT", message: error.message };
  if (error instanceof AppError) return { code: error.code, message: error.message };
  if (error instanceof z.ZodError)
    return { code: "INVALID_ARGUMENTS", message: "Arguments do not match the operation schema" };
  return recovery(error);
}
export function describeOperations() {
  return operations.map((o) => ({
    name: o.name,
    description: o.description,
    inputSchema: z.toJSONSchema(o.schema),
    readOnly: o.readOnly,
    destructive: o.destructive ?? false,
  }));
}
