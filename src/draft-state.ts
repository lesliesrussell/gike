import { createHash } from "node:crypto";
import type { ProfileSnapshot, ProfileDraft } from "./profile";
import type { MediaUpload } from "./media";
export function digest(value: unknown): string {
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
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}
export const mediaSummary = (u: MediaUpload) => ({
  kind: u.kind,
  path: u.path,
  filename: u.filename,
  type: u.type,
  size: u.bytes.length,
});
export function draftRevision(
  snapshot: ProfileSnapshot,
  draft: ProfileDraft,
  media: ReturnType<typeof mediaSummary>[],
): string {
  return digest({ snapshot, draft, media });
}
export class DraftConflictError extends Error {
  constructor() {
    super("Local draft changed in another client. Reload it before saving; newer edits were kept.");
    this.name = "DraftConflictError";
  }
}
