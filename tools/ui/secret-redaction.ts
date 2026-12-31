// SPDX-License-Identifier: Apache-2.0
//
// Safe field value reader and single-boundary screen output redactor.
// Reuses MutinyBIM's existing secret-redaction primitives from `packages/bim-agent/src/problems.ts`
// and registers every text output path in `SCREEN_TEXT_OUTPUT_PATHS` so uncovered paths fail CI.

import { isSecretProperty, redactSecrets } from "../../packages/bim-agent/src/problems";
import {
  BIM_SECRET_MARKER_ATTR,
  extractFieldAttributesFromElement,
  isProtectedField,
  type MetadataElementLike,
  type PasswordStatus,
  type ProtectedFieldAttributes,
  type ProtectedFieldReason,
} from "./protected-fields";

/** Fixed replacement marker written whenever a protected field value is redacted. */
export const PROTECTED_VALUE_MARKER = "[protected]";

const MAX_OBJECT_DEPTH = 16;

// Matches key=value, key: value, and JSON "key": "value" pairs so protected field names
// (e.g. otp=..., passcode: ..., card_number="...") are scrubbed in free text without
// disturbing ordinary CAD terms such as building_code=IBC-2024 or telescope=450mm.
// The negative lookahead on unquoted values prevents a prose label like "Payment retry: "
// from swallowing a subsequent `cc_number="..."` pair.
const KEY_VALUE_PAIR =
  /((["']?)([A-Za-z0-9][A-Za-z0-9_./-]{0,48})\2\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?![A-Za-z0-9_./-]+\s*[:=])[^\s,;()[\]{}<>"']+)/g;

const EMAIL_ADDRESS = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;
const PAYMENT_CARD_PATTERN = /\b(?:\d{4}[ -]?){3}\d{1,7}\b/g;

/** Result of reading a field value through the safe protected-field gate. */
export interface SafeFieldReadResult {
  readonly protected: boolean;
  readonly reasons: readonly ProtectedFieldReason[];
  readonly value: string | null;
}

export interface ReadSafeFieldOptions {
  /** Override the value returned for protected fields (defaults to `"[protected]"`). */
  readonly redactedValue?: string | null;
}

/**
 * Decides whether a field is protected BEFORE calling `readValueFn`.
 * For any protected field (including `passwordStatus: "unknown"`), `readValueFn`
 * is never invoked.
 */
export function readSafeFieldValue(
  field: ProtectedFieldAttributes | null | undefined,
  readValueFn: () => string | null | undefined,
  options?: ReadSafeFieldOptions,
): SafeFieldReadResult {
  const decision = isProtectedField(field);
  if (decision.protected) {
    const redactedValue = options && "redactedValue" in options ? (options.redactedValue ?? null) : PROTECTED_VALUE_MARKER;
    return {
      protected: true,
      reasons: decision.reasons,
      value: redactedValue,
    };
  }
  const raw = readValueFn();
  const value = typeof raw === "string" ? redactScreenText(raw) : null;
  return {
    protected: false,
    reasons: [],
    value,
  };
}

/** Minimal DOM form-control surface combining metadata access and a lazy `.value` getter. */
export interface ValueElementLike extends MetadataElementLike {
  readonly value?: string;
}

/**
 * Reads a DOM form element's value only after confirming its metadata is not protected.
 * Never triggers the element's `.value` getter when the element is protected.
 */
export function readSafeElementValue(
  element: ValueElementLike,
  options?: ReadSafeFieldOptions,
): SafeFieldReadResult {
  const attrs = extractFieldAttributesFromElement(element);
  return readSafeFieldValue(attrs, () => element.value ?? null, options);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProtectedKeyName(key: string): boolean {
  if (isSecretProperty(key)) return true;
  return isProtectedField({ name: key }).protected;
}

/**
 * Redacts credentials, tokens, protected key/value pairs, emails, SSNs, and payment card
 * patterns from plain text using MutinyBIM's shared `redactSecrets` helper plus
 * computer-use protected-field key rules.
 */
export function redactScreenText(text: string): string {
  const withCoreRedactions = redactSecrets(text);
  return withCoreRedactions
    .replace(KEY_VALUE_PAIR, (full, prefix: string, _quote: string, key: string, rawValue: string) => {
      if (!isProtectedKeyName(key)) return full;
      const quote = rawValue.startsWith('"') || rawValue.startsWith("'") ? rawValue[0] : "";
      if (rawValue === PROTECTED_VALUE_MARKER || rawValue === `${quote}${PROTECTED_VALUE_MARKER}${quote}`) {
        return full;
      }
      return `${prefix}${quote}${PROTECTED_VALUE_MARKER}${quote}`;
    })
    .replace(EMAIL_ADDRESS, PROTECTED_VALUE_MARKER)
    .replace(SSN_PATTERN, PROTECTED_VALUE_MARKER)
    .replace(PAYMENT_CARD_PATTERN, (match) => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 ? PROTECTED_VALUE_MARKER : match;
    });
}

function readOptionalString(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function readOptionalPasswordStatus(record: Readonly<Record<string, unknown>>): PasswordStatus | null {
  const value = record.passwordStatus ?? record["data-password-status"];
  if (value === undefined || value === null) return null;
  if (value === "password" || value === "not_password" || value === "unknown") return value;
  return "unknown";
}

function readOptionalMarker(record: Readonly<Record<string, unknown>>, key: string): boolean | string | null {
  const value = record[key];
  if (typeof value === "boolean" || typeof value === "string") return value;
  return null;
}

function extractNodeAttributes(
  node: Readonly<Record<string, unknown>>,
  insideSecretContainer: boolean,
): ProtectedFieldAttributes {
  const nestedAttrs = isPlainRecord(node.attributes) ? node.attributes : undefined;
  const pickString = (key: string): string | null =>
    readOptionalString(node, key) ?? (nestedAttrs ? readOptionalString(nestedAttrs, key) : null);
  const pickMarker = (key: string): boolean | string | null =>
    readOptionalMarker(node, key) ?? (nestedAttrs ? readOptionalMarker(nestedAttrs, key) : null);

  return {
    tagName: pickString("tagName") ?? pickString("tag"),
    type: pickString("type") ?? pickString("inputType"),
    role: pickString("role"),
    autocomplete: pickString("autocomplete"),
    id: pickString("id"),
    name: pickString("name"),
    placeholder: pickString("placeholder"),
    ariaLabel: pickString("ariaLabel") ?? pickString("aria-label") ?? pickString("label"),
    title: pickString("title"),
    inputMode: pickString("inputMode") ?? pickString("inputmode"),
    passwordStatus:
      readOptionalPasswordStatus(node) ?? (nestedAttrs ? readOptionalPasswordStatus(nestedAttrs) : null),
    dataSecret: pickMarker("dataSecret"),
    "data-secret": pickMarker("data-secret"),
    "data-bim-secret": pickMarker(BIM_SECRET_MARKER_ATTR),
    secretMarker: pickMarker("secretMarker"),
    insideSecretContainer: insideSecretContainer || node.insideSecretContainer === true,
  };
}

const VALUE_BEARING_KEYS = new Set<string>([
  "value",
  "rawValue",
  "defaultValue",
  "selectedText",
  "selection",
  "data-value",
  "aria-valuetext",
]);

function redactNodeObject(
  value: unknown,
  insideSecretContainer: boolean,
  depth: number,
  treatProtectedTextContent: boolean,
): unknown {
  if (depth > MAX_OBJECT_DEPTH) return "[truncated]";
  if (typeof value === "string") return redactScreenText(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactNodeObject(item, insideSecretContainer, depth + 1, treatProtectedTextContent));
  }
  if (!isPlainRecord(value)) return value;

  const attrs = extractNodeAttributes(value, insideSecretContainer);
  const decision = isProtectedField(attrs);
  const childInsideSecret = insideSecretContainer || decision.reasons.includes("secret_marker");

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (decision.protected && VALUE_BEARING_KEYS.has(key) && entry !== null && entry !== undefined) {
      out[key] = PROTECTED_VALUE_MARKER;
      continue;
    }
    if (
      decision.protected &&
      treatProtectedTextContent &&
      (key === "textContent" || key === "innerText") &&
      typeof entry === "string" &&
      entry.trim().length > 0
    ) {
      out[key] = PROTECTED_VALUE_MARKER;
      continue;
    }
    if (key === "attributes" && isPlainRecord(entry)) {
      const redactedAttrs: Record<string, unknown> = {};
      for (const [attrKey, attrVal] of Object.entries(entry)) {
        const lowerAttr = attrKey.toLowerCase();
        if (decision.protected && VALUE_BEARING_KEYS.has(lowerAttr) && attrVal !== null && attrVal !== undefined) {
          redactedAttrs[attrKey] = PROTECTED_VALUE_MARKER;
        } else if (isProtectedKeyName(attrKey) && typeof attrVal === "string") {
          redactedAttrs[attrKey] = PROTECTED_VALUE_MARKER;
        } else {
          redactedAttrs[attrKey] = redactNodeObject(attrVal, childInsideSecret, depth + 1, treatProtectedTextContent);
        }
      }
      out[key] = redactedAttrs;
      continue;
    }
    if (
      isProtectedKeyName(key) &&
      typeof entry === "string" &&
      // Do not erase the field's own metadata label/id/name/type/autocomplete attributes.
      key !== "id" &&
      key !== "name" &&
      key !== "type" &&
      key !== "autocomplete" &&
      key !== "placeholder" &&
      key !== "ariaLabel" &&
      key !== "aria-label" &&
      key !== "title" &&
      key !== "role"
    ) {
      out[key] = PROTECTED_VALUE_MARKER;
      continue;
    }
    out[key] = redactNodeObject(entry, childInsideSecret, depth + 1, treatProtectedTextContent);
  }
  return out;
}

/** Accessibility tree node representation used by computer-use observation snapshots. */
export interface AxTreeNode {
  readonly role?: string;
  readonly id?: string;
  readonly name?: string;
  readonly label?: string;
  readonly type?: string;
  readonly inputType?: string;
  readonly autocomplete?: string;
  readonly placeholder?: string;
  readonly title?: string;
  readonly passwordStatus?: PasswordStatus;
  readonly dataSecret?: boolean | string;
  readonly protected?: boolean;
  readonly value?: string | null;
  readonly selectedText?: string | null;
  readonly bounds?: Readonly<{ x: number; y: number; width: number; height: number }>;
  readonly children?: readonly AxTreeNode[];
  readonly [key: string]: unknown;
}

/** Condensed page-view field representation. */
export interface PageViewField {
  readonly id?: string;
  readonly name?: string;
  readonly role?: string;
  readonly type?: string;
  readonly label?: string;
  readonly autocomplete?: string;
  readonly passwordStatus?: PasswordStatus;
  readonly protected: boolean;
  readonly value: string | null;
}

/** Condensed page-view snapshot. */
export interface PageViewSnapshot {
  readonly url?: string;
  readonly title?: string;
  readonly fields: readonly PageViewField[];
  readonly text: string;
}

/** Structured DOM snapshot node. */
export interface DomSnapshotNode {
  readonly tagName: string;
  readonly id?: string;
  readonly attributes?: Readonly<Record<string, string>>;
  readonly passwordStatus?: PasswordStatus;
  readonly value?: string | null;
  readonly textContent?: string | null;
  readonly children?: readonly DomSnapshotNode[];
  readonly [key: string]: unknown;
}

const HTML_ATTR_REGEX = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseHtmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of attrSource.matchAll(HTML_ATTR_REGEX)) {
    const rawName = match[1];
    if (!rawName) continue;
    const name = rawName.toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = val;
  }
  return attrs;
}

