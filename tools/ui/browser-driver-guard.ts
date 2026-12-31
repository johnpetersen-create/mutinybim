// SPDX-License-Identifier: Apache-2.0
//
// First slice of permitzip/mutinybim#3508:
// Computer-use browser driver security boundary — single active tab invariant,
// every navigation and redirect checked against an explicit loopback allow-list,
// trusted-origin verification (never trusting page script), downloads strictly
// disabled/refused, certificate errors terminating the session, and a fixed
// hardened browser launch specification.
//
// Pure, read-only, deterministic guard primitives designed to move into
// `packages/bim-computer-use` once that package lands.

import path from "node:path";
import { z } from "zod";

// ---------------------------------------------------------------------------
// 1. Constants & Closed Enumerations
// ---------------------------------------------------------------------------

export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"] as const;
export type LoopbackHost = (typeof LOOPBACK_HOSTS)[number];

const LOOPBACK_HOST_SET: ReadonlySet<string> = new Set(LOOPBACK_HOSTS);

export const ALLOWED_NAVIGATION_SCHEMES = ["http", "https"] as const;
export type AllowedNavigationScheme = (typeof ALLOWED_NAVIGATION_SCHEMES)[number];

const ALLOWED_SCHEME_SET: ReadonlySet<string> = new Set(ALLOWED_NAVIGATION_SCHEMES);

export const NAVIGATION_EVENT_KINDS = [
  "typed_url",
  "link_click",
  "redirect",
  "history",
  "popup",
  "new_tab",
] as const;
export type NavigationEventKind = (typeof NAVIGATION_EVENT_KINDS)[number];

export const REDIRECT_KINDS = [
  "http_301",
  "http_302",
  "http_303",
  "http_307",
  "http_308",
  "meta_refresh",
  "js_location",
  "client_redirect",
] as const;
export type RedirectKind = (typeof REDIRECT_KINDS)[number];

export const NEW_TARGET_KINDS = ["popup", "new_tab"] as const;
export type NewTargetKind = (typeof NEW_TARGET_KINDS)[number];

export const TRUSTED_ORIGIN_SOURCES = [
  "cdp_target_url",
  "cdp_navigation_response",
  "playwright_frame_url",
  "isolated_world_native_getter",
] as const;
export type TrustedOriginSource = (typeof TRUSTED_ORIGIN_SOURCES)[number];

export const UNTRUSTED_ORIGIN_SOURCES = [
  "page_script",
  "window_location_origin",
  "document_origin",
  "dom_attribute",
  "unknown",
] as const;
export type UntrustedOriginSource = (typeof UNTRUSTED_ORIGIN_SOURCES)[number];

export const ORIGIN_READ_SOURCES = [
  ...TRUSTED_ORIGIN_SOURCES,
  ...UNTRUSTED_ORIGIN_SOURCES,
] as const;
export type OriginReadSource = (typeof ORIGIN_READ_SOURCES)[number];

const TRUSTED_ORIGIN_SOURCE_SET: ReadonlySet<string> = new Set(TRUSTED_ORIGIN_SOURCES);

export const BROWSER_REFUSAL_CODES = [
  "disallowed_origin",
  "disallowed_redirect",
  "certificate_error",
  "download_refused",
  "untrusted_origin_source",
  "origin_spoof_detected",
  "hardened_launch_violation",
  "live_page_overlay_forbidden",
  "session_ended",
] as const;
export type BrowserRefusalCode = (typeof BROWSER_REFUSAL_CODES)[number];

export const NAVIGATION_REASON_CODES = [
  "host_not_allowed",
  "port_not_allowed",
  "scheme_not_allowed",
  "userinfo_not_allowed",
  "invalid_url",
  "certificate_error",
  "download_refused",
  "session_ended",
] as const;
export type NavigationReasonCode = (typeof NAVIGATION_REASON_CODES)[number];

export const DEBUG_OVERLAY_TARGETS = ["trace_screenshot_copy", "live_page"] as const;
export type DebugOverlayTarget = (typeof DEBUG_OVERLAY_TARGETS)[number];

/**
 * Isolated-world expression that reads the browser's native `Window.origin`
 * getter directly, never `window.location.origin` or page-mutable bindings.
 */
export const ISOLATED_WORLD_ORIGIN_EXPRESSION =
  "(() => { const d = Object.getOwnPropertyDescriptor(Window.prototype, 'origin') ?? Object.getOwnPropertyDescriptor(window, 'origin'); return typeof d?.get === 'function' ? String(d.get.call(window)) : null; })()" as const;

/**
 * Canonical, frozen hardened Chromium launch flags.
 * Sandbox remains ON; extensions, plugins, sync, autofill, default apps,
 * and background networking are OFF; remote debugging is bound strictly to loopback.
 */
export const HARDENED_CHROMIUM_ARGS: readonly string[] = Object.freeze([
  "--disable-extensions",
  "--disable-component-extensions-with-background-pages",
  "--disable-default-apps",
  "--disable-plugins",
  "--disable-sync",
  "--disable-background-networking",
  "--disable-autofill",
  "--disable-save-password-bubble",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-translate",
  "--metrics-recording-only",
  "--password-store=basic",
  "--use-mock-keychain",
  "--remote-debugging-address=127.0.0.1",
]);

/**
 * Required hardening flags that must always be present in a valid launch config.
 */
export const REQUIRED_HARDENING_FLAGS: readonly string[] = Object.freeze([
  "--disable-extensions",
  "--disable-component-extensions-with-background-pages",
  "--disable-default-apps",
  "--disable-plugins",
  "--disable-sync",
  "--disable-background-networking",
  "--disable-autofill",
]);

/**
 * Launch flags that weaken the browser sandbox, certificate verification,
 * origin isolation, popup blocking, or extension isolation. Never permitted.
 */
export const FORBIDDEN_LAUNCH_FLAGS: readonly string[] = Object.freeze([
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-gpu-sandbox",
  "--disable-namespace-sandbox",
  "--disable-seccomp-filter-sandbox",
  "--no-zygote",
  "--ignore-certificate-errors",
  "--ignore-certificate-errors-spki-list",
  "--ignore-ssl-errors",
  "--allow-insecure-localhost",
  "--allow-running-insecure-content",
  "--disable-web-security",
  "--disable-site-isolation-trials",
  "--allow-file-access-from-files",
  "--allow-universal-access-from-files",
  "--disable-popup-blocking",
  "--load-extension",
  "--disable-extensions-except",
  "--enable-extensions",
  "--remote-allow-origins",
]);

const FORBIDDEN_LAUNCH_FLAG_SET: ReadonlySet<string> = new Set(FORBIDDEN_LAUNCH_FLAGS);

const FORBIDDEN_DISABLED_FEATURES: readonly string[] = Object.freeze([
  "isolateorigins",
  "siteperprocess",
  "strictoriginisolation",
  "blockinsecureprivatenetworkrequests",
]);

const SIGNED_IN_PROFILE_PATH_MARKERS: readonly RegExp[] = Object.freeze([
  /(?:^|\/)google\/chrome(?:\/|$)/i,
  /(?:^|\/)chromium(?:\/|$)/i,
  /(?:^|\/)\.config\/google-chrome(?:\/|$)/i,
  /(?:^|\/)\.config\/chromium(?:\/|$)/i,
  /(?:^|\/)microsoft edge(?:\/|$)/i,
  /(?:^|\/)bravesoftware(?:\/|$)/i,
  /(?:^|\/)application support\/google\/chrome(?:\/|$)/i,
  /(?:^|\/)appdata\/local\/google\/chrome(?:\/|$)/i,
  /(?:^|\/)appdata\/local\/microsoft\/edge(?:\/|$)/i,
  /(?:^|\/)user data(?:\/|$)/i,
]);

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_RE = /\s/;
const RAW_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const PORT_DIGITS_RE = /^[1-9][0-9]{0,4}$/;
const MAX_URL_LENGTH = 8_192;

// ---------------------------------------------------------------------------
// 2. Error Class & Trace Refusal Event Schema
// ---------------------------------------------------------------------------

export class BrowserDriverGuardError extends Error {
  readonly code: BrowserRefusalCode;
  readonly violations: readonly string[];

  constructor(code: BrowserRefusalCode, message: string, violations: readonly string[] = []) {
    super(message);
    this.name = "BrowserDriverGuardError";
    this.code = code;
    this.violations = Object.freeze([...violations]);
  }
}

export interface BrowserGuardTraceRefusal {
  readonly type: "browser_guard_refusal";
  readonly timestamp: string;
  readonly code: BrowserRefusalCode;
  readonly reasonCode: NavigationReasonCode | BrowserRefusalCode;
  readonly eventKind:
    | NavigationEventKind
    | "download"
    | "origin_verification"
    | "launch_config"
    | "debug_overlay";
  readonly endsStep: boolean;
  readonly endsSession: boolean;
  readonly targetId?: string;
  readonly activeTargetId?: string;
  readonly sanitizedUrl?: string;
  readonly originSource?: OriginReadSource;
  readonly redirectKind?: RedirectKind;
  readonly failedHopIndex?: number;
  readonly viewStale?: boolean;
  readonly viewGeneration?: number;
  readonly message: string;
}

export const navigationEventKindSchema: z.ZodType<NavigationEventKind> =
  z.enum(NAVIGATION_EVENT_KINDS);
export const redirectKindSchema: z.ZodType<RedirectKind> = z.enum(REDIRECT_KINDS);
export const newTargetKindSchema: z.ZodType<NewTargetKind> = z.enum(NEW_TARGET_KINDS);
export const originReadSourceSchema: z.ZodType<OriginReadSource> = z.enum(ORIGIN_READ_SOURCES);
export const browserRefusalCodeSchema: z.ZodType<BrowserRefusalCode> =
  z.enum(BROWSER_REFUSAL_CODES);
export const navigationReasonCodeSchema: z.ZodType<NavigationReasonCode> =
  z.enum(NAVIGATION_REASON_CODES);

export const browserGuardTraceRefusalSchema: z.ZodType<BrowserGuardTraceRefusal> = z.looseObject({
  type: z.literal("browser_guard_refusal"),
  timestamp: z.string().trim().min(1),
  code: browserRefusalCodeSchema,
  reasonCode: z.union([navigationReasonCodeSchema, browserRefusalCodeSchema]),
  eventKind: z.enum([
    ...NAVIGATION_EVENT_KINDS,
    "download",
    "origin_verification",
    "launch_config",
    "debug_overlay",
  ]),
  endsStep: z.boolean(),
  endsSession: z.boolean(),
  targetId: z.string().min(1).optional(),
  activeTargetId: z.string().min(1).optional(),
  sanitizedUrl: z.string().optional(),
  originSource: originReadSourceSchema.optional(),
  redirectKind: redirectKindSchema.optional(),
  failedHopIndex: z.number().int().nonnegative().optional(),
  viewStale: z.boolean().optional(),
  viewGeneration: z.number().int().nonnegative().optional(),
  message: z.string().trim().min(1),
});

