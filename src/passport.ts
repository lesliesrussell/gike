export function passportUrl(authorizationUrl: string): string {
  const request = new URL(authorizationUrl);
  if (
    request.protocol !== "pubkyauth:" ||
    !["signin", "signin_grant"].includes(request.hostname) ||
    request.username ||
    request.password ||
    request.hash
  )
    throw new Error("Expected a Pubky app sign-in link");
  return `https://passport.pubky.app/authorize#d=${encodeURIComponent(authorizationUrl)}`;
}

async function openUrl(url: string): Promise<void> {
  const command =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  // No shell interpolation. Never print or log the authorization URL.
  const child = Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
  if ((await child.exited) !== 0)
    throw new Error("Could not open your browser. Use the sign-in link shown in Gike.");
}

export async function openBrowser(url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password)
    throw new Error("Only HTTPS pages can be opened");
  await openUrl(url);
}
export async function openContact(url: string): Promise<void> {
  const { contactMethod } = await import("./contact");
  if (!contactMethod("Contact", url)) throw new Error("Unsupported contact link");
  await openUrl(url);
}