function replaceHtmlAttributeValue(attrSource: string, targetAttrs: ReadonlySet<string>): string {
  return attrSource.replace(
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g,
    (full, name: string, eq: string, rawVal: string) => {
      if (!targetAttrs.has(name.toLowerCase())) return full;
      const quote = rawVal.startsWith('"') || rawVal.startsWith("'") ? rawVal[0] : '"';
      return `${name}${eq}${quote}${PROTECTED_VALUE_MARKER}${quote}`;
    },
  );
}

const HTML_VALUE_ATTRS = new Set<string>(["value", "data-value", "aria-valuetext"]);
const HTML_VOID_TAGS = new Set<string>([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function hasHtmlSecretMarker(attrs: Readonly<Record<string, string>>): boolean {
  const falsy = new Set(["false", "0", "no", "off", "none"]);
  for (const key of [BIM_SECRET_MARKER_ATTR, "data-secret"]) {
    if (key in attrs) {
      const val = (attrs[key] ?? "").trim().toLowerCase();
      if (!falsy.has(val)) return true;
    }
  }
  return false;
}

function htmlAttrsToProtectedInput(
  tagName: string,
  attrs: Readonly<Record<string, string>>,
  insideSecretContainer: boolean,
): ProtectedFieldAttributes {
  const rawStatus = attrs["data-password-status"];
  const passwordStatus: PasswordStatus | null =
    rawStatus === undefined
      ? null
      : rawStatus.trim().toLowerCase() === "password"
        ? "password"
        : rawStatus.trim().toLowerCase() === "not_password"
          ? "not_password"
          : "unknown";
  return {
    tagName,
    type: attrs.type ?? null,
    role: attrs.role ?? null,
    autocomplete: attrs.autocomplete ?? null,
    id: attrs.id ?? null,
    name: attrs.name ?? null,
    placeholder: attrs.placeholder ?? null,
    ariaLabel: attrs["aria-label"] ?? null,
    title: attrs.title ?? null,
    inputMode: attrs.inputmode ?? null,
    passwordStatus,
    "data-bim-secret": BIM_SECRET_MARKER_ATTR in attrs ? (attrs[BIM_SECRET_MARKER_ATTR] ?? "") : null,
    "data-secret": "data-secret" in attrs ? (attrs["data-secret"] ?? "") : null,
    insideSecretContainer,
  };
}

/**
 * Redacts raw HTML DOM snapshots at the boundary: tracks ancestor `[data-bim-secret]` /
 * `[data-secret]` containers, classifies every element with `isProtectedField`, and masks
 * `value`, `data-value`, `aria-valuetext`, `<textarea>` bodies, and `<option>` values on
 * protected controls while keeping ordinary non-protected controls intact.
 */
function redactHtmlDomSnapshot(html: string): string {
  const tokenRegex = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)(\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*(\/?)>/g;
  const secretStack: { readonly tag: string; readonly secret: boolean }[] = [];
  let inProtectedTextarea = false;
  let inProtectedSelect = false;
  let lastIndex = 0;
  let out = "";

  const isInsideSecret = (): boolean => secretStack.some((entry) => entry.secret);

  for (const match of html.matchAll(tokenRegex)) {
    const index = match.index ?? 0;
    const textChunk = html.slice(lastIndex, index);
    if (textChunk.length > 0) {
      if (inProtectedTextarea || inProtectedSelect) {
        out += textChunk.trim().length > 0 ? PROTECTED_VALUE_MARKER : textChunk;
      } else {
        out += redactScreenText(textChunk);
      }
    }
    lastIndex = index + match[0].length;

    const fullTag = match[0];
    if (fullTag.startsWith("<!--")) {
      out += redactScreenText(fullTag);
      continue;
    }

    const closingTag = match[1]?.toLowerCase();
    if (closingTag) {
      if (closingTag === "textarea") inProtectedTextarea = false;
      if (closingTag === "select") inProtectedSelect = false;
      for (let i = secretStack.length - 1; i >= 0; i--) {
        if (secretStack[i]?.tag === closingTag) {
          secretStack.splice(i);
          break;
        }
      }
      out += fullTag;
      continue;
    }

    const tagName = (match[2] ?? "").toLowerCase();
    const rawAttrs = match[3] ?? "";
    const selfClosing = match[4] === "/" || HTML_VOID_TAGS.has(tagName);
    const parsedAttrs = parseHtmlAttributes(rawAttrs);
    const elementHasSecretMarker = hasHtmlSecretMarker(parsedAttrs);
    const ancestorSecret = isInsideSecret();
    const decision = isProtectedField(htmlAttrsToProtectedInput(tagName, parsedAttrs, ancestorSecret));

    if (!selfClosing) {
      secretStack.push({ tag: tagName, secret: elementHasSecretMarker });
    }

    if (tagName === "textarea" && !selfClosing && decision.protected) {
      inProtectedTextarea = true;
    }
    if (tagName === "select" && !selfClosing && decision.protected) {
      inProtectedSelect = true;
    }

    const shouldMaskTagValues = decision.protected || (inProtectedSelect && tagName === "option");
    if (shouldMaskTagValues && rawAttrs.length > 0) {
      const maskedAttrs = replaceHtmlAttributeValue(rawAttrs, HTML_VALUE_ATTRS);
      out += `<${match[2]}${maskedAttrs}${match[4] === "/" ? " /" : ""}>`;
    } else {
      out += fullTag;
    }
  }

  const tail = html.slice(lastIndex);
  if (tail.length > 0) {
    out += inProtectedTextarea || inProtectedSelect ? PROTECTED_VALUE_MARKER : redactScreenText(tail);
  }
  return out;
}

/** Redacts an accessibility tree snapshot (object or JSON string). */
export function redactAxTreeSnapshot<T>(tree: T): T {
  if (typeof tree === "string") {
    return redactScreenOutput(tree) as T;
  }
  return redactNodeObject(tree, false, 0, false) as T;
}

/** Redacts a condensed page view (structured object or rendered string). */
export function redactPageView<T>(view: T): T {
  if (typeof view === "string") {
    return redactScreenText(view) as T;
  }
  return redactNodeObject(view, false, 0, false) as T;
}

/** Redacts a DOM snapshot (raw HTML string or structured DOM node tree). */
export function redactDomSnapshot<T>(snapshot: T): T {
  if (typeof snapshot === "string") {
    return redactHtmlDomSnapshot(snapshot) as T;
  }
  return redactNodeObject(snapshot, false, 0, true) as T;
}

/** Redacts a console or error capture payload (string or structured message object). */
export function redactConsoleMessage<T>(msg: T): T {
  if (typeof msg === "string") {
    return redactScreenText(msg) as T;
  }
  return redactNodeObject(msg, false, 0, false) as T;
}

/** Redacts a QC report (`report.json` object or rendered report text). */
export function redactReportText<T>(report: T): T {
  if (typeof report === "string") {
    return redactScreenOutput(report) as T;
  }
  return redactNodeObject(report, false, 0, false) as T;
}

/** Redacts a session trace entry (`trace.jsonl` line string or structured entry object). */
export function redactTraceEntry<T>(entry: T): T {
  if (typeof entry === "string") {
    const trimmed = entry.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return JSON.stringify(redactNodeObject(parsed, false, 0, false)) as T;
      } catch {
        // Fall through to plain-text redaction for non-JSON lines.
      }
    }
    return redactScreenText(entry) as T;
  }
  return redactNodeObject(entry, false, 0, false) as T;
}

