// SPDX-License-Identifier: Apache-2.0
//
// Pure classifier for credential, identity, one-time-code, payment, and editor-marked secret fields.
// Designed to decide BEFORE reading any field value and to fail closed when password status is unknown.

/** Canonical `bim-ui` HTML attribute used to mark a field or container as secret. */
export const BIM_SECRET_MARKER_ATTR = "data-bim-secret";

/**
 * Host or UI Automation password flag status.
 * - `"password"`: explicitly reported as a password control.
 * - `"not_password"`: explicitly reported as non-password (attributes still apply).
 * - `"unknown"`: flag could not be read -> fails closed as protected.
 */
export type PasswordStatus = "password" | "not_password" | "unknown";

/** Machine-readable reason why a field was classified as protected. */
export type ProtectedFieldReason =
  | "input_type"
  | "unknown_status"
  | "password_status"
  | "secret_marker"
  | "autocomplete"
  | "credential_attribute"
  | "identity_attribute"
  | "otp_attribute"
  | "payment_attribute";

/**
 * Metadata attributes inspected by `isProtectedField`.
 * Never includes or requires the field's current value.
 */
export interface ProtectedFieldAttributes {
  readonly tagName?: string | null;
  readonly type?: string | null;
  readonly role?: string | null;
  readonly autocomplete?: string | null;
  readonly id?: string | null;
  readonly name?: string | null;
  readonly placeholder?: string | null;
  readonly ariaLabel?: string | null;
  readonly "aria-label"?: string | null;
  readonly title?: string | null;
  readonly inputMode?: string | null;
  readonly inputmode?: string | null;
  readonly passwordStatus?: PasswordStatus | null;
  readonly dataSecret?: boolean | string | null;
  readonly "data-secret"?: boolean | string | null;
  readonly "data-bim-secret"?: boolean | string | null;
  readonly insideSecretContainer?: boolean | null;
  readonly secretMarker?: boolean | string | null;
}

/** Result of classifying a field's metadata. */
export interface ProtectedFieldDecision {
  readonly protected: boolean;
  readonly reasons: readonly ProtectedFieldReason[];
}

/** Minimal DOM element surface needed to inspect field metadata without touching `.value`. */
export interface MetadataElementLike {
  readonly tagName?: string;
  readonly id?: string;
  getAttribute(name: string): string | null;
  closest?(selector: string): MetadataElementLike | null;
}

const PROTECTED_INPUT_TYPES = new Set<string>(["password", "hidden"]);

const PROTECTED_ROLES = new Set<string>(["password", "passwordbox", "securetextbox"]);

const PROTECTED_AUTOCOMPLETE_EXACT = new Set<string>([
  "current-password",
  "new-password",
  "one-time-code",
  "webauthn",
  "username",
  "email",
  "tel",
  "impp",
  "cc-name",
  "cc-given-name",
  "cc-additional-name",
  "cc-family-name",
  "cc-number",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "cc-csc",
  "cc-type",
  "transaction-currency",
  "transaction-amount",
]);

const CREDENTIAL_SINGLE_TOKENS = new Set<string>([
  "password",
  "passwords",
  "passwd",
  "passcode",
  "passcodes",
  "passphrase",
  "pwd",
  "pin",
  "pincode",
  "secret",
  "secrets",
  "token",
  "tokens",
  "apikey",
  "apikeys",
  "accesskey",
  "secretkey",
  "privatekey",
  "signingkey",
  "authkey",
  "masterkey",
  "clientsecret",
  "auth",
  "authn",
  "authz",
  "authorization",
  "oauth",
  "bearer",
  "jwt",
  "credential",
  "credentials",
]);

const CREDENTIAL_PHRASES: readonly (readonly string[])[] = [
  ["api", "key"],
  ["api", "keys"],
  ["access", "key"],
  ["secret", "key"],
  ["private", "key"],
  ["signing", "key"],
  ["auth", "key"],
  ["encryption", "key"],
  ["master", "key"],
  ["ssh", "key"],
  ["pgp", "key"],
  ["gpg", "key"],
  ["client", "secret"],
  ["app", "secret"],
  ["shared", "secret"],
  ["pass", "word"],
  ["pass", "code"],
  ["pass", "phrase"],
  ["pin", "code"],
  ["pin", "number"],
  ["bearer", "token"],
  ["access", "token"],
  ["refresh", "token"],
  ["id", "token"],
  ["session", "token"],
  ["csrf", "token"],
  ["recovery", "code"],
  ["backup", "code"],
];

const OTP_SINGLE_TOKENS = new Set<string>([
  "otp",
  "totp",
  "hotp",
  "2fa",
  "mfa",
  "onetimecode",
  "verificationcode",
  "passkey",
  "authenticator",
]);

