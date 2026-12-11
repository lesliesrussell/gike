import { describeOperations, GikeApp, AppError, publicError } from "./headless";
import { operationMap, draftPatch } from "./headless-schema";
import { z } from "zod";
async function boundedInput(filename: string): Promise<unknown> {
  const source = filename === "-" ? Bun.stdin.stream() : Bun.file(filename).stream();
  const reader = source.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1048576) throw new AppError("INPUT_TOO_LARGE", "JSON input exceeds 1 MiB");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export function dataDirectory(args: string[]) {
  const result: string[] = [];
  let directory: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--data-dir") {
      directory = args[++i];
      if (!directory || directory.startsWith("--"))
        throw new Error("--data-dir requires a directory");
    } else result.push(args[i]!);
  }
  if (directory) process.env.GIKE_DATA_DIR = directory;
  return result;
}
export async function parseApiArgs(
  argv: string[],
): Promise<{ name: string; args: Record<string, unknown> }> {
  const [name, ...flags] = dataDirectory(argv);
  if (!name || !operationMap.has(name))
    throw new AppError("UNKNOWN_OPERATION", "Use api schema to list available operations");
  const definition = operationMap.get(name)!;
  const json = z.toJSONSchema(definition.schema) as any,
    patch = z.toJSONSchema(draftPatch) as any;
  const args: Record<string, unknown> = {};
  let input: string | undefined;
  let patchMode: string | undefined;
  const decode = (raw: string, schema: any) =>
    schema?.type === "boolean"
      ? raw === "true"
        ? true
        : raw === "false"
          ? false
          : (() => {
              throw new Error("Expected true or false");
            })()
      : schema?.type === "integer" || schema?.type === "number"
        ? Number(raw)
        : schema?.type === "object" || schema?.type === "array"
          ? JSON.parse(raw)
          : raw;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]!;
    if (flag === "--json") continue;
    if (flag === "--input") {
      input = flags[++i];
      if (!input) throw new Error("--input requires a file or -");
      continue;
    }
    if (!flag.startsWith("--")) throw new Error(`Expected a named flag, got ${flag}`);
    const [rawName, inline] = flag.slice(2).split(/=(.*)/s, 2),
      field = rawName!.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const isPatch = name === "profile.draft.update" && !!patch.properties?.[field];
    const schema = isPatch ? patch.properties[field] : json.properties?.[field];
    if (!schema) throw new Error(`Unknown flag: --${rawName}`);
    const raw =
      inline ??
      (schema.type === "boolean" && (flags[i + 1] === undefined || flags[i + 1]!.startsWith("--"))
        ? "true"
        : flags[++i]);
    if (raw === undefined) throw new Error(`Missing value: --${rawName}`);
    if (isPatch || field === "patch") {
      const mode = isPatch ? "fields" : "object";
      if (patchMode && patchMode !== mode)
        throw new Error("Use either --patch or individual draft fields, not both");
      patchMode = mode;
    }
    const value = decode(raw, schema);
    if (isPatch) {
      args.patch ??= {};
      (args.patch as Record<string, unknown>)[field] = value;
    } else {
      if (field in args) throw new Error(`Repeated flag: --${rawName}`);
      args[field] = value;
    }
  }
  if (input) {
    if (Object.keys(args).length)
      throw new Error("Use either --input or operation flags, not both");
    const value = await boundedInput(input);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Expected a JSON object");
    return { name, args: value as Record<string, unknown> };
  }
  return { name, args };
}
export async function runApi(argv: string[]) {
  if (!argv.length || argv.includes("--help") || argv[0] === "schema") {
    console.log(JSON.stringify({ operations: describeOperations() }, null, 2));
    return;
  }
  let app: GikeApp | undefined;
  try {
    const { name, args } = await parseApiArgs(argv);
    app = new GikeApp();
    const result = await app.execute(name, args);
    console.log(JSON.stringify({ ok: true, result }));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: publicError(error) }));
    process.exitCode = 1;
  } finally {
    await app?.close();
  }
}
