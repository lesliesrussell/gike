// Read-only checks only. Never sends a phone number, identity token or signup POST.
const endpoints = [
  "https://pubky.app",
  "https://homegate.pubky.app/sms_verification/info",
  "https://homegate.pubky.app/ln_verification/info",
];
for (const url of endpoints) {
  try {
    const r = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      redirect: "error",
      headers: { accept: "application/json,text/html" },
    });
    const reader = r.body?.getReader();
    let body = "";
    if (reader) {
      try {
        while (body.length < 1500) {
          const { value, done } = await reader.read();
          if (done) break;
          body += new TextDecoder().decode(value);
        }
      } finally {
        await reader.cancel();
      }
    }
    console.log(
      JSON.stringify({
        url,
        status: r.status,
        ...(url.includes("/info")
          ? { body: body.slice(0, 1000) }
          : { advertisesProductionHomegate: body.includes("homegate.pubky.app") }),
      }),
    );
  } catch (error) {
    console.log(
      JSON.stringify({ url, error: error instanceof Error ? error.message : String(error) }),
    );
  }
}
console.log(
  "Registration NOT performed: a provider-issued invitation or user-completed verification is still required.",
);