function resolveTimestamp(timestamp?: string): string {
  if (typeof timestamp === "string" && timestamp.trim().length > 0) {
    return timestamp.trim();
  }
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// 3. URL Sanitization & Strict Loopback / Origin Parsing
// ---------------------------------------------------------------------------

/**
 * Strip userinfo, query string, fragment, and control characters from a URL
 * before recording it in any trace refusal event or diagnostic message.
 */
export function sanitizeUrlForTrace(rawUrl: string): string {
  if (typeof rawUrl !== "string") return "";
  const cleaned = rawUrl.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0) return "";
  const schemeMatch = RAW_SCHEME_RE.exec(cleaned);
  const scheme = schemeMatch?.[1]?.toLowerCase() ?? "";
  if (scheme && !ALLOWED_SCHEME_SET.has(scheme)) {
    // Keep only the scheme for non-http(s) URLs (e.g. "javascript:<redacted>", "data:<redacted>")
    // so arbitrary payloads, scripts, or local filesystem paths are never echoed into traces.
    return `${scheme}:<redacted>`;
  }
  try {
    const parsed = new URL(cleaned);
    const hostPart = parsed.host ? `//${parsed.host}` : "";
    return `${parsed.protocol}${hostPart}${parsed.pathname}`;
  } catch {
    const withoutQueryOrHash = cleaned.split(/[?#]/, 1)[0] ?? "";
    return withoutQueryOrHash.replace(/^([a-z][a-z0-9+.-]{0,31}:\/\/)[^/@\s]+@/i, "$1");
  }
}

/**
 * Returns `true` ONLY for the three canonical loopback hostnames:
 * `127.0.0.1`, `localhost`, or `[::1]`.
 *
 * Explicitly rejects IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`), non-canonical
 * IPv6 (`[0:0:0:0:0:0:0:1]`), hex/octal/short IPv4 (`0x7f000001`, `0177.0.0.1`,
 * `127.1`), unspecified addresses (`0.0.0.0`, `[::]`), subdomains (`a.localhost`),
 * trailing dots (`localhost.`), and all non-loopback / DNS hosts.
 */
export function isStrictLoopbackHost(rawHost: string): rawHost is LoopbackHost {
  if (typeof rawHost !== "string") return false;
  return LOOPBACK_HOST_SET.has(rawHost.toLowerCase());
}

/**
 * Detects browser certificate / TLS interstitial error page URLs.
 */
export function isCertificateInterstitialUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== "string") return false;
  const lower = rawUrl.trim().toLowerCase();
  return (
    lower.startsWith("chrome-error://") ||
    lower.startsWith("about:certerror") ||
    lower.startsWith("about:neterror")
  );
}

export interface ParsedStrictNavigationUrl {
  readonly ok: true;
  readonly scheme: AllowedNavigationScheme;
  readonly host: string;
  readonly port: number;
  readonly explicitPort: boolean;
  /** Exact canonical origin including explicit port (e.g. `http://127.0.0.1:3383`). */
  readonly origin: string;
  /** Standard WHATWG origin (omits `:80` for http and `:443` for https). */
  readonly standardOrigin: string;
  readonly href: string;
  readonly sanitizedUrl: string;
}

export interface FailedStrictNavigationUrl {
  readonly ok: false;
  readonly reasonCode:
    | "scheme_not_allowed"
    | "userinfo_not_allowed"
    | "host_not_allowed"
    | "invalid_url"
    | "certificate_error";
  readonly sanitizedUrl: string;
  readonly message: string;
}

export type StrictNavigationUrlResult = ParsedStrictNavigationUrl | FailedStrictNavigationUrl;

interface RawAuthorityParts {
  readonly host: string;
  readonly port: number | null;
}

function parseRawAuthority(authority: string):
  | { readonly ok: true; readonly parts: RawAuthorityParts }
  | {
      readonly ok: false;
      readonly reasonCode: "userinfo_not_allowed" | "invalid_url";
      readonly message: string;
    } {
  if (authority.length === 0) {
    return { ok: false, reasonCode: "invalid_url", message: "URL authority is empty." };
  }
  if (authority.includes("\\")) {
    return {
      ok: false,
      reasonCode: "invalid_url",
      message: "Backslashes are forbidden in URL authority.",
    };
  }
  if (authority.includes("@")) {
    return {
      ok: false,
      reasonCode: "userinfo_not_allowed",
      message: "Userinfo credentials ('@') are forbidden in browser navigation URLs.",
    };
  }
  if (authority.startsWith("[")) {
    const closeBracket = authority.indexOf("]");
    if (closeBracket <= 1) {
      return { ok: false, reasonCode: "invalid_url", message: "Malformed IPv6 host literal." };
    }
    const rawHost = authority.slice(0, closeBracket + 1).toLowerCase();
    const rest = authority.slice(closeBracket + 1);
    if (rest.length === 0) {
      return { ok: true, parts: { host: rawHost, port: null } };
    }
    if (!rest.startsWith(":")) {
      return { ok: false, reasonCode: "invalid_url", message: "Unexpected characters after IPv6 host." };
    }
    const portStr = rest.slice(1);
    if (!PORT_DIGITS_RE.test(portStr)) {
      return { ok: false, reasonCode: "invalid_url", message: "Invalid port in URL authority." };
    }
    const port = Number(portStr);
    if (port < 1 || port > 65535) {
      return { ok: false, reasonCode: "invalid_url", message: "Port out of range (1..65535)." };
    }
    return { ok: true, parts: { host: rawHost, port } };
  }

  const colonIdx = authority.indexOf(":");
  if (colonIdx === -1) {
    return { ok: true, parts: { host: authority.toLowerCase(), port: null } };
  }
  if (authority.indexOf(":", colonIdx + 1) !== -1) {
    return { ok: false, reasonCode: "invalid_url", message: "Unbracketed IPv6 or duplicate ':' in authority." };
  }
  const rawHost = authority.slice(0, colonIdx).toLowerCase();
  const portStr = authority.slice(colonIdx + 1);
  if (rawHost.length === 0) {
    return { ok: false, reasonCode: "invalid_url", message: "Missing host before port." };
  }
  if (!PORT_DIGITS_RE.test(portStr)) {
    return { ok: false, reasonCode: "invalid_url", message: "Invalid port in URL authority." };
  }
  const port = Number(portStr);
  if (port < 1 || port > 65535) {
    return { ok: false, reasonCode: "invalid_url", message: "Port out of range (1..65535)." };
  }
  return { ok: true, parts: { host: rawHost, port } };
}

/**
 * Strictly parses a navigation URL BEFORE WHATWG URL normalization can hide
 * smuggling tricks (control chars, tabs/newlines, userinfo `@`, hex/octal/short
 * IPv4 encodings, IPv4-mapped IPv6 bypasses, backslash authority confusion).
 */
export function parseStrictNavigationUrl(rawUrl: string): StrictNavigationUrlResult {
  if (typeof rawUrl !== "string") {
    return {
      ok: false,
      reasonCode: "invalid_url",
      sanitizedUrl: "",
      message: "Navigation URL must be a string.",
    };
  }
  if (rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) {
    return {
      ok: false,
      reasonCode: "invalid_url",
      sanitizedUrl: "",
      message: "Navigation URL is empty or exceeds maximum length.",
    };
  }
  if (CONTROL_CHAR_RE.test(rawUrl) || WHITESPACE_RE.test(rawUrl)) {
    return {
      ok: false,
      reasonCode: "invalid_url",
      sanitizedUrl: sanitizeUrlForTrace(rawUrl),
      message: "Navigation URL must not contain whitespace or control characters.",
    };
  }

  const sanitizedUrl = sanitizeUrlForTrace(rawUrl);

  if (isCertificateInterstitialUrl(rawUrl)) {
    return {
      ok: false,
      reasonCode: "certificate_error",
      sanitizedUrl,
      message: "Browser certificate or security interstitial error page encountered.",
    };
  }

  const schemeMatch = RAW_SCHEME_RE.exec(rawUrl);
  if (!schemeMatch?.[1]) {
    return {
      ok: false,
      reasonCode: "invalid_url",
      sanitizedUrl,
      message: "Navigation URL is missing an explicit scheme.",
    };
  }

  const scheme = schemeMatch[1].toLowerCase();
  if (!ALLOWED_SCHEME_SET.has(scheme)) {
    return {
      ok: false,
      reasonCode: "scheme_not_allowed",
      sanitizedUrl,
      message: `Navigation scheme "${scheme}:" is not allowed; only http: and https: are permitted.`,
    };
  }

  const afterScheme = rawUrl.slice(schemeMatch[0].length);
  if (!afterScheme.startsWith("//")) {
    return {
      ok: false,
      reasonCode: "invalid_url",
      sanitizedUrl,
      message: "Navigation URL must use explicit '//' authority syntax.",
    };
  }

  const afterSlashes = afterScheme.slice(2);
  const authorityEnd = afterSlashes.search(/[/?#]/);
  const rawAuthority = authorityEnd === -1 ? afterSlashes : afterSlashes.slice(0, authorityEnd);

  const authorityParsed = parseRawAuthority(rawAuthority);
  if (!authorityParsed.ok) {
    return {
      ok: false,
      reasonCode: authorityParsed.reasonCode,
      sanitizedUrl,
      message: authorityParsed.message,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      reasonCode: "invalid_url",
      sanitizedUrl,
      message: "Navigation URL failed strict WHATWG URL parsing.",
    };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      ok: false,
      reasonCode: "userinfo_not_allowed",
      sanitizedUrl,
      message: "Userinfo credentials are forbidden in browser navigation URLs.",
    };
  }

  const parsedHostname = parsed.hostname.toLowerCase();
  // Reject any host that WHATWG URL normalized away from the raw host
  // (e.g. `0x7f000001`, `0177.0.0.1`, `127.1`, `2130706433`, `[0:0:0:0:0:0:0:1]`, `[::ffff:127.0.0.1]`).
  if (parsedHostname !== authorityParsed.parts.host) {
    return {
      ok: false,
      reasonCode: "host_not_allowed",
      sanitizedUrl,
      message: "Non-canonical host encoding (hex/octal/short IPv4 or non-canonical IPv6) is forbidden.",
    };
  }

  const defaultPort = scheme === "https" ? 443 : 80;
  const effectivePort = authorityParsed.parts.port ?? defaultPort;
  const parsedPort = parsed.port ? Number(parsed.port) : defaultPort;
  if (effectivePort !== parsedPort) {
    return {
      ok: false,
      reasonCode: "invalid_url",
      sanitizedUrl,
      message: "URL port mismatch after canonical parsing.",
    };
  }

  const typedScheme = scheme as AllowedNavigationScheme;
  const origin = `${typedScheme}://${parsedHostname}:${effectivePort}`;
  return {
    ok: true,
    scheme: typedScheme,
    host: parsedHostname,
    port: effectivePort,
    explicitPort: authorityParsed.parts.port !== null,
    origin,
    standardOrigin: parsed.origin,
    href: parsed.href,
    sanitizedUrl,
  };
}

// ---------------------------------------------------------------------------
// 4. Allowed Origins Policy (Strict Loopback + Explicit Port Matching)
// ---------------------------------------------------------------------------

export interface AllowedOriginEntry {
  readonly schemes: readonly AllowedNavigationScheme[];
  readonly host: string;
  readonly port: number;
}

export type AllowedOriginSpec =
  | string
  | {
      readonly scheme?: AllowedNavigationScheme;
      readonly schemes?: readonly AllowedNavigationScheme[];
      readonly host: string;
      readonly port: number;
    };

export type AllowedOriginsInput = readonly AllowedOriginSpec[];

export interface NormalizeAllowedOriginsOptions {
  /**
   * Defaults to `true`: refuses any non-loopback host in the allow-list.
   * Only loopback (`127.0.0.1`, `localhost`, `[::1]`) is permitted in slices 1-3.
   */
  readonly loopbackOnly?: boolean;
}

export const allowedOriginObjectSchema = z
  .looseObject({
    scheme: z.enum(ALLOWED_NAVIGATION_SCHEMES).optional(),
    schemes: z.array(z.enum(ALLOWED_NAVIGATION_SCHEMES)).min(1).optional(),
    host: z.string().trim().min(1),
    port: z.number().int().min(1).max(65535),
  })
  .superRefine((val, ctx) => {
    if (val.scheme !== undefined && val.schemes !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["schemes"],
        message: "Specify either 'scheme' or 'schemes', not both.",
      });
    }
  });

