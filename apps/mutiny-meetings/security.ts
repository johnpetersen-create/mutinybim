import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

export const securityHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
  "Permissions-Policy": "camera=(), geolocation=(), payment=(), microphone=(self), display-capture=(self)",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' https: wss:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; "),
};

function digest(value: string) {
  return createHash("sha384").update(value).digest();
}

export function matchesSecret(expected: string, supplied: unknown) {
  return typeof supplied === "string" && timingSafeEqual(digest(expected), digest(supplied));
}

export function clientIp(req: IncomingMessage, trustProxy: boolean) {
  const forwarded = req.headers["fly-client-ip"];
  if (trustProxy && typeof forwarded === "string" && !forwarded.includes("%") && isIP(forwarded)) {
    // Canonicalize equivalent IPv6 spellings before indexing.
    return isIP(forwarded) === 6 ? new URL("http://[" + forwarded + "]").hostname : forwarded;
  }
  return req.socket.remoteAddress ?? "unknown";
}

// A full table rejects new addresses until reset. Never evict an existing
// client's counters on demand. Eight peers can poll at 480 ms behind one NAT.
function windowLimit(max: number, duration: number) {
  const counts = new Map<string, number>();
  let reset = 0;
  return (ip: string, now: number) => {
    if (now >= reset) {
      counts.clear();
      reset = now + duration;
    }
    const count = counts.get(ip) ?? 0;
    if (count >= max || (!count && counts.size >= 4096)) return false;
    counts.set(ip, count + 1);
    return true;
  };
}

export function rateLimit() {
  const create = windowLimit(6, 900_000);
  const join = windowLimit(24, 60_000);
  const signal = windowLimit(480, 10_000);
  return (action: string, ip: string, now = Date.now()) => {
    const allow = action === "create" ? create : action === "join" ? join : signal;
    return allow(ip, now);
  };
}
