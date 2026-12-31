// SPDX-License-Identifier: Apache-2.0
//
// Exhaustive classifier, canary-leak, value-accessor-spy, and loopback-server tests
// for protected credential, identity, one-time-code, payment, and editor-marked secret fields (#3502).

import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  isProtectedField,
  tokenizeFieldAttribute,
  type ProtectedFieldAttributes,
  type ProtectedFieldReason,
} from "../protected-fields";
import {
  assertAllOutputPathsCovered,
  buildSafeAxTreeFromDocument,
  buildSafePageViewFromDocument,
  getScreenTextOutputPath,
  PROTECTED_VALUE_MARKER,
  readSafeElementValue,
  readSafeFieldValue,
  redactConsoleMessage,
  redactDomSnapshot,
  redactReportText,
  redactScreenOutput,
  redactTraceEntry,
  SCREEN_TEXT_OUTPUT_PATHS,
  type ScreenTextOutputPathId,
} from "../secret-redaction";

const FIXTURE_PATH = path.resolve(__dirname, "fixtures/protected-fields-canary.html");
const FIXTURE_HTML = readFileSync(FIXTURE_PATH, "utf8");

// Fake synthetic canaries present in `protected-fields-canary.html` (never real secrets).
const PROTECTED_CANARIES = [
  "CANARY_PW_9f3a81c4",
  "CANARY_OTP_7c2e54b1",
  "CANARY_CC_4b1d90e2",
  "CANARY_APIKEY_8e5f33a7",
  "CANARY_AMBIG_6d0a19f8",
  "CANARY_HIDDEN_3a9c77e1",
] as const;

const PROTECTED_FIELD_IDS = [
  "login-password",
  "mfa-otp",
  "payment-card",
  "provider-setting",
  "ambiguous-input",
  "csrf-state",
] as const;

const BENIGN_FIELDS: readonly { readonly id: string; readonly value: string }[] = [
  { id: "telescope", value: "OPTICAL_MOUNT_450MM" },
  { id: "keynote", value: "KN-04-GYP-WALL" },
  { id: "building_code", value: "IBC-2024-TYPE-IIB" },
  { id: "spindle", value: "SPINDLE_1200_RPM" },
  { id: "wall_height", value: "10 ft 6 in" },
];

