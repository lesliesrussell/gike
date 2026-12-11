import { normalizeKey } from "./network";
import { readFollowing, type FollowingReader } from "./following";
import { safe } from "./apps";

export interface Person {
  id: string;
  name: string;
  bio: string;
  status: string;
  links: { title: string; url: string }[];
  tags: string[];
  followers: number;
  following: number;
  posts: number;
  relationship: { following: boolean; followedBy: boolean };
}
export type PeopleSource = "popular" | "recommended" | "following" | "followers" | "friends";
export interface PeoplePage {
  people: Person[];
  skip: number;
  more: boolean;
  cached: boolean;
  homeserver?: boolean;
}
export interface PeopleCache {
  savePeople(people: Person[]): void;
  cachedPeople(query?: string): Person[];
  cachedPerson(id: string): Person | null;
}
export interface PeopleApi {
  search(query: string, skip?: number, viewer?: string): Promise<PeoplePage>;
  list(source: PeopleSource, user?: string, skip?: number, viewer?: string): Promise<PeoplePage>;
  profile(key: string, viewer?: string): Promise<Person>;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid public-profile response");
  return value as Record<string, unknown>;
}
const text = (value: unknown, max: number) =>
  typeof value === "string" ? safe(value).slice(0, max) : "";
const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
export function parsePerson(value: unknown): Person {
  const v = object(value),
    d = object(v.details),
    c = object(v.counts ?? {}),
    r = object(v.relationship ?? {});
  if (d.deleted === true) throw new Error("This public profile has been deleted");
  const links = Array.isArray(d.links)
    ? d.links.slice(0, 20).flatMap((item) => {
        const link = object(item),
          title = text(link.title, 100),
          url = text(link.url, 2048);
        try {
          const parsed = new URL(url);
          return ["https:", "http:", "mailto:", "tel:"].includes(parsed.protocol) &&
            !parsed.username &&
            !parsed.password
            ? [{ title, url }]
            : [];
        } catch {
          return [];
        }
      })
    : [];
  return {
    id: normalizeKey(String(d.id)),
    name: text(d.name, 100) || "Unnamed",
    bio: text(d.bio, 2000),
    status: text(d.status, 100),
    links,
    followers: count(c.followers),
    following: count(c.following),
    posts: count(c.posts),
    tags: Array.isArray(v.tags)
      ? v.tags
          .slice(0, 20)
          .map((t) => text(object(t).label, 100))
          .filter(Boolean)
      : [],
    relationship: { following: r.following === true, followedBy: r.followed_by === true },
  };
}
export class NexusPeople implements PeopleApi {
  static readonly pageSize = 10;
  constructor(
    private cache?: PeopleCache,
    private fetcher: (input: string, init?: RequestInit) => Promise<Response> = fetch,
    private origin = "https://nexus.pubky.app",
    private signal?: AbortSignal,
    private followingReader: FollowingReader = readFollowing,
  ) {
    const url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid Nexus origin");
  }
  private async request(path: string, options: RequestInit = {}) {
    const timeout = AbortSignal.timeout(12_000);
    const signal = this.signal ? AbortSignal.any([this.signal, timeout]) : timeout;
    const response = await this.fetcher(`${this.origin}/v1/${path}`, {
      ...options,
      signal,
      redirect: "error",
      headers: {
        accept: "application/json",
        ...(options.body ? { "content-type": "application/json" } : {}),
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429)
        throw new Error(
          `Pubky search is rate limited. Try again in ${response.headers.get("retry-after") ?? "a few"} seconds.`,
        );
      if (response.status === 404)
        throw new Error("This profile is not indexed yet, or is unavailable");
      throw new Error(`Pubky search is unavailable (HTTP ${response.status})`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty Pubky response");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 1_048_576) throw new Error("Pubky response exceeds 1 MiB");
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  }
  private page(value: unknown, skip: number): PeoplePage {
    if (!Array.isArray(value) || value.length > 50) throw new Error("Invalid Pubky people list");
    const people = value
      .filter((v) => !(v && typeof v === "object" && (v as any).details?.deleted === true))
      .map(parsePerson);
    this.cache?.savePeople(people);
    return { people, skip, more: value.length === NexusPeople.pageSize, cached: false };
  }
  private pagination(skip: number) {
    if (!Number.isSafeInteger(skip) || skip < 0 || skip > 10_000)
      throw new Error("No further search pages are available");
    return new URLSearchParams({ limit: String(NexusPeople.pageSize), skip: String(skip) });
  }
  async search(query: string, skip = 0, viewer?: string): Promise<PeoplePage> {
    query = query.trim();
    if (!query || query.length > 100 || safe(query) !== query)
      throw new Error("Enter a name (up to 100 characters) or pk: followed by a public key");
    if (query.startsWith("pk:") && query.length === 55)
      return {
        people: [await this.profile(query.slice(3), viewer)],
        skip: 0,
        more: false,
        cached: false,
      };
    const params = this.pagination(skip);
    const byId = query.startsWith("pk:");
    const prefix = byId ? query.slice(3) : query;
    if (byId && !/^[ybndrfg8ejkmcpqxot1uwisza345h769]{3,52}$/.test(prefix))
      throw new Error("Use at least three public-key characters after pk:");
    try {
      const ids = await this.request(
        `search/users/${byId ? "by_id" : "by_name"}/${encodeURIComponent(prefix)}?${params}`,
      );
      if (!Array.isArray(ids) || ids.length > 50) throw new Error("Invalid Pubky search result");
      const keys = ids.map((id) => normalizeKey(String(id)));
      if (!keys.length) return { people: [], skip, more: false, cached: false };
      const result = this.page(
        await this.request("stream/users/by_ids", {
          method: "POST",
          body: JSON.stringify({
            user_ids: keys,
            ...(viewer ? { viewer_id: normalizeKey(viewer) } : {}),
          }),
        }),
        skip,
      );
      result.more = keys.length === NexusPeople.pageSize;
      return result;
    } catch (error) {
      const cached = skip === 0 ? (this.cache?.cachedPeople(prefix) ?? []) : [];
      if (cached.length && !this.signal?.aborted)
        return { people: cached.slice(0, 10), skip: 0, more: false, cached: true };
      throw error;
    }
  }
  async list(source: PeopleSource, user?: string, skip = 0, viewer?: string): Promise<PeoplePage> {
    this.pagination(skip);
    if (source === "following" && user && viewer && normalizeKey(user) === normalizeKey(viewer)) {
      const ids = await this.followingReader(normalizeKey(user), skip, NexusPeople.pageSize + 1);
      const keys = ids.slice(0, NexusPeople.pageSize);
      const people = await Promise.all(
        keys.map(async (id) => {
          let person: Person;
          try {
            person = await this.profile(id, viewer);
          } catch {
            this.signal?.throwIfAborted();
            person = this.cache?.cachedPerson(id) ?? {
              id,
              name: "Profile unavailable",
              bio: "Follow saved on your homeserver; profile is not available from the index.",
              status: "",
              links: [],
              tags: [],
              followers: 0,
              following: 0,
              posts: 0,
              relationship: { following: true, followedBy: false },
            };
          }
          return { ...person, relationship: { ...person.relationship, following: true } };
        }),
      );
      return {
        people,
        skip,
        more: ids.length > NexusPeople.pageSize,
        cached: false,
        homeserver: true,
      };
    }
    const params = this.pagination(skip);
    params.set("source", source === "popular" ? "most_followed" : source);
    if (source !== "popular") {
      if (!user)
        throw new Error(
          "No saved Pubky identity yet. Search for a person to explore their connections, or authorize your first follow.",
        );
      params.set("user_id", normalizeKey(user));
    }
    if (viewer) params.set("viewer_id", normalizeKey(viewer));
    return this.page(await this.request(`stream/users?${params}`), skip);
  }
  async profile(value: string, viewer?: string): Promise<Person> {
    const key = normalizeKey(value),
      params = new URLSearchParams();
    if (viewer) params.set("viewer_id", normalizeKey(viewer));
    const person = parsePerson(await this.request(`user/${key}?${params}`));
    if (person.id !== key) throw new Error("Profile response identity mismatch");
    this.cache?.savePeople([person]);
    return person;
  }
}