function parseSingleAllowedOriginSpec(
  spec: AllowedOriginSpec,
  loopbackOnly: boolean,
): AllowedOriginEntry {
  if (typeof spec === "string") {
    const trimmed = spec.trim();
    if (trimmed.length === 0) {
      throw new BrowserDriverGuardError("disallowed_origin", "Allowed origin entry cannot be empty.");
    }
    if (CONTROL_CHAR_RE.test(trimmed) || WHITESPACE_RE.test(trimmed)) {
      throw new BrowserDriverGuardError(
        "disallowed_origin",
        "Allowed origin entry must not contain whitespace or control characters.",
      );
    }
    if (trimmed.includes("*")) {
      throw new BrowserDriverGuardError(
        "disallowed_origin",
        "Wildcards ('*') are forbidden in allowed origins; list exact host and port.",
      );
    }

    if (trimmed.includes("://")) {
      const parsed = parseStrictNavigationUrl(trimmed);
      if (!parsed.ok) {
        throw new BrowserDriverGuardError("disallowed_origin", `Invalid allowed origin: ${parsed.message}`);
      }
      // Require origin-only strings (no non-root path, query, or fragment) and explicit port.
      const urlObj = new URL(parsed.href);
      if (urlObj.pathname !== "/" || urlObj.search !== "" || urlObj.hash !== "") {
        throw new BrowserDriverGuardError(
          "disallowed_origin",
          "Allowed origin string must contain only scheme, host, and port (no path, query, or fragment).",
        );
      }
      if (!parsed.explicitPort) {
        throw new BrowserDriverGuardError(
          "disallowed_origin",
          "Allowed origin string must specify an explicit port (e.g. 'http://127.0.0.1:3383').",
        );
      }
      if (loopbackOnly && !isStrictLoopbackHost(parsed.host)) {
        throw new BrowserDriverGuardError(
          "disallowed_origin",
          `Non-loopback host "${parsed.host}" is forbidden when loopbackOnly is enabled.`,
        );
      }
      return Object.freeze({
        schemes: Object.freeze([parsed.scheme]),
        host: parsed.host,
        port: parsed.port,
      });
    }

    // Bare `host:port` shorthand (matches http and https on that exact host and explicit port).
    if (trimmed.includes("/") || trimmed.includes("?") || trimmed.includes("#")) {
      throw new BrowserDriverGuardError(
        "disallowed_origin",
        "Bare allowed host entry must be 'host:port' without path, query, or fragment.",
      );
    }
    const authority = parseRawAuthority(trimmed);
    if (!authority.ok) {
      throw new BrowserDriverGuardError("disallowed_origin", `Invalid allowed host: ${authority.message}`);
    }
    if (authority.parts.port === null) {
      throw new BrowserDriverGuardError(
        "disallowed_origin",
        "Allowed host entry must include an explicit port (e.g. '127.0.0.1:3383').",
      );
    }
    if (loopbackOnly && !isStrictLoopbackHost(authority.parts.host)) {
      throw new BrowserDriverGuardError(
        "disallowed_origin",
        `Non-loopback host "${authority.parts.host}" is forbidden when loopbackOnly is enabled.`,
      );
    }
    return Object.freeze({
      schemes: Object.freeze([...ALLOWED_NAVIGATION_SCHEMES]),
      host: authority.parts.host,
      port: authority.parts.port,
    });
  }

  const validated = allowedOriginObjectSchema.parse(spec);
  const normalizedHost = validated.host.toLowerCase();
  if (normalizedHost.includes("*") || CONTROL_CHAR_RE.test(normalizedHost) || WHITESPACE_RE.test(normalizedHost)) {
    throw new BrowserDriverGuardError("disallowed_origin", "Invalid host in allowed origin entry.");
  }
  if (loopbackOnly && !isStrictLoopbackHost(normalizedHost)) {
    throw new BrowserDriverGuardError(
      "disallowed_origin",
      `Non-loopback host "${normalizedHost}" is forbidden when loopbackOnly is enabled.`,
    );
  }
  const schemes: AllowedNavigationScheme[] = validated.scheme
    ? [validated.scheme]
    : validated.schemes
      ? [...new Set(validated.schemes)]
      : [...ALLOWED_NAVIGATION_SCHEMES];

  return Object.freeze({
    schemes: Object.freeze(schemes),
    host: normalizedHost,
    port: validated.port,
  });
}

/**
 * Validates and normalizes an allow-list of origins. Fails closed on empty/invalid
 * specs, wildcards, missing ports, and (by default) non-loopback hosts.
 */
export function normalizeAllowedOrigins(
  allowedOrigins: AllowedOriginsInput,
  options: NormalizeAllowedOriginsOptions = {},
): readonly AllowedOriginEntry[] {
  const loopbackOnly = options.loopbackOnly ?? true;
  if (!Array.isArray(allowedOrigins as unknown)) {
    throw new BrowserDriverGuardError("disallowed_origin", "Allowed origins must be an array.");
  }
  return Object.freeze(
    allowedOrigins.map((entry: AllowedOriginSpec) =>
      parseSingleAllowedOriginSpec(entry, loopbackOnly),
    ),
  );
}

export interface CreateLoopbackAllowListOptions {
  readonly schemes?: readonly AllowedNavigationScheme[];
  readonly hosts?: readonly LoopbackHost[];
}

/**
 * Builds a strict loopback allow-list (`127.0.0.1`, `localhost`, `[::1]`)
 * restricted to the given explicit port(s) and `http`/`https` schemes.
 */
export function createLoopbackAllowList(
  ports: readonly number[],
  options: CreateLoopbackAllowListOptions = {},
): readonly AllowedOriginEntry[] {
  if (!Array.isArray(ports as unknown) || ports.length === 0) {
    throw new BrowserDriverGuardError(
      "disallowed_origin",
      "createLoopbackAllowList requires at least one explicit port.",
    );
  }
  const hosts = options.hosts ?? LOOPBACK_HOSTS;
  const schemes = options.schemes ?? ALLOWED_NAVIGATION_SCHEMES;
  if (hosts.length === 0 || schemes.length === 0) {
    throw new BrowserDriverGuardError(
      "disallowed_origin",
      "createLoopbackAllowList requires non-empty hosts and schemes.",
    );
  }
  for (const host of hosts) {
    if (!isStrictLoopbackHost(host)) {
      throw new BrowserDriverGuardError("disallowed_origin", `Host "${host}" is not a strict loopback host.`);
    }
  }
  for (const scheme of schemes) {
    if (!ALLOWED_SCHEME_SET.has(scheme)) {
      throw new BrowserDriverGuardError("disallowed_origin", `Scheme "${scheme}" is not allowed.`);
    }
  }

  const uniquePorts = [...new Set(ports)];
  const entries: AllowedOriginEntry[] = [];
  for (const port of uniquePorts) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new BrowserDriverGuardError(
        "disallowed_origin",
        `Port ${String(port)} must be an integer between 1 and 65535.`,
      );
    }
    for (const host of hosts) {
      entries.push(
        Object.freeze({
          schemes: Object.freeze([...new Set(schemes)]),
          host,
          port,
        }),
      );
    }
  }
  return Object.freeze(entries);
}

// ---------------------------------------------------------------------------
// 5. Navigation & Redirect Guard (`checkNavigation`)
// ---------------------------------------------------------------------------

export interface CertificateErrorDetails {
  readonly code: string;
  readonly message?: string;
}

export const certificateErrorDetailsSchema: z.ZodType<CertificateErrorDetails> = z.looseObject({
  code: z.string().trim().min(1),
  message: z.string().optional(),
});

export interface CheckNavigationOptions {
  readonly eventKind?: NavigationEventKind;
  readonly redirectKind?: RedirectKind;
  readonly redirectChain?: readonly string[];
  readonly certificateError?: CertificateErrorDetails | null;
  readonly isCertificateError?: boolean;
  readonly targetId?: string;
  readonly activeTargetId?: string;
  readonly loopbackOnly?: boolean;
  readonly timestamp?: string;
}

export interface NavigationCheckInput extends CheckNavigationOptions {
  readonly url: string;
  readonly allowedHosts: AllowedOriginsInput;
}

export interface NavigationFollowDecision {
  readonly decision: "follow";
  readonly action: "follow";
  readonly eventKind: NavigationEventKind;
  readonly url: string;
  readonly origin: string;
  readonly standardOrigin: string;
  readonly sanitizedUrl: string;
  readonly scheme: AllowedNavigationScheme;
  readonly host: string;
  readonly port: number;
  readonly endsStep: false;
  readonly endsSession: false;
}

export interface NavigationRefuseDecision {
  readonly decision: "refuse";
  readonly action: "stop_and_refuse";
  readonly code: "disallowed_origin" | "disallowed_redirect" | "certificate_error";
  readonly reasonCode: NavigationReasonCode;
  readonly eventKind: NavigationEventKind;
  readonly redirectKind?: RedirectKind;
  readonly failedHopIndex?: number;
  readonly sanitizedUrl: string;
  readonly endsStep: true;
  readonly endsSession: boolean;
  readonly message: string;
  readonly traceEvent: BrowserGuardTraceRefusal;
}

export type NavigationDecision = NavigationFollowDecision | NavigationRefuseDecision;

