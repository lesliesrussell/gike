export interface Recovery {
  code: string;
  message: string;
}
export function recovery(error: unknown): Recovery {
  const e = error as {
    name?: string;
    message?: string;
    code?: string;
    data?: { statusCode?: number };
    cause?: unknown;
  };
  const message = e?.message ?? "Operation failed";
  if (e?.name === "PostPublishError") return { code: e.code ?? "OPERATION_FAILED", message };
  if (e?.name === "AbortError" || e?.name === "TimeoutError")
    return {
      code: e.name === "TimeoutError" ? "NETWORK_UNAVAILABLE" : "CANCELLED",
      message:
        e.name === "TimeoutError"
          ? "The connection timed out. Your local data is kept; check the connection and retry."
          : "Operation cancelled. Local drafts are kept.",
    };
  if (
    e?.data?.statusCode === 401 ||
    e?.data?.statusCode === 403 ||
    e?.name === "AuthenticationError" ||
    e?.name === "CredentialRefreshError"
  )
    return {
      code: "AUTH_REQUIRED",
      message:
        "Pubky access expired, was revoked, or does not permit this action. Approve this action again, then retry; local drafts are kept.",
    };
  if (
    ["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ETIMEDOUT"].includes(
      e?.code ?? "",
    ) ||
    /fetch failed|failed to fetch|network (?:error|unavailable)|could not resolve|offline|connection refused/i.test(
      message,
    )
  )
    return {
      code: "NETWORK_UNAVAILABLE",
      message:
        "Could not reach Pubky. Check your connection and retry. Local drafts and saved access are kept.",
    };
  return { code: "OPERATION_FAILED", message };
}
