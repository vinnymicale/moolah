/**
 * The caller's address as the nearest proxy reports it, or "unknown" when there
 * is no proxy. A direct caller can forge these headers, so use this to tell
 * honest visitors apart, never as the only limit on something.
 */
export function clientIp(headers: Headers): string {
  return headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
}