export const checkNavigationOptionsSchema = z.looseObject({
  eventKind: navigationEventKindSchema.optional(),
  redirectKind: redirectKindSchema.optional(),
  redirectChain: z.array(z.string()).optional(),
  certificateError: certificateErrorDetailsSchema.nullable().optional(),
  isCertificateError: z.boolean().optional(),
  targetId: z.string().min(1).optional(),
  activeTargetId: z.string().min(1).optional(),
  loopbackOnly: z.boolean().optional(),
  timestamp: z.string().optional(),
});

function buildNavigationRefusal(params: {
  readonly code: "disallowed_origin" | "disallowed_redirect" | "certificate_error";
  readonly reasonCode: NavigationReasonCode;
  readonly eventKind: NavigationEventKind;
  readonly redirectKind?: RedirectKind;
  readonly failedHopIndex?: number;
  readonly sanitizedUrl: string;
  readonly endsSession: boolean;
  readonly targetId?: string;
  readonly activeTargetId?: string;
  readonly timestamp?: string;
  readonly message: string;
}): NavigationRefuseDecision {
  const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
    type: "browser_guard_refusal",
    timestamp: resolveTimestamp(params.timestamp),
    code: params.code,
    reasonCode: params.reasonCode,
    eventKind: params.eventKind,
    endsStep: true,
    endsSession: params.endsSession,
    ...(params.targetId !== undefined ? { targetId: params.targetId } : {}),
    ...(params.activeTargetId !== undefined ? { activeTargetId: params.activeTargetId } : {}),
    sanitizedUrl: params.sanitizedUrl,
    ...(params.redirectKind !== undefined ? { redirectKind: params.redirectKind } : {}),
    ...(params.failedHopIndex !== undefined ? { failedHopIndex: params.failedHopIndex } : {}),
    message: params.message,
  });

  return Object.freeze({
    decision: "refuse",
    action: "stop_and_refuse",
    code: params.code,
    reasonCode: params.reasonCode,
    eventKind: params.eventKind,
    ...(params.redirectKind !== undefined ? { redirectKind: params.redirectKind } : {}),
    ...(params.failedHopIndex !== undefined ? { failedHopIndex: params.failedHopIndex } : {}),
    sanitizedUrl: params.sanitizedUrl,
    endsStep: true,
    endsSession: params.endsSession,
    message: params.message,
    traceEvent,
  });
}

function evaluateSingleUrlAgainstAllowList(
  rawUrl: string,
  allowedEntries: readonly AllowedOriginEntry[],
  loopbackOnly: boolean,
):
  | { readonly ok: true; readonly parsed: ParsedStrictNavigationUrl }
  | {
      readonly ok: false;
      readonly reasonCode: NavigationReasonCode;
      readonly sanitizedUrl: string;
      readonly message: string;
    } {
  const parsed = parseStrictNavigationUrl(rawUrl);
  if (!parsed.ok) {
    return parsed;
  }

  if (loopbackOnly && !isStrictLoopbackHost(parsed.host)) {
    return {
      ok: false,
      reasonCode: "host_not_allowed",
      sanitizedUrl: parsed.sanitizedUrl,
      message: `Host "${parsed.host}" is not a permitted loopback host.`,
    };
  }

  let hostMatched = false;
  let hostAndPortMatched = false;

  for (const entry of allowedEntries) {
    if (entry.host !== parsed.host) continue;
    hostMatched = true;
    if (entry.port !== parsed.port) continue;
    hostAndPortMatched = true;
    if (entry.schemes.includes(parsed.scheme)) {
      return { ok: true, parsed };
    }
  }

  if (hostAndPortMatched) {
    return {
      ok: false,
      reasonCode: "scheme_not_allowed",
      sanitizedUrl: parsed.sanitizedUrl,
      message: `Scheme "${parsed.scheme}:" is not permitted for ${parsed.host}:${parsed.port}.`,
    };
  }
  if (hostMatched) {
    return {
      ok: false,
      reasonCode: "port_not_allowed",
      sanitizedUrl: parsed.sanitizedUrl,
      message: `Port ${parsed.port} is not in the explicit allow-list for host "${parsed.host}".`,
    };
  }
  return {
    ok: false,
    reasonCode: "host_not_allowed",
    sanitizedUrl: parsed.sanitizedUrl,
    message: `Host "${parsed.host}" is not in the allowed-origins list.`,
  };
}

/**
 * Pure navigation & redirect guard.
 * Checks EVERY navigation event (`typed_url`, `link_click`, `redirect`,
 * `history`, `popup`, `new_tab`) BEFORE completion.
 *
 * - Certificate errors and interstitial pages end the session (`certificate_error`).
 * - Disallowed redirects (including any disallowed intermediate hop in a
 *   `redirectChain`) stop and refuse with `disallowed_redirect`.
 * - All other disallowed URLs/schemes/hosts/ports/userinfo stop and refuse with
 *   `disallowed_origin` and exact `reasonCode`.
 */
export function checkNavigation(input: NavigationCheckInput): NavigationDecision;
export function checkNavigation(
  url: string,
  allowedHosts: AllowedOriginsInput,
  options?: CheckNavigationOptions,
): NavigationDecision;
export function checkNavigation(
  urlOrInput: string | NavigationCheckInput,
  maybeAllowedHosts?: AllowedOriginsInput,
  maybeOptions?: CheckNavigationOptions,
): NavigationDecision {
  const input: NavigationCheckInput =
    typeof urlOrInput === "string"
      ? {
          url: urlOrInput,
          allowedHosts: maybeAllowedHosts ?? [],
          ...(maybeOptions ?? {}),
        }
      : urlOrInput;

  const opts = checkNavigationOptionsSchema.parse(input);
  const eventKind: NavigationEventKind = opts.eventKind ?? "typed_url";
  const loopbackOnly = opts.loopbackOnly ?? true;
  const isRedirect = eventKind === "redirect";
  const refusalCode: "disallowed_origin" | "disallowed_redirect" = isRedirect
    ? "disallowed_redirect"
    : "disallowed_origin";

  // 1. Certificate error ALWAYS terminates the session immediately. There is no override.
  if (opts.isCertificateError === true || opts.certificateError != null) {
    const certCode = opts.certificateError?.code ?? "CERT_ERROR";
    return buildNavigationRefusal({
      code: "certificate_error",
      reasonCode: "certificate_error",
      eventKind,
      redirectKind: opts.redirectKind,
      sanitizedUrl: sanitizeUrlForTrace(input.url),
      endsSession: true,
      targetId: opts.targetId,
      activeTargetId: opts.activeTargetId,
      timestamp: opts.timestamp,
      message: `Certificate error (${certCode}) encountered; browser session must terminate immediately.`,
    });
  }

  // 2. Normalize allow-list (fail closed if malformed or containing non-loopback entries).
  let allowedEntries: readonly AllowedOriginEntry[];
  try {
    allowedEntries = normalizeAllowedOrigins(input.allowedHosts, { loopbackOnly });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Invalid allowed-origins policy.";
    return buildNavigationRefusal({
      code: refusalCode,
      reasonCode: "host_not_allowed",
      eventKind,
      redirectKind: opts.redirectKind,
      sanitizedUrl: sanitizeUrlForTrace(input.url),
      endsSession: false,
      targetId: opts.targetId,
      activeTargetId: opts.activeTargetId,
      timestamp: opts.timestamp,
      message: `Allowed-origins policy rejected navigation (fail-closed): ${detail}`,
    });
  }

  // 3. If a redirect chain is provided, EVERY intermediate hop must also be allowed.
  if (opts.redirectChain && opts.redirectChain.length > 0) {
    for (let i = 0; i < opts.redirectChain.length; i += 1) {
      const hopUrl = opts.redirectChain[i] ?? "";
      const hopEval = evaluateSingleUrlAgainstAllowList(hopUrl, allowedEntries, loopbackOnly);
      if (!hopEval.ok) {
        const isCert = hopEval.reasonCode === "certificate_error";
        return buildNavigationRefusal({
          code: isCert ? "certificate_error" : "disallowed_redirect",
          reasonCode: hopEval.reasonCode,
          eventKind,
          redirectKind: opts.redirectKind,
          failedHopIndex: i,
          sanitizedUrl: hopEval.sanitizedUrl,
          endsSession: isCert,
          targetId: opts.targetId,
          activeTargetId: opts.activeTargetId,
          timestamp: opts.timestamp,
          message: `Redirect chain hop ${i} refused: ${hopEval.message}`,
        });
      }
    }
  }

  // 4. Evaluate the target URL itself.
  const evaluated = evaluateSingleUrlAgainstAllowList(input.url, allowedEntries, loopbackOnly);
  if (!evaluated.ok) {
    const isCert = evaluated.reasonCode === "certificate_error";
    return buildNavigationRefusal({
      code: isCert ? "certificate_error" : refusalCode,
      reasonCode: evaluated.reasonCode,
      eventKind,
      redirectKind: opts.redirectKind,
      sanitizedUrl: evaluated.sanitizedUrl,
      endsSession: isCert,
      targetId: opts.targetId,
      activeTargetId: opts.activeTargetId,
      timestamp: opts.timestamp,
      message: evaluated.message,
    });
  }

  return Object.freeze({
    decision: "follow",
    action: "follow",
    eventKind,
    url: evaluated.parsed.href,
    origin: evaluated.parsed.origin,
    standardOrigin: evaluated.parsed.standardOrigin,
    sanitizedUrl: evaluated.parsed.sanitizedUrl,
    scheme: evaluated.parsed.scheme,
    host: evaluated.parsed.host,
    port: evaluated.parsed.port,
    endsStep: false,
    endsSession: false,
  });
}

// ---------------------------------------------------------------------------
// 6. Single-Tab Invariant (`onNewTarget` & `createSingleTabController`)
// ---------------------------------------------------------------------------

export interface OnNewTargetOptions {
  readonly kind?: NewTargetKind;
  readonly targetId?: string;
  readonly activeTargetId?: string;
  readonly source?: OriginReadSource;
  readonly certificateError?: CertificateErrorDetails | null;
  readonly isCertificateError?: boolean;
  readonly loopbackOnly?: boolean;
  readonly timestamp?: string;
}

export interface OnNewTargetInput extends OnNewTargetOptions {
  readonly url: string;
  readonly allowedHosts: AllowedOriginsInput;
}

export interface NewTargetFollowDecision {
  readonly decision: "follow";
  readonly action: "load_in_active_and_close_new";
  readonly targetKind: NewTargetKind;
  readonly closeNewTarget: true;
  readonly loadUrlInActiveTarget: string;
  readonly origin: string;
  readonly sanitizedUrl: string;
  readonly viewStale: true;
  readonly endsStep: false;
  readonly endsSession: false;
}

