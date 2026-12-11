import { readdir, stat } from "node:fs/promises";
import { resolve, dirname, extname, join } from "node:path";
export interface FileChoice {
  name: string;
  path: string;
  directory: boolean;
}
export async function browseFiles(
  value: string,
  kind: "avatar" | "background",
): Promise<{ directory: string; parent: string; entries: FileChoice[] }> {
  const directory = resolve(value);
  if (!(await stat(directory)).isDirectory()) throw new Error("Choose a directory");
  const allowed = new Set([
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".avif",
    ...(kind === "background" ? [".mp4", ".mov", ".webm", ".ogg"] : []),
  ]);
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter(
      (e) =>
        !e.name.startsWith(".") &&
        (e.isDirectory() || (e.isFile() && allowed.has(extname(e.name).toLowerCase()))),
    )
    .map((e) => ({ name: e.name, path: join(directory, e.name), directory: e.isDirectory() }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  if (entries.length > 2000)
    throw new Error("More than 2000 entries; enter a more specific directory or file path");
  return { directory, parent: dirname(directory), entries };
}