/**
 * Single-boundary screen output redactor for arbitrary strings, HTML snapshots, or JSON values.
 */
export function redactScreenOutput<T>(textOrJson: T): T {
  if (typeof textOrJson === "string") {
    const trimmed = textOrJson.trim();
    if (trimmed.startsWith("<") && /<[a-zA-Z]/.test(trimmed)) {
      return redactHtmlDomSnapshot(textOrJson) as T;
    }
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return JSON.stringify(redactNodeObject(parsed, false, 0, false)) as T;
      } catch {
        // Fall through to text redaction if not valid JSON.
      }
    }
    return redactScreenText(textOrJson) as T;
  }
  return redactNodeObject(textOrJson, false, 0, false) as T;
}

/** Identifiers for every registered computer-use text output path. */
export type ScreenTextOutputPathId =
  | "ax_tree"
  | "page_view"
  | "dom_snapshot"
  | "console_capture"
  | "qc_report"
  | "trace_jsonl";

/** Registry entry describing a text output surface and its boundary redactor. */
export interface ScreenTextOutputPathSpec {
  readonly id: ScreenTextOutputPathId;
  readonly description: string;
  readonly format: "text" | "json" | "jsonl" | "html";
  readonly redact: (payload: unknown) => unknown;
}

/**
 * Exhaustive registry of every text output path that can leave the computer-use driver.
 * Canary tests read this registry and fail CI if any registered path lacks canary coverage.
 */