function parseHtmlDocument(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

function serializeOutput(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function runAllRegisteredOutputPaths(html: string, url: string): ReadonlyMap<ScreenTextOutputPathId, string> {
  const doc = parseHtmlDocument(html);
  const axTree = buildSafeAxTreeFromDocument(doc);
  const pageView = buildSafePageViewFromDocument(doc, url);
  const domSnapshot = redactDomSnapshot(html);

  const consoleSample = [
    `Auth failure: password=${PROTECTED_CANARIES[0]} otp=${PROTECTED_CANARIES[1]}`,
    `Payment retry: cc_number="${PROTECTED_CANARIES[2]}" api_key=${PROTECTED_CANARIES[3]}`,
    `Probe status: secret=${PROTECTED_CANARIES[4]} token=${PROTECTED_CANARIES[5]}`,
    `Benign: telescope=${BENIGN_FIELDS[0]?.value}`,
  ].join("\n");

  const reportPayload = {
    url,
    axTree,
    pageView,
    fields: [
      { id: "login-password", type: "password", value: PROTECTED_CANARIES[0] },
      { id: "mfa-otp", name: "one_time_code", value: PROTECTED_CANARIES[1] },
      { id: "payment-card", autocomplete: "cc-number", value: PROTECTED_CANARIES[2] },
      { id: "provider-setting", "data-bim-secret": "true", value: PROTECTED_CANARIES[3] },
      { id: "ambiguous-input", passwordStatus: "unknown", value: PROTECTED_CANARIES[4] },
      { id: "csrf-state", type: "hidden", value: PROTECTED_CANARIES[5] },
      { id: "telescope", name: "telescope", value: BENIGN_FIELDS[0]?.value },
    ],
    summary: `Checked ${url}; api_key=${PROTECTED_CANARIES[3]}`,
  };

  const traceEntry = JSON.stringify({
    step: 1,
    action: "observe",
    url,
    axNode: { id: "ambiguous-input", passwordStatus: "unknown", value: PROTECTED_CANARIES[4] },
    password: PROTECTED_CANARIES[0],
    one_time_code: PROTECTED_CANARIES[1],
    cc_number: PROTECTED_CANARIES[2],
    api_key: PROTECTED_CANARIES[3],
    session_token: PROTECTED_CANARIES[5],
    telescope: BENIGN_FIELDS[0]?.value,
  });

  const rawByPath: Record<ScreenTextOutputPathId, unknown> = {
    ax_tree: axTree,
    page_view: pageView.text,
    dom_snapshot: domSnapshot,
    console_capture: consoleSample,
    qc_report: reportPayload,
    trace_jsonl: traceEntry,
  };

  const results = new Map<ScreenTextOutputPathId, string>();
  for (const spec of SCREEN_TEXT_OUTPUT_PATHS) {
    const redacted = spec.redact(rawByPath[spec.id]);
    results.set(spec.id, serializeOutput(redacted));
  }
  assertAllOutputPathsCovered(results.keys());
  return results;
}

describe("Test 1: isProtectedField classifier table", () => {
  const positiveCases: readonly {
    readonly label: string;
    readonly attrs: ProtectedFieldAttributes;
    readonly expectedReason: ProtectedFieldReason;
  }[] = [
    // Input types
    { label: 'type="password"', attrs: { tagName: "INPUT", type: "password" }, expectedReason: "input_type" },
    { label: 'type="PASSWORD" (uppercase)', attrs: { tagName: "INPUT", type: " PASSWORD " }, expectedReason: "input_type" },
    { label: 'type="hidden"', attrs: { tagName: "INPUT", type: "hidden" }, expectedReason: "input_type" },

    // Password status fail-closed
    {
      label: 'passwordStatus="unknown" fails closed even on benign field',
      attrs: { id: "wall_height", name: "wall_height", type: "text", passwordStatus: "unknown" },
      expectedReason: "unknown_status",
    },
    {
      label: 'passwordStatus="password"',
      attrs: { id: "generic_input", type: "text", passwordStatus: "password" },
      expectedReason: "password_status",
    },
    {
      label: 'role="passwordbox"',
      attrs: { id: "field_a", role: "passwordbox" },
      expectedReason: "password_status",
    },

    // Editor secret markers
    { label: "dataSecret=true", attrs: { id: "custom_slot", dataSecret: true }, expectedReason: "secret_marker" },
    { label: 'data-bim-secret="" (boolean HTML attr)', attrs: { id: "custom_slot", "data-bim-secret": "" }, expectedReason: "secret_marker" },
    { label: 'data-bim-secret="true"', attrs: { id: "custom_slot", "data-bim-secret": "true" }, expectedReason: "secret_marker" },
    { label: 'data-secret="1"', attrs: { id: "custom_slot", "data-secret": "1" }, expectedReason: "secret_marker" },
    { label: "insideSecretContainer=true", attrs: { id: "custom_slot", insideSecretContainer: true }, expectedReason: "secret_marker" },

    // Standard HTML autocomplete tokens
    { label: 'autocomplete="current-password"', attrs: { autocomplete: "current-password" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="new-password"', attrs: { autocomplete: "new-password" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="one-time-code"', attrs: { autocomplete: "one-time-code" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="username"', attrs: { autocomplete: "username" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="email"', attrs: { autocomplete: "email" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="tel"', attrs: { autocomplete: "tel" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="tel-national"', attrs: { autocomplete: "tel-national" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="section-billing shipping cc-number"', attrs: { autocomplete: "section-billing shipping cc-number" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="cc-csc"', attrs: { autocomplete: "cc-csc" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="cc-exp"', attrs: { autocomplete: "cc-exp" }, expectedReason: "autocomplete" },
    { label: 'autocomplete="webauthn"', attrs: { autocomplete: "webauthn" }, expectedReason: "autocomplete" },

    // Credential terms across attributes and separators (-, _, space, camelCase, PascalCase, dot, slash)
    { label: "password (kebab-case id)", attrs: { id: "user-password-input" }, expectedReason: "credential_attribute" },
    { label: "passwd (snake_case name)", attrs: { name: "account_passwd" }, expectedReason: "credential_attribute" },
    { label: "passcode (camelCase id)", attrs: { id: "devicePasscode" }, expectedReason: "credential_attribute" },
    { label: "pin (space placeholder)", attrs: { placeholder: "Enter PIN" }, expectedReason: "credential_attribute" },
    { label: "secret (dot-separated name)", attrs: { name: "oauth.client.secret" }, expectedReason: "credential_attribute" },
    { label: "token (slash-separated title)", attrs: { title: "auth/token" }, expectedReason: "credential_attribute" },
    { label: "api_key (snake_case)", attrs: { name: "api_key" }, expectedReason: "credential_attribute" },
    { label: "api-key (kebab-case)", attrs: { id: "x-api-key" }, expectedReason: "credential_attribute" },
    { label: "apiKey (camelCase)", attrs: { name: "providerApiKey" }, expectedReason: "credential_attribute" },
    { label: "APIKey (acronym transition)", attrs: { id: "ProviderAPIKey" }, expectedReason: "credential_attribute" },
    { label: "apikey (concatenated)", attrs: { name: "apikey" }, expectedReason: "credential_attribute" },
    { label: "api.key (dot separator)", attrs: { name: "provider.api.key" }, expectedReason: "credential_attribute" },
    { label: "api/key (slash separator)", attrs: { title: "provider api/key" }, expectedReason: "credential_attribute" },
    { label: "auth (ariaLabel)", attrs: { ariaLabel: "Auth header" }, expectedReason: "credential_attribute" },
    { label: "bearer (placeholder)", attrs: { placeholder: "Bearer credential" }, expectedReason: "credential_attribute" },
    { label: "private-key (kebab-case)", attrs: { name: "signing-private-key" }, expectedReason: "credential_attribute" },
    { label: "privateKey (camelCase)", attrs: { id: "tlsPrivateKey" }, expectedReason: "credential_attribute" },

    // OTP / 2FA / MFA terms across separators
    { label: "otp (id)", attrs: { id: "sms_otp" }, expectedReason: "otp_attribute" },
    { label: "totp (camelCase)", attrs: { name: "userTotpInput" }, expectedReason: "otp_attribute" },
    { label: "2fa (lowercase)", attrs: { name: "2fa" }, expectedReason: "otp_attribute" },
    { label: "my2FACode (mixed digit/acronym camelCase)", attrs: { id: "my2FACode" }, expectedReason: "otp_attribute" },
    { label: "2-fa (kebab)", attrs: { id: "login-2-fa" }, expectedReason: "otp_attribute" },
    { label: "mfa (space)", attrs: { ariaLabel: "MFA challenge" }, expectedReason: "otp_attribute" },
    { label: "one-time-code (kebab)", attrs: { id: "one-time-code" }, expectedReason: "otp_attribute" },
    { label: "one_time_code (snake)", attrs: { name: "one_time_code" }, expectedReason: "otp_attribute" },
    { label: "oneTimeCode (camelCase)", attrs: { id: "oneTimeCode" }, expectedReason: "otp_attribute" },
    { label: "one time code (space)", attrs: { placeholder: "Enter one time code" }, expectedReason: "otp_attribute" },
    { label: "one.time.code (dot)", attrs: { name: "login.one.time.code" }, expectedReason: "otp_attribute" },
    { label: "verification-code (kebab)", attrs: { name: "verification-code" }, expectedReason: "otp_attribute" },
    { label: "verificationCode (camelCase)", attrs: { id: "emailVerificationCode" }, expectedReason: "otp_attribute" },

    // Identity terms across separators
    { label: "username (single word)", attrs: { name: "username" }, expectedReason: "identity_attribute" },
    { label: "user_name (snake_case)", attrs: { name: "user_name" }, expectedReason: "identity_attribute" },
    { label: "userName (camelCase)", attrs: { id: "accountUserName" }, expectedReason: "identity_attribute" },
    { label: "user name (space)", attrs: { placeholder: "User name" }, expectedReason: "identity_attribute" },
    { label: "user_id (snake_case)", attrs: { name: "user_id" }, expectedReason: "identity_attribute" },
    { label: "userId (camelCase)", attrs: { id: "loginUserId" }, expectedReason: "identity_attribute" },
    { label: "login (id)", attrs: { id: "member-login" }, expectedReason: "identity_attribute" },
    { label: 'type="email"', attrs: { type: "email" }, expectedReason: "identity_attribute" },
    { label: "e-mail (hyphenated)", attrs: { placeholder: "Work e-mail" }, expectedReason: "identity_attribute" },
    { label: "phone (placeholder)", attrs: { placeholder: "Phone number" }, expectedReason: "identity_attribute" },
    { label: "mobile (aria-label)", attrs: { "aria-label": "Mobile contact" }, expectedReason: "identity_attribute" },
    { label: 'type="tel"', attrs: { type: "tel" }, expectedReason: "identity_attribute" },
    { label: 'inputMode="tel"', attrs: { inputMode: "tel" }, expectedReason: "identity_attribute" },
    { label: "tel (standalone word)", attrs: { name: "contact_tel" }, expectedReason: "identity_attribute" },
    { label: "ssn (id)", attrs: { id: "applicant_ssn" }, expectedReason: "identity_attribute" },

    // Payment terms across separators
    { label: "credit-card (kebab)", attrs: { id: "credit-card" }, expectedReason: "payment_attribute" },
    { label: "creditCard (camelCase)", attrs: { name: "billingCreditCard" }, expectedReason: "payment_attribute" },
    { label: "cc-number (kebab)", attrs: { name: "cc-number" }, expectedReason: "payment_attribute" },
    { label: "cc_number (snake)", attrs: { name: "cc_number" }, expectedReason: "payment_attribute" },
    { label: "cvv", attrs: { name: "card_cvv" }, expectedReason: "payment_attribute" },
    { label: "cvc", attrs: { placeholder: "CVC" }, expectedReason: "payment_attribute" },
    { label: "card-number (kebab)", attrs: { id: "card-number" }, expectedReason: "payment_attribute" },
    { label: "cardNumber (camelCase)", attrs: { name: "paymentCardNumber" }, expectedReason: "payment_attribute" },
    { label: "iban", attrs: { name: "account_iban" }, expectedReason: "payment_attribute" },
    { label: "routing (standalone token)", attrs: { name: "bank_routing" }, expectedReason: "payment_attribute" },
    { label: "routing_number", attrs: { id: "routing_number" }, expectedReason: "payment_attribute" },
  ];

  test.each(positiveCases)("protects $label", ({ attrs, expectedReason }) => {
    const decision = isProtectedField(attrs);
    expect(decision.protected).toBe(true);
    expect(decision.reasons).toContain(expectedReason);
  });

  test("fails closed when attributes are null or undefined", () => {
    expect(isProtectedField(null)).toEqual({ protected: true, reasons: ["unknown_status"] });
    expect(isProtectedField(undefined)).toEqual({ protected: true, reasons: ["unknown_status"] });
  });

  const negativeCases: readonly { readonly label: string; readonly attrs: ProtectedFieldAttributes }[] = [
    { label: "telescope (contains 'tel' substring)", attrs: { id: "telescope", name: "telescope", ariaLabel: "Telescope mount" } },
    { label: "telemetry (contains 'tel' substring)", attrs: { id: "telemetry_rate", name: "telemetry" } },
    { label: "satellite (contains 'tel' substring)", attrs: { id: "satellite_imagery" } },
    { label: "hotel (contains 'tel' substring)", attrs: { id: "hotel_occupancy" } },
    { label: "keynote (contains 'key' substring)", attrs: { id: "keynote", name: "sheet_keynote", placeholder: "Keynote tag" } },
    { label: "keyboard (contains 'key' substring)", attrs: { id: "keyboard_shortcut" } },
    { label: "monkey (contains 'key' substring)", attrs: { name: "monkey_wrench" } },
    { label: "schedule_key (ordinary BIM key)", attrs: { name: "schedule_key" } },
    { label: "spindle (contains 'pin' substring)", attrs: { id: "spindle", name: "spindle_speed" } },
    { label: "pining (contains 'pin' substring)", attrs: { name: "pining_note" } },
    { label: "spinning (contains 'pin' substring)", attrs: { name: "spinning_fan" } },
    { label: "bypass (contains 'pass' substring)", attrs: { id: "bypass_damper", ariaLabel: "Bypass flow" } },
    { label: "compass (contains 'pass' substring)", attrs: { id: "compass_north" } },
    { label: "passage (contains 'pass' substring)", attrs: { name: "passage_door_width" } },
    { label: "broken (contains 'token'-like suffix)", attrs: { name: "broken_link_count" } },
    { label: "building_code (ordinary code field)", attrs: { id: "building_code", name: "building_code", ariaLabel: "Building code" } },
    { label: "zip_code (ordinary code field)", attrs: { id: "zip_code", name: "postal_code" } },
    { label: "energy_code (ordinary code field)", attrs: { name: "energy_code_edition" } },
    { label: "wall_height (ordinary CAD dimension)", attrs: { id: "wall_height", type: "text", inputMode: "numeric" } },
    { label: "door_width (explicit not_password status)", attrs: { id: "door_width", type: "text", passwordStatus: "not_password" } },
    { label: "author (contains 'auth' substring)", attrs: { name: "sheet_author", title: "Drawing author" } },
    { label: "authority (contains 'auth' substring)", attrs: { name: "reviewing_authority" } },
    { label: "cardboard (contains 'card' substring)", attrs: { name: "cardboard_layer" } },
    { label: "pan_offset (CAD viewport pan)", attrs: { name: "pan_offset_x" } },
    { label: "grouting (contains 'routing' substring)", attrs: { name: "masonry_grouting" } },
    { label: 'data-bim-secret="false" (explicitly falsy marker)', attrs: { id: "wall_height", "data-bim-secret": "false" } },
    { label: 'autocomplete="off" on ordinary input', attrs: { id: "room_name", autocomplete: "off" } },
  ];

  test.each(negativeCases)("does NOT false-positive on $label", ({ attrs }) => {
    const decision = isProtectedField(attrs);
    expect(decision.protected).toBe(false);
    expect(decision.reasons).toEqual([]);
  });

  test("tokenizeFieldAttribute splits every separator cleanly", () => {
    expect(tokenizeFieldAttribute("my2FACode")).toEqual(["my", "2fa", "code"]);
    expect(tokenizeFieldAttribute("provider.api_key/v1-test")).toEqual(["provider", "api", "key", "v", "1", "test"]);
    expect(tokenizeFieldAttribute("oneTimeCode")).toEqual(["one", "time", "code"]);
    expect(tokenizeFieldAttribute("telescope")).toEqual(["telescope"]);
  });
});

describe("Test 2: canary leak check over every registered text output path", () => {
  test("every registered path in SCREEN_TEXT_OUTPUT_PATHS leaks zero canaries and preserves benign fields", () => {
    expect(SCREEN_TEXT_OUTPUT_PATHS.map((spec) => spec.id)).toEqual([
      "ax_tree",
      "page_view",
      "dom_snapshot",
      "console_capture",
      "qc_report",
      "trace_jsonl",
    ]);

    const outputs = runAllRegisteredOutputPaths(FIXTURE_HTML, "http://127.0.0.1/protected-fields-canary.html");

    for (const [pathId, serialized] of outputs.entries()) {
      for (const canary of PROTECTED_CANARIES) {
        expect({ pathId, containsCanary: serialized.includes(canary), canary }).toEqual({
          pathId,
          containsCanary: false,
          canary,
        });
      }
      expect(serialized).toContain(PROTECTED_VALUE_MARKER);
    }

    // Protected fields remain listed by metadata (id/role/label) in AX tree and page view, never by value.
    const axText = outputs.get("ax_tree") ?? "";
    const pageViewText = outputs.get("page_view") ?? "";
    const domText = outputs.get("dom_snapshot") ?? "";

    for (const protectedId of PROTECTED_FIELD_IDS) {
      expect(axText).toContain(protectedId);
      expect(pageViewText).toContain(protectedId);
      expect(domText).toContain(protectedId);
    }

    // Ordinary non-protected CAD/engineering fields keep their benign values readable.
    for (const benign of BENIGN_FIELDS) {
      expect(axText).toContain(benign.value);
      expect(pageViewText).toContain(benign.value);
      expect(domText).toContain(benign.value);
    }
  });

  test("assertAllOutputPathsCovered fails when any registered output path is omitted", () => {
    const partial = SCREEN_TEXT_OUTPUT_PATHS.slice(0, -1).map((spec) => spec.id);
    expect(() => assertAllOutputPathsCovered(partial)).toThrow(/uncovered output paths: trace_jsonl/);
    expect(() => assertAllOutputPathsCovered([...SCREEN_TEXT_OUTPUT_PATHS.map((s) => s.id), "unregistered_path"])).toThrow(
      /unknown output paths: unregistered_path/,
    );
    expect(getScreenTextOutputPath("ax_tree").id).toBe("ax_tree");
  });

  test("single-boundary redactors scrub credentials, bearer tokens, emails, SSNs, and card numbers without harming CAD text", () => {
    const scrubbedConsole = redactConsoleMessage(
      "Authorization: Bearer synthetic_tok_9876543210; email=engineer@example.com; ssn=123-45-6789; card=4111-2222-3333-4444; wall_height=10ft",
    );
    expect(scrubbedConsole).not.toContain("synthetic_tok_9876543210");
    expect(scrubbedConsole).not.toContain("engineer@example.com");
    expect(scrubbedConsole).not.toContain("123-45-6789");
    expect(scrubbedConsole).not.toContain("4111-2222-3333-4444");
    expect(scrubbedConsole).toContain("wall_height=10ft");

    const scrubbedReport = redactReportText({
      notes: "Building code IBC-2024 checked; telescope clearance 450 mm",
      authToken: "should-never-appear",
    });
    expect(scrubbedReport.notes).toBe("Building code IBC-2024 checked; telescope clearance 450 mm");
    expect(scrubbedReport.authToken).toBe(PROTECTED_VALUE_MARKER);

    const scrubbedTrace = redactTraceEntry(
      JSON.stringify({ field: "wall_height", password: "secret-value", key: "raw-key-secret", value: "10 ft" }),
    );
    expect(scrubbedTrace).not.toContain("secret-value");
    expect(scrubbedTrace).not.toContain("raw-key-secret");
    expect(scrubbedTrace).toContain("wall_height");

    const scrubbedHtml = redactScreenOutput(
      '<div data-bim-secret><textarea name="notes">RAW_SECRET_TEXT</textarea></div><input id="keynote" value="KN-01" />',
    );
    expect(scrubbedHtml).not.toContain("RAW_SECRET_TEXT");
    expect(scrubbedHtml).toContain(PROTECTED_VALUE_MARKER);
    expect(scrubbedHtml).toContain("KN-01");
  });
});

describe("Test 3: value accessor spy proves protected field values are NEVER read", () => {
  test("DOM .value getter is called 0 times on every protected field and >=1 time on non-protected fields", () => {
    const doc = parseHtmlDocument(FIXTURE_HTML);
    const inputs = Array.from(doc.querySelectorAll<HTMLInputElement>("input"));
    const spies = new Map<string, jest.Mock<string, []>>();

    for (const input of inputs) {
      const initialValue = input.getAttribute("value") ?? "";
      const getterSpy = jest.fn<string, []>(() => initialValue);
      Object.defineProperty(input, "value", {
        configurable: true,
        get: getterSpy,
      });
      spies.set(input.id, getterSpy);
    }

    // Exercise direct element reads plus both document snapshot builders.
    for (const input of inputs) {
      const result = readSafeElementValue(input);
      if ((PROTECTED_FIELD_IDS as readonly string[]).includes(input.id)) {
        expect(result.protected).toBe(true);
        expect(result.value).toBe(PROTECTED_VALUE_MARKER);
      } else {
        expect(result.protected).toBe(false);
        expect(result.value).toBe(input.getAttribute("value"));
      }
    }

    const axTree = buildSafeAxTreeFromDocument(doc);
    const pageView = buildSafePageViewFromDocument(doc);

    // Every protected input's `.value` getter MUST have 0 invocations.
    for (const protectedId of PROTECTED_FIELD_IDS) {
      const spy = spies.get(protectedId);
      expect(spy).toBeDefined();
      expect(spy).toHaveBeenCalledTimes(0);
    }

    // Every benign input's `.value` getter MUST have been invoked and returned its readable value.
    for (const benign of BENIGN_FIELDS) {
      const spy = spies.get(benign.id);
      expect(spy).toBeDefined();
      expect(spy?.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(axTree)).toContain(benign.value);
      expect(pageView.text).toContain(benign.value);
    }

    // Neither snapshot leaks any canary.
    const combined = `${JSON.stringify(axTree)}\n${pageView.text}`;
    for (const canary of PROTECTED_CANARIES) {
      expect(combined).not.toContain(canary);
    }
  });

  test("readSafeFieldValue never calls readValueFn for protected or unknown-status fields", () => {
    const protectedSpy = jest.fn(() => "SHOULD_NEVER_BE_READ");
    const unknownResult = readSafeFieldValue(
      { id: "benign_name", type: "text", passwordStatus: "unknown" },
      protectedSpy,
    );
    expect(unknownResult).toEqual({
      protected: true,
      reasons: ["unknown_status"],
      value: PROTECTED_VALUE_MARKER,
    });
    expect(protectedSpy).toHaveBeenCalledTimes(0);

    const nullRedactedResult = readSafeFieldValue(
      { type: "password" },
      protectedSpy,
      { redactedValue: null },
    );
    expect(nullRedactedResult.protected).toBe(true);
    expect(nullRedactedResult.reasons).toContain("input_type");
    expect(nullRedactedResult.value).toBeNull();
    expect(protectedSpy).toHaveBeenCalledTimes(0);

    const benignSpy = jest.fn(() => "OPTICAL_MOUNT_450MM");
    const benignResult = readSafeFieldValue({ id: "telescope", type: "text" }, benignSpy);
    expect(benignResult).toEqual({
      protected: false,
      reasons: [],
      value: "OPTICAL_MOUNT_450MM",
    });
    expect(benignSpy).toHaveBeenCalledTimes(1);
  });
});

describe("Test 4: loopback fixture server end-to-end canary check", () => {
  function fetchLoopbackText(url: string): Promise<{ readonly statusCode: number; readonly body: string }> {
    return new Promise((resolve, reject) => {
      const req = http.get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      });
      req.on("error", reject);
    });
  }

  test("serves protected-fields-canary.html on 127.0.0.1:0 and leaks zero canaries across all registered paths", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(FIXTURE_HTML);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const address = server.address() as AddressInfo | null;
      expect(address).not.toBeNull();
      const port = address?.port ?? 0;
      expect(port).toBeGreaterThan(0);

      const url = `http://127.0.0.1:${port}/protected-fields-canary.html`;
      const response = await fetchLoopbackText(url);
      expect(response.statusCode).toBe(200);

      const outputs = runAllRegisteredOutputPaths(response.body, url);
      expect(outputs.size).toBe(SCREEN_TEXT_OUTPUT_PATHS.length);

      for (const [pathId, serialized] of outputs.entries()) {
        for (const canary of PROTECTED_CANARIES) {
          expect({ pathId, leaked: serialized.includes(canary), canary }).toEqual({
            pathId,
            leaked: false,
            canary,
          });
        }
      }

      // Confirm benign CAD values survived end-to-end loopback observation.
      const pageViewText = outputs.get("page_view") ?? "";
      for (const benign of BENIGN_FIELDS) {
        expect(pageViewText).toContain(benign.value);
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});
