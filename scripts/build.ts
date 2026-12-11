import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, basename } from "node:path";
const target = resolve("dist/gike" + (process.platform === "win32" ? ".exe" : ""));
await mkdir("dist", { recursive: true });
async function run(cmd: string[]) {
  const child = Bun.spawn(cmd, { stdout: "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) throw new Error(`Build step failed: ${cmd[0]}`);
}
await run([process.execPath, "build", "--compile", "--minify", "src/cli.ts", "--outfile", target]);
// Bun's linker signature can be invalid after embedding the application on macOS.
if (process.platform === "darwin") await run(["codesign", "--force", "--sign", "-", target]);
const data = await readFile(target);
await writeFile(
  target + ".sha256",
  createHash("sha256").update(data).digest("hex") + "  " + target.split("/").at(-1) + "\n",
);
await run([target, "--help"]);
console.log(
  `Built ${target}; runtime and native assets are embedded. macOS builds use an ad-hoc signature, not Apple notarization.`,
);

if (process.platform !== "win32") {
  const archive = `gike-${process.platform}-${process.arch}.tar.gz`;
  await run([
    "tar",
    "-czf",
    resolve("dist", archive),
    "-C",
    "dist",
    basename(target),
    basename(target) + ".sha256",
  ]);
  const archiveBytes = await readFile(resolve("dist", archive));
  await writeFile(
    resolve("dist", archive + ".sha256"),
    createHash("sha256").update(archiveBytes).digest("hex") + "  " + archive + "\n",
  );
  await copyFile("scripts/install.sh", resolve("dist/install.sh"));
  const bundle = `gike-install-${process.platform}-${process.arch}.tar.gz`;
  await run([
    "tar",
    "-czf",
    resolve("dist", bundle),
    "-C",
    "dist",
    "install.sh",
    archive,
    archive + ".sha256",
  ]);
  const bundleBytes = await readFile(resolve("dist", bundle));
  await writeFile(
    resolve("dist", bundle + ".sha256"),
    createHash("sha256").update(bundleBytes).digest("hex") + "  " + bundle + "\n",
  );
  console.log(`Packaged dist/${archive} and dist/${bundle}`);
}
