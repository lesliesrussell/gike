import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const directory = await mkdtemp(join(tmpdir(), "gike-package-smoke-"));
const binary = join(directory, "installed/bin/gike");
let child: ReturnType<typeof Bun.spawn> | undefined;
try {
  const installer = Bun.spawn(
    [
      "sh",
      resolve("scripts/install.sh"),
      "--archive",
      resolve(`dist/gike-${process.platform}-${process.arch}.tar.gz`),
      "--prefix",
      join(directory, "installed"),
    ],
    { env: { ...process.env, PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" },
  );
  if ((await installer.exited) !== 0)
    throw new Error(`Installer failed: ${await new Response(installer.stderr).text()}`);
  console.log(
    "PASS: checksum-verified installer installs the real standalone executable without Bun or Rust on PATH.",
  );
  let output = "";
  child = Bun.spawn([binary], {
    cwd: directory,
    env: {
      ...process.env,
      PATH: "/usr/bin:/bin",
      GIKE_DATA_DIR: join(directory, "profile"),
      GIKE_REDUCED_MOTION: "1",
    },
    terminal: {
      cols: 120,
      rows: 42,
      data(_term, data) {
        output += new TextDecoder().decode(data);
        if (output.length > 500000) output = output.slice(-300000);
      },
    },
  });
  async function waitFor(text: string) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (output.includes(text)) return;
      await Bun.sleep(30);
    }
    throw new Error(
      `Packaged TUI did not show ${text}; exit=${child!.exitCode}\n${output.slice(-1000)}`,
    );
  }
  await waitFor("WELCOME TO GIKE");
  child.terminal!.write("\x1b");
  await waitFor("YOUR PUBKY NETWORK");
  child.terminal!.write("2");
  await waitFor("YOUR PRIVATE ADDRESS BOOK");
  child.terminal!.write("5");
  await waitFor("Choose an identity in Settings before composing.");
  child.terminal!.write("q");
  if ((await child.exited) !== 0) throw new Error("Packaged TUI did not exit cleanly");
  const client = new Client({ name: "package-smoke", version: "1" });
  const transport = new StdioClientTransport({
    command: binary,
    args: ["mcp", "--read-only", "--data-dir", join(directory, "mcp-profile")],
    env: { PATH: "/usr/bin:/bin" },
    stderr: "pipe",
  });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: "gike_status", arguments: {} });
    if (
      JSON.stringify(result.structuredContent) !==
      JSON.stringify({ ok: true, result: { identity: null, contacts: 0, hasDraft: false } })
    )
      throw new Error("Packaged MCP status failed");
    await client.ping();
  } finally {
    await client.close();
  }
  console.log(
    "PASS: copied executable initializes MCP and answers tools/call with Bun absent from PATH.",
  );
  console.log(
    "PASS: copied executable starts outside the repository with Bun absent from PATH, renders native UI, opens Contacts and Posts and exits cleanly.",
  );
} finally {
  if (child?.exitCode === null) {
    child.kill();
    await child.exited;
  }
  child?.terminal?.close();
  await rm(directory, { recursive: true, force: true });
}