const OTP_PHRASES: readonly (readonly string[])[] = [
  ["one", "time", "code"],
  ["one", "time", "password"],
  ["one", "time", "passcode"],
  ["one", "time", "pin"],
  ["verification", "code"],
  ["security", "code"],
  ["auth", "code"],
  ["authentication", "code"],
  ["login", "code"],
  ["signin", "code"],
  ["sign", "in", "code"],
  ["confirmation", "code"],
  ["sms", "code"],
  ["two", "factor"],
  ["multi", "factor"],
  ["2", "factor"],
  ["2", "fa"],
  ["second", "factor"],
];

const IDENTITY_SINGLE_TOKENS = new Set<string>([
  "username",
  "usernames",
  "userid",
  "userids",
  "login",
  "logon",
  "signin",
  "signon",
  "email",
  "emails",
  "phone",
  "phones",
  "telephone",
  "telephones",
  "tel",
  "mobile",
  "mobiles",
  "cellphone",
  "cellphones",
  "ssn",
]);

const IDENTITY_PHRASES: readonly (readonly string[])[] = [
  ["user", "name"],
  ["user", "id"],
  ["sign", "in"],
  ["log", "in"],
  ["e", "mail"],
  ["cell", "phone"],
  ["mobile", "number"],
  ["phone", "number"],
  ["social", "security"],
];

const PAYMENT_SINGLE_TOKENS = new Set<string>([
  "creditcard",
  "debitcard",
  "cardnumber",
  "ccnumber",
  "cvv",
  "cvc",
  "cvv2",
  "cvc2",
  "cvn",
  "csc",
  "iban",
  "routing",
  "routingnumber",
  "sortcode",
  "bankaccount",
  "accountnumber",
]);

const PAYMENT_PHRASES: readonly (readonly string[])[] = [
  ["credit", "card"],
  ["debit", "card"],
  ["payment", "card"],
  ["card", "number"],
  ["card", "no"],
  ["card", "num"],
  ["cc", "number"],
  ["cc", "num"],
  ["cc", "no"],
  ["cc", "exp"],
  ["cc", "csc"],
  ["cc", "cvv"],
  ["cc", "cvc"],
  ["card", "security", "code"],
  ["card", "verification"],
  ["bank", "account"],
  ["account", "number"],
  ["routing", "number"],
  ["bank", "routing"],
  ["aba", "routing"],
  ["sort", "code"],
];

const FALSY_MARKER_VALUES = new Set<string>(["false", "0", "no", "off", "none"]);

function isTruthySecretMarker(value: boolean | string | null | undefined): boolean {
  if (value === true) return true;
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return !FALSY_MARKER_VALUES.has(normalized);
}

/**
 * Splits an attribute string into lowercase word tokens across camelCase, PascalCase,
 * acronym transitions, hyphens, underscores, spaces, dots, slashes, and punctuation.
 * Preserves digit-prefixed tokens like `2fa` / `2FA` as `"2fa"`.
 */
export function tokenizeFieldAttribute(raw: string): string[] {
  const separated = raw
    // Separate letters followed by digits (e.g. "my2FACode" -> "my 2FACode", "otp2" -> "otp 2")
    .replace(/([a-zA-Z])([0-9])/g, "$1 $2")
    // Separate acronym before capitalized word (e.g. "APIKey" -> "API Key", "2FACode" -> "2FA Code")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    // Separate lowercase followed by uppercase (e.g. "apiKey" -> "api Key", "2faCode" -> "2fa Code")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return separated.split(/[^a-z0-9]+/).filter((token) => token.length > 0);
}

