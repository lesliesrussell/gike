import { postRevision, type PostDraft } from "./posts";
import { draftRevision, DraftConflictError } from "./draft-state";
import { Database } from "bun:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { normalizeKey } from "./network";
import { safe } from "./apps";
import type { ProfileSnapshot, ProfileDraft } from "./profile";
import type { MediaUpload } from "./media";
import type { Person } from "./people";

export interface SavedContact {
  id: string;
  alias: string;
  notes: string;
  person: Person;
  updatedAt: number;
}

export class Store {
  private db: Database;
  constructor(directory = process.env.GIKE_DATA_DIR ?? join(homedir(), ".local", "share", "gike")) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const path = join(directory, "gike.sqlite");
    this.db = new Database(path, { create: true });
    chmodSync(path, 0o600);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS contacts (key TEXT PRIMARY KEY, alias TEXT NOT NULL, notes TEXT NOT NULL, card TEXT NOT NULL, fetchedAt TEXT NOT NULL);`);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS address_book (id TEXT PRIMARY KEY, alias TEXT NOT NULL, notes TEXT NOT NULL, person TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS profile_drafts (owner TEXT PRIMARY KEY, data TEXT NOT NULL)",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS draft_media (owner TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, metadata TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(owner,kind))",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS post_drafts (owner TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner,id))",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS people_cache (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)",
    );
  }
  close() {
    this.db.close();
  }
  identity(): string | null {
    const row = this.db
      .query<{ value: string }, []>("SELECT value FROM state WHERE key='identity'")
      .get();
    if (!row) return null;
    const value = JSON.parse(row.value);
    return typeof value === "string" ? value : null;
  }
  setupComplete() {
    return !!this.db.query("SELECT 1 FROM state WHERE key='setup-complete'").get();
  }
  completeSetup() {
    this.db.query("INSERT OR REPLACE INTO state VALUES ('setup-complete','true')").run();
  }
  setIdentity(key: string) {
    this.db.query("INSERT OR REPLACE INTO state VALUES ('identity', ?)").run(JSON.stringify(key));
  }
  saveProfileDraft(
    snapshot: ProfileSnapshot,
    draft: ProfileDraft,
    uploads: MediaUpload[],
    expectedRevision?: string | null,
  ) {
    const owner = normalizeKey(snapshot.owner);
    this.db.transaction(() => {
      if (expectedRevision !== undefined && this.draftRevision(owner) !== expectedRevision)
        throw new DraftConflictError();
      this.db
        .query("INSERT OR REPLACE INTO profile_drafts VALUES (?, ?)")
        .run(owner, JSON.stringify({ version: 1, snapshot, draft }));
      for (const upload of uploads) {
        const metadata = JSON.stringify({ filename: upload.filename, type: upload.type });
        const existing = this.db
          .query<{ path: string }, [string, string]>(
            "SELECT path FROM draft_media WHERE owner=? AND kind=?",
          )
          .get(owner, upload.kind);
        if (existing?.path === upload.path)
          this.db
            .query("UPDATE draft_media SET metadata=? WHERE owner=? AND kind=?")
            .run(metadata, owner, upload.kind);
        else
          this.db
            .query("INSERT OR REPLACE INTO draft_media VALUES (?, ?, ?, ?, ?)")
            .run(owner, upload.kind, upload.path, metadata, upload.bytes);
      }
      for (const kind of ["avatar", "background"])
        if (!uploads.some((u) => u.kind === kind))
          this.db.query("DELETE FROM draft_media WHERE owner=? AND kind=?").run(owner, kind);
    })();
  }
  draftRevision(owner: string): string | null {
    const row = this.db
      .query<{ data: string }, [string]>("SELECT data FROM profile_drafts WHERE owner=?")
      .get(owner);
    if (!row) return null;
    const value = JSON.parse(row.data);
    const media = this.db
      .query<
        { kind: MediaUpload["kind"]; path: MediaUpload["path"]; metadata: string; size: number },
        [string]
      >(
        "SELECT kind,path,metadata,length(bytes) AS size FROM draft_media WHERE owner=? ORDER BY kind",
      )
      .all(owner)
      .map((u) => ({ kind: u.kind, path: u.path, size: u.size, ...JSON.parse(u.metadata) }));
    return draftRevision(value.snapshot, value.draft, media);
  }
  profileDraft(owner: string): {
    snapshot: ProfileSnapshot;
    draft: ProfileDraft;
    uploads: MediaUpload[];
    revision: string;
  } | null {
    owner = normalizeKey(owner);
    const row = this.db
      .query<{ data: string }, [string]>("SELECT data FROM profile_drafts WHERE owner=?")
      .get(owner);
    if (!row) return null;
    const value = JSON.parse(row.data);
    if (
      value.version !== 1 ||
      value.snapshot?.owner !== owner ||
      !value.draft ||
      typeof value.draft.name !== "string" ||
      !Array.isArray(value.draft.links)
    )
      throw new Error("Saved draft is invalid; your published profile was not changed");
    const media = this.db
      .query<
        {
          kind: "avatar" | "background";
          path: MediaUpload["path"];
          metadata: string;
          bytes: Uint8Array;
        },
        [string]
      >("SELECT * FROM draft_media WHERE owner=? ORDER BY kind")
      .all(owner);
    return {
      ...value,
      revision: this.draftRevision(owner)!,
      uploads: media.map((u) => ({
        kind: u.kind,
        path: u.path,
        bytes: new Uint8Array(u.bytes),
        ...JSON.parse(u.metadata),
      })),
    };
  }
  clearProfileDraft(owner: string, expectedRevision?: string | null) {
    this.db.transaction(() => {
      if (expectedRevision !== undefined && this.draftRevision(owner) !== expectedRevision)
        throw new DraftConflictError();
      this.db.query("DELETE FROM profile_drafts WHERE owner=?").run(owner);
      this.db.query("DELETE FROM draft_media WHERE owner=?").run(owner);
    })();
  }
  postDraft(owner: string, id: string): PostDraft | null {
    const row = this.db
      .query<{ data: string }, [string, string]>(
        "SELECT data FROM post_drafts WHERE owner=? AND id=?",
      )
      .get(normalizeKey(owner), id);
    return row ? JSON.parse(row.data) : null;
  }
  postDrafts(owner: string): PostDraft[] {
    return this.db
      .query<{ data: string }, [string]>(
        "SELECT data FROM post_drafts WHERE owner=? ORDER BY id DESC LIMIT 200",
      )
      .all(normalizeKey(owner))
      .map((row) => JSON.parse(row.data));
  }
  savePostDraft(post: PostDraft, expected: string | null, state?: PostDraft["state"]) {
    this.db.transaction(() => {
      const current = this.postDraft(post.owner, post.id);
      if ((current?.revision ?? null) !== expected || (state && current?.state !== state))
        throw new DraftConflictError();
      if (
        current &&
        current.state !== "draft" &&
        (current.content !== post.content || post.state === "draft")
      )
        throw new Error("Submitted post content is immutable");
      if (postRevision(post) !== post.revision) throw new Error("Invalid post revision");
      this.db
        .query("INSERT OR REPLACE INTO post_drafts VALUES (?,?,?)")
        .run(post.owner, post.id, JSON.stringify(post));
    })();
  }
  deletePostDraft(owner: string, id: string, expected: string) {
    this.db.transaction(() => {
      const post = this.postDraft(owner, id);
      if (post?.revision !== expected) throw new DraftConflictError();
      if (post.state !== "draft") throw new Error("Submitted post cannot be discarded");
      this.db.query("DELETE FROM post_drafts WHERE owner=? AND id=?").run(owner, id);
    })();
  }
  backupProfile(snapshot: unknown) {
    this.db
      .query("INSERT OR REPLACE INTO state VALUES (?, ?)")
      .run(`profile-backup:${Date.now()}:${crypto.randomUUID()}`, JSON.stringify(snapshot));
  }
  clearIdentity() {
    this.db.query("DELETE FROM state WHERE key='identity'").run();
  }
  savePeople(people: Person[]) {
    this.db.transaction(() => {
      for (const p of people)
        this.db
          .query("INSERT OR REPLACE INTO people_cache VALUES (?, ?, ?)")
          .run(p.id, JSON.stringify(p), Date.now());
      this.db.exec(
        "DELETE FROM people_cache WHERE id NOT IN (SELECT id FROM people_cache ORDER BY updated_at DESC LIMIT 2000)",
      );
    })();
  }
  cachedPerson(id: string): Person | null {
    const row = this.db
      .query<{ data: string }, [string]>("SELECT data FROM people_cache WHERE id=?")
      .get(id);
    return row ? JSON.parse(row.data) : null;
  }
  cachedPeople(query = ""): Person[] {
    const rows = this.db
      .query<{ data: string }, []>(
        "SELECT data FROM people_cache ORDER BY updated_at DESC LIMIT 2000",
      )
      .all();
    const q = query.toLocaleLowerCase();
    return rows
      .map((r) => JSON.parse(r.data) as Person)
      .filter((p) => p.name.toLocaleLowerCase().startsWith(q) || p.id.startsWith(q));
  }
  saveContact(person: Person, alias: string, notes = "") {
    const id = normalizeKey(person.id);
    alias = alias.trim();
    if (
      !alias ||
      alias.length > 100 ||
      safe(alias) !== alias ||
      notes.length > 2000 ||
      safe(notes) !== notes
    )
      throw new Error(
        "Use a private name up to 100 characters and notes up to 2000 characters, without control characters",
      );
    this.db
      .query("INSERT OR REPLACE INTO address_book VALUES (?, ?, ?, ?, ?)")
      .run(id, alias, notes, JSON.stringify(person), Date.now());
  }
  contact(id: string): SavedContact | null {
    const row = this.db
      .query<
        { id: string; alias: string; notes: string; person: string; updated_at: number },
        [string]
      >("SELECT * FROM address_book WHERE id=?")
      .get(normalizeKey(id));
    return row
      ? {
          id: row.id,
          alias: row.alias,
          notes: row.notes,
          person: JSON.parse(row.person) as Person,
          updatedAt: row.updated_at,
        }
      : null;
  }
  addressBook(query = ""): SavedContact[] {
    const rows = this.db
      .query<{ id: string; alias: string; notes: string; person: string; updated_at: number }, []>(
        "SELECT * FROM address_book ORDER BY alias COLLATE NOCASE, id LIMIT 2000",
      )
      .all();
    const q = query.trim().toLocaleLowerCase();
    return rows
      .map((row) => ({
        id: row.id,
        alias: row.alias,
        notes: row.notes,
        person: JSON.parse(row.person) as Person,
        updatedAt: row.updated_at,
      }))
      .filter(
        (c) =>
          !q ||
          c.alias.toLocaleLowerCase().includes(q) ||
          c.person.name.toLocaleLowerCase().includes(q) ||
          c.id.startsWith(q),
      );
  }
  forgetContact(id: string) {
    this.db.query("DELETE FROM address_book WHERE id=?").run(normalizeKey(id));
  }
  hasLegacyData() {
    return (
      !!this.db
        .query(
          "SELECT 1 FROM state WHERE (key IN ('draft', 'publication', 'published') OR key LIKE 'profile-backup:%') LIMIT 1",
        )
        .get() || !!this.db.query("SELECT 1 FROM contacts LIMIT 1").get()
    );
  }
  async exportLocal(path: string) {
    // Preserve prototype data without retaining an active Gike card model.
    const state = this.db.query("SELECT key, value FROM state ORDER BY key").all();
    const contacts = this.db.query("SELECT * FROM contacts ORDER BY key").all();
    const addressBook = this.addressBook();
    const file = await open(path, "wx", 0o600);
    try {
      await file.writeFile(
        JSON.stringify(
          {
            format: "gike.local-export.v1",
            state,
            contacts,
            addressBook,
            posts: this.identity() ? this.postDrafts(this.identity()!) : [],
          },
          null,
          2,
        ),
      );
    } finally {
      await file.close();
    }
  }
}
