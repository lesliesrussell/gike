import { bitcoinMethod } from "./payments";
import { decodeObject } from "pubky-social-specs";
import { Pubky, type PublicStorage } from "@synonymdev/pubky";
import { normalizeKey } from "./network";
import { safe } from "./apps";

export const PROFILE_PATHS = [
  "/pub/pubky.app/profile.json",
  "/pub/social/v1/profile.json",
  "/pub/mypubky.com/card.json",
] as const;
export type ProfilePath = (typeof PROFILE_PATHS)[number];
export type Document = Record<string, unknown>;
export interface ProfileSnapshot {
  owner: string;
  path: ProfilePath;
  documents: Record<ProfilePath, Document | null>;
  legacy: Document | null;
}
export interface ProfileDraft {
  name: string;
  bio: string;
  status: string;
  image: string;
  links: { title: string; url: string }[];
  showLatestPost: boolean;
  showTags: boolean;
  cardPosition: string;
  cardBackgroundMode: string;
  backgroundId: string;
  backgroundUrl: string;
  backgroundType: string;
  donateEnabled: boolean;
  bitcoinAddress: string;
}
export interface ProfileWrite {
  path: ProfilePath;
  before: Document | null;
  after: Document;
}
export interface ProfileReader {
  load(owner: string): Promise<ProfileSnapshot>;
}
export function document(value: unknown): Document {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid profile document; nothing was changed");
  return value as Document;
}
export function sameDocument(a: unknown, b: unknown): boolean {
  const canonical = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, canonical(x)]),
          )
        : v;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