export interface NewTargetRefuseDecision {
  readonly decision: "refuse";
  readonly action: "close_new_and_refuse";
  readonly targetKind: NewTargetKind;
  readonly closeNewTarget: true;
  readonly code: "disallowed_origin" | "certificate_error" | "untrusted_origin_source";
  readonly reasonCode: NavigationReasonCode | "untrusted_origin_source";
  readonly sanitizedUrl: string;
  readonly viewStale: true;
  readonly endsStep: true;
  readonly endsSession: boolean;
  readonly message: string;
  readonly traceEvent: BrowserGuardTraceRefusal;
}

export type NewTargetDecision = NewTargetFollowDecision | NewTargetRefuseDecision;

/**
 * Pure handler for popup / new-tab target creation.
 *
 * - Inspects the new target's URL strictly via a trusted host channel.
 * - If allowed: instructs the driver to load the URL in the single active page
 *   and close the new target.
 * - If disallowed (or untrusted source): instructs the driver to close the new
 *   target and emits a structured trace refusal.
 * - In BOTH cases, `closeNewTarget: true` and `viewStale: true` so prior view
 *   snapshots are always invalidated.
 */
export function onNewTarget(input: OnNewTargetInput): NewTargetDecision;
export function onNewTarget(
  url: string,
  allowedHosts: AllowedOriginsInput,
  options?: OnNewTargetOptions,
): NewTargetDecision;
export function onNewTarget(
  urlOrInput: string | OnNewTargetInput,
  maybeAllowedHosts?: AllowedOriginsInput,
  maybeOptions?: OnNewTargetOptions,
): NewTargetDecision {
  const input: OnNewTargetInput =
    typeof urlOrInput === "string"
      ? {
          url: urlOrInput,
          allowedHosts: maybeAllowedHosts ?? [],
          ...(maybeOptions ?? {}),
        }
      : urlOrInput;

  const targetKind: NewTargetKind = input.kind ?? "popup";
  const source: OriginReadSource = input.source ?? "cdp_target_url";

  if (!TRUSTED_ORIGIN_SOURCE_SET.has(source)) {
    const sanitizedUrl = sanitizeUrlForTrace(input.url);
    const message = `New target URL from untrusted source "${source}" refused; target closed.`;
    const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
      type: "browser_guard_refusal",
      timestamp: resolveTimestamp(input.timestamp),
      code: "untrusted_origin_source",
      reasonCode: "untrusted_origin_source",
      eventKind: targetKind,
      endsStep: true,
      endsSession: false,
      ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
      ...(input.activeTargetId !== undefined ? { activeTargetId: input.activeTargetId } : {}),
      sanitizedUrl,
      originSource: source,
      viewStale: true,
      message,
    });
    return Object.freeze({
      decision: "refuse",
      action: "close_new_and_refuse",
      targetKind,
      closeNewTarget: true,
      code: "untrusted_origin_source",
      reasonCode: "untrusted_origin_source",
      sanitizedUrl,
      viewStale: true,
      endsStep: true,
      endsSession: false,
      message,
      traceEvent,
    });
  }

  const navDecision = checkNavigation({
    url: input.url,
    allowedHosts: input.allowedHosts,
    eventKind: targetKind,
    certificateError: input.certificateError,
    isCertificateError: input.isCertificateError,
    targetId: input.targetId,
    activeTargetId: input.activeTargetId,
    loopbackOnly: input.loopbackOnly,
    timestamp: input.timestamp,
  });

  if (navDecision.decision === "follow") {
    return Object.freeze({
      decision: "follow",
      action: "load_in_active_and_close_new",
      targetKind,
      closeNewTarget: true,
      loadUrlInActiveTarget: navDecision.url,
      origin: navDecision.origin,
      sanitizedUrl: navDecision.sanitizedUrl,
      viewStale: true,
      endsStep: false,
      endsSession: false,
    });
  }

  const refusedCode =
    navDecision.code === "certificate_error" ? "certificate_error" : "disallowed_origin";
  const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
    ...navDecision.traceEvent,
    code: refusedCode,
    originSource: source,
    viewStale: true,
  });

  return Object.freeze({
    decision: "refuse",
    action: "close_new_and_refuse",
    targetKind,
    closeNewTarget: true,
    code: refusedCode,
    reasonCode: navDecision.reasonCode,
    sanitizedUrl: navDecision.sanitizedUrl,
    viewStale: true,
    endsStep: true,
    endsSession: navDecision.endsSession,
    message: navDecision.message,
    traceEvent,
  });
}

// ---------------------------------------------------------------------------
// 7. Trusted Origin Verification (Anti-Spoofing)
// ---------------------------------------------------------------------------

export interface TrustedChannelOriginReading {
  readonly source: OriginReadSource;
  /** Trusted URL reported by CDP / Playwright frame / navigation response. */
  readonly url?: string;
  /** Trusted origin string returned by isolated-world native `Window.origin` getter. */
  readonly origin?: string;
  readonly isIsolatedWorld?: boolean;
  readonly nativeGetterUsed?: boolean;
  readonly worldId?: string;
}

export interface VerifyTrustedOriginInput {
  readonly trustedChannel: TrustedChannelOriginReading;
  /** Optional CDP / Playwright frame URL to cross-check against isolated-world origin. */
  readonly cdpUrl?: string;
  /**
   * Optional origin string claimed by page script (e.g. `window.location.origin`).
   * NEVER trusted for policy; if provided and discordant with the trusted channel,
   * explicitly triggers `origin_spoof_detected`.
   */
  readonly pageScriptClaimedOrigin?: string;
  readonly allowedHosts: AllowedOriginsInput;
  readonly loopbackOnly?: boolean;
  readonly targetId?: string;
  readonly timestamp?: string;
}

export const trustedChannelOriginReadingSchema: z.ZodType<TrustedChannelOriginReading> =
  z.looseObject({
    source: originReadSourceSchema,
    url: z.string().optional(),
    origin: z.string().optional(),
    isIsolatedWorld: z.boolean().optional(),
    nativeGetterUsed: z.boolean().optional(),
    worldId: z.string().min(1).optional(),
  });

export interface TrustedOriginVerifiedResult {
  readonly ok: true;
  readonly trusted: true;
  readonly allowed: true;
  readonly origin: string;
  readonly standardOrigin: string;
  readonly host: string;
  readonly port: number;
  readonly scheme: AllowedNavigationScheme;
  readonly derivedFrom: TrustedOriginSource;
  readonly spoofDetected: false;
}

export interface TrustedOriginRefusedResult {
  readonly ok: false;
  readonly trusted: false;
  readonly allowed: false;
  readonly code: "untrusted_origin_source" | "origin_spoof_detected" | "disallowed_origin";
  readonly spoofDetected: boolean;
  readonly endsStep: true;
  readonly message: string;
  readonly traceEvent: BrowserGuardTraceRefusal;
}

export type TrustedOriginVerificationResult =
  | TrustedOriginVerifiedResult
  | TrustedOriginRefusedResult;

function buildOriginVerificationRefusal(params: {
  readonly code: "untrusted_origin_source" | "origin_spoof_detected" | "disallowed_origin";
  readonly spoofDetected: boolean;
  readonly originSource: OriginReadSource;
  readonly sanitizedUrl?: string;
  readonly targetId?: string;
  readonly timestamp?: string;
  readonly message: string;
}): TrustedOriginRefusedResult {
  const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
    type: "browser_guard_refusal",
    timestamp: resolveTimestamp(params.timestamp),
    code: params.code,
    reasonCode: params.code,
    eventKind: "origin_verification",
    endsStep: true,
    endsSession: false,
    ...(params.targetId !== undefined ? { targetId: params.targetId } : {}),
    ...(params.sanitizedUrl !== undefined ? { sanitizedUrl: params.sanitizedUrl } : {}),
    originSource: params.originSource,
    message: params.message,
  });

  return Object.freeze({
    ok: false,
    trusted: false,
    allowed: false,
    code: params.code,
    spoofDetected: params.spoofDetected,
    endsStep: true,
    message: params.message,
    traceEvent,
  });
}

function normalizeClaimedOriginForComparison(rawOrigin: string): string | null {
  const parsed = parseStrictNavigationUrl(rawOrigin);
  if (!parsed.ok) return null;
  return parsed.origin;
}

/**
 * Verifies the active page's origin strictly from a trusted browser/driver channel
 * (CDP target URL, CDP navigation response, Playwright `frame.url()`, or a private
 * isolated world invoking the native `Window.origin` getter).
 *
 * - Rejects any reading from page script (`page_script`, `window_location_origin`,
 *   `document_origin`, `dom_attribute`, `unknown`).
 * - Cross-checks isolated-world origin against CDP URL when both are provided.
 * - Catches origin spoofing when `pageScriptClaimedOrigin` disagrees with the
 *   trusted origin.
 * - Verifies the trusted origin against `allowedHosts`.
 */
