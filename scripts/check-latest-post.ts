// Read public posts for a caller-supplied identity. Never reads credentials.
// Usage: bun scripts/check-latest-post.ts <public-key-or-mypubky-link>
import { Pubky, type Address } from "@synonymdev/pubky";
import { normalizeKey } from "../src/network";

if (!process.argv[2]) throw new Error("Pass a public Pubky key or mypubky card link");
const owner = normalizeKey(process.argv[2]);
const storage = new Pubky().publicStorage;
try {
  for (const root of ["/pub/pubky.app/posts/", "/pub/social/v1/posts/"] as const) {
    let urls: string[];
    try {
      urls = await storage.list(`pubky://${owner}${root}`, null, true, 5, false);
    } catch (error) {
      if ((error as { data?: { statusCode?: number } })?.data?.statusCode === 404) {
        console.log(JSON.stringify({ root, empty: true }));
        continue;
      }
      throw error;
    }
    for (const url of urls) {
      if (!url.startsWith(`pubky://${owner}${root}`)) {
        throw new Error("Homeserver returned a post outside the requested public directory");
      }
      try {
        console.log(JSON.stringify({ url, post: await storage.getJson(url as Address) }));
      } catch {
        console.log(JSON.stringify({ url, unreadable: true }));
      }
    }
  }
} finally {
  storage.free();
}
