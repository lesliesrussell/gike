import { recovery } from "./recovery";
import { Posts, type PostDraft, type PostPublisher } from "./posts";
import { DraftConflictError } from "./draft-state";
import { browseFiles, type FileChoice } from "./file-browser";
import { homedir } from "node:os";
import { sameDocument } from "./profile";
import { BackupLockedError, type BackupProtection } from "./backup-crypto";
import { LocalIdentity } from "./local-identity";
import { readMedia, type MediaUpload } from "./media";
import { backupPublic, readBackup, type PublicBackup } from "./backup";
import { DirectSignupDeepLink, SigninGrantDeepLink } from "@synonymdev/pubky";
import {
  BoxRenderable,
  TextRenderable,
  InputRenderable,
  TextareaRenderable,
  SelectRenderable,
  ScrollBoxRenderable,
  createCliRenderer,
  type CliRenderer,
  type KeyEvent,
  type PasteEvent,
} from "@opentui/core";
import {
  PublicContacts,
  lookupContact,
  type ContactReader,
  type ContactCard,
  type ContactMethod,
} from "./contact";
import { publicCardUrl, normalizeKey } from "./network";
import { apps, appUrl, safe, type AppId } from "./apps";
import {
  PublicProfiles,
  profileDraft,
  prepareProfile,
  type ProfileSnapshot,
  type ProfileDraft,
  type ProfileReader,
} from "./profile";
import { PubkyNetwork } from "./network";
import { openBrowser, openContact, passportUrl } from "./passport";
import { Store } from "./store";
import {
  NexusPeople,
  type PeopleApi,
  type PeoplePage,
  type PeopleSource,
  type Person,
} from "./people";

const C = {
  bg: "#10191d",
  panel: "#162329",
  ink: "#e6ede7",
  muted: "#93a9aa",
  line: "#30494f",
  mint: "#a8dfbf",
  gold: "#edc88c",
  selected: "#233a3d",
};
type Page =
  | "welcome"
  | "setup-connect"
  | "setup-ready"
  | "access-renew"
  | "home"
  | "auth"
  | "approve"
  | "approve-review"
  | "export"
  | "signout"
  | "settings"
  | "people"
  | "search"
  | "results"
  | "person"
  | "confirm-follow"
  | "profile"
  | "profile-field"
  | "profile-review"
  | "profile-identity"
  | "profile-links"
  | "profile-legacy"
  | "profile-archive"
  | "contact-methods"
  | "contact-open"
  | "contact-save"
  | "contact-notes"
  | "contact-remove"
  | "contact-share"
  | "address-book"
  | "address-search"
  | "identity-local"
  | "identity-invite"
  | "identity-create-review"
  | "identity-import-file"
  | "identity-import-pass"
  | "identity-export-file"
  | "identity-export-pass"
  | "identity-export-confirm"
  | "media-file"
  | "backup"
  | "backup-directory"
  | "backup-review"
  | "restore-directory"
  | "restore-review"
  | "backup-pass"
  | "backup-confirm"
  | "restore-pass"
  | "file-picker"
  | "draft-discard"
  | "draft-conflict"
  | "posts"
  | "post-edit"
  | "post-detail"
  | "post-review"
  | "post-discard";