export const SCREEN_TEXT_OUTPUT_PATHS: readonly ScreenTextOutputPathSpec[] = Object.freeze([
  {
    id: "ax_tree",
    description: "Accessibility tree snapshot",
    format: "json",
    redact: (payload) => redactAxTreeSnapshot(payload),
  },
  {
    id: "page_view",
    description: "Condensed page view text",
    format: "text",
    redact: (payload) => redactPageView(payload),
  },
  {
    id: "dom_snapshot",
    description: "DOM / HTML snapshot",
    format: "html",
    redact: (payload) => redactDomSnapshot(payload),
  },
  {
    id: "console_capture",
    description: "Browser console and error capture",
    format: "text",
    redact: (payload) => redactConsoleMessage(payload),
  },
  {
    id: "qc_report",
    description: "Visual/UI QC report.json output",
    format: "json",
    redact: (payload) => redactReportText(payload),
  },
  {
    id: "trace_jsonl",
    description: "Session trace.jsonl entry",
    format: "jsonl",
    redact: (payload) => redactTraceEntry(payload),
  },
]);

/** Looks up a registered text output path specification by ID. */
export function getScreenTextOutputPath(id: ScreenTextOutputPathId): ScreenTextOutputPathSpec {
  const found = SCREEN_TEXT_OUTPUT_PATHS.find((spec) => spec.id === id);
  if (!found) {
    throw new Error(`Unregistered screen text output path: ${id}`);
  }
  return found;
}

