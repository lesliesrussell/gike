import { PublicProfiles, type ProfileReader } from "./profile";
import { normalizeKey, publicCardUrl } from "./network";
import { safe } from "./apps";
import type { Person, PeopleApi } from "./people";

export interface ContactMethod {
  title: string;
  url: string;
  kind: "email" | "phone" | "website";
}
export interface ContactCard {
  person: Person;
  methods: ContactMethod[];
  source: "homeserver" | "index" | "saved";
  warning?: string;
  shareUrl: string;
  indexed?: boolean;
}
export interface ContactReader {
  load(person: Person, fallback?: "index" | "saved"): Promise<ContactCard>;
}
export function contactMethod(title: unknown, value: unknown): ContactMethod | null {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 2048 ||
    safe(value) !== value ||
    /\s/.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    if (
      !["https:", "http:", "mailto:", "tel:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    // Keep imported contact links inert until explicitly opened. Disallow mail
    // headers, bodies and recipient separators so a contact action only composes
    // to the address displayed in the menu.
    if (
      url.protocol === "mailto:" &&
      (!/^[^@,;?&#]+@[^@,;?&#]+$/.test(url.pathname) || /[?&#%]/.test(value))
    )
      return null;
    if (url.protocol === "tel:" && !/^\+?[0-9().-]{3,40}$/.test(url.pathname)) return null;
    const kind =
      url.protocol === "mailto:" ? "email" : url.protocol === "tel:" ? "phone" : "website";
    return {
      title:
        typeof title === "string" && title.trim()
          ? safe(title).slice(0, 100)
          : kind === "email"
            ? "Email"
            : kind === "phone"
              ? "Phone"
              : "Website",
      url: value,
      kind,
    };
  } catch {
    return null;
  }
}
export function contactMethods(values: unknown[]): ContactMethod[] {
  const result: ContactMethod[] = [],
    seen = new Set<string>();
  for (const value of values.slice(0, 100)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    const method = contactMethod(
      v.title ?? v.label ?? v.key,
      typeof v.url === "string"
        ? v.url
        : typeof v.mailto === "string"
          ? `mailto:${v.mailto}`
          : null,
    );
    if (method && !seen.has(method.url)) {
      result.push(method);
      seen.add(method.url);
    }
  }
  return result;
}
export class PublicContacts implements ContactReader {
  constructor(
    private profiles: ProfileReader = { load: (owner) => new PublicProfiles().load(owner, false) },
  ) {}
  async load(person: Person, fallback: "index" | "saved" = "index"): Promise<ContactCard> {
    const key = normalizeKey(person.id),
      shareUrl = publicCardUrl(key);
    try {
      const snapshot = await this.profiles.load(key);
      if (snapshot.owner !== key) throw new Error("Contact identity mismatch");
      const p = snapshot.documents[snapshot.path],
        card = snapshot.documents["/pub/mypubky.com/card.json"];
      const list = (value: unknown) => (Array.isArray(value) ? value : []);
      const methods = contactMethods([
        ...list(p?.links),
        ...list(card?.extraLinks),
        ...list(card?.extraSocials),
      ]);
      const string = (value: unknown, max: number) =>
        typeof value === "string" ? safe(value).slice(0, max) : "";
      // Homeserver content wins over stale indexed text and removed links.
      const current: Person = {
        ...person,
        name: p ? string(p.name, 100) || "Unnamed" : person.name,
        bio: p ? string(p.bio, 2000) : "",
        status: p ? string(p.status, 100) : "",
        links: methods.map(({ title, url }) => ({ title, url })),
      };
      return {
        person: current,
        methods,
        source: "homeserver",
        shareUrl,
        ...(!p
          ? {
              warning:
                "No shared profile is currently published at this key. Only current card links are shown.",
            }
          : {}),
      };
    } catch {
      const methods = contactMethods(person.links);
      return {
        person: { ...person, links: methods.map(({ title, url }) => ({ title, url })) },
        methods,
        source: fallback,
        shareUrl,
        warning:
          fallback === "saved"
            ? "Homeserver unavailable. Showing your saved contact; details may have changed."
            : "Homeserver unavailable. Showing indexed details; additional card links may be missing.",
      };
    }
  }
}

export async function lookupContact(
  value: string,
  people: PeopleApi,
  contacts: ContactReader = new PublicContacts(),
  viewer?: string,
): Promise<ContactCard> {
  const id = normalizeKey(value.startsWith("pk:") ? value.slice(3) : value);
  let person: Person,
    indexed = true;
  try {
    person = await people.profile(id, viewer);
    if (person.id !== id) throw new Error("Profile identity mismatch");
  } catch {
    indexed = false;
    person = {
      id,
      name: "Unindexed contact",
      bio: "",
      status: "",
      links: [],
      tags: [],
      followers: 0,
      following: 0,
      posts: 0,
      relationship: { following: false, followedBy: false },
    };
  }
  return { ...(await contacts.load(person)), indexed };
}