export function verifyTrustedOrigin(
  input: VerifyTrustedOriginInput,
): TrustedOriginVerificationResult {
  const channel = trustedChannelOriginReadingSchema.parse(input.trustedChannel);
  const loopbackOnly = input.loopbackOnly ?? true;

  // 1. Refuse untrusted origin sources outright.
  if (!TRUSTED_ORIGIN_SOURCE_SET.has(channel.source)) {
    return buildOriginVerificationRefusal({
      code: "untrusted_origin_source",
      spoofDetected: false,
      originSource: channel.source,
      sanitizedUrl: sanitizeUrlForTrace(channel.url ?? channel.origin ?? ""),
      targetId: input.targetId,
      timestamp: input.timestamp,
      message: `Origin source "${channel.source}" is untrusted; policy never trusts page-script values.`,
    });
  }

  const trustedSource = channel.source as TrustedOriginSource;

  // 2. For isolated-world readings, require positive proof of both isolated world and native getter.
  if (trustedSource === "isolated_world_native_getter") {
    if (channel.isIsolatedWorld !== true || channel.nativeGetterUsed !== true) {
      return buildOriginVerificationRefusal({
        code: "untrusted_origin_source",
        spoofDetected: false,
        originSource: trustedSource,
        sanitizedUrl: sanitizeUrlForTrace(channel.origin ?? channel.url ?? ""),
        targetId: input.targetId,
        timestamp: input.timestamp,
        message:
          "Isolated-world origin reading requires positive isIsolatedWorld=true and nativeGetterUsed=true.",
      });
    }
  }

  // 3. Extract and strictly parse the trusted reading's URL/origin.
  const rawCandidate =
    trustedSource === "isolated_world_native_getter"
      ? (channel.origin ?? channel.url ?? "")
      : (channel.url ?? channel.origin ?? "");

  const parsedPrimary = parseStrictNavigationUrl(rawCandidate);
  if (!parsedPrimary.ok) {
    return buildOriginVerificationRefusal({
      code: "disallowed_origin",
      spoofDetected: false,
      originSource: trustedSource,
      sanitizedUrl: parsedPrimary.sanitizedUrl,
      targetId: input.targetId,
      timestamp: input.timestamp,
      message: `Trusted origin reading failed strict URL parsing: ${parsedPrimary.message}`,
    });
  }

  // 4. Cross-check against CDP URL when provided.
  if (input.cdpUrl !== undefined) {
    const parsedCdp = parseStrictNavigationUrl(input.cdpUrl);
    if (!parsedCdp.ok) {
      return buildOriginVerificationRefusal({
        code: "origin_spoof_detected",
        spoofDetected: true,
        originSource: trustedSource,
        sanitizedUrl: parsedCdp.sanitizedUrl,
        targetId: input.targetId,
        timestamp: input.timestamp,
        message: `CDP target URL failed strict validation while cross-checking trusted origin: ${parsedCdp.message}`,
      });
    }
    if (parsedCdp.origin !== parsedPrimary.origin) {
      return buildOriginVerificationRefusal({
        code: "origin_spoof_detected",
        spoofDetected: true,
        originSource: trustedSource,
        sanitizedUrl: parsedCdp.sanitizedUrl,
        targetId: input.targetId,
        timestamp: input.timestamp,
        message: `Origin mismatch between ${trustedSource} (${parsedPrimary.origin}) and CDP target URL (${parsedCdp.origin}).`,
      });
    }
  }

  // 5. Catch page-script origin spoof attempts.
  if (input.pageScriptClaimedOrigin !== undefined) {
    const claimedNormalized = normalizeClaimedOriginForComparison(input.pageScriptClaimedOrigin);
    if (claimedNormalized === null || claimedNormalized !== parsedPrimary.origin) {
      return buildOriginVerificationRefusal({
        code: "origin_spoof_detected",
        spoofDetected: true,
        originSource: trustedSource,
        sanitizedUrl: parsedPrimary.sanitizedUrl,
        targetId: input.targetId,
        timestamp: input.timestamp,
        message: `Origin spoof detected: page script claimed an origin that disagrees with trusted ${trustedSource} (${parsedPrimary.origin}).`,
      });
    }
  }

  // 6. Validate trusted origin against allowed-origins policy.
  const navCheck = checkNavigation({
    url: parsedPrimary.href,
    allowedHosts: input.allowedHosts,
    eventKind: "typed_url",
    loopbackOnly,
    targetId: input.targetId,
    timestamp: input.timestamp,
  });

  if (navCheck.decision === "refuse") {
    return buildOriginVerificationRefusal({
      code: "disallowed_origin",
      spoofDetected: false,
      originSource: trustedSource,
      sanitizedUrl: navCheck.sanitizedUrl,
      targetId: input.targetId,
      timestamp: input.timestamp,
      message: `Trusted origin (${parsedPrimary.origin}) is not permitted: ${navCheck.message}`,
    });
  }

  return Object.freeze({
    ok: true,
    trusted: true,
    allowed: true,
    origin: parsedPrimary.origin,
    standardOrigin: parsedPrimary.standardOrigin,
    host: parsedPrimary.host,
    port: parsedPrimary.port,
    scheme: parsedPrimary.scheme,
    derivedFrom: trustedSource,
    spoofDetected: false,
  });
}

// ---------------------------------------------------------------------------
// 8. Download Guard (Downloads Strictly Disabled & Refused)
// ---------------------------------------------------------------------------

export interface DownloadEventInput {
  readonly url?: string;
  readonly suggestedFilename?: string;
  readonly mimeType?: string;
  readonly targetId?: string;
  readonly activeTargetId?: string;
  readonly timestamp?: string;
}

export const downloadEventInputSchema: z.ZodType<DownloadEventInput> = z.looseObject({
  url: z.string().optional(),
  suggestedFilename: z.string().optional(),
  mimeType: z.string().optional(),
  targetId: z.string().min(1).optional(),
  activeTargetId: z.string().min(1).optional(),
  timestamp: z.string().optional(),
});

export interface DownloadRefuseDecision {
  readonly decision: "refuse";
  readonly action: "cancel_and_refuse";
  readonly cancelDownload: true;
  readonly code: "download_refused";
  readonly reasonCode: "download_refused";
  readonly endsStep: true;
  readonly endsSession: false;
  readonly sanitizedUrl: string;
  readonly message: string;
  readonly traceEvent: BrowserGuardTraceRefusal;
}

/**
 * Unconditionally refuses and cancels any browser download attempt in slices 1-3,
 * emitting a structured `download_refused` trace event without leaking URL tokens
 * or writing any bytes to disk.
 */
export function checkDownload(event: DownloadEventInput = {}): DownloadRefuseDecision {
  const parsed = downloadEventInputSchema.parse(event);
  const sanitizedUrl = parsed.url ? sanitizeUrlForTrace(parsed.url) : "";
  const message =
    "Browser downloads are disabled; download canceled and refused. Retrieve files via scripts or exports.";

  const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
    type: "browser_guard_refusal",
    timestamp: resolveTimestamp(parsed.timestamp),
    code: "download_refused",
    reasonCode: "download_refused",
    eventKind: "download",
    endsStep: true,
    endsSession: false,
    ...(parsed.targetId !== undefined ? { targetId: parsed.targetId } : {}),
    ...(parsed.activeTargetId !== undefined ? { activeTargetId: parsed.activeTargetId } : {}),
    ...(sanitizedUrl ? { sanitizedUrl } : {}),
    message,
  });

  return Object.freeze({
    decision: "refuse",
    action: "cancel_and_refuse",
    cancelDownload: true,
    code: "download_refused",
    reasonCode: "download_refused",
    endsStep: true,
    endsSession: false,
    sanitizedUrl,
    message,
    traceEvent,
  });
}

// ---------------------------------------------------------------------------
// 9. Debug Overlay Guard (No Live-Page Overlays)
// ---------------------------------------------------------------------------

export type DebugOverlayDecision =
  | {
      readonly decision: "follow";
      readonly target: "trace_screenshot_copy";
    }
  | {
      readonly decision: "refuse";
      readonly target: "live_page";
      readonly code: "live_page_overlay_forbidden";
      readonly endsStep: true;
      readonly message: string;
      readonly traceEvent: BrowserGuardTraceRefusal;
    };

/**
 * Enforces #3508 item 7: debug markers (e.g. click indicators) may be drawn ONLY
 * on the trace copy of a screenshot, never injected into the live page DOM.
 */
export function checkDebugOverlayTarget(
  target: DebugOverlayTarget,
  timestamp?: string,
): DebugOverlayDecision {
  if (target === "trace_screenshot_copy") {
    return Object.freeze({ decision: "follow", target: "trace_screenshot_copy" });
  }
  const message =
    "Debug overlays must never be injected into the live page; draw markers on the trace screenshot copy only.";
  const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
    type: "browser_guard_refusal",
    timestamp: resolveTimestamp(timestamp),
    code: "live_page_overlay_forbidden",
    reasonCode: "live_page_overlay_forbidden",
    eventKind: "debug_overlay",
    endsStep: true,
    endsSession: false,
    message,
  });
  return Object.freeze({
    decision: "refuse",
    target: "live_page",
    code: "live_page_overlay_forbidden",
    endsStep: true,
    message,
    traceEvent,
  });
}

// ---------------------------------------------------------------------------
// 10. Fixed Hardened Browser Launch Specification & Validation
// ---------------------------------------------------------------------------

export const ALLOWED_REMOTE_DEBUGGING_ADDRESSES = ["127.0.0.1", "::1"] as const;
export type AllowedRemoteDebuggingAddress = (typeof ALLOWED_REMOTE_DEBUGGING_ADDRESSES)[number];

const ALLOWED_DEBUG_ADDR_SET: ReadonlySet<string> = new Set(ALLOWED_REMOTE_DEBUGGING_ADDRESSES);

export interface HardenedLaunchConfig {
  readonly headless: boolean;
  readonly ignoreHTTPSErrors: false;
  readonly acceptDownloads: false;
  readonly cdpDownloadBehavior: "deny";
  readonly sandboxEnabled: true;
  readonly isolatedFreshProfile: true;
  readonly signedInProfileAllowed: false;
  readonly livePageOverlaysAllowed: false;
  readonly userDataDir: string;
  readonly remoteDebuggingAddress: AllowedRemoteDebuggingAddress;
  readonly remoteDebuggingPort: number;
  readonly args: readonly string[];
}

export interface BuildHardenedLaunchConfigOptions {
  /** Fresh isolated temporary user-data directory for this single session. */
  readonly userDataDir: string;
  /** Optional headless mode toggle (default `true`). */
  readonly headless?: boolean;
  /** Strictly loopback remote debugging bind address (`"127.0.0.1"` or `"::1"`). */
  readonly remoteDebuggingAddress?: AllowedRemoteDebuggingAddress;
  /** Ephemeral (`0`) or explicit loopback debugging port (`1024..65535`). */
  readonly remoteDebuggingPort?: number;
  /**
   * Optional extra Chromium flags, audited strictly against forbidden flags
   * and non-loopback debugging bindings.
   */
  readonly extraArgs?: readonly string[];
}

function normalizeFlagName(arg: string): { readonly name: string; readonly value: string | null } {
  const eqIndex = arg.indexOf("=");
  const rawName = (eqIndex === -1 ? arg : arg.slice(0, eqIndex)).trim().toLowerCase();
  const value = eqIndex === -1 ? null : arg.slice(eqIndex + 1).trim();
  // Normalize single-dash Chromium flag synonyms like `-no-sandbox` -> `--no-sandbox`.
  const normalizedName =
    rawName.startsWith("-") && !rawName.startsWith("--") ? `-${rawName}` : rawName;
  return { name: normalizedName, value };
}

function inspectLaunchArgsForViolations(args: readonly string[]): string[] {
  const violations: string[] = [];
  const seenFlags = new Set<string>();

  for (let i = 0; i < args.length; i += 1) {
    const rawArg = args[i] ?? "";
    if (typeof rawArg !== "string" || rawArg.trim().length === 0) {
      violations.push(`Launch arg at index ${i} is empty or not a string.`);
      continue;
    }
    if (CONTROL_CHAR_RE.test(rawArg)) {
      violations.push(`Launch arg at index ${i} contains control characters.`);
      continue;
    }
    const { name, value } = normalizeFlagName(rawArg);
    seenFlags.add(name);

    if (FORBIDDEN_LAUNCH_FLAG_SET.has(name)) {
      violations.push(`Forbidden security-weakening launch flag: "${name}".`);
      continue;
    }

    // Catch `--disable-features=IsolateOrigins,...` or `--disable-features IsolateOrigins`.
    if (name === "--disable-features") {
      const featureList = (value ?? args[i + 1] ?? "").toLowerCase();
      for (const forbiddenFeature of FORBIDDEN_DISABLED_FEATURES) {
        if (featureList.includes(forbiddenFeature)) {
          violations.push(
            `Forbidden feature disable in launch args: "${forbiddenFeature}" cannot be disabled.`,
          );
        }
      }
    }

    // Catch `--remote-debugging-address=...` or `--remote-debugging-address <addr>` on non-loopback.
    if (name === "--remote-debugging-address") {
      const addr = (value ?? args[i + 1] ?? "").trim().toLowerCase();
      if (!ALLOWED_DEBUG_ADDR_SET.has(addr)) {
        violations.push(
          `Non-loopback remote debugging address "${addr || "<empty>"}" is forbidden; must be 127.0.0.1 or ::1.`,
        );
      }
    }

    // Catch `--user-data-dir` passed inside raw args attempting to point at a signed-in profile.
    if (name === "--user-data-dir") {
      const dirVal = value ?? args[i + 1] ?? "";
      const dirViolations = inspectUserDataDirForViolations(dirVal);
      for (const v of dirViolations) {
        violations.push(`--user-data-dir flag violation: ${v}`);
      }
    }

    // Catch `--profile-directory=...` pointing at a persistent profile.
    if (name === "--profile-directory") {
      violations.push(
        "Selecting an existing browser '--profile-directory' is forbidden; use a fresh isolated temp profile.",
      );
    }
  }

  for (const requiredFlag of REQUIRED_HARDENING_FLAGS) {
    if (!seenFlags.has(requiredFlag)) {
      violations.push(`Missing required hardening launch flag: "${requiredFlag}".`);
    }
  }

  if (!seenFlags.has("--remote-debugging-address")) {
    violations.push('Missing required loopback binding flag: "--remote-debugging-address".');
  }

  return violations;
}

