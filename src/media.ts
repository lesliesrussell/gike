import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname } from "node:path";
export interface MediaUpload {
  kind: "avatar" | "background";
  bytes: Uint8Array;
  path: `/pub/mypubky.com/files/${string}`;
  type: "image" | "video";
  filename: string;
}
export async function readMedia(filename: string, kind: MediaUpload["kind"]): Promise<MediaUpload> {
  const file = await open(filename, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 8 || stat.size > 10 * 1024 * 1024)
      throw new Error("Choose a regular media file between 8 bytes and 10 MiB");
    const bytes = new Uint8Array(stat.size);
    let read = 0;
    while (read < bytes.length) {
      const result = await file.read(bytes, read, bytes.length - read, read);
      if (!result.bytesRead) throw new Error("Media file changed while reading");
      read += result.bytesRead;
    }
    const prefix = Buffer.from(bytes.subarray(0, 64)),
      text = prefix.toString("latin1");
    let extension = "";
    let type: MediaUpload["type"] = "image";
    if (prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
      extension = "png";
    else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) extension = "jpg";
    else if (/^GIF8[79]a/.test(text)) extension = "gif";
    else if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") extension = "webp";
    else if (text.slice(4, 8) === "ftyp" && /avif|avis/.test(text.slice(8))) extension = "avif";
    else if (
      text.slice(4, 8) === "ftyp" &&
      /isom|iso[2-9]|mp4[12]|avc1|M4V|qt  /.test(text.slice(8))
    ) {
      extension = extname(filename).toLowerCase() === ".mov" ? "mov" : "mp4";
      type = "video";
    } else if (bytes[0] === 26 && bytes[1] === 69 && bytes[2] === 223 && bytes[3] === 163) {
      extension = "webm";
      type = "video";
    } else if (text.startsWith("OggS")) {
      extension = "ogg";
      type = "video";
    }
    if (!extension || (kind === "avatar" && type !== "image"))
      throw new Error(
        "Choose a PNG, JPEG, GIF, WebP or AVIF image; backgrounds also support MP4, MOV, WebM and Ogg video. SVG/HTML are not supported.",
      );
    const hash = createHash("sha256").update(bytes).digest("hex");
    return {
      filename,
      kind,
      bytes,
      type,
      path: `/pub/mypubky.com/files/${kind}-${hash}.${extension}`,
    };
  } finally {
    await file.close();
  }
}