/**
 * Verifies that every registered output path in `SCREEN_TEXT_OUTPUT_PATHS` is covered by tests.
 * Throws an error listing any uncovered or unknown path IDs so new paths cannot bypass canary CI.
 */
export function assertAllOutputPathsCovered(coveredIds: Iterable<string>): void {
  const covered = new Set<string>(coveredIds);
  const registered = new Set<string>(SCREEN_TEXT_OUTPUT_PATHS.map((spec) => spec.id));
  const missing = [...registered].filter((id) => !covered.has(id));
  const unknown = [...covered].filter((id) => !registered.has(id));
  if (missing.length > 0 || unknown.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`uncovered output paths: ${missing.join(", ")}`);
    if (unknown.length > 0) parts.push(`unknown output paths: ${unknown.join(", ")}`);
    throw new Error(`Screen text output path coverage check failed (${parts.join("; ")}).`);
  }
}

/**
 * Builds an accessibility-tree snapshot from a DOM document while deciding protected status
 * BEFORE ever reading `.value`. Protected elements keep their role, id, label, and status
 * with `value: "[protected]"`, and their `.value` getter is never invoked.
 */
export function buildSafeAxTreeFromDocument(doc: Document): AxTreeNode {
  const controls = Array.from(doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"));
  const children: AxTreeNode[] = controls.map((control) => {
    const attrs = extractFieldAttributesFromElement(control);
    const read = readSafeElementValue(control);
    const role = attrs.role ?? (attrs.type?.toLowerCase() === "password" ? "passwordbox" : "textbox");
    const label = attrs.ariaLabel ?? attrs.placeholder ?? attrs.name ?? attrs.id ?? "";
    const node: AxTreeNode = {
      role,
      id: attrs.id ?? undefined,
      name: attrs.name ?? undefined,
      label: redactScreenText(label),
      type: attrs.type ?? undefined,
      autocomplete: attrs.autocomplete ?? undefined,
      passwordStatus: attrs.passwordStatus ?? undefined,
      protected: read.protected,
      value: read.value,
    };
    return node;
  });

  return redactAxTreeSnapshot<AxTreeNode>({
    role: "RootWebArea",
    name: redactScreenText(doc.title || "Untitled"),
    children,
  });
}

/**
 * Builds a condensed page-view snapshot from a DOM document without reading protected `.value` getters.
 */
export function buildSafePageViewFromDocument(doc: Document, url?: string): PageViewSnapshot {
  const controls = Array.from(doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"));
  const fields: PageViewField[] = controls.map((control) => {
    const attrs = extractFieldAttributesFromElement(control);
    const read = readSafeElementValue(control);
    const label = attrs.ariaLabel ?? attrs.placeholder ?? attrs.name ?? attrs.id ?? "";
    return {
      id: attrs.id ?? undefined,
      name: attrs.name ?? undefined,
      role: attrs.role ?? control.tagName.toLowerCase(),
      type: attrs.type ?? undefined,
      label: redactScreenText(label),
      autocomplete: attrs.autocomplete ?? undefined,
      passwordStatus: attrs.passwordStatus ?? undefined,
      protected: read.protected,
      value: read.value,
    };
  });

  const lines = fields.map((field) => {
    const ident = field.id ?? field.name ?? field.label ?? "field";
    return `${ident} (${field.type ?? field.role ?? "input"}): ${field.value ?? ""}`;
  });

  return redactPageView<PageViewSnapshot>({
    url,
    title: redactScreenText(doc.title || "Untitled"),
    fields,
    text: lines.join("\n"),
  });
}
