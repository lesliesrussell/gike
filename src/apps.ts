import { normalizeKey } from "./network";
export const apps = [
  {
    id: "card",
    name: "My Pubky card",
    description: "Edit your existing Pubky profile and contact card here",
    url: "https://mypubky.com/",
  },
  {
    id: "social",
    name: "People",
    description: "Search Pubky, read profiles and follow people here",
  },
  {
    id: "identity",
    name: "Identity and recovery",
    description: "Create, import and export identity recovery here",
    url: "https://passport.pubky.app/",
  },
  {
    id: "backup",
    name: "Backup and restore",
    description: "Back up or restore your published data here",
    url: "https://github.com/pubky/pubky-backup/releases/latest",
  },
] as const;
export type AppId = (typeof apps)[number]["id"];
export function appUrl(id: AppId, key?: string | null) {
  const app = apps.find((app) => app.id === id)!;
  if (!("url" in app)) throw new Error("People is an in-app screen, not an external website");
  return id === "card" && key ? `${app.url}${normalizeKey(key)}` : app.url;
}
export function safe(value: unknown): string {
  return String(value).replace(
    /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu,
    " ",
  );
}
