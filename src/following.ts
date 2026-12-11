import { Pubky } from "@synonymdev/pubky";
import { normalizeKey } from "./network";

export type FollowingReader = (owner: string, skip: number, limit: number) => Promise<string[]>;
// Public homeserver reads need no grant or credential-store access.
export const readFollowing: FollowingReader = async (owner, skip, limit) => {
  owner = normalizeKey(owner);
  const storage = new Pubky().publicStorage;
  try {
    const modern = await storage.exists(`pubky://${owner}/pub/social/v1/profile.json`);
    const prefix: `pubky://${string}/pub/${string}` = `pubky://${owner}/pub/${modern ? "social/v1" : "pubky.app"}/follows/`;
    const ids: string[] = [];
    let cursor: string | undefined;
    while (ids.length < skip + limit) {
      let entries: string[];
      try {
        entries = await storage.list(
          prefix,
          cursor,
          false,
          Math.min(100, skip + limit - ids.length),
          true,
        );
      } catch (error) {
        const status = (error as { data?: { statusCode?: number } })?.data?.statusCode;
        if (status === 404 || status === 410) break;
        throw error;
      }
      if (!entries.length) break;
      const next = entries.at(-1)!;
      if (next === cursor) throw new Error("Homeserver repeated a following-list page");
      cursor = next;
      for (const entry of entries) {
        if (!entry.startsWith(prefix)) throw new Error("Invalid homeserver following entry");
        const id = entry.slice(prefix.length).replace(modern ? /\.json$/ : /$/, "");
        ids.push(normalizeKey(id));
      }
    }
    return ids.slice(skip, skip + limit);
  } finally {
    storage.free();
  }
};