function inspectUserDataDirForViolations(userDataDir: string): string[] {
  const violations: string[] = [];
  if (typeof userDataDir !== "string" || userDataDir.trim().length === 0) {
    violations.push("userDataDir must be a non-empty absolute path.");
    return violations;
  }
  if (CONTROL_CHAR_RE.test(userDataDir)) {
    violations.push("userDataDir must not contain control characters.");
  }
  const normalizedPosix = userDataDir.replace(/\\/g, "/");
  if (!path.isAbsolute(userDataDir) && !normalizedPosix.startsWith("/")) {
    violations.push("userDataDir must be an absolute path to a fresh isolated temporary directory.");
  }
  if (normalizedPosix.split("/").includes("..")) {
    violations.push("userDataDir must not contain parent-directory ('..') traversal segments.");
  }
  for (const marker of SIGNED_IN_PROFILE_PATH_MARKERS) {
    if (marker.test(normalizedPosix)) {
      violations.push(
        `userDataDir appears to target a persistent or signed-in browser profile ("${marker.source}").`,
      );
    }
  }
  return violations;
}

export const hardenedLaunchConfigSchema: z.ZodType<HardenedLaunchConfig> = z
  .looseObject({
    headless: z.boolean(),
    ignoreHTTPSErrors: z.literal(false),
    acceptDownloads: z.literal(false),
    cdpDownloadBehavior: z.literal("deny"),
    sandboxEnabled: z.literal(true),
    isolatedFreshProfile: z.literal(true),
    signedInProfileAllowed: z.literal(false),
    livePageOverlaysAllowed: z.literal(false),
    userDataDir: z.string().trim().min(1),
    remoteDebuggingAddress: z.enum(ALLOWED_REMOTE_DEBUGGING_ADDRESSES),
    remoteDebuggingPort: z
      .number()
      .int()
      .refine((p) => p === 0 || (p >= 1024 && p <= 65535), {
        message: "remoteDebuggingPort must be 0 (ephemeral) or between 1024 and 65535.",
      }),
    args: z.array(z.string()),
  })
  .superRefine((val, ctx) => {
    const dirViolations = inspectUserDataDirForViolations(val.userDataDir);
    for (const msg of dirViolations) {
      ctx.addIssue({ code: "custom", path: ["userDataDir"], message: msg });
    }
    const argViolations = inspectLaunchArgsForViolations(val.args);
    for (const msg of argViolations) {
      ctx.addIssue({ code: "custom", path: ["args"], message: msg });
    }
    // Verify the `--remote-debugging-address` flag in args matches `remoteDebuggingAddress`.
    const debugArg = val.args.find((arg) => normalizeFlagName(arg).name === "--remote-debugging-address");
    if (debugArg !== undefined) {
      const { value } = normalizeFlagName(debugArg);
      if (value !== null && value !== val.remoteDebuggingAddress) {
        ctx.addIssue({
          code: "custom",
          path: ["args"],
          message: `Flag --remote-debugging-address=${value} disagrees with remoteDebuggingAddress="${val.remoteDebuggingAddress}".`,
        });
      }
    }
  });

export type ValidateHardenedLaunchResult =
  | { readonly ok: true; readonly config: HardenedLaunchConfig }
  | {
      readonly ok: false;
      readonly code: "hardened_launch_violation";
      readonly violations: readonly string[];
      readonly traceEvent: BrowserGuardTraceRefusal;
    };

/**
 * Validates any candidate browser launch config against all hardened invariants.
 * Rejects `ignoreHTTPSErrors: true`, `acceptDownloads: true`, non-loopback
 * debugging binds, sandbox-disabling flags, missing hardening flags, or
 * persistent/signed-in profile paths.
 */