function hasPhrase(tokens: readonly string[], phrase: readonly string[]): boolean {
  if (phrase.length === 0 || tokens.length < phrase.length) return false;
  const limit = tokens.length - phrase.length;
  for (let i = 0; i <= limit; i++) {
    let matched = true;
    for (let j = 0; j < phrase.length; j++) {
      if (tokens[i + j] !== phrase[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function matchesTokenGroup(
  tokens: readonly string[],
  singleTokens: ReadonlySet<string>,
  phrases: readonly (readonly string[])[],
): boolean {
  for (const token of tokens) {
    if (singleTokens.has(token)) return true;
  }
  for (const phrase of phrases) {
    if (hasPhrase(tokens, phrase)) return true;
  }
  return false;
}

function hasProtectedAutocomplete(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const tokens = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    if (PROTECTED_AUTOCOMPLETE_EXACT.has(token)) return true;
    if (token.startsWith("tel-") || token.startsWith("cc-")) return true;
  }
  return false;
}

/**
 * Pure classifier that determines whether a DOM or accessibility-tree field is protected.
 * Fails closed on `passwordStatus: "unknown"` and uses word/separator-boundary tokenization
 * so ordinary CAD/engineering terms (such as `"telescope"`, `"keynote"`, `"spindle"`, `"building_code"`)
 * do not false-positive.
 */
export function isProtectedField(attributes: ProtectedFieldAttributes | null | undefined): ProtectedFieldDecision {
  if (!attributes) {
    return { protected: true, reasons: ["unknown_status"] };
  }

  const reasons: ProtectedFieldReason[] = [];
  const addReason = (reason: ProtectedFieldReason): void => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };

  if (attributes.passwordStatus === "unknown") {
    addReason("unknown_status");
  } else if (attributes.passwordStatus === "password") {
    addReason("password_status");
  }

  const normalizedType = attributes.type?.trim().toLowerCase() ?? "";
  if (PROTECTED_INPUT_TYPES.has(normalizedType)) {
    addReason("input_type");
  }

  const normalizedRole = attributes.role?.trim().toLowerCase() ?? "";
  if (PROTECTED_ROLES.has(normalizedRole)) {
    addReason("password_status");
  }

  if (
    attributes.insideSecretContainer === true ||
    isTruthySecretMarker(attributes.dataSecret) ||
    isTruthySecretMarker(attributes["data-secret"]) ||
    isTruthySecretMarker(attributes["data-bim-secret"]) ||
    isTruthySecretMarker(attributes.secretMarker)
  ) {
    addReason("secret_marker");
  }

  if (hasProtectedAutocomplete(attributes.autocomplete)) {
    addReason("autocomplete");
  }

  const normalizedInputMode = (attributes.inputMode ?? attributes.inputmode ?? "").trim().toLowerCase();
  if (normalizedInputMode === "tel" || normalizedInputMode === "email") {
    addReason("identity_attribute");
  }

  const inspectableValues: readonly (string | null | undefined)[] = [
    attributes.type,
    attributes.role,
    attributes.autocomplete,
    attributes.id,
    attributes.name,
    attributes.placeholder,
    attributes.ariaLabel,
    attributes["aria-label"],
    attributes.title,
  ];

  for (const raw of inspectableValues) {
    if (!raw || !raw.trim()) continue;
    const tokens = tokenizeFieldAttribute(raw);
    if (tokens.length === 0) continue;
    if (matchesTokenGroup(tokens, CREDENTIAL_SINGLE_TOKENS, CREDENTIAL_PHRASES)) {
      addReason("credential_attribute");
    }
    if (matchesTokenGroup(tokens, OTP_SINGLE_TOKENS, OTP_PHRASES)) {
      addReason("otp_attribute");
    }
    if (matchesTokenGroup(tokens, IDENTITY_SINGLE_TOKENS, IDENTITY_PHRASES)) {
      addReason("identity_attribute");
    }
    if (matchesTokenGroup(tokens, PAYMENT_SINGLE_TOKENS, PAYMENT_PHRASES)) {
      addReason("payment_attribute");
    }
  }

  return {
    protected: reasons.length > 0,
    reasons,
  };
}

function parsePasswordStatusAttr(raw: string | null): PasswordStatus | undefined {
  if (raw === null) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "password") return "password";
  if (normalized === "not_password") return "not_password";
  // Any present unrecognized status fails closed to "unknown".
  return "unknown";
}

function isInsideSecretAncestor(element: MetadataElementLike): boolean {
  const container = element.closest?.(`[${BIM_SECRET_MARKER_ATTR}], [data-secret]`) ?? null;
  if (!container) return false;
  const bimMarker = container.getAttribute(BIM_SECRET_MARKER_ATTR);
  const dataSecret = container.getAttribute("data-secret");
  return isTruthySecretMarker(bimMarker) || isTruthySecretMarker(dataSecret);
}

/**
 * Extracts classification metadata from a DOM element without ever accessing
 * `.value`, `.defaultValue`, `.getAttribute("value")`, or text selections.
 */
export function extractFieldAttributesFromElement(element: MetadataElementLike): ProtectedFieldAttributes {
  const passwordStatus = parsePasswordStatusAttr(element.getAttribute("data-password-status"));
  return {
    tagName: element.tagName ?? null,
    type: element.getAttribute("type"),
    role: element.getAttribute("role"),
    autocomplete: element.getAttribute("autocomplete"),
    id: element.id || element.getAttribute("id"),
    name: element.getAttribute("name"),
    placeholder: element.getAttribute("placeholder"),
    ariaLabel: element.getAttribute("aria-label"),
    title: element.getAttribute("title"),
    inputMode: element.getAttribute("inputmode"),
    passwordStatus: passwordStatus ?? null,
    "data-bim-secret": element.getAttribute(BIM_SECRET_MARKER_ATTR),
    "data-secret": element.getAttribute("data-secret"),
    insideSecretContainer: isInsideSecretAncestor(element),
  };
}