export interface IdentityClient {
  logout(): Promise<void>;
  close(): Promise<void>;
  cancelAuthentication(): void;
  archiveLegacy?(snapshot: ProfileSnapshot): Promise<void>;
  connectIdentity?(): Promise<string>;
  profileIdentity?(): Promise<string>;
  backupAll?(
    directory: string,
    progress?: (count: number) => void,
    protection?: BackupProtection,
    signal?: AbortSignal,
  ): Promise<PublicBackup>;
  restorePublic?(
    directory: string,
    reviewed?: PublicBackup,
    protection?: BackupProtection,
    signal?: AbortSignal,
  ): Promise<number>;
  saveProfile?(
    snapshot: ProfileSnapshot,
    draft: ProfileDraft,
    uploads?: MediaUpload[],
    signal?: AbortSignal,
  ): Promise<string>;
  setFollowing?(key: string, following: boolean): Promise<{ owner: string; changed: boolean }>;
}
export class GikeTui {
  private setupActive = false;
  private setupProfile?: ProfileSnapshot;
  private root?: BoxRenderable;
  private page: Page = "home";
  private status = "Your identity. Your apps. One place to begin.";
  private busy = false;
  private operation?: AbortController;
  private workTimer?: ReturnType<typeof setInterval>;
  private spin = 0;
  private menuSelection = new Map<string, string>();
  private lastDraft = "";
  private draftRecordVersion: string | null | undefined;
  private draftOwner: string | undefined;
  private draftConflict = false;
  private backupPassword = "";
  private backupConfirmation = "";
  private picker = { directory: homedir(), parent: homedir(), entries: [] as FileChoice[] };
  private stopped = false;
  private input?: InputRenderable;
  private postInput?: TextareaRenderable;
  private posts: Posts;
  private postClient: IdentityClient & PostPublisher;
  private postDraft?: PostDraft;
  private postText = "";
  private postError = "";
  private authUrl = "";
  private approval = "";
  private appRequest?: { caps: string; client: string };
  private abort = new AbortController();
  private task: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setInterval>;
  private client: IdentityClient;
  private people: PeopleApi;
  private peoplePage: PeoplePage = { people: [], skip: 0, more: false, cached: false };
  private person?: Person;
  private query = "";
  private listing: { source: PeopleSource | "search"; user?: string } = { source: "popular" };
  private followIntent = false;
  private profile?: ProfileSnapshot;
  private draft?: ProfileDraft;
  private field = "name";
  private linkIndex = -1;
  private linkTitle = "";
  private profileClient: IdentityClient;
  private profiles: ProfileReader;
  private localIdentity: LocalIdentity;
  private localOwner: string | null = null;
  private backupClient: IdentityClient;
  private uploads: MediaUpload[] = [];
  private mediaKind: "avatar" | "background" = "avatar";
  private nativeFile = "";
  private invitation = "";
  private inviteHost = "";
  private recoveryPassword = "";
  private secretValue = "";
  private secretSubmit?: (value: string) => void;
  private backupPrivate = false;
  private backupManifest?: PublicBackup;
  private contacts: ContactReader;
  private card?: ContactCard;
  private contactChoice?: ContactMethod;
  private personReturn: "results" | "address-book" | "profile" = "results";
  private bookQuery = "";
  private launchContact: (url: string) => Promise<void>;
  constructor(
    private renderer: CliRenderer,
    private store: Store,
    client?: IdentityClient,
    private open = openBrowser,
    people?: PeopleApi,
    initialPage:
      | "home"
      | "people"
      | "profile"
      | "address-book"
      | "identity-local"
      | "backup"
      | "posts"
      | "welcome" = "people",
    profiles?: ProfileReader,
    profileClient?: IdentityClient,
    contacts?: ContactReader,
    launchContact = openContact,
    localIdentity?: LocalIdentity,
    backupClient?: IdentityClient,
    postClient?: IdentityClient & PostPublisher,
  ) {
    this.page = initialPage;
    this.localIdentity =
      localIdentity ?? new LocalIdentity(undefined, undefined, () => store.identity());
    this.people =
      people ?? new NexusPeople(store, fetch, "https://nexus.pubky.app", this.abort.signal);
    this.client =
      client ??
      new PubkyNetwork(
        (url) => {
          this.authUrl = url;
          this.page = "auth";
          this.draw();
        },
        this.abort.signal,
        {
          expectedKey: () => store.identity(),
          open,
          approveLocal: (url, caps, expected) => this.localIdentity.approveOwn(url, caps, expected),
          notice: (message) => {
            this.status = message;
            this.draw();
          },
        },
      );
    this.profiles = profiles ?? new PublicProfiles();
    this.contacts = contacts ?? new PublicContacts();
    this.launchContact = launchContact;
    this.profileClient =
      profileClient ??
      new PubkyNetwork(
        (url) => {
          this.authUrl = url;
          this.page = "auth";
          this.draw();
        },
        this.abort.signal,
        {
          purpose: "profile",
          expectedKey: () => store.identity(),
          open,
          approveLocal: (url, caps, expected) => this.localIdentity.approveOwn(url, caps, expected),
          notice: (message) => {
            this.status = message;
            this.draw();
          },
        },
      );
    this.backupClient =
      backupClient ??
      new PubkyNetwork(
        (url) => {
          this.authUrl = url;
          this.page = "auth";
          this.draw();
        },
        this.abort.signal,
        {
          purpose: "backup",
          expectedKey: () => store.identity(),
          open,
          approveLocal: (url, caps, expected) => this.localIdentity.approveOwn(url, caps, expected),
        },
      );
    this.postClient =
      postClient ??
      new PubkyNetwork(
        (url) => {
          this.authUrl = url;
          this.page = "auth";
          this.draw();
        },
        this.abort.signal,
        {
          purpose: "post",
          expectedKey: () => store.identity(),
          open,
          approveLocal: (url, caps, expected) => this.localIdentity.approveOwn(url, caps, expected),
        },
      );
    this.posts = new Posts(store, this.postClient);
    renderer.keyInput.on("paste", this.paste);
    renderer.keyInput.on("keypress", this.key);
    renderer.on("resize", this.resize);
    this.draw();
  }
  private resize = () => this.draw();
  private paste = (event: PasteEvent) => {
    if (!this.secretSubmit) return;
    event.preventDefault();
    event.stopPropagation();
    const text = new TextDecoder().decode(event.bytes);
    if (!/[\x00-\x1f\x7f]/.test(text)) this.secretValue = (this.secretValue + text).slice(0, 1024);
    this.draw();
  };
  private key = (key: KeyEvent) => {
    if (key.ctrl && key.name === "c") {
      this.renderer.destroy();
      return;
    }
    if (this.secretSubmit && !this.busy) {
      key.preventDefault();
      key.stopPropagation();
      if (key.name === "escape") {
        this.secretValue = "";
        this.recoveryPassword = "";
        this.backupConfirmation = "";
        this.go(this.page.startsWith("identity-") ? "identity-local" : "backup");
        return;
      }
      if (key.name === "return") {
        const action = this.secretSubmit,
          value = this.secretValue;
        this.secretValue = "";
        action(value);
        return;
      }
      if (key.name === "backspace") this.secretValue = [...this.secretValue].slice(0, -1).join("");
      else if (key.ctrl && key.name === "u") this.secretValue = "";
      else if (
        !key.ctrl &&
        !key.meta &&
        [...key.sequence].length === 1 &&
        !/[\x00-\x1f\x7f]/.test(key.sequence)
      )
        this.secretValue = (this.secretValue + key.sequence).slice(0, 1024);
      this.draw();
      return;
    }
    if (this.busy) {
      if (key.name === "escape") {
        this.operation?.abort(new Error("Operation cancelled"));
        this.client.cancelAuthentication();
        this.profileClient.cancelAuthentication();
        this.backupClient.cancelAuthentication();
        this.postClient.cancelAuthentication();
        this.status = "STOPPING  ·  Waiting for the current request";
        this.draw();
      }
      return;
    }
    if (!this.input && !this.postInput && ["1", "2", "3", "4", "5"].includes(key.name)) {
      key.preventDefault();
      key.stopPropagation();
      if (key.name === "1") this.go("people");
      else if (key.name === "2") this.go("address-book");
      else if (key.name === "3") void this.loadProfile();
      else if (key.name === "5") this.go("posts");
      else this.go("settings");
      return;
    }
    if (this.page === "post-edit" && key.ctrl && key.name === "s") {
      key.preventDefault();
      key.stopPropagation();
      try {
        if (this.postError) throw new Error(this.postError);
        this.posts.review(this.postDraft!.id);
        this.go("post-review");
      } catch (error) {
        this.status = String(error);
        this.draw();
      }
      return;
    }
    if (key.name === "escape") {
      if (this.page === "welcome" || this.page === "setup-connect" || this.page === "setup-ready") {
        this.setupActive = false;
        this.store.completeSetup();
        this.go("people");
        return;
      }
      if (this.page.startsWith("post-")) {
        key.preventDefault();
        key.stopPropagation();
        this.go("posts");
        return;
      }
      this.backupPassword = "";
      this.backupConfirmation = "";
      this.page =
        this.page === "identity-local"
          ? "settings"
          : this.page.startsWith("identity-")
            ? "identity-local"
            : ["backup-directory", "backup-review", "restore-directory", "restore-review"].includes(
                  this.page,
                )
              ? "backup"
              : ["media-file", "file-picker", "draft-discard"].includes(this.page)
                ? "profile"
                : [
                      "profile-field",
                      "profile-review",
                      "profile-links",
                      "profile-legacy",
                      "profile-archive",
                    ].includes(this.page)
                  ? "profile"
                  : this.page === "confirm-follow"
                    ? "person"
                    : this.page === "person"
                      ? this.personReturn
                      : [
                            "contact-methods",
                            "contact-save",
                            "contact-notes",
                            "contact-remove",
                            "contact-share",
                          ].includes(this.page)
                        ? "person"
                        : this.page === "contact-open"
                          ? "contact-methods"
                          : this.page === "address-search"
                            ? "address-book"
                            : ["results", "search"].includes(this.page)
                              ? "people"
                              : "home";
      this.draw();
      return;
    }
    if (!this.input && !this.postInput && key.name === "q") this.renderer.destroy();
  };
  private text(
    parent: BoxRenderable | ScrollBoxRenderable,
    content: string,
    color = C.ink,
    marginBottom = 0,
  ) {
    parent.add(
      new TextRenderable(this.renderer, { content, fg: color, marginBottom, flexShrink: 0 }),
    );
  }
  private select(
    parent: ScrollBoxRenderable,
    choices: { name: string; description: string; value: string }[],
    action: (value: string) => void,
  ) {
    const menu = new SelectRenderable(this.renderer, {
      options: choices,
      selectedIndex: Math.max(
        0,
        choices.findIndex((c) => c.value === this.menuSelection.get(this.page)),
      ),
      height: Math.min(
        choices.length * 2,
        Math.max(
          6,
          this.renderer.height - (this.page === "profile" ? 24 : this.page === "person" ? 26 : 14),
        ),
      ),
      showScrollIndicator: true,
      flexShrink: 0,
      backgroundColor: C.panel,
      focusedBackgroundColor: C.panel,
      textColor: C.ink,
      descriptionColor: C.muted,
      selectedBackgroundColor: C.selected,
      selectedTextColor: C.mint,
      selectedDescriptionColor: C.muted,
      wrapSelection: true,
    });
    const menuPage = this.page;
    menu.on("selectionChanged", (_i, choice) => this.menuSelection.set(menuPage, choice.value));
    menu.on("itemSelected", (_i, choice) => {
      if (!this.busy) action(choice.value);
    });
    parent.add(menu);
    menu.focus();
  }
  private entry(
    parent: ScrollBoxRenderable,
    placeholder: string,
    action: (value: string) => void,
    value = "",
    changed?: (value: string) => void,
  ) {
    const box = new BoxRenderable(this.renderer, {
      border: true,
      borderStyle: "rounded",
      borderColor: C.mint,
      paddingX: 1,
      marginY: 1,
      height: 3,
      flexShrink: 0,
    });
    parent.add(box);
    const input = new InputRenderable(this.renderer, {
      placeholder,
      value,
      maxLength: 8192,
      backgroundColor: C.panel,
      textColor: C.ink,
    });
    this.input = input;
    if (changed) input.on("input", () => changed(input.value));
    input.on("enter", () => {
      if (this.busy) return;
      try {
        action(input.value.trim());
      } catch (e) {
        this.error(e);
      }
    });
    box.add(input);
    input.focus();
  }
  private secretEntry(parent: ScrollBoxRenderable, action: (value: string) => void) {
    this.secretSubmit = action;
    this.text(
      parent,
      "Passphrase: " + "•".repeat(Math.min(this.secretValue.length, 60)),
      C.mint,
      1,
    );
    this.text(
      parent,
      "Type or paste · Enter continue · Ctrl+U clear · Esc cancel. Input is hidden.",
      C.muted,
    );
  }
  private permissionSummary() {
    let request: SigninGrantDeepLink | undefined;
    try {
      const outer = new URL(this.authUrl);
      const raw =
        outer.protocol === "pubkyauth:"
          ? this.authUrl
          : new URLSearchParams(outer.hash.slice(1)).get("d");
      if (!raw) return "Review the requested permissions in your signer.";
      request = SigninGrantDeepLink.parse(raw);
      return request.capabilities
        ? `Requested access:\n${request.capabilities
            .split(",")
            .map((c) => {
              const [path, actions] = c.split(":");
              const label =
                path === "/"
                  ? "All public and private data"
                  : path === "/pub/"
                    ? "All public data"
                    : path?.includes("/posts/")
                      ? "Your public posts"
                      : path?.includes("/follows/")
                        ? "Your public following list"
                        : path?.endsWith("profile.json")
                          ? "Your public profile"
                          : path?.endsWith("card.json")
                            ? "Your public contact card"
                            : path?.includes("/files/")
                              ? "Public profile media"
                              : path?.includes("/paykit/")
                                ? "Public payment receiving addresses"
                                : safe(path ?? "");
              return `${actions?.includes("w") ? "Read and write" : "Read only"}: ${label}`;
            })
            .join("\n")}\nOnly approve permissions for the action you selected.`
        : "Identity confirmation only. No file read or write access.";
    } catch {
      return "Review the requested permissions in your signer.";
    } finally {
      request?.free();
    }
  }
  private async finishSetup(owner: string) {
    this.store.setIdentity(normalizeKey(owner));
    this.store.completeSetup();
    this.setupActive = false;
    this.setupProfile = undefined;
    this.page = "setup-ready";
    try {
      this.setupProfile = await this.profiles.load(owner);
      this.status = "IDENTITY CONNECTED · Your public profile is ready; nothing was published";
    } catch (error) {
      this.status = recovery(error).message;
    }
  }
  private loadLocalIdentity() {
    return this.work(async () => {
      this.localOwner = await this.localIdentity.owner();
      this.page = "identity-local";
    }, "settings");
  }
  private error(error: unknown) {
    this.status = safe(recovery(error).message);
    this.draw();
  }
  private go(page: Page) {
    this.page = page;
    this.draw();
  }
  private work(operation: (signal: AbortSignal) => Promise<void>, errorPage: Page = "home") {
    this.operation = new AbortController();
    const controller = this.operation;
    this.busy = true;
    this.draw();
    if (!process.env.GIKE_REDUCED_MOTION)
      this.workTimer = setInterval(() => {
        this.spin++;
        this.draw();
      }, 180);
    this.task = operation(controller.signal)
      .then(() => controller.signal.throwIfAborted())
      .catch((e) => {
        this.status = controller.signal.aborted
          ? "CANCELLED  ·  Stopped after the current request"
          : safe(recovery(e).message);
        this.page = errorPage;
      })
      .finally(() => {
        clearInterval(this.workTimer);
        this.workTimer = undefined;
        this.busy = false;
        this.operation = undefined;
        this.draw();
      });
    return this.task;
  }
  private loadPeople(source: PeopleSource | "search", user?: string, skip = 0) {
    this.status = "LOADING PEOPLE  ·  Reading Pubky's public index";
    return this.work(async () => {
      const viewer = this.store.identity() ?? undefined;
      this.peoplePage =
        source === "search"
          ? await this.people.search(this.query, skip, viewer)
          : await this.people.list(source, user, skip, viewer);
      this.listing = { source, user };
      this.page = "results";
      this.status = this.peoplePage.cached
        ? "CACHED COPY  ·  Live search unavailable; profiles may be out of date"
        : this.peoplePage.homeserver
          ? "YOUR FOLLOWING  ·  Read directly from your homeserver"
          : "PUBKY PEOPLE  ·  Profiles from the public Nexus index";
    }, "people");
  }
  private openPerson(
    person: Person,
    back: "results" | "address-book" | "profile" = "results",
    fallback: "index" | "saved" = "index",
  ) {
    this.personReturn = back;
    this.status = "READING CONTACT CARD  ·  Loading published details";
    return this.work(async () => {
      this.card = await this.contacts.load(person, fallback);
      this.abort.signal.throwIfAborted();
      this.person = this.card.person;
      const saved = this.store.contact(this.person.id);
      if (saved && this.card.source === "homeserver")
        this.store.saveContact(this.person, saved.alias, saved.notes);
      this.page = "person";
      this.status =
        this.card.warning ??
        "PUBLIC CARD  ·  Contact details read from the owner's homeserver; social counts from the index";
    }, back);
  }
  private openKey(value: string, back: "results" | "address-book" | "profile" = "results") {
    const id = normalizeKey(value.startsWith("pk:") ? value.slice(3) : value);
    this.personReturn = back;
    return this.work(
      async () => {
        this.card = await lookupContact(
          id,
          this.people,
          this.contacts,
          this.store.identity() ?? undefined,
        );
        this.abort.signal.throwIfAborted();
        this.person = this.card.person;
        this.page = "person";
        this.status = this.card.warning ?? "PUBLIC CARD  ·  Read from the owner's homeserver";
      },
      back === "profile" ? "profile" : "search",
    );
  }
  private persistDraft() {
    if (!this.profile || !this.draft) return;
    const serialized = JSON.stringify({
      snapshot: this.profile,
      draft: this.draft,
      uploads: this.uploads.map((u) => u.path),
    });
    if (serialized === this.lastDraft) return;
    if (this.draftOwner !== this.profile.owner) {
      this.draftOwner = this.profile.owner;
      this.draftRecordVersion = this.store.draftRevision(this.profile.owner);
    }
    try {
      if (!this.uploads.length && sameDocument(this.draft, profileDraft(this.profile)))
        this.store.clearProfileDraft(this.profile.owner, this.draftRecordVersion);
      else
        this.store.saveProfileDraft(
          this.profile,
          this.draft,
          this.uploads,
          this.draftRecordVersion,
        );
      this.draftRecordVersion = this.store.draftRevision(this.profile.owner);
      this.lastDraft = serialized;
    } catch (error) {
      if (!(error instanceof DraftConflictError)) throw error;
      this.draftConflict = true;
      this.status = error.message;
    }
  }
  private browse(directory: string) {
    return this.work(async (signal) => {
      const result = await browseFiles(directory, this.mediaKind);
      signal.throwIfAborted();
      this.picker = result;
      this.page = "file-picker";
    }, "profile");
  }
  private stageMedia(path: string) {
    return this.work(async (signal) => {
      const upload = await readMedia(path, this.mediaKind);
      signal.throwIfAborted();
      this.uploads = [...this.uploads.filter((u) => u.kind !== upload.kind), upload];
      this.status = "MEDIA STAGED  ·  Draft saved locally; Review and Save to publish";
      this.page = "profile";
    }, "profile");
  }
  private reviewBackup() {
    return this.work(
      async (signal) => {
        try {
          const backup = await readBackup(
            this.nativeFile,
            this.backupPassword ? { passphrase: this.backupPassword } : undefined,
            signal,
          );
          signal.throwIfAborted();
          if (backup.manifest.owner !== this.store.identity())
            throw new Error("Backup belongs to another identity. Use its local profile.");
          this.backupManifest = backup.manifest;
          this.page = "restore-review";
        } catch (error) {
          if (error instanceof BackupLockedError) {
            this.page = "restore-pass";
            this.status = "ENCRYPTED BACKUP  ·  Unlock locally before reviewing";
          } else {
            this.backupPassword = "";
            throw error;
          }
        }
      },
      this.backupPassword ? "restore-pass" : "backup",
    );
  }
  private loadProfile(discard = false, loadOther = false) {
    if (this.draftConflict && !discard && !loadOther) {
      this.go("draft-conflict");
      return Promise.resolve();
    }
    if (this.profile && this.draft && !discard && !loadOther) {
      this.go("profile");
      return Promise.resolve();
    }
    const key = this.store.identity();
    if (!key) {
      this.go("profile-identity");
      return Promise.resolve();
    }
    const restored = !discard ? this.store.profileDraft(key) : null;
    if (restored) {
      this.profile = restored.snapshot;
      this.draft = restored.draft;
      this.uploads = restored.uploads;
      this.draftOwner = key;
      this.draftRecordVersion = restored.revision;
      this.draftConflict = false;
      this.lastDraft = "";
      this.status = "DRAFT RESTORED  ·  Unsaved edits and staged media are ready to review";
      this.go("profile");
      return Promise.resolve();
    }
    const initialVersion = this.store.draftRevision(key);
    this.status = "LOADING YOUR PROFILE  ·  Reading your homeserver";
    return this.work(async () => {
      this.profile = await this.profiles.load(key);
      this.draft = profileDraft(this.profile);
      this.uploads = [];
      if (discard) this.store.clearProfileDraft(key, this.draftRecordVersion);
      else if (this.store.draftRevision(key) !== initialVersion) throw new DraftConflictError();
      this.draftOwner = key;
      this.draftRecordVersion = this.store.draftRevision(key);
      this.draftConflict = false;
      this.lastDraft = "";
      this.status = "YOUR PUBKY PROFILE  ·  Changes stay in your draft until you save";
      this.page = "profile";
    });
  }
  initialize() {
    if (this.page === "welcome" && this.store.identity())
      return this.work(() => this.finishSetup(this.store.identity()!), "setup-ready");
    // Opening the app must not touch Keychain, wait for a server, or sign in.
    this.status = "BROWSE FREELY  ·  Pubky asks for authorization only when you act";
    if (this.page === "profile") return this.loadProfile();
    if (this.page === "identity-local") return this.loadLocalIdentity();
    this.draw();
    return Promise.resolve();
  }
  draw() {
    if (this.stopped) return;
    this.persistDraft();
    clearInterval(this.timer);
    this.input = undefined;
    this.postInput = undefined;
    this.secretSubmit = undefined;
    this.root?.destroyRecursively();
    const root = new BoxRenderable(this.renderer, {
      width: "100%",
      height: "100%",
      backgroundColor: C.bg,
      flexDirection: "column",
      paddingX: this.renderer.width > 90 ? 3 : 1,
      paddingY: 1,
    });
    this.root = root;
    this.renderer.root.add(root);
    this.text(root, "g i k e                                      YOUR PUBKY DESK", C.mint);
    this.text(root, "Your people, profiles and connections. Right here.", C.muted, 1);
    if (this.renderer.width < 60 || this.renderer.height < 20) {
      this.text(root, "Resize to at least 60 × 20. Press q to leave.", C.gold);
      return;
    }
    const panel = new ScrollBoxRenderable(this.renderer, {
      flexGrow: 1,
      border: true,
      borderStyle: "rounded",
      borderColor: C.line,
      backgroundColor: C.panel,
      paddingX: 3,
      paddingY: 1,
    });
    root.add(panel);
    if (this.page === "welcome") {
      this.text(panel, "WELCOME TO GIKE", C.mint, 1);
      this.text(
        panel,
        "Your Pubky identity, profile and posts in one place.\nYou can read public profiles without signing in. Nothing is published during setup.",
        C.ink,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Use my existing Pubky identity",
            description: "Keep your key in your signer; connect without file permissions",
            value: "connect",
          },
          {
            name: "Import encrypted recovery",
            description: "Use a recovery file and keep the key in OS secure storage",
            value: "import",
          },
          {
            name: "Create with an invitation",
            description: "Use an official homeserver signup invitation",
            value: "create",
          },
          {
            name: "Browse without signing in",
            description: "You can connect later from Settings",
            value: "browse",
          },
        ],
        (value) => {
          this.setupActive = true;
          if (value === "connect") this.go("setup-connect");
          else if (value === "import") this.go("identity-import-file");
          else if (value === "create") this.go("identity-invite");
          else {
            this.setupActive = false;
            this.store.completeSetup();
            this.go("people");
          }
        },
      );
    } else if (this.page === "setup-connect") {
      this.text(panel, "CONNECT YOUR EXISTING IDENTITY", C.mint, 1);
      this.text(
        panel,
        "Your signer confirms which public identity is yours.\nThis connection requests no file permissions. It cannot publish, edit your profile, or read private data.\nWhen you later choose a public action, Gike explains and requests that action's access.",
        C.ink,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Continue with my signer",
            description: "Open Passport and approve the identity connection",
            value: "connect",
          },
          { name: "Back", description: "Other setup options", value: "back" },
        ],
        (value) => {
          if (value === "back") return this.go("welcome");
          void this.work(async () => {
            if (!this.client.connectIdentity) throw new Error("Identity connection is unavailable");
            const owner = await this.client.connectIdentity();
            await this.finishSetup(owner);
          }, "setup-connect");
        },
      );
    } else if (this.page === "setup-ready") {
      const key = this.store.identity();
      this.text(panel, "YOUR IDENTITY IS CONNECTED", C.mint, 1);
      this.text(panel, key ?? "Choose an identity to continue.", C.gold, 1);
      if (this.setupProfile) {
        const d = profileDraft(this.setupProfile);
        this.text(
          panel,
          `${safe(d.name) || "No public name yet"}\n${safe(d.bio) || "No public bio yet"}`,
          C.ink,
          1,
        );
      } else
        this.text(
          panel,
          "Your identity is saved. Your public profile could not be loaded.\nYou can retry when connected, or continue with local drafts.",
          C.muted,
          1,
        );
      this.text(
        panel,
        "Posts: permission to write posts only, after you review a message.\nProfile changes: permission for the files you change, after review.\nPrivate address-book entries and unpublished drafts stay on this device.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Write my first post",
            description: "Compose a local draft; review before publishing",
            value: "posts",
          },
          {
            name: "Edit my profile",
            description: "Load and review your existing Pubky profile",
            value: "profile",
          },
          {
            name: "Reload public profile",
            description: "Retry the read without publishing anything",
            value: "reload",
          },
          {
            name: "Browse people",
            description: "Find your contacts and connections",
            value: "people",
          },
        ],
        (value) => {
          if (value === "profile") void this.loadProfile();
          else if (value === "reload") void this.work(() => this.finishSetup(key!), "setup-ready");
          else this.go(value as Page);
        },
      );
    } else if (this.page === "home") {
      this.text(panel, "ONE IDENTITY. YOUR EXISTING PUBKY APPS.", C.mint, 1);
      this.text(
        panel,
        "Find people, read profiles and follow them inside Gike.\nYour existing Pubky identity and social records work here.",
        C.muted,
        1,
      );
      const key = this.store.identity();
      if (key) this.text(panel, `Pubky identity  ·  ${safe(key)}`, C.gold, 1);
      this.select(
        panel,
        [
          ...apps
            .filter((app) => app.id !== "identity")
            .map((app) => ({ name: app.name, description: app.description, value: app.id })),
          {
            name: "Posts",
            description: "Compose, review and publish from your own identity",
            value: "posts",
          },
          {
            name: "Address book",
            description: "Your private names and saved contact methods",
            value: "address-book",
          },
          {
            name: "Settings",
            description: "Pubky identity, recovery and saved authorizations",
            value: "settings",
          },
          ...(this.store.hasLegacyData()
            ? [
                {
                  name: "Export local backups and old data",
                  description: "Profile snapshots, prototype drafts and contacts",
                  value: "export",
                },
              ]
            : []),
        ],
        (value) => {
          if (value === "social") this.go("people");
          else if (value === "card") void this.loadProfile();
          else if (value === "backup") this.go("backup");
          else if (apps.some((app) => app.id === value))
            void this.work(async () => {
              await this.open(appUrl(value as AppId, key));
              this.status = "OPENED IN BROWSER  ·  That app manages its own data and sign-in";
            });
          else this.go(value as Page);
        },
      );
    } else if (this.page === "posts") {
      this.text(panel, "YOUR POSTS", C.mint, 1);
      this.text(
        panel,
        "Drafts stay on this device. Review before publishing.\nSubmitted messages keep their destination so retries do not create another post.",
        C.muted,
        1,
      );
      if (!this.store.identity()) {
        this.text(panel, "Choose an identity in Settings before composing.", C.gold);
        this.select(
          panel,
          [{ name: "Settings", description: "Identity and authorization", value: "settings" }],
          () => this.go("settings"),
        );
      } else
        this.select(
          panel,
          [
            { name: "New post", description: "Compose a private plain-text draft", value: "new" },
            ...this.posts.list().map((p) => ({
              name: `${p.state.toUpperCase()} · ${safe(p.content).slice(0, 65) || "Empty draft"}`,
              description: p.id,
              value: p.id,
            })),
            { name: "Back to desk", description: "Return home", value: "back" },
          ],
          (value) => {
            try {
              if (value === "back") return this.go("home");
              this.postDraft = value === "new" ? this.posts.create() : this.posts.get(value);
              this.postText = this.postDraft.content;
              this.postError = "";
              this.go(value === "new" ? "post-edit" : "post-detail");
            } catch (error) {
              this.error(error);
            }
          },
        );
    } else if (this.page === "post-edit") {
      this.text(panel, "COMPOSE POST", C.mint, 1);
      this.text(
        panel,
        "Up to 2000 characters · Enter adds a line · Ctrl+S reviews · Esc returns\nValid edits are saved locally as you type.",
        C.muted,
        1,
      );
      const warning = new TextRenderable(this.renderer, { content: this.postError, fg: C.gold });
      panel.add(warning);
      const editor = new TextareaRenderable(this.renderer, {
        initialValue: this.postText,
        height: Math.max(5, this.renderer.height - 18),
        width: "100%",
        backgroundColor: C.bg,
        textColor: C.ink,
        wrapMode: "word",
      });
      this.postInput = editor;
      panel.add(editor);
      editor.onContentChange = () => {
        this.postText = editor.plainText;
        try {
          this.postDraft = this.posts.update(
            this.postDraft!.id,
            this.postText,
            this.postDraft!.revision,
          );
          this.postError = "";
        } catch (error) {
          this.postError = error instanceof Error ? error.message : String(error);
        }
        warning.content = this.postError;
      };
      editor.focus();
    } else if (this.page === "post-detail" || this.page === "post-review") {
      const p = this.postDraft!;
      if (p.state === "publishing")
        this.text(
          panel,
          "PUBLICATION NOT YET VERIFIED · The message and destination are saved.\nVerify or retry this message. If access expired, renew Posting access in Settings.\nKeep this saved message to avoid creating another copy.",
          C.gold,
          1,
        );
      this.text(
        panel,
        this.page === "post-review" ? "REVIEW YOUR PUBLIC POST" : "SAVED POST",
        C.mint,
        1,
      );
      this.text(
        panel,
        `Identity: ${p.owner}\nState: ${p.state}\n${[...p.content].length} / 2000 characters`,
        C.muted,
        1,
      );
      this.text(panel, p.content.split("\n").map(safe).join("\n"), C.ink, 1);
      this.text(panel, `https://pubky.app/post/${p.owner}/${p.id}`, C.gold, 1);
      const review = this.page === "post-review";
      this.select(
        panel,
        [
          ...(review
            ? [
                {
                  name:
                    p.state === "draft" ? "Publish this message" : "Verify or retry this message",
                  description: "Publicly visible; verify the exact text at its saved destination",
                  value: "publish",
                },
              ]
            : [
                {
                  name:
                    p.state === "draft"
                      ? "Review before publishing"
                      : "Verify or retry publication",
                  description: "Preview the exact message",
                  value: "review",
                },
              ]),
          ...(p.state === "draft"
            ? [
                { name: "Edit draft", description: "Continue composing locally", value: "edit" },
                {
                  name: "Discard draft",
                  description: "Remove only this unsubmitted local draft",
                  value: "discard",
                },
              ]
            : []),
          { name: "Back to posts", description: "Keep the saved message", value: "back" },
        ],
        (value) => {
          try {
            if (value === "back") return this.go("posts");
            if (value === "edit") {
              this.postText = p.content;
              this.postError = "";
              return this.go("post-edit");
            }
            if (value === "discard") return this.go("post-discard");
            if (value === "review") {
              this.posts.review(p.id);
              return this.go("post-review");
            }
            void this.work(async (signal) => {
              const result = await this.posts.publish(p.id, p.revision, signal);
              this.postDraft = this.posts.get(p.id);
              this.status = `POST PUBLISHED AND VERIFIED · ${result.url}`;
              this.page = "post-detail";
            }, "posts");
          } catch (error) {
            this.error(error);
          }
        },
      );
    } else if (this.page === "post-discard") {
      this.text(panel, "DISCARD THIS LOCAL DRAFT?", C.gold, 1);
      this.text(panel, "This removes the draft from this device.", C.muted, 1);
      this.select(
        panel,
        [
          { name: "Keep draft", description: "Return to your saved message", value: "keep" },
          { name: "Discard draft", description: "Remove unsubmitted text", value: "discard" },
        ],
        (value) => {
          try {
            if (value === "discard") {
              this.posts.discard(this.postDraft!.id, this.postDraft!.revision);
              this.go("posts");
            } else this.go("post-detail");
          } catch (error) {
            this.error(error);
          }
        },
      );
    } else if (this.page === "people") {
      this.text(panel, "PEOPLE  /  YOUR PUBKY NETWORK", C.mint, 1);
      this.text(
        panel,
        "Search names, discover people, and explore their connections.\nPublic browsing needs no sign-in. Following is a public action.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Search people",
            description: "Find a name or a pk: public key",
            value: "search",
          },
          {
            name: "Discover people",
            description: "Browse most-followed public profiles",
            value: "popular",
          },
          {
            name: "Suggested for me",
            description: "People recommended by Pubky's social index",
            value: "recommended",
          },
          {
            name: "People I follow",
            description: "Your existing Pubky follows",
            value: "following",
          },
          { name: "My followers", description: "People who follow you", value: "followers" },
          {
            name: "My friends",
            description: "People you follow who follow you back",
            value: "friends",
          },
          {
            name: "Address book",
            description: "Private saved contacts; no public follow required",
            value: "address-book",
          },
          {
            name: "Posts",
            description: "Your local drafts and publication receipts",
            value: "posts",
          },
          {
            name: "My Pubky card",
            description: "Edit your own profile and contact methods",
            value: "profile",
          },
          { name: "Back to desk", description: "Return home", value: "home" },
        ],
        (value) => {
          if (
            value === "search" ||
            value === "home" ||
            value === "address-book" ||
            value === "posts"
          )
            this.go(value);
          else if (value === "profile") void this.loadProfile();
          else
            void this.loadPeople(
              value as PeopleSource,
              value === "popular" ? undefined : (this.store.identity() ?? undefined),
            );
        },
      );
    } else if (this.page === "search") {
      this.text(panel, "FIND YOUR PEOPLE", C.mint, 1);
      this.text(
        panel,
        "Search a name, paste a Pubky key, or paste an existing mypubky card link.\nCards and contact methods stay inside Gike.",
        C.muted,
        1,
      );
      this.entry(panel, "Name, Pubky key or mypubky card link", (query) => {
        try {
          const key = normalizeKey(query.startsWith("pk:") ? query.slice(3) : query);
          void this.openKey(key);
        } catch {
          this.query = query;
          void this.loadPeople("search");
        }
      });
    } else if (this.page === "results") {
      this.text(
        panel,
        this.listing.source === "search"
          ? `PEOPLE  /  ${safe(this.query)}`
          : `PEOPLE  /  ${this.listing.source.toUpperCase()}`,
        C.mint,
        1,
      );
      this.text(
        panel,
        `${this.peoplePage.people.length} profiles · page ${Math.floor(this.peoplePage.skip / 10) + 1}${this.peoplePage.cached ? " · cached copy" : ""}`,
        C.muted,
        1,
      );
      if (!this.peoplePage.people.length)
        this.text(panel, "No people found. Try a different name or a public key.", C.gold, 1);
      this.select(
        panel,
        [
          ...this.peoplePage.people.map((p) => ({
            name: safe(p.name),
            description: `${p.followers} followers · ${safe(p.bio).slice(0, 100) || safe(p.status) || p.id}`,
            value: p.id,
          })),
          ...(this.peoplePage.more
            ? [{ name: "Next page →", description: "More public profiles", value: "next" }]
            : []),
          ...(this.peoplePage.skip > 0
            ? [{ name: "← Previous page", description: "Earlier results", value: "previous" }]
            : []),
          { name: "Search again", description: "Find someone else", value: "search" },
          { name: "Back to people", description: "Browse another list", value: "people" },
        ],
        (value) => {
          if (value === "next" || value === "previous")
            void this.loadPeople(
              this.listing.source,
              this.listing.user,
              this.peoplePage.skip + (value === "next" ? 10 : -10),
            );
          else if (value === "search" || value === "people") this.go(value);
          else {
            const person = this.peoplePage.people.find((p) => p.id === value);
            if (person) void this.openPerson(person);
          }
        },
      );
    } else if (this.page === "person") {
      const p = this.person!;
      const saved = this.store.contact(p.id);
      this.text(
        panel,
        saved ? `${safe(saved.alias)}  ·  ${safe(p.name)}` : safe(p.name),
        C.mint,
        1,
      );
      if (saved?.notes)
        this.text(
          panel,
          `Private note: ${safe(saved.notes).slice(0, 120)}${saved.notes.length > 120 ? "…" : ""}`,
          C.gold,
          1,
        );
      if (p.status) this.text(panel, safe(p.status), C.gold, 1);
      if (p.bio) this.text(panel, safe(p.bio), C.ink, 1);
      this.text(
        panel,
        this.card?.indexed === false
          ? "Social counts not indexed yet"
          : `${p.followers} followers  ·  ${p.following} following  ·  ${p.posts} posts`,
        C.muted,
      );
      this.text(panel, p.id, C.muted, 1);
      if (p.tags.length) this.text(panel, p.tags.map((t) => `#${safe(t)}`).join("  "), C.gold, 1);
      for (const link of p.links.slice(0, 3))
        this.text(panel, `${safe(link.title)}  ${safe(link.url)}`, C.muted);
      if (p.links.length > 3)
        this.text(panel, `${p.links.length - 3} more contact methods below`, C.muted);
      this.select(
        panel,
        [
          ...(p.id !== this.store.identity()
            ? [
                {
                  name: p.relationship.following ? "Unfollow" : "Follow",
                  description: "Update your actual Pubky relationship",
                  value: "follow",
                },
              ]
            : []),
          {
            name: "Contact methods",
            description: `${this.card?.methods.length ?? 0} published ways to reach this person`,
            value: "contact",
          },
          {
            name: saved ? "Edit private name" : "Save to address book",
            description: "Private to this device; does not follow or notify anyone",
            value: "save-contact",
          },
          ...(saved
            ? [
                {
                  name: "Private notes",
                  description: "Only in your local address book",
                  value: "notes",
                },
                {
                  name: "Remove saved contact",
                  description: "Remove this local entry; public relationships stay the same",
                  value: "remove-contact",
                },
              ]
            : []),
          {
            name: "Share contact",
            description: "Show their existing public card link and key",
            value: "share-contact",
          },
          {
            name: "Their following",
            description: "Explore people they follow",
            value: "following",
          },
          { name: "Their followers", description: "Explore their audience", value: "followers" },
          { name: "Their friends", description: "Mutual follows", value: "friends" },
          {
            name: "Refresh public card",
            description: "Read current published contact details",
            value: "refresh",
          },
          {
            name:
              this.personReturn === "profile"
                ? "Back to my profile"
                : this.personReturn === "address-book"
                  ? "Back to address book"
                  : "Back to results",
            description: "Keep browsing",
            value: "back",
          },
        ],
        (value) => {
          if (value === "follow") {
            this.followIntent = !p.relationship.following;
            this.go("confirm-follow");
          } else if (value === "back") this.go(this.personReturn);
          else if (value === "contact") this.go("contact-methods");
          else if (value === "save-contact") this.go("contact-save");
          else if (value === "notes") this.go("contact-notes");
          else if (value === "remove-contact") this.go("contact-remove");
          else if (value === "share-contact") this.go("contact-share");
          else if (value === "refresh")
            void this.openPerson(
              p,
              this.personReturn,
              this.card?.source === "saved" ? "saved" : "index",
            );
          else void this.loadPeople(value as PeopleSource, p.id);
        },
      );
    } else if (this.page === "address-book") {
      this.text(panel, "YOUR PRIVATE ADDRESS BOOK", C.mint, 1);
      this.text(
        panel,
        "Names and notes stay on this device. Saving someone does not follow them.",
        C.muted,
        1,
      );
      const contacts = this.store.addressBook(this.bookQuery);
      if (this.bookQuery) this.text(panel, `Filter: ${safe(this.bookQuery)}`, C.gold, 1);
      if (!contacts.length)
        this.text(
          panel,
          "No saved contacts here yet. Find someone in People and save their key under a private name.",
          C.muted,
          1,
        );
      this.select(
        panel,
        [
          ...contacts.map((c) => ({
            name: safe(c.alias),
            description: `${safe(c.person.name)} · ${c.id.slice(0, 12)}…`,
            value: c.id,
          })),
          {
            name: "Filter contacts",
            description: "Find a private name, public name or key",
            value: "filter",
          },
          ...(this.bookQuery
            ? [{ name: "Show all contacts", description: "Clear the filter", value: "clear" }]
            : []),
          { name: "Find people", description: "Search the public directory", value: "search" },
          { name: "Back to desk", description: "Your profile and settings", value: "home" },
        ],
        (value) => {
          if (value === "filter") this.go("address-search");
          else if (value === "clear") {
            this.bookQuery = "";
            this.draw();
          } else if (value === "search" || value === "home") this.go(value);
          else {
            const saved = this.store.contact(value);
            if (saved) void this.openPerson(saved.person, "address-book", "saved");
          }
        },
      );
    } else if (this.page === "address-search") {
      this.text(panel, "FIND A SAVED CONTACT", C.mint, 1);
      this.entry(
        panel,
        "Private name, public name or key",
        (value) => {
          this.bookQuery = value;
          this.go("address-book");
        },
        this.bookQuery,
      );
    } else if (this.page === "contact-methods") {
      this.text(panel, `CONTACT ${safe(this.person!.name)}`, C.mint, 1);
      if (this.card?.warning) this.text(panel, this.card.warning, C.gold, 1);
      const methods = this.card?.methods ?? [];
      if (!methods.length)
        this.text(
          panel,
          "This person has not published a supported contact method here.",
          C.muted,
          1,
        );
      this.select(
        panel,
        [
          ...methods.map((m, i) => ({
            name: safe(m.title),
            description: safe(m.url),
            value: String(i),
          })),
          { name: "Back to card", description: "Keep reading", value: "back" },
        ],
        (value) => {
          if (value === "back") this.go("person");
          else {
            this.contactChoice = methods[Number(value)];
            this.go("contact-open");
          }
        },
      );
    } else if (this.page === "contact-open") {
      const method = this.contactChoice!;
      this.text(panel, `OPEN ${safe(method.title)}?`, C.gold, 1);
      this.text(panel, safe(method.url), C.ink, 1);
      this.text(
        panel,
        method.kind === "email"
          ? "Open your mail app to compose a message. Nothing is sent by Gike."
          : method.kind === "phone"
            ? "Hand this number to your phone app."
            : "Open this published link in your browser.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Open contact method",
            description: "Continue in your chosen app",
            value: "open",
          },
          { name: "Back to contact methods", description: "Stay here", value: "back" },
        ],
        (value) => {
          if (value === "back") this.go("contact-methods");
          else
            void this.work(async () => {
              await this.launchContact(method.url);
              this.status = "CONTACT METHOD OPENED  ·  Continue in your chosen app";
              this.page = "contact-methods";
            }, "contact-methods");
        },
      );
    } else if (this.page === "contact-save" || this.page === "contact-notes") {
      const p = this.person!,
        saved = this.store.contact(p.id),
        notes = this.page === "contact-notes";
      this.text(panel, notes ? "PRIVATE NOTES" : "SAVE A PRIVATE NAME", C.mint, 1);
      this.text(
        panel,
        `${safe(p.name)}\n${p.id}\nStored only on this device. Nothing is published or sent.`,
        C.muted,
        1,
      );
      this.entry(
        panel,
        notes ? "Private notes" : "What do you call this person?",
        (value) => {
          this.store.saveContact(
            p,
            notes ? saved!.alias : value,
            notes ? value : (saved?.notes ?? ""),
          );
          this.status = "CONTACT SAVED  ·  Private to this device; public follows unchanged";
          this.go("person");
        },
        notes ? (saved?.notes ?? "") : (saved?.alias ?? p.name),
      );
    } else if (this.page === "contact-remove") {
      this.text(panel, "REMOVE THIS SAVED CONTACT?", C.gold, 1);
      this.text(
        panel,
        "Removes the private name, notes and saved card from this address book.\nIt does not unfollow, notify or change the person's public profile.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          { name: "Keep contact", description: "Return to their card", value: "keep" },
          {
            name: "Remove local contact",
            description: "Forget this address-book entry",
            value: "remove",
          },
        ],
        (value) => {
          if (value === "remove") {
            this.store.forgetContact(this.person!.id);
            this.status = "SAVED CONTACT REMOVED  ·  Public relationships unchanged";
          }
          this.go("person");
        },
      );
    } else if (this.page === "contact-share") {
      const p = this.person!;
      this.text(panel, `SHARE ${safe(p.name)}`, C.mint, 1);
      this.text(panel, publicCardUrl(p.id), C.ink, 1);
      this.text(panel, `Pubky key\n${p.id}`, C.muted, 1);
      this.text(
        panel,
        "This is their existing public card. Your private name and notes are not included.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [{ name: "Back to card", description: "Keep browsing", value: "back" }],
        () => this.go("person"),
      );
    } else if (this.page === "confirm-follow") {
      const p = this.person!;
      this.text(panel, `${this.followIntent ? "FOLLOW" : "UNFOLLOW"} ${safe(p.name)}?`, C.gold, 1);
      this.text(
        panel,
        "This changes your public Pubky follow relationship.\nFirst use asks Passport for follow-list access only.\nNo profile or card-editing permission is requested.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: this.followIntent ? "Follow this person" : "Unfollow this person",
            description: "Save the standard Pubky record on your homeserver",
            value: "yes",
          },
          { name: "Cancel", description: "Keep the current relationship", value: "no" },
        ],
        (value) => {
          if (value === "no") return this.go("person");
          void this.work(async () => {
            if (!this.client.setFollowing)
              throw new Error("Following is unavailable in this client");
            const result = await this.client.setFollowing(p.id, this.followIntent);
            this.store.setIdentity(result.owner);
            if (result.changed)
              p.followers = Math.max(0, p.followers + (this.followIntent ? 1 : -1));
            p.relationship.following = this.followIntent;
            this.person = p;
            this.status = "SAVED TO YOUR HOMESERVER  ·  The public index may update shortly";
            this.page = "person";
          }, "person");
        },
      );
    } else if (this.page === "profile-identity") {
      this.text(panel, "YOUR PUBKY PROFILE", C.mint, 1);
      this.text(
        panel,
        "Use your existing Pubky identity to load its profile.\nNo separate Gike account or new contact-card format.\nCreate a new identity here with an invitation, or import recovery material.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Use my Pubky identity",
            description: "Authorize profile editing in Passport and load your existing data",
            value: "use",
          },
          {
            name: "Create or recover an identity here",
            description: "Native signup invitation or encrypted recovery file",
            value: "create",
          },
          { name: "Back to desk", description: "Keep browsing", value: "home" },
        ],
        (value) => {
          if (value === "home") this.go("home");
          else if (value === "create") void this.loadLocalIdentity();
          else
            void this.work(async () => {
              if (!this.profileClient.profileIdentity)
                throw new Error("Profile authorization unavailable");
              const key = await this.profileClient.profileIdentity();
              this.store.setIdentity(key);
              this.profile = await this.profiles.load(key);
              this.draft = profileDraft(this.profile);
              this.page = "profile";
            }, "profile-identity");
        },
      );
    } else if (this.page === "profile") {
      const d = this.draft,
        p = this.profile;
      if (!d || !p) {
        this.text(panel, "Choose My Pubky card from the desk to load your profile.", C.muted);
      } else {
        this.text(
          panel,
          p.documents[p.path] ? "YOUR EXISTING PUBKY PROFILE" : "CREATE YOUR PUBKY PROFILE",
          C.mint,
          1,
        );
        this.text(panel, p.owner, C.muted, 1);
        this.text(
          panel,
          "Edits are saved on this device. Review and Save publishes them.",
          C.muted,
          1,
        );
        this.text(
          panel,
          `${safe(d.name) || "Your name"}\n${safe(d.bio) || "Add a short bio"}`,
          C.ink,
          1,
        );
        if (p.legacy)
          this.text(
            panel,
            "Old Gike card found. Preserved for comparison; not used as your profile.",
            C.gold,
            1,
          );
        this.select(
          panel,
          [
            { name: "Name", description: safe(d.name) || "Required", value: "name" },
            { name: "Bio", description: safe(d.bio) || "Up to 160 characters", value: "bio" },
            { name: "Status", description: safe(d.status) || "Optional", value: "status" },
            {
              name: "Contact links",
              description: `${d.links.length} links · email, website and other contact methods`,
              value: "links",
            },
            {
              name: "Latest posts",
              description: d.showLatestPost ? "Shown on your card" : "Hidden on your card",
              value: "showLatestPost",
            },
            {
              name: "Profile tags",
              description: d.showTags ? "Shown on your card" : "Hidden on your card",
              value: "showTags",
            },
            { name: "Card position", description: d.cardPosition, value: "cardPosition" },
            {
              name: "Card background",
              description: d.cardBackgroundMode,
              value: "cardBackgroundMode",
            },
            ...(p.legacy
              ? [
                  {
                    name: "Review old Gike card",
                    description: "Compare the preserved prototype data",
                    value: "legacy",
                  },
                ]
              : []),
            {
              name: "Avatar image",
              description: this.uploads.some((u) => u.kind === "avatar")
                ? "New local image staged for review"
                : d.image
                  ? "Existing avatar; select to replace"
                  : "Choose a local image file",
              value: "avatar",
            },
            {
              name: "Background media",
              description: this.uploads.some((u) => u.kind === "background")
                ? "New local media staged for review"
                : "Choose a local image or video",
              value: "background",
            },
            {
              name: "Show donations",
              description: d.donateEnabled
                ? "Enabled on your public card"
                : "Disabled on your public card",
              value: "donateEnabled",
            },
            {
              name: "Bitcoin receive address",
              description: d.bitcoinAddress || "Optional public receiving address",
              value: "bitcoinAddress",
            },
            {
              name: "Review and save",
              description: "See the public changes before authorizing",
              value: "review",
            },
            {
              name: "Preview public card",
              description: "Read your published profile and contact methods here",
              value: "view",
            },
            {
              name: "Open web presentation",
              description: "Optional: view your card in mypubky",
              value: "web",
            },
            {
              name: "Reload saved profile",
              description: "Discard draft and read your homeserver again",
              value: "reload",
            },
            { name: "Back to desk", description: "Draft is saved on this device", value: "home" },
          ],
          (value) => {
            if (value === "home") this.go("home");
            else if (value === "reload") this.go("draft-discard");
            else if (value === "view") void this.openKey(p.owner, "profile");
            else if (value === "web")
              void this.work(async () => {
                await this.open(appUrl("card", p.owner));
              }, "profile");
            else if (value === "avatar" || value === "background") {
              this.mediaKind = value;
              void this.browse(this.picker.directory);
            } else if (value === "links") this.go("profile-links");
            else if (value === "legacy") this.go("profile-legacy");
            else if (value === "review") {
              try {
                prepareProfile(p, d);
                this.go("profile-review");
              } catch (e) {
                this.error(e);
              }
            } else if (
              value === "showLatestPost" ||
              value === "showTags" ||
              value === "donateEnabled"
            ) {
              d[value] = !d[value];
              this.draw();
            } else if (value === "cardPosition" || value === "cardBackgroundMode") {
              const choices =
                value === "cardPosition" ? ["left", "center", "right"] : ["dark", "blur", "clear"];
              d[value] = choices[(choices.indexOf(d[value].toLowerCase()) + 1) % choices.length]!;
              this.draw();
            } else {
              this.field = value;
              this.go("profile-field");
            }
          },
        );
      }
    } else if (this.page === "profile-field") {
      const d = this.draft!;
      this.text(panel, `EDIT ${this.field.toUpperCase()}`, C.mint, 1);
      if (this.field === "link-title") {
        this.entry(
          panel,
          "Link title, e.g. Email",
          (value) => {
            if (!value) throw new Error("Choose a title");
            this.linkTitle = value;
            this.field = "link-url";
            this.draw();
          },
          this.draft!.links[this.linkIndex]?.title ?? "",
        );
      } else if (this.field === "link-url") {
        this.entry(
          panel,
          "https://… or mailto:…",
          (value) => {
            const links = [...d.links],
              link = { title: this.linkTitle, url: value };
            if (this.linkIndex < 0) links.push(link);
            else links[this.linkIndex] = link;
            prepareProfile(this.profile!, { ...d, name: d.name || "New profile", links });
            d.links = links;
            this.go("profile-links");
          },
          d.links[this.linkIndex]?.url ?? "",
        );
      } else
        this.entry(
          panel,
          this.field,
          (value) => {
            (d as unknown as Record<string, unknown>)[this.field] = value;
            this.go("profile");
          },
          String(d[this.field as "name" | "bio" | "status"]),
          (value) => {
            (d as unknown as Record<string, unknown>)[this.field] = value;
            this.persistDraft();
          },
        );
    } else if (this.page === "profile-links") {
      const d = this.draft!;
      this.text(panel, "YOUR CONTACT LINKS", C.mint, 1);
      this.text(panel, "These links will be public when you save your profile.", C.muted, 1);
      this.select(
        panel,
        [
          ...d.links.flatMap((l, i) => [
            { name: safe(l.title), description: safe(l.url), value: `edit:${i}` },
            {
              name: `Remove ${safe(l.title)}`,
              description: "Remove from this draft",
              value: `remove:${i}`,
            },
          ]),
          {
            name: "Add contact link",
            description: "Email, website, phone or another contact URL",
            value: "add",
          },
          { name: "Back to profile", description: "Keep these draft links", value: "back" },
        ],
        (value) => {
          if (value === "back") this.go("profile");
          else if (value.startsWith("remove:")) {
            d.links.splice(Number(value.slice(7)), 1);
            this.draw();
          } else {
            this.linkIndex = value === "add" ? -1 : Number(value.slice(5));
            this.field = "link-title";
            this.go("profile-field");
          }
        },
      );
    } else if (this.page === "profile-legacy") {
      this.text(panel, "PRESERVED OLD GIKE CARD", C.gold, 1);
      this.text(
        panel,
        "This is separate from your Pubky profile. A local backup is kept.\nNothing here is automatically published or deleted.",
        C.muted,
        1,
      );
      for (const [key, value] of Object.entries(this.profile!.legacy!))
        this.text(
          panel,
          `${safe(key)}: ${safe(typeof value === "string" ? value : JSON.stringify(value))}`,
          C.ink,
        );
      this.select(
        panel,
        [
          {
            name: "Back to profile",
            description: "Keep editing your existing Pubky data",
            value: "back",
          },
          {
            name: "Archive obsolete Gike card",
            description: "Review removal of the old public copy; keep a local backup",
            value: "archive",
          },
        ],
        (value) => this.go(value === "back" ? "profile" : "profile-archive"),
      );
    } else if (this.page === "profile-archive") {
      this.text(panel, "ARCHIVE THE OLD GIKE CARD?", C.gold, 1);
      this.text(
        panel,
        "This removes only the obsolete public Gike card.\nYour existing Pubky profile, mypubky card and follows stay as they are.\nA local backup keeps the old category, location and office-hours text.\nThe public deletion cannot be undone from this screen.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Keep the old card",
            description: "Return without deleting anything",
            value: "keep",
          },
          {
            name: "Back up and remove the old public card",
            description: "Passport will request access to that file only",
            value: "archive",
          },
        ],
        (value) => {
          if (value === "keep") return this.go("profile-legacy");
          void this.work(async () => {
            if (!this.profileClient.archiveLegacy) throw new Error("Archiving unavailable");
            this.store.backupProfile(this.profile);
            await this.profileClient.archiveLegacy(this.profile!);
            this.status =
              "OLD CARD ARCHIVED  ·  Local backup kept; your Pubky profile is unchanged";
            this.page = "profile";
          }, "profile");
        },
      );
    } else if (this.page === "profile-review") {
      const p = this.profile!,
        d = this.draft!;
      this.text(panel, "REVIEW YOUR PUBLIC PROFILE", C.gold, 1);
      this.text(
        panel,
        `${safe(d.name)}\n${safe(d.bio)}\nStatus: ${safe(d.status) || "None"}`,
        C.ink,
        1,
      );
      for (const l of d.links) this.text(panel, `${safe(l.title)}  ${safe(l.url)}`, C.muted);
      for (const upload of this.uploads)
        this.text(
          panel,
          `${upload.kind.toUpperCase()}: ${safe(upload.filename)} · ${upload.bytes.length} bytes will be published`,
          C.gold,
        );
      this.text(
        panel,
        d.donateEnabled
          ? `Public receiving address: ${safe(d.bitcoinAddress) || "None"}`
          : "Donations hidden on card; existing Paykit endpoints may still be used by other apps.",
        C.gold,
        1,
      );
      this.text(
        panel,
        `\nPosts: ${d.showLatestPost ? "shown" : "hidden"} · Tags: ${d.showTags ? "shown" : "hidden"}\nCard: ${d.cardPosition} · ${d.cardBackgroundMode}\nUnchanged media and payment settings are preserved.`,
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Save public profile",
            description: "Back up the current data locally, then save to your homeserver",
            value: "save",
          },
          { name: "Keep editing", description: "Return to your draft", value: "back" },
        ],
        (value) => {
          if (value === "back") return this.go("profile");
          void this.work(async () => {
            if (
              this.draftConflict ||
              this.store.draftRevision(p.owner) !== this.draftRecordVersion
            ) {
              this.draftConflict = true;
              throw new Error(
                "Local draft changed in another client. Reload the draft before publishing.",
              );
            }
            if (!this.profileClient.saveProfile) throw new Error("Profile editing unavailable");
            this.store.backupProfile(p);
            const owner = await this.profileClient.saveProfile(
              p,
              d,
              this.uploads,
              this.operation?.signal,
            );
            this.uploads = [];
            this.store.setIdentity(owner);
            this.status =
              "PROFILE SAVED  ·  Your homeserver acknowledged the changes. Search may take time to update.";
            this.page = "profile";
          }, "profile");
        },
      );
    } else if (this.page === "media-file") {
      this.text(panel, `CHOOSE ${this.mediaKind.toUpperCase()} FILE`, C.mint, 1);
      this.text(
        panel,
        "Enter a local path. Images: PNG, JPEG, GIF, WebP, AVIF.\nBackgrounds also accept video. Maximum 10 MiB.\nThe file is staged locally and only uploaded after review and Save.\nEnter - to remove the current image/background reference.",
        C.muted,
        1,
      );
      this.entry(panel, "Local file path (or - to clear)", (value) => {
        if (value === "-") {
          this.uploads = this.uploads.filter((u) => u.kind !== this.mediaKind);
          if (this.mediaKind === "avatar") this.draft!.image = "";
          else {
            this.draft!.backgroundId = "";
            this.draft!.backgroundUrl = "";
            this.draft!.backgroundType = "image";
          }
          this.go("profile");
          return;
        }
        void this.stageMedia(value);
      });
    } else if (this.page === "file-picker") {
      this.text(panel, `CHOOSE ${this.mediaKind.toUpperCase()} FILE`, C.mint, 1);
      this.text(panel, safe(this.picker.directory), C.muted, 1);
      this.text(
        panel,
        "Folders first · Only supported media shown · Nothing is uploaded until Save",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          { name: "↑ Parent folder", description: this.picker.parent, value: "parent" },
          { name: "Enter file path", description: "Type or paste a path instead", value: "manual" },
          ...this.picker.entries.map((e, i) => ({
            name: `${e.directory ? "▸ " : ""}${safe(e.name)}`,
            description: e.directory ? "Open folder" : "Stage this file locally",
            value: String(i),
          })),
          { name: "Cancel", description: "Return to the profile draft", value: "cancel" },
        ],
        (value) => {
          if (value === "parent") void this.browse(this.picker.parent);
          else if (value === "manual") this.go("media-file");
          else if (value === "cancel") this.go("profile");
          else {
            const e = this.picker.entries[Number(value)]!;
            if (e.directory) void this.browse(e.path);
            else void this.stageMedia(e.path);
          }
        },
      );
    } else if (this.page === "draft-conflict") {
      this.text(panel, "DRAFT CHANGED IN ANOTHER CLIENT", C.gold, 1);
      this.text(
        panel,
        "Your in-memory edits were kept. Nothing was published.\nChoose which draft to continue with before saving.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Keep my in-memory edits",
            description: "Return without overwriting the newer saved draft",
            value: "keep",
          },
          {
            name: "Load the newer saved draft",
            description: "Replace these in-memory edits with the other client's saved changes",
            value: "load",
          },
          {
            name: "Save my draft over the newer draft",
            description: "Replace the local draft only; public data stays unchanged",
            value: "replace",
          },
        ],
        (value) => {
          if (value === "load") void this.loadProfile(false, true);
          else if (value === "replace") {
            try {
              this.store.saveProfileDraft(
                this.profile!,
                this.draft!,
                this.uploads,
                this.store.draftRevision(this.profile!.owner),
              );
              this.draftRecordVersion = this.store.draftRevision(this.profile!.owner);
              this.draftConflict = false;
              this.lastDraft = "";
              this.go("profile");
            } catch (error) {
              this.error(error);
            }
          } else this.go("profile");
        },
      );
    } else if (this.page === "draft-discard") {
      this.text(panel, "DISCARD THIS LOCAL DRAFT?", C.gold, 1);
      this.text(
        panel,
        "This removes unsaved edits and staged media from this device.\nYour published profile will be reloaded without changing it.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          { name: "Keep editing", description: "Keep the saved draft", value: "keep" },
          {
            name: "Discard draft and reload",
            description: "Read the latest published profile",
            value: "discard",
          },
        ],
        (value) => {
          if (value === "keep") this.go("profile");
          else void this.loadProfile(true);
        },
      );
    } else if (this.page === "identity-local") {
      this.text(panel, "IDENTITY ON THIS DEVICE", C.mint, 1);
      this.text(
        panel,
        this.localOwner
          ? `Local identity: ${this.localOwner}\nRoot key protected by the OS credential store. Actions can be approved here.`
          : "Optional local-key mode keeps the root key in your OS credential store.\nYour Passport identity is not copied or replaced automatically.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          ...(!this.store.identity()
            ? [
                {
                  name: "Create with signup invitation",
                  description: "Paste the homeserver's official direct_signup link",
                  value: "create",
                },
              ]
            : []),
          {
            name: "Import encrypted recovery file",
            description: "Use your existing identity; passphrase stays hidden",
            value: "import",
          },
          ...(this.localOwner
            ? [
                {
                  name: "Export encrypted recovery file",
                  description: "Create a passphrase-protected SDK recovery file",
                  value: "export",
                },
              ]
            : []),
          {
            name: "Edit my profile",
            description: this.localOwner
              ? "Use this local identity and edit its existing card"
              : "Return to your existing card",
            value: "profile",
          },
          {
            name: "Passport identity controls",
            description: "Optional external signer and provider recovery",
            value: "passport",
          },
          { name: "Back to settings", description: "Keep browsing", value: "settings" },
        ],
        (value) => {
          if (value === "create") this.go("identity-invite");
          else if (value === "import") this.go("identity-import-file");
          else if (value === "export") this.go("identity-export-file");
          else if (value === "profile") {
            if (this.localOwner) this.store.setIdentity(this.localOwner);
            void this.loadProfile(true);
          } else if (value === "passport")
            void this.work(async () => {
              await this.open(appUrl("identity"));
            }, "identity-local");
          else this.go("settings");
        },
      );
    } else if (this.page === "identity-invite") {
      this.text(panel, "CREATE A PUBKY IDENTITY", C.mint, 1);
      this.text(
        panel,
        "Paste the official signup invitation from your homeserver provider.\nProvider signup restrictions still apply; Gike does not bypass them.",
        C.muted,
        1,
      );
      this.entry(panel, "pubkyauth://direct_signup…", (value) => {
        const invite = DirectSignupDeepLink.parse(value);
        try {
          this.inviteHost = invite.homeserver.z32();
          this.invitation = value;
        } finally {
          invite.free();
        }
        this.go("identity-create-review");
      });
    } else if (this.page === "identity-create-review") {
      this.text(panel, "CREATE ON THIS HOMESERVER?", C.gold, 1);
      this.text(panel, this.inviteHost, C.ink, 1);
      this.text(
        panel,
        "Creates a Pubky identity and registers it with this provider.\nThe root key is saved in OS secure storage before registration.\nNo profile or contact details are published until you edit and save them.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Create identity here",
            description: "Use this signup invitation",
            value: "create",
          },
          { name: "Cancel", description: "Keep browsing", value: "cancel" },
        ],
        (value) => {
          if (value === "cancel") return this.go("identity-local");
          void this.work(async () => {
            let owner: string;
            try {
              owner = await this.localIdentity.register(this.invitation);
            } catch (error) {
              this.localOwner = await this.localIdentity.owner();
              throw error;
            }
            this.invitation = "";
            this.store.setIdentity(owner);
            this.localOwner = owner;
            if (this.setupActive) {
              await this.finishSetup(owner);
              return;
            }
            this.profile = await this.profiles.load(owner);
            this.draft = profileDraft(this.profile);
            this.page = "profile";
            this.status =
              "IDENTITY CREATED  ·  Set up your profile and export an encrypted recovery file";
          }, "identity-local");
        },
      );
    } else if (this.page === "identity-import-file" || this.page === "identity-export-file") {
      const importing = this.page === "identity-import-file";
      this.text(
        panel,
        importing ? "IMPORT ENCRYPTED RECOVERY FILE" : "EXPORT ENCRYPTED RECOVERY FILE",
        C.mint,
        1,
      );
      this.text(
        panel,
        importing
          ? "Import the SDK recovery file for your existing Pubky identity.\nA different key cannot replace the identity already saved in this profile."
          : "Choose a new filename. Existing files are never overwritten.\nYou will choose and confirm a passphrase of at least 12 characters.",
        C.muted,
        1,
      );
      this.entry(panel, "Recovery filename", (value) => {
        this.nativeFile = value;
        this.secretValue = "";
        this.go(importing ? "identity-import-pass" : "identity-export-pass");
      });
    } else if (
      this.page === "identity-import-pass" ||
      this.page === "identity-export-pass" ||
      this.page === "identity-export-confirm"
    ) {
      const importing = this.page === "identity-import-pass",
        confirming = this.page === "identity-export-confirm";
      this.text(
        panel,
        importing
          ? "UNLOCK RECOVERY FILE"
          : confirming
            ? "CONFIRM RECOVERY PASSPHRASE"
            : "CHOOSE RECOVERY PASSPHRASE",
        C.mint,
        1,
      );
      this.secretEntry(panel, (value) => {
        if (importing)
          void this.work(async () => {
            const owner = await this.localIdentity.importRecovery(this.nativeFile, value);
            this.store.setIdentity(owner);
            this.localOwner = owner;
            if (this.setupActive) {
              await this.finishSetup(owner);
              return;
            }
            this.page = "identity-local";
            this.status = "IDENTITY IMPORTED  ·  Your Pubky actions can be approved locally";
          }, "identity-local");
        else if (!confirming) {
          if (value.length < 12) {
            this.status = "Use at least 12 characters";
            this.draw();
            return;
          }
          this.recoveryPassword = value;
          this.go("identity-export-confirm");
        } else {
          const password = this.recoveryPassword;
          this.recoveryPassword = "";
          if (value !== password) {
            this.status = "Passphrases did not match. Start export again.";
            this.go("identity-local");
            return;
          }
          void this.work(async () => {
            await this.localIdentity.exportRecovery(this.nativeFile, password);
            this.page = "identity-local";
            this.status = "ENCRYPTED RECOVERY FILE EXPORTED";
          }, "identity-local");
        }
      });
    } else if (this.page === "backup") {
      this.text(panel, "PUBKY DATA BACKUP AND RESTORE", C.mint, 1);
      this.text(
        panel,
        "Public backups need no authorization. Full backups include private storage\nand request read-only access. Archives copy raw storage bytes as stored;\nidentity recovery files are exported separately. Nothing runs automatically.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Back up my published data",
            description: "Read public homeserver files into a new local directory",
            value: "backup",
          },
          {
            name: "Back up all data, including private storage",
            description: "Scoped read approval; raw files saved locally",
            value: "all",
          },
          {
            name: "Restore backed-up data",
            description: "Verify files, then restore to the same identity",
            value: "restore",
          },
          {
            name: "Identity recovery file",
            description: "Native encrypted key import and export",
            value: "identity",
          },
          { name: "Back to desk", description: "Keep browsing", value: "home" },
        ],
        (value) => {
          if (value === "backup" || value === "all") {
            this.backupPrivate = value === "all";
            this.go("backup-directory");
          } else if (value === "restore") this.go("restore-directory");
          else if (value === "identity") void this.loadLocalIdentity();
          else this.go("home");
        },
      );
    } else if (this.page === "backup-directory" || this.page === "restore-directory") {
      const restoring = this.page === "restore-directory";
      this.text(panel, restoring ? "CHOOSE DATA BACKUP" : "CHOOSE NEW BACKUP DIRECTORY", C.mint, 1);
      this.entry(panel, "Local directory path", (value) => {
        this.nativeFile = value;
        this.backupPassword = "";
        if (restoring) void this.reviewBackup();
        else {
          if (!this.store.identity()) throw new Error("Choose your Pubky identity first");
          this.backupConfirmation = "";
          this.go("backup-pass");
        }
      });
    } else if (
      this.page === "backup-pass" ||
      this.page === "backup-confirm" ||
      this.page === "restore-pass"
    ) {
      const restoring = this.page === "restore-pass",
        confirming = this.page === "backup-confirm";
      this.text(
        panel,
        restoring
          ? "UNLOCK ENCRYPTED BACKUP"
          : confirming
            ? "CONFIRM BACKUP PASSPHRASE"
            : "ENCRYPT YOUR DATA BACKUP",
        C.mint,
        1,
      );
      this.text(
        panel,
        restoring
          ? "Files and paths are decrypted locally and checked before any restore approval."
          : "Use at least 12 characters. This passphrase is never saved or sent to your homeserver.",
        C.muted,
        1,
      );
      this.secretEntry(panel, (value) => {
        if (restoring) {
          this.backupPassword = value;
          void this.reviewBackup();
        } else if (!confirming) {
          if (value.length < 12) {
            this.status = "Use at least 12 characters";
            this.draw();
            return;
          }
          this.backupConfirmation = value;
          this.go("backup-confirm");
        } else {
          if (value !== this.backupConfirmation) {
            this.backupConfirmation = "";
            this.status = "Passphrases did not match; try again";
            this.go("backup-pass");
            return;
          }
          this.backupPassword = value;
          this.backupConfirmation = "";
          this.go("backup-review");
        }
      });
    } else if (this.page === "backup-review" || this.page === "restore-review") {
      const restoring = this.page === "restore-review";
      this.text(
        panel,
        restoring
          ? "RESTORE THESE FILES?"
          : this.backupPrivate
            ? "BACK UP PUBLIC AND PRIVATE STORAGE?"
            : "BACK UP YOUR PUBLISHED DATA?",
        C.gold,
        1,
      );
      this.text(panel, `${this.store.identity()}\n${safe(this.nativeFile)}`, C.ink, 1);
      if (restoring && !this.backupPassword)
        this.text(
          panel,
          "Legacy unencrypted archive: verify its source before restoring.",
          C.gold,
          1,
        );
      this.text(
        panel,
        restoring
          ? `${this.backupManifest!.entries.length} files passed integrity checks. Matching paths will be overwritten.\nOther files are kept. A failed restore can partially complete.\n${this.backupManifest!.format === "pubky-data-backup.v1" ? "This backup includes private storage and requests full storage write access." : "This restore requests write access to public storage only."}`
          : `Reads ${this.backupPrivate ? "public and private storage" : "public files only"}, up to 5000 files / 250 MiB / 10 MiB each.\nManifest and files will be encrypted with your passphrase before writing.\nInterrupted backups have no completed manifest and cannot be restored.`,
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: restoring ? "Restore these files" : "Create data backup",
            description: "Run the reviewed operation",
            value: "run",
          },
          { name: "Cancel", description: "Keep current data", value: "cancel" },
        ],
        (value) => {
          if (value === "cancel") {
            this.backupPassword = "";
            return this.go("backup");
          }
          void this.work(async () => {
            if (restoring) {
              if (!this.backupClient.restorePublic) throw new Error("Restore unavailable");
              const count = await this.backupClient.restorePublic(
                this.nativeFile,
                this.backupManifest!,
                this.backupPassword ? { passphrase: this.backupPassword } : undefined,
                this.operation?.signal,
              );
              this.status = `RESTORE COMPLETE  ·  ${count} files acknowledged`;
            } else {
              const progress = (count: number) => {
                this.status = `BACKING UP  ·  ${count} files`;
                this.draw();
              };
              const manifest = this.backupPrivate
                ? await this.backupClient.backupAll!(
                    this.nativeFile,
                    progress,
                    { passphrase: this.backupPassword },
                    this.operation?.signal,
                  )
                : await backupPublic(
                    this.store.identity()!,
                    this.nativeFile,
                    progress,
                    undefined,
                    this.operation?.signal,
                    { passphrase: this.backupPassword },
                  );
              this.status = `BACKUP COMPLETE  ·  ${manifest.entries.length} files`;
            }
            this.backupPassword = "";
            this.page = "backup";
          }, "backup").finally(() => {
            this.backupPassword = "";
          });
        },
      );
    } else if (this.page === "auth") {
      this.text(panel, "AUTHORIZE YOUR PUBKY ACTION", C.mint, 1);
      this.text(
        panel,
        "Approve the action you chose in your signer, then return here.\n" +
          this.permissionSummary(),
        C.muted,
        1,
      );
      this.text(panel, this.authUrl, C.ink, 1);
      this.text(panel, "Esc cancel · Ctrl+C quit", C.gold);
    } else if (this.page === "access-renew") {
      this.text(panel, "RENEW ACTION PERMISSIONS", C.mint, 1);
      this.text(
        panel,
        "Choose only the action whose access expired or was revoked.\nGike forgets that scoped grant; your identity and drafts stay.\nRetry the action afterward to approve its permissions again.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Posting access",
            description: "Keep submitted messages; retry their saved destinations",
            value: "post",
          },
          {
            name: "Profile editing access",
            description: "Keep your existing local profile draft",
            value: "profile",
          },
          {
            name: "Following access",
            description: "Keep your public follow list",
            value: "follow",
          },
          { name: "Back to settings", description: "Keep all saved access", value: "back" },
        ],
        (value) => {
          if (value === "back") return this.go("settings");
          void this.work(async () => {
            await (
              value === "post"
                ? this.postClient
                : value === "profile"
                  ? this.profileClient
                  : this.client
            ).logout();
            this.status = "ACCESS RESET · Retry your action to approve it again; drafts are kept";
            this.page = value === "post" ? "posts" : "settings";
          }, "access-renew");
        },
      );
    } else if (this.page === "settings") {
      this.text(panel, "SETTINGS  /  PUBKY IDENTITY", C.mint, 1);
      const key = this.store.identity();
      this.text(
        panel,
        key
          ? `Saved Pubky identity:\n${safe(key)}`
          : "Browsing publicly. No Pubky identity is needed to read profiles.",
        C.muted,
        1,
      );
      this.text(
        panel,
        "Pubky requests approval when you follow or save profile changes.\nSaved access is restored only when an action needs it.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Guided setup",
            description: "Connect an existing identity and see your next steps",
            value: "setup",
          },
          {
            name: "Identity and encrypted recovery",
            description: "Create, import and export a local identity here",
            value: "identity",
          },
          {
            name: "Approve another Pubky app",
            description: "Review scopes and approve locally or with Passport",
            value: "approve",
          },
          {
            name: "Renew action permissions",
            description: "Recover expired posting, profile or follow access; keep drafts",
            value: "access-renew",
          },
          {
            name: "Forget saved Pubky access",
            description: "Revoke this client's authorization and clear its saved identity",
            value: "signout",
          },
          { name: "Back to desk", description: "Return home", value: "home" },
        ],
        (value) => {
          if (value === "setup") {
            this.setupActive = true;
            if (this.store.identity())
              void this.work(() => this.finishSetup(this.store.identity()!), "setup-ready");
            else this.go("welcome");
          } else if (value === "identity") void this.loadLocalIdentity();
          else this.go(value as Page);
        },
      );
    } else if (this.page === "approve") {
      this.text(panel, "USE PASSPORT FOR AN APP'S SIGN-IN", C.mint, 1);
      this.text(
        panel,
        "Open the app's sign-in screen and copy its pubkyauth:// link.\nReview its scopes here, then approve with a local identity or Passport.\nGike does not receive or share that app's session.",
        C.muted,
        1,
      );
      this.entry(panel, "pubkyauth://…", (value) => {
        passportUrl(value);
        this.approval = value;
        this.appRequest = undefined;
        try {
          const request = SigninGrantDeepLink.parse(value);
          try {
            if (request.approvalFormat === "signedApprovalV1")
              this.appRequest = { caps: request.capabilities, client: request.clientId };
          } finally {
            request.free();
          }
        } catch {}
        void this.work(async () => {
          this.localOwner = await this.localIdentity.owner();
          this.page = "approve-review";
        }, "approve");
      });
    } else if (this.page === "approve-review") {
      const request = new URL(this.approval);
      this.text(panel, "REVIEW THIS APP REQUEST", C.gold, 1);
      this.text(
        panel,
        `App: ${safe(this.appRequest?.client ?? "External signer request")}\nRequested access: ${safe(this.appRequest?.caps ?? request.searchParams.get("caps") ?? "Identity only")}\nOnly continue for an app you opened and trust.`,
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          ...(this.localOwner && this.appRequest
            ? [
                {
                  name: "Approve here with my local identity",
                  description: this.localOwner,
                  value: "local",
                },
              ]
            : []),
          {
            name: "Continue in Passport",
            description: "Open this sign-in request in your browser",
            value: "yes",
          },
          { name: "Cancel", description: "Return to your desk", value: "no" },
        ],
        (value) => {
          if (value === "no") return this.go("home");
          if (value === "local") {
            const reviewed = this.appRequest!;
            void this.work(async () => {
              await this.localIdentity.approveRequest(
                this.approval,
                reviewed.caps,
                reviewed.client,
              );
              this.approval = "";
              this.page = "home";
              this.status = "APP REQUEST APPROVED  ·  Return to the requesting app";
            });
            return;
          }
          void this.work(async () => {
            await this.open(passportUrl(this.approval));
            this.page = "home";
            this.status = "Continue in Passport, then return to the app you were signing into";
          });
        },
      );
    } else if (this.page === "export") {
      this.text(panel, "YOUR OLD LOCAL DATA IS STILL HERE", C.mint, 1);
      this.text(
        panel,
        "Export profile snapshots, prototype drafts, contacts and recovery history.\nThe file is private but not encrypted. Nothing remote is changed.",
        C.muted,
        1,
      );
      this.entry(panel, "Export filename", (path) => {
        void this.work(async () => {
          await this.store.exportLocal(path);
          this.status = "EXPORTED  ·  Keep the file somewhere private";
          this.page = "home";
        });
      });
    } else {
      this.text(panel, "FORGET SAVED PUBKY ACCESS?", C.gold, 1);
      this.text(
        panel,
        "Revoke saved scoped authorizations and forget the selected identity.\nA local root key, if imported/created, stays in OS secure storage.\nYour public profile, follows and other apps are unchanged.",
        C.muted,
        1,
      );
      this.select(
        panel,
        [
          {
            name: "Forget saved access",
            description: "Pubky can ask for approval again when needed",
            value: "yes",
          },
          { name: "Keep saved access", description: "Return to your desk", value: "no" },
        ],
        (value) => {
          if (value === "no") return this.go("home");
          void this.work(async () => {
            await this.client.logout();
            await this.profileClient.logout();
            await this.backupClient.logout();
            await this.postClient.logout();
            this.store.clearIdentity();
            this.profile = undefined;
            this.draft = undefined;
            this.person = undefined;
            this.card = undefined;
            this.peoplePage = { people: [], skip: 0, more: false, cached: false };
            this.status = "PUBKY ACCESS FORGOTTEN  ·  Public browsing remains available";
            this.page = "home";
          });
        },
      );
    }
    this.text(
      root,
      (this.busy ? ["◐ ", "◓ ", "◑ ", "◒ "][this.spin % 4] : "") + safe(this.status),
      C.gold,
    );
    this.text(
      root,
      "↑ ↓ choose  Enter open  Esc back/cancel  1 People  2 Contacts  3 Profile  4 Settings  5 Posts  q Quit",
      C.muted,
    );
    if (!this.busy && !process.env.GIKE_REDUCED_MOTION && !process.env.NO_COLOR) {
      let frame = 0;
      panel.opacity = 0.25;
      this.timer = setInterval(() => {
        panel.opacity = 1 - 0.75 * (1 - ++frame / 12) ** 3;
        if (frame >= 12) clearInterval(this.timer);
      }, 35);
    }
  }
  dispose() {
    this.persistDraft();
    this.stopped = true;
    this.operation?.abort();
    clearInterval(this.workTimer);
    this.abort.abort();
    this.client.cancelAuthentication();
    this.profileClient.cancelAuthentication();
    this.backupClient.cancelAuthentication();
    this.postClient.cancelAuthentication();
    this.secretValue = "";
    this.recoveryPassword = "";
    this.backupPassword = "";
    this.backupConfirmation = "";
    this.renderer.keyInput.off("paste", this.paste);
    clearInterval(this.timer);
    this.renderer.keyInput.off("keypress", this.key);
    this.renderer.off("resize", this.resize);
  }
  async close() {
    await this.task;
    this.persistDraft();
    this.uploads = [];
    await this.client.close();
    await this.profileClient.close();
    await this.backupClient.close();
    await this.postClient.close();
  }
}
export async function runTui(
  initialPage?:
    | "home"
    | "people"
    | "profile"
    | "address-book"
    | "identity-local"
    | "backup"
    | "posts"
    | "welcome",
) {
  const store = new Store();
  const renderer = await createCliRenderer({ exitOnCtrlC: false, backgroundColor: C.bg });
  const ui = new GikeTui(
    renderer,
    store,
    undefined,
    openBrowser,
    undefined,
    initialPage ?? (store.identity() || store.setupComplete() ? "people" : "welcome"),
  );
  void ui.initialize();
  try {
    await renderer.closed;
  } finally {
    ui.dispose();
    await ui.close();
    store.close();
  }
}