export function validateHardenedLaunchConfig(
  candidate: unknown,
  timestamp?: string,
): ValidateHardenedLaunchResult {
  const result = hardenedLaunchConfigSchema.safeParse(candidate);
  if (result.success) {
    const frozenConfig: HardenedLaunchConfig = Object.freeze({
      headless: result.data.headless,
      ignoreHTTPSErrors: false,
      acceptDownloads: false,
      cdpDownloadBehavior: "deny",
      sandboxEnabled: true,
      isolatedFreshProfile: true,
      signedInProfileAllowed: false,
      livePageOverlaysAllowed: false,
      userDataDir: result.data.userDataDir,
      remoteDebuggingAddress: result.data.remoteDebuggingAddress,
      remoteDebuggingPort: result.data.remoteDebuggingPort,
      args: Object.freeze([...result.data.args]),
    });
    return Object.freeze({ ok: true, config: frozenConfig });
  }

  const violations = Object.freeze(
    result.error.issues.map((issue) => {
      const pathStr = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${pathStr}${issue.message}`;
    }),
  );
  const message = `Hardened browser launch config rejected (${violations.length} violation${violations.length === 1 ? "" : "s"}): ${violations[0] ?? "invalid configuration"}`;
  const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
    type: "browser_guard_refusal",
    timestamp: resolveTimestamp(timestamp),
    code: "hardened_launch_violation",
    reasonCode: "hardened_launch_violation",
    eventKind: "launch_config",
    endsStep: true,
    endsSession: true,
    message,
  });

  return Object.freeze({
    ok: false,
    code: "hardened_launch_violation",
    violations,
    traceEvent,
  });
}

/**
 * Validates a candidate launch config and throws `BrowserDriverGuardError`
 * if any security invariant is weakened or missing.
 */
export function assertHardenedLaunchConfig(candidate: unknown): HardenedLaunchConfig {
  const validated = validateHardenedLaunchConfig(candidate);
  if (!validated.ok) {
    throw new BrowserDriverGuardError(
      "hardened_launch_violation",
      validated.traceEvent.message,
      validated.violations,
    );
  }
  return validated.config;
}

/**
 * Constructs a deterministic, deeply frozen hardened browser launch specification.
 * Refuses any caller-supplied `extraArgs`, `remoteDebuggingAddress`, or
 * `userDataDir` that weakens security invariants.
 */
export function buildHardenedLaunchConfig(
  options: BuildHardenedLaunchConfigOptions,
): HardenedLaunchConfig {
  const remoteDebuggingAddress: AllowedRemoteDebuggingAddress =
    options.remoteDebuggingAddress ?? "127.0.0.1";
  const remoteDebuggingPort = options.remoteDebuggingPort ?? 0;
  const headless = options.headless ?? true;

  const baseArgs = HARDENED_CHROMIUM_ARGS.filter(
    (arg) => normalizeFlagName(arg).name !== "--remote-debugging-address",
  );
  const combinedArgs: string[] = [
    ...baseArgs,
    `--remote-debugging-address=${remoteDebuggingAddress}`,
    ...(headless ? ["--headless=new"] : []),
    ...(options.extraArgs ?? []),
  ];

  return assertHardenedLaunchConfig({
    headless,
    ignoreHTTPSErrors: false,
    acceptDownloads: false,
    cdpDownloadBehavior: "deny",
    sandboxEnabled: true,
    isolatedFreshProfile: true,
    signedInProfileAllowed: false,
    livePageOverlaysAllowed: false,
    userDataDir: options.userDataDir,
    remoteDebuggingAddress,
    remoteDebuggingPort,
    args: combinedArgs,
  });
}

// ---------------------------------------------------------------------------
// 11. Single-Tab State Machine Controller (`createSingleTabController`)
// ---------------------------------------------------------------------------

export interface CreateSingleTabControllerOptions {
  readonly activeTargetId: string;
  readonly allowedHosts: AllowedOriginsInput;
  readonly loopbackOnly?: boolean;
  readonly initialUrl?: string;
  readonly clock?: () => string;
  readonly onTraceRefusal?: (event: BrowserGuardTraceRefusal) => void;
}

export interface SingleTabStateSnapshot {
  readonly activeTargetId: string;
  /** Always contains strictly the single active target ID (length === 1). */
  readonly openTargetIds: readonly [string];
  readonly currentUrl: string | null;
  readonly currentTrustedOrigin: string | null;
  readonly viewGeneration: number;
  readonly viewStale: boolean;
  readonly sessionEnded: boolean;
  readonly sessionEndReason: BrowserRefusalCode | null;
  readonly refusalCount: number;
}

export interface ControllerNavigationEvent {
  readonly url: string;
  readonly eventKind: NavigationEventKind;
  readonly redirectKind?: RedirectKind;
  readonly redirectChain?: readonly string[];
  readonly certificateError?: CertificateErrorDetails | null;
  readonly isCertificateError?: boolean;
  readonly timestamp?: string;
}

export interface ControllerNewTargetEvent {
  readonly targetId: string;
  readonly url: string;
  readonly kind: NewTargetKind;
  readonly source?: OriginReadSource;
  readonly certificateError?: CertificateErrorDetails | null;
  readonly isCertificateError?: boolean;
  readonly timestamp?: string;
}

export interface ControllerOriginReadingEvent {
  readonly trustedChannel: TrustedChannelOriginReading;
  readonly cdpUrl?: string;
  readonly pageScriptClaimedOrigin?: string;
  readonly timestamp?: string;
}

export type ControllerNavigationOutcome =
  | (NavigationFollowDecision & {
      readonly activeTargetId: string;
      readonly viewGeneration: number;
      readonly viewStale: true;
    })
  | (NavigationRefuseDecision & {
      readonly activeTargetId: string;
      readonly viewGeneration: number;
      readonly viewStale: boolean;
    })
  | {
      readonly decision: "refuse";
      readonly action: "stop_and_refuse";
      readonly code: "session_ended";
      readonly reasonCode: "session_ended";
      readonly eventKind: NavigationEventKind;
      readonly activeTargetId: string;
      readonly viewGeneration: number;
      readonly viewStale: boolean;
      readonly endsStep: true;
      readonly endsSession: true;
      readonly sanitizedUrl: string;
      readonly message: string;
      readonly traceEvent: BrowserGuardTraceRefusal;
    };

export type ControllerNewTargetOutcome =
  | (NewTargetFollowDecision & {
      readonly activeTargetId: string;
      readonly closedTargetId: string;
      readonly viewGeneration: number;
      readonly viewStale: true;
    })
  | (NewTargetRefuseDecision & {
      readonly activeTargetId: string;
      readonly closedTargetId: string;
      readonly viewGeneration: number;
      readonly viewStale: true;
    })
  | {
      readonly decision: "refuse";
      readonly action: "close_new_and_refuse";
      readonly targetKind: NewTargetKind;
      readonly closeNewTarget: true;
      readonly activeTargetId: string;
      readonly closedTargetId: string;
      readonly viewGeneration: number;
      readonly viewStale: true;
      readonly code: "session_ended";
      readonly reasonCode: "session_ended";
      readonly endsStep: true;
      readonly endsSession: true;
      readonly sanitizedUrl: string;
      readonly message: string;
      readonly traceEvent: BrowserGuardTraceRefusal;
    };

export interface SingleTabController {
  getState(): SingleTabStateSnapshot;
  handleNavigation(event: ControllerNavigationEvent): ControllerNavigationOutcome;
  handleNewTarget(event: ControllerNewTargetEvent): ControllerNewTargetOutcome;
  handleDownload(event?: DownloadEventInput): DownloadRefuseDecision;
  verifyOrigin(event: ControllerOriginReadingEvent): TrustedOriginVerificationResult;
  markViewCaptured(expectedGeneration?: number): boolean;
  isSnapshotFresh(snapshotGeneration: number): boolean;
  getTraceRefusals(): readonly BrowserGuardTraceRefusal[];
}

/**
 * Creates a fail-closed single-tab browser driver guard controller.
 *
 * Guarantees:
 * - Tracks strictly ONE active target (`openTargetIds` is always `[activeTargetId]`).
 * - Every navigation and redirect is validated before completion.
 * - Every popup/new-tab target is immediately closed (loading in the active tab
 *   only when allowed), and ALWAYS invalidates prior view snapshots (`viewStale: true`,
 *   incrementing `viewGeneration`).
 * - Certificate errors permanently end the session (`sessionEnded: true`).
 * - Downloads are unconditionally canceled and refused.
 * - Every refusal is appended to an inspectable trace refusal log and optionally
 *   streamed via `onTraceRefusal`.
 */
export function createSingleTabController(
  options: CreateSingleTabControllerOptions,
): SingleTabController {
  const activeTargetId = options.activeTargetId.trim();
  if (activeTargetId.length === 0) {
    throw new BrowserDriverGuardError("disallowed_origin", "activeTargetId must be non-empty.");
  }

  const loopbackOnly = options.loopbackOnly ?? true;
  const normalizedAllowList = normalizeAllowedOrigins(options.allowedHosts, { loopbackOnly });
  const nowIso = options.clock ?? (() => new Date().toISOString());

  let currentUrl: string | null = null;
  let currentTrustedOrigin: string | null = null;
  let viewGeneration = 0;
  let viewStale = true;
  let sessionEnded = false;
  let sessionEndReason: BrowserRefusalCode | null = null;
  const traceRefusals: BrowserGuardTraceRefusal[] = [];

  const recordRefusal = (event: BrowserGuardTraceRefusal): void => {
    traceRefusals.push(event);
    options.onTraceRefusal?.(event);
  };

  if (options.initialUrl !== undefined) {
    const initialCheck = checkNavigation({
      url: options.initialUrl,
      allowedHosts: normalizedAllowList,
      eventKind: "typed_url",
      loopbackOnly,
      targetId: activeTargetId,
      activeTargetId,
      timestamp: nowIso(),
    });
    if (initialCheck.decision === "refuse") {
      throw new BrowserDriverGuardError(initialCheck.code, initialCheck.message);
    }
    currentUrl = initialCheck.url;
    currentTrustedOrigin = initialCheck.origin;
  }

  return {
    getState(): SingleTabStateSnapshot {
      return Object.freeze({
        activeTargetId,
        openTargetIds: Object.freeze([activeTargetId]) as readonly [string],
        currentUrl,
        currentTrustedOrigin,
        viewGeneration,
        viewStale,
        sessionEnded,
        sessionEndReason,
        refusalCount: traceRefusals.length,
      });
    },

    handleNavigation(event: ControllerNavigationEvent): ControllerNavigationOutcome {
      const timestamp = event.timestamp ?? nowIso();
      if (sessionEnded) {
        const sanitizedUrl = sanitizeUrlForTrace(event.url);
        const message = `Browser session already ended (${sessionEndReason ?? "session_ended"}); navigation refused.`;
        const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
          type: "browser_guard_refusal",
          timestamp,
          code: "session_ended",
          reasonCode: "session_ended",
          eventKind: event.eventKind,
          endsStep: true,
          endsSession: true,
          targetId: activeTargetId,
          activeTargetId,
          sanitizedUrl,
          viewStale,
          viewGeneration,
          message,
        });
        recordRefusal(traceEvent);
        return Object.freeze({
          decision: "refuse",
          action: "stop_and_refuse",
          code: "session_ended",
          reasonCode: "session_ended",
          eventKind: event.eventKind,
          activeTargetId,
          viewGeneration,
          viewStale,
          endsStep: true,
          endsSession: true,
          sanitizedUrl,
          message,
          traceEvent,
        });
      }

      const nav = checkNavigation({
        url: event.url,
        allowedHosts: normalizedAllowList,
        eventKind: event.eventKind,
        redirectKind: event.redirectKind,
        redirectChain: event.redirectChain,
        certificateError: event.certificateError,
        isCertificateError: event.isCertificateError,
        targetId: activeTargetId,
        activeTargetId,
        loopbackOnly,
        timestamp,
      });

      if (nav.decision === "follow") {
        currentUrl = nav.url;
        currentTrustedOrigin = nav.origin;
        viewGeneration += 1;
        viewStale = true;
        return Object.freeze({
          ...nav,
          activeTargetId,
          viewGeneration,
          viewStale: true,
        });
      }

      if (nav.endsSession) {
        sessionEnded = true;
        sessionEndReason = nav.code;
        viewGeneration += 1;
        viewStale = true;
      }

      const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
        ...nav.traceEvent,
        viewStale,
        viewGeneration,
      });
      recordRefusal(traceEvent);

      return Object.freeze({
        ...nav,
        traceEvent,
        activeTargetId,
        viewGeneration,
        viewStale,
      });
    },

    handleNewTarget(event: ControllerNewTargetEvent): ControllerNewTargetOutcome {
      const timestamp = event.timestamp ?? nowIso();
      const newTargetId = event.targetId.trim();
      if (newTargetId.length === 0 || newTargetId === activeTargetId) {
        throw new BrowserDriverGuardError(
          "disallowed_origin",
          "New targetId must be non-empty and distinct from activeTargetId.",
        );
      }

      // Opening ANY popup or new tab invalidates prior view snapshots unconditionally.
      viewGeneration += 1;
      viewStale = true;

      if (sessionEnded) {
        const sanitizedUrl = sanitizeUrlForTrace(event.url);
        const message = `Browser session already ended (${sessionEndReason ?? "session_ended"}); new target closed and refused.`;
        const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
          type: "browser_guard_refusal",
          timestamp,
          code: "session_ended",
          reasonCode: "session_ended",
          eventKind: event.kind,
          endsStep: true,
          endsSession: true,
          targetId: newTargetId,
          activeTargetId,
          sanitizedUrl,
          viewStale: true,
          viewGeneration,
          message,
        });
        recordRefusal(traceEvent);
        return Object.freeze({
          decision: "refuse",
          action: "close_new_and_refuse",
          targetKind: event.kind,
          closeNewTarget: true,
          activeTargetId,
          closedTargetId: newTargetId,
          viewGeneration,
          viewStale: true,
          code: "session_ended",
          reasonCode: "session_ended",
          endsStep: true,
          endsSession: true,
          sanitizedUrl,
          message,
          traceEvent,
        });
      }

      const targetDecision = onNewTarget({
        url: event.url,
        allowedHosts: normalizedAllowList,
        kind: event.kind,
        targetId: newTargetId,
        activeTargetId,
        source: event.source ?? "cdp_target_url",
        certificateError: event.certificateError,
        isCertificateError: event.isCertificateError,
        loopbackOnly,
        timestamp,
      });

      if (targetDecision.decision === "follow") {
        currentUrl = targetDecision.loadUrlInActiveTarget;
        currentTrustedOrigin = targetDecision.origin;
        return Object.freeze({
          ...targetDecision,
          activeTargetId,
          closedTargetId: newTargetId,
          viewGeneration,
          viewStale: true,
        });
      }

      if (targetDecision.endsSession) {
        sessionEnded = true;
        sessionEndReason = targetDecision.code;
      }

      const traceEvent: BrowserGuardTraceRefusal = Object.freeze({
        ...targetDecision.traceEvent,
        viewStale: true,
        viewGeneration,
      });
      recordRefusal(traceEvent);

      return Object.freeze({
        ...targetDecision,
        traceEvent,
        activeTargetId,
        closedTargetId: newTargetId,
        viewGeneration,
        viewStale: true,
      });
    },

    handleDownload(event: DownloadEventInput = {}): DownloadRefuseDecision {
      const refusal = checkDownload({
        ...event,
        activeTargetId,
        targetId: event.targetId ?? activeTargetId,
        timestamp: event.timestamp ?? nowIso(),
      });
      recordRefusal(refusal.traceEvent);
      return refusal;
    },

    verifyOrigin(event: ControllerOriginReadingEvent): TrustedOriginVerificationResult {
      const result = verifyTrustedOrigin({
        trustedChannel: event.trustedChannel,
        cdpUrl: event.cdpUrl,
        pageScriptClaimedOrigin: event.pageScriptClaimedOrigin,
        allowedHosts: normalizedAllowList,
        loopbackOnly,
        targetId: activeTargetId,
        timestamp: event.timestamp ?? nowIso(),
      });
      if (!result.ok) {
        recordRefusal(result.traceEvent);
      } else {
        currentTrustedOrigin = result.origin;
      }
      return result;
    },

    markViewCaptured(expectedGeneration?: number): boolean {
      if (expectedGeneration !== undefined && expectedGeneration !== viewGeneration) {
        return false;
      }
      viewStale = false;
      return true;
    },

    isSnapshotFresh(snapshotGeneration: number): boolean {
      return !viewStale && snapshotGeneration === viewGeneration;
    },

    getTraceRefusals(): readonly BrowserGuardTraceRefusal[] {
      return Object.freeze([...traceRefusals]);
    },
  };
}