export class PublicProfiles implements ProfileReader {
  constructor(
    private storageFactory: () => Pick<PublicStorage, "get" | "free"> = () =>
      new Pubky().publicStorage,
  ) {}
  async load(value: string, includeLegacy = true): Promise<ProfileSnapshot> {
    const owner = normalizeKey(value),
      storage = this.storageFactory();
    const read = async (path: `/pub/${string}`): Promise<Document | null> => {
      try {
        const response = await storage.get(`pubky://${owner}${path}`);
        if (response.status === 404 || response.status === 410) {
          await response.body?.cancel();
          return null;
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Profile could not be read (HTTP ${response.status})`);
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Empty profile response");
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > 262144) throw new Error("Profile document exceeds 256 KiB");
            chunks.push(value);
          }
        } finally {
          await reader.cancel();
        }
        return document(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))),
        );
      } catch (error) {
        const status = (error as { data?: { statusCode?: number } })?.data?.statusCode;
        if (status === 404 || status === 410) return null;
        throw error;
      }
    };
    try {
      const documents = {} as ProfileSnapshot["documents"];
      for (const path of PROFILE_PATHS) documents[path] = await read(path);
      const legacy = includeLegacy ? await read("/pub/gike/card.json") : null;
      return {
        owner,
        path: documents[PROFILE_PATHS[1]] ? PROFILE_PATHS[1] : PROFILE_PATHS[0],
        documents,
        legacy,
      };
    } finally {
      storage.free();
    }
  }
}
function string(value: unknown) {
  return typeof value === "string" ? value : "";
}
export function profileDraft(snapshot: ProfileSnapshot): ProfileDraft {
  const p = snapshot.documents[snapshot.path] ?? {},
    c = snapshot.documents[PROFILE_PATHS[2]] ?? {};
  const links: ProfileDraft["links"] = [];
  for (const value of [
    ...(Array.isArray(p.links) ? p.links : []),
    ...(Array.isArray(c.extraLinks) ? c.extraLinks : []),
    ...(Array.isArray(c.extraSocials) ? c.extraSocials : []),
  ]) {
    const link = document(value);
    const title = string(link.title) || string(link.label) || string(link.key),
      url = string(link.url) || (typeof link.mailto === "string" ? `mailto:${link.mailto}` : "");
    if (!links.some((l) => l.url === url)) links.push({ title, url });
  }
  return {
    name: string(p.name),
    bio: string(p.bio),
    status: string(p.status),
    image: string(p.image),
    links,
    showLatestPost: c.showLatestPost !== false,
    showTags: c.showTags !== false,
    cardPosition: string(c.cardPosition) || "center",
    cardBackgroundMode: string(c.cardBackgroundMode) || "dark",
    backgroundId: string(c.backgroundId),
    backgroundUrl: string(c.backgroundUrl),
    backgroundType: string(c.backgroundType) || "image",
    donateEnabled: c.donateEnabled === true,
    bitcoinAddress: string(c.bitcoinAddress),
  };
}
function bounded(value: string, title: string, max: number, min = 0) {
  if (safe(value) !== value || [...value].length < min || [...value].length > max)
    throw new Error(`${title} must contain ${min}–${max} characters without control characters`);
}
export function prepareProfile(snapshot: ProfileSnapshot, draft: ProfileDraft): ProfileWrite[] {
  bounded(draft.name.trim(), "Name", 50, 3);
  bounded(draft.bio, "Bio", 160);
  bounded(draft.status, "Status", 50);
  const original = profileDraft(snapshot);
  if (
    draft.bitcoinAddress &&
    (draft.bitcoinAddress !== original.bitcoinAddress ||
      (draft.donateEnabled && !original.donateEnabled))
  )
    bitcoinMethod(draft.bitcoinAddress);
  if (
    draft.backgroundUrl &&
    draft.backgroundUrl !== original.backgroundUrl &&
    !/^pubky:\/\//.test(draft.backgroundUrl)
  )
    throw new Error("Background must be an uploaded Pubky media reference");
  if (draft.image && draft.image !== original.image) {
    bounded(draft.image, "Avatar reference", 1024);
    if (!/^pubky:\/\//.test(draft.image))
      throw new Error(
        "Keep an existing Pubky avatar reference, or clear it. File uploads are not supported here yet.",
      );
  }
  if (draft.links.length > 15) throw new Error("Use at most 15 contact links");
  for (const link of draft.links) {
    bounded(link.title.trim(), "Link title", 100, 1);
    bounded(link.url, "Link URL", 300, 1);
    const u = new URL(link.url);
    if (!["https:", "http:", "mailto:", "tel:"].includes(u.protocol) || u.username || u.password)
      throw new Error("Use an https, http, mailto or tel contact link without credentials");
  }
  if (
    !["left", "center", "right"].includes(draft.cardPosition) ||
    !["dark", "blur", "clear"].includes(draft.cardBackgroundMode.toLowerCase())
  )
    throw new Error("Invalid card style");
  const oldProfile = snapshot.documents[snapshot.path],
    oldCard = snapshot.documents[PROFILE_PATHS[2]];
  const nonEmail = draft.links.filter((l) => ["https:", "http:"].includes(new URL(l.url).protocol));
  const shared = nonEmail.slice(0, 5);
  const after: Document = { ...oldProfile };
  for (const field of ["name", "bio", "status", "image"] as const) {
    if (!oldProfile || draft[field] !== original[field])
      after[field] =
        field === "name"
          ? draft.name.trim()
          : snapshot.path === PROFILE_PATHS[1] && !draft[field]
            ? null
            : draft[field];
  }
  const linksChanged = !sameDocument(draft.links, original.links);
  const preserveLinks = (links: Document[], previous: unknown) =>
    links.map((link) => {
      const found = Array.isArray(previous)
        ? previous.find(
            (old) =>
              old &&
              typeof old === "object" &&
              old.title === link.title &&
              (old.url ?? old.mailto) === (link.url ?? link.mailto),
          )
        : undefined;
      return found ? { ...found, ...link } : link;
    });
  if (!oldProfile || linksChanged)
    after.links =
      snapshot.path === PROFILE_PATHS[1] && !shared.length
        ? null
        : preserveLinks(shared, oldProfile?.links);
  if (snapshot.path === PROFILE_PATHS[1])
    decodeObject(
      `pubky://${snapshot.owner}${snapshot.path}`,
      new TextEncoder().encode(JSON.stringify(after)),
      "user",
    );
  const extraLinks = draft.links
    .filter((l) => !shared.includes(l))
    .map((l) =>
      new URL(l.url).protocol === "mailto:" ? { title: l.title, mailto: l.url.slice(7) } : l,
    );
  // Retain unknown settings, backgrounds, donation configuration and future fields.
  const card: Document = { ...oldCard };
  if (linksChanged) {
    card.extraLinks = preserveLinks(extraLinks, oldCard?.extraLinks);
    if (Array.isArray(oldCard?.extraSocials))
      card.extraSocials = oldCard.extraSocials.filter(
        (s) => s && typeof s === "object" && draft.links.some((l) => l.url === (s as Document).url),
      );
  }
  for (const field of [
    "showLatestPost",
    "showTags",
    "cardPosition",
    "cardBackgroundMode",
    "backgroundId",
    "backgroundUrl",
    "backgroundType",
    "donateEnabled",
    "bitcoinAddress",
  ] as const) {
    if (draft[field] !== original[field]) card[field] = draft[field];
  }
  if (draft.donateEnabled !== original.donateEnabled)
    card.donateEndpoint = draft.donateEnabled ? snapshot.owner : "";
  return [
    { path: snapshot.path, before: oldProfile, after },
    { path: PROFILE_PATHS[2], before: oldCard, after: card },
  ].filter(
    (w) =>
      !(w.before === null && Object.keys(w.after).length === 0) && !sameDocument(w.before, w.after),
  );
}
