/**
 * @jest-environment node
 *
 * Tests for computer-use trace redaction, SHA-384 content-addressed blob storage,
 * private-folder checks, budget enforcement, and torn-line recovery (#3503).
 */

import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sha384Digest } from "@permitzip/bim-authorship";
import {
  COMPUTER_USE_TRACE_FORMAT,
  DEFAULT_TRACE_BUDGET,
  SCREENSHOT_OPT_IN_NOTICE,
  TRACE_BLOBS_DIRNAME,
  TRACE_JSONL_FILENAME,
  TRACE_SCREENSHOTS_DIRNAME,
  TRACE_TREES_DIRNAME,
  TraceStoreError,
  assertPrivateTraceDir,
  createTraceStoreWriter,
  ensurePrivateTraceDir,
  isLocalFixtureUrl,
  readScreenshotBlob,
  readTraceSession,
  readTreeBlob,
  redactTraceError,
  redactTraceRecord,
  redactTypedText,
  scrubSecretPatterns,
  shouldRedactKey,
  splitIdentifierWords,
  stripUrlQueryAndFragment,
  traceLineSchema,
} from "../trace-store";

const isPosix = process.platform !== "win32";

function makeTempRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "mutiny-trace-3503-"));
}

describe("redactTraceRecord and whole-word redaction (#3503)", () => {
  it("splits camelCase, PascalCase, acronyms, and separators into lowercase whole words", () => {
    expect(splitIdentifierWords("apiKey")).toEqual(["api", "key"]);
    expect(splitIdentifierWords("api_key")).toEqual(["api", "key"]);
    expect(splitIdentifierWords("APIKey")).toEqual(["api", "key"]);
    expect(splitIdentifierWords("x-api-key")).toEqual(["x", "api", "key"]);
    expect(splitIdentifierWords("hotkey")).toEqual(["hotkey"]);
    expect(splitIdentifierWords("refusalCode")).toEqual(["refusal", "code"]);
    expect(splitIdentifierWords("beforeDigest")).toEqual(["before", "digest"]);
  });

  it("redacts required secret/text keys and preserves readable operational keys", () => {
    const mustRedact = [
      "apiKey",
      "api_key",
      "APIKey",
      "x-api-key",
      "password",
      "userPassword",
      "label",
      "ariaLabel",
      "text",
      "typedText",
      "value",
      "fieldValue",
      "name",
      "controlName",
      "title",
      "pageTitle",
      "description",
      "query",
      "searchQuery",
      "token",
      "accessToken",
      "cookie",
      "sessionCookie",
      "secret",
      "clientSecret",
      "credential",
      "userCredential",
      "screenText",
    ];
    for (const key of mustRedact) {
      expect(shouldRedactKey(key)).toBe(true);
    }

    const mustStayReadable = [
      "hotkey",
      "action",
      "refusalCode",
      "viewId",
      "ref",
      "targetRef",
      "durationMs",
      "beforeDigest",
      "afterDigest",
      "beforeTreeDigest",
      "afterTreeDigest",
      "beforeScreenshotDigest",
      "afterScreenshotDigest",
      "step",
      "result",
      "status",
      "timestamp",
      "channel",
      "reason",
      "screenshotsOptIn",
    ];
    for (const key of mustStayReadable) {
      expect(shouldRedactKey(key)).toBe(false);
    }
  });

  it("replaces typed text with exact length <redacted N chars> and never leaks characters", () => {
    expect(redactTypedText("SuperSecret!42")).toBe("<redacted 14 chars>");
    expect(redactTypedText("")).toBe("<redacted 0 chars>");

    const redacted = redactTraceRecord({
      step: 1,
      action: "type",
      ref: "input-email",
      hotkey: "Cmd+V",
      typedText: "alice@example.com",
      text: "TopSecretValue",
      value: "98765",
    });

    expect(redacted["typedText"]).toBe("<redacted 17 chars>");
    expect(redacted["text"]).toBe("<redacted 14 chars>");
    expect(redacted["value"]).toBe("<redacted 5 chars>");
    expect(redacted["action"]).toBe("type");
    expect(redacted["ref"]).toBe("input-email");
    expect(redacted["hotkey"]).toBe("Cmd+V");

    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("TopSecretValue");
    expect(serialized).not.toContain("98765");
  });

  it("redacts sample secrets in every field, nested objects, URLs, errors, and secret patterns", () => {
    const sampleDigest = sha384Digest(new Uint8Array([1, 2, 3, 4]));
    // Assemble synthetic secret fixtures dynamically so secret scanners do not flag test literals.
    const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const gcpKey = ["AIza", "SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe"].join("");
    const apiKeyToken = ["sk", "live", "secret9876543210abcdef"].join("-");
    const ghToken = ["ghp", "1234567890abcdef1234567890abcdef1234"].join("_");
    const slackToken = ["xoxb", "1234567890", "1234567890", "abcdefghijklmnop"].join("-");
    const rawJwt = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
      "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
    ].join(".");
    const sampleSecrets = [
      "MY_TYPED_SECRET_99",
      "SECRET_API_KEY_VALUE",
      "SNAKE_API_KEY_VALUE",
      "SECRET_PASSWORD_123",
      "SECRET_COOKIE_SID",
      "SECRET_CREDENTIAL_XYZ",
      "SECRET_LABEL_PAYROLL",
      "SECRET_QUERY_TOKEN",
      "SECRET_FRAGMENT_ANCHOR",
      "SECRET_PAGE_BALANCE",
      "SECRET_APP_STACK",
      "SECRET_NESTED_TOKEN",
      awsKey,
      gcpKey,
      apiKeyToken,
      ghToken,
      slackToken,
      "4532-0151-1283-0366",
      "4111-2222-3333-4444",
      "bearer-tok-abcdef123456",
      rawJwt,
    ];

    const input = {
      step: 4,
      action: "type",
      hotkey: "Ctrl+Shift+K",
      refusalCode: "NONE_AT_ALL_LONG_IDENTIFIER_CODE_CHECK",
      viewId: "view-showcase-mechanical-level-01-plan",
      ref: "element-mechanical-ahu-01-supply-duct-segment-04",
      durationMs: 84,
      beforeDigest: sampleDigest,
      afterDigest: sampleDigest,
      typedText: "MY_TYPED_SECRET_99",
      apiKey: "SECRET_API_KEY_VALUE",
      api_key: "SNAKE_API_KEY_VALUE",
      password: "SECRET_PASSWORD_123",
      cookie: "SECRET_COOKIE_SID",
      credential: "SECRET_CREDENTIAL_XYZ",
      url: "https://user:pass@app.mutinybim.com/projects/42/sheets/M-101?token=SECRET_QUERY_TOKEN#SECRET_FRAGMENT_ANCHOR",
      target: {
        ref: "btn-submit-1",
        role: "button",
        label: "SECRET_LABEL_PAYROLL",
        nested: {
          accessToken: "SECRET_NESTED_TOKEN",
          pageTitle: "Confidential Payroll 2026",
          description: "Private customer notes",
          query: "ssn lookup",
          noteWithPatterns:
            `aws ${awsKey} gcp ${gcpKey} openai ${apiKeyToken} ` +
            `gh ${ghToken} slack ${slackToken} ` +
            `auth Bearer bearer-tok-abcdef123456 card 4532-0151-1283-0366 card2 4111-2222-3333-4444 jwt ${rawJwt} ` +
            `digest ${sampleDigest}`,
        },
      },
      error: {
        type: "ElementActionError",
        code: "TARGET_BLOCKED",
        message: "Click was blocked by an overlay",
        pageText: "SECRET_PAGE_BALANCE",
        appText: "SECRET_APP_STACK",
        stack: "Error: SECRET_APP_STACK\n  at page.js:12:3",
      },
    };

    const redacted = redactTraceRecord(input);
    const serialized = JSON.stringify(redacted);

    for (const secret of sampleSecrets) {
      expect(serialized).not.toContain(secret);
    }

    // Readable metadata & digests survive completely intact.
    expect(redacted["step"]).toBe(4);
    expect(redacted["action"]).toBe("type");
    expect(redacted["hotkey"]).toBe("Ctrl+Shift+K");
    expect(redacted["refusalCode"]).toBe("NONE_AT_ALL_LONG_IDENTIFIER_CODE_CHECK");
    expect(redacted["viewId"]).toBe("view-showcase-mechanical-level-01-plan");
    expect(redacted["ref"]).toBe("element-mechanical-ahu-01-supply-duct-segment-04");
    expect(redacted["durationMs"]).toBe(84);
    expect(redacted["beforeDigest"]).toBe(sampleDigest);
    expect(redacted["afterDigest"]).toBe(sampleDigest);
    expect(redacted["url"]).toBe("https://app.mutinybim.com/projects/42/sheets/M-101");
    expect(redacted["apiKey"]).toBe("<redacted>");
    expect(redacted["api_key"]).toBe("<redacted>");
    expect(redacted["password"]).toBe("<redacted>");
    expect(redacted["error"]).toEqual({
      type: "ElementActionError",
      code: "TARGET_BLOCKED",
      message: "Click was blocked by an overlay",
    });

    // Digest embedded inside a scrubbed string survives intact.
    const nested = (redacted["target"] as Record<string, unknown>)["nested"] as Record<string, unknown>;
    expect(nested["noteWithPatterns"]).toContain(sampleDigest);
    expect(nested["accessToken"]).toBe("<redacted>");
  });

  it("strips query, fragment, and userinfo from URLs while keeping scheme, host, and path", () => {
    expect(
      stripUrlQueryAndFragment("https://alice:hunter2@app.mutinybim.com:8443/m/demo/plan?token=abc&view=3d#panel-1"),
    ).toBe("https://app.mutinybim.com:8443/m/demo/plan");

    expect(stripUrlQueryAndFragment("http://127.0.0.1:3359/m/showcase-demo?view=plan")).toBe(
      "http://127.0.0.1:3359/m/showcase-demo",
    );

    expect(scrubSecretPatterns("Opened https://example.com/reset?code=secret123#done.")).toBe(
      "Opened https://example.com/reset.",
    );
  });

  it("preserves error type/code and ownMessage, redacting raw Error instances and external page errors", () => {
    const rawErr = new TypeError("Raw DOM text: Payroll SSN 123-45-6789");
    expect(redactTraceError(rawErr)).toEqual({
      type: "TypeError",
      message: "<redacted error message>",
    });

    expect(
      redactTraceError({
        type: "DriverError",
        code: "CLICK_REFUSED",
        ownMessage: "Target was not interactable",
        message: "Page threw: Customer Balance $900,000",
        pageText: "Customer Balance $900,000",
      }),
    ).toEqual({
      type: "DriverError",
      code: "CLICK_REFUSED",
      message: "Target was not interactable",
    });

    expect(
      redactTraceError({
        type: "PageException",
        code: "UNCAUGHT",
        source: "page",
        message: "Uncaught Error: private user text",
      }),
    ).toEqual({
      type: "PageException",
      code: "UNCAUGHT",
      message: "<redacted error message>",
    });
  });

  it("routes protected-field and private-window steps to the suppressed channel with no extra fields", () => {
    const protectedStep = redactTraceRecord({
      step: 9,
      action: "type",
      protectedField: true,
      timestamp: "2026-12-31T01:45:00.000Z",
      typedText: "MyPassword123!",
      url: "https://bank.example.com/login",
      ref: "password-input",
      beforeDigest: sha384Digest(new Uint8Array([9])),
    });

    expect(protectedStep).toEqual({
      step: 9,
      channel: "suppressed",
      reason: "protected_field",
      timestamp: "2026-12-31T01:45:00.000Z",
    });
    expect(Object.keys(protectedStep).sort()).toEqual(["channel", "reason", "step", "timestamp"]);

    const privateStep = redactTraceRecord(
      {
        step: 10,
        action: "click",
        privateWindow: true,
        timestamp: "2026-12-31T01:45:05.000Z",
        label: "Incognito Tab",
      },
    );
    expect(privateStep).toEqual({
      step: 10,
      channel: "suppressed",
      reason: "private_window",
      timestamp: "2026-12-31T01:45:05.000Z",
    });
  });

  it("enforces test-only unredacted switch strictly for local fixture URLs and refuses agent callers", () => {
    expect(isLocalFixtureUrl("http://127.0.0.1:4123/fixture.html")).toBe(true);
    expect(isLocalFixtureUrl("http://localhost:3359/fixtures/form")).toBe(true);
    expect(isLocalFixtureUrl("http://127.0.0.1:3359/m/showcase-demo")).toBe(false);
    expect(isLocalFixtureUrl("https://example.com/fixture.html")).toBe(false);
    expect(isLocalFixtureUrl("http://user:pass@127.0.0.1:4123/fixture.html")).toBe(false);

    // Agent caller is ALWAYS refused, even on a local fixture URL.
    expect(() =>
      redactTraceRecord(
        { step: 1, action: "type", text: "fixture input" },
        {
          unsafeDisableRedactionForTestFixture: true,
          caller: "agent",
          targetUrl: "http://127.0.0.1:4123/fixture.html",
        },
      ),
    ).toThrow(TraceStoreError);

    // Missing caller or host caller refused.
    expect(() =>
      redactTraceRecord(
        { step: 1, action: "type", text: "fixture input" },
        {
          unsafeDisableRedactionForTestFixture: true,
          targetUrl: "http://127.0.0.1:4123/fixture.html",
        },
      ),
    ).toThrow(/forbidden/i);

    // Remote URL refused.
    expect(() =>
      redactTraceRecord(
        { step: 1, action: "type", text: "fixture input" },
        {
          unsafeDisableRedactionForTestFixture: true,
          caller: "test-fixture",
          targetUrl: "https://app.mutinybim.com/fixture",
        },
      ),
    ).toThrow(/local fixture/i);

    // Local non-fixture URL refused.
    expect(() =>
      redactTraceRecord(
        { step: 1, action: "type", text: "fixture input" },
        {
          unsafeDisableRedactionForTestFixture: true,
          caller: "test-fixture",
          targetUrl: "http://127.0.0.1:3359/m/showcase-demo",
        },
      ),
    ).toThrow(/local fixture/i);

    // Explicit local fixture URL with caller: "test-fixture" keeps fixture text,
    // while still redacting secret keys like password/apiKey.
    const unredacted = redactTraceRecord(
      {
        step: 1,
        action: "type",
        url: "http://127.0.0.1:4123/fixtures/login?case=1",
        text: "fixture-sample-text",
        label: "Fixture Button",
        password: "still-redacted-password",
      },
      {
        unsafeDisableRedactionForTestFixture: true,
        caller: "test-fixture",
        targetUrl: "http://127.0.0.1:4123/fixtures/login",
      },
    );
    expect(unredacted["text"]).toBe("fixture-sample-text");
    expect(unredacted["label"]).toBe("Fixture Button");
    expect(unredacted["password"]).toBe("<redacted>");
  });

  it("validates trace lines with z.looseObject so unknown future fields are preserved", () => {
    const digest = sha384Digest(new Uint8Array([42]));
    const parsed = traceLineSchema.safeParse({
      type: "step",
      step: 1,
      timestamp: "2026-12-31T01:46:00.000Z",
      action: "click",
      beforeTreeDigest: digest,
      futureDriverMetric: 1234,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success && "futureDriverMetric" in parsed.data) {
      expect(parsed.data["futureDriverMetric"]).toBe(1234);
    }

    // Rejects non-sha384 digests (e.g. md5 / sha256).
    const badDigest = traceLineSchema.safeParse({
      type: "step",
      step: 1,
      timestamp: "2026-12-31T01:46:00.000Z",
      action: "click",
      beforeTreeDigest: "sha256:" + "a".repeat(64),
    });
    expect(badDigest.success).toBe(false);
  });
});

describe("SHA-384 content-addressed blob store, privacy checks, budgets, and reader (#3503)", () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = makeTempRoot();
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("stores two identical accessibility trees once by sha384 digest and verifies on read", () => {
    const traceDir = path.join(tempRoot, "session-dedup");
    const writer = createTraceStoreWriter({
      traceDir,
      sessionId: "sess-dedup-1",
    });

    // Semantically identical trees with different key order -> identical canonical bytes & sha384!
    const treeA = { role: "document", ref: "root", children: [{ role: "button", ref: "btn-1" }] };
    const treeB = { children: [{ ref: "btn-1", role: "button" }], ref: "root", role: "document" };
    const treeChanged = { role: "document", ref: "root", children: [{ role: "button", ref: "btn-2" }] };

    const out1 = writer.recordStep({
      step: 1,
      action: "click",
      ref: "btn-1",
      beforeTree: treeA,
      afterTree: treeB,
      durationMs: 12,
      result: "ok",
    });
    expect(out1.recorded).toBe(true);
    expect(out1.writtenBlobs).toBe(1);
    expect(out1.deduplicatedBlobs).toBe(1);

    const out2 = writer.recordStep({
      step: 2,
      action: "click",
      ref: "btn-2",
      beforeTree: treeB,
      afterTree: treeChanged,
      durationMs: 15,
      result: "ok",
    });
    expect(out2.recorded).toBe(true);
    expect(out2.writtenBlobs).toBe(1);
    expect(out2.deduplicatedBlobs).toBe(1);

    const treeFiles = readdirSync(path.join(traceDir, TRACE_BLOBS_DIRNAME, TRACE_TREES_DIRNAME));
    expect(treeFiles).toHaveLength(2);
    for (const file of treeFiles) {
      expect(file).toMatch(/^[0-9a-f]{96}\.json$/);
    }

    const session = readTraceSession(traceDir);
    expect(session.format).toBe(COMPUTER_USE_TRACE_FORMAT);
    expect(session.steps).toHaveLength(2);
    const step1 = session.steps[0];
    const step2 = session.steps[1];
    expect(step1 && "beforeTreeDigest" in step1 ? step1.beforeTreeDigest : null).toBe(
      step1 && "afterTreeDigest" in step1 ? step1.afterTreeDigest : null,
    );
    expect(step2 && "beforeTreeDigest" in step2 ? step2.beforeTreeDigest : null).toBe(
      step1 && "beforeTreeDigest" in step1 ? step1.beforeTreeDigest : null,
    );

    const digest1 = step1 && "beforeTreeDigest" in step1 ? step1.beforeTreeDigest : undefined;
    expect(digest1).toBeDefined();
    if (digest1) {
      const loaded = readTreeBlob(traceDir, digest1);
      expect(loaded.digest).toBe(digest1);
      expect(loaded.tree).toEqual(treeA);
    }
  });

  it("keeps screenshot digests only by default and writes screenshots once when screenshotsOptIn is true", () => {
    const fakePng1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const fakePng2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6, 7, 8]);
    const digest1 = sha384Digest(fakePng1);
    const digest2 = sha384Digest(fakePng2);

    // Default: screenshotsOptIn = false
    const defaultDir = path.join(tempRoot, "screenshots-default-off");
    const defaultWriter = createTraceStoreWriter({
      traceDir: defaultDir,
      sessionId: "sess-no-shots",
    });
    expect(defaultWriter.header.screenshotsOptIn).toBe(false);
    expect(defaultWriter.header.imagesRedacted).toBe(false);
    expect(defaultWriter.header.screenshotNotice).toBe(SCREENSHOT_OPT_IN_NOTICE);

    defaultWriter.recordStep({
      step: 1,
      action: "click",
      beforeScreenshot: fakePng1,
      afterScreenshot: fakePng2,
    });
    expect(existsSync(path.join(defaultDir, TRACE_BLOBS_DIRNAME, TRACE_SCREENSHOTS_DIRNAME))).toBe(false);

    const defaultSession = readTraceSession(defaultDir);
    expect(defaultSession.header.screenshotsOptIn).toBe(false);
    expect(defaultSession.header.imagesRedacted).toBe(false);
    const firstStep = defaultSession.steps[0];
    expect(firstStep && "beforeScreenshotDigest" in firstStep ? firstStep.beforeScreenshotDigest : null).toBe(digest1);
    expect(firstStep && "afterScreenshotDigest" in firstStep ? firstStep.afterScreenshotDigest : null).toBe(digest2);

    // Opt-in: screenshotsOptIn = true
    const optInDir = path.join(tempRoot, "screenshots-opt-in");
    const optInWriter = createTraceStoreWriter({
      traceDir: optInDir,
      sessionId: "sess-with-shots",
      screenshotsOptIn: true,
    });
    expect(optInWriter.header.screenshotsOptIn).toBe(true);
    expect(optInWriter.header.imagesRedacted).toBe(false);

    const r1 = optInWriter.recordStep({
      step: 1,
      action: "click",
      beforeScreenshot: fakePng1,
      afterScreenshot: fakePng1, // identical -> deduplicated
    });
    expect(r1.writtenBlobs).toBe(1);
    expect(r1.deduplicatedBlobs).toBe(1);

    const shotFiles = readdirSync(path.join(optInDir, TRACE_BLOBS_DIRNAME, TRACE_SCREENSHOTS_DIRNAME));
    expect(shotFiles).toHaveLength(1);
    expect(shotFiles[0]).toBe(`${digest1.slice("sha384:".length)}.png`);

    const loadedShot = readScreenshotBlob(optInDir, digest1);
    expect(loadedShot.bytes).toEqual(fakePng1);
    expect(readTraceSession(optInDir).header.screenshotsOptIn).toBe(true);
  });

  it("refuses a modified or tampered tree or screenshot blob on read", () => {
    const traceDir = path.join(tempRoot, "tampered-blob");
    const writer = createTraceStoreWriter({
      traceDir,
      sessionId: "sess-tamper",
      screenshotsOptIn: true,
    });

    const tree = { role: "window", ref: "w1" };
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);
    const rec = writer.recordStep({
      step: 1,
      action: "click",
      beforeTree: tree,
      beforeScreenshot: png,
    });
    const step = rec.line;
    expect(step && "beforeTreeDigest" in step).toBe(true);
    const treeDigest = step && "beforeTreeDigest" in step ? step.beforeTreeDigest! : ("sha384:" + "0".repeat(96)) as `sha384:${string}`;
    const shotDigest = step && "beforeScreenshotDigest" in step ? step.beforeScreenshotDigest! : ("sha384:" + "0".repeat(96)) as `sha384:${string}`;

    // Tamper with the tree blob on disk.
    const treeFile = path.join(traceDir, TRACE_BLOBS_DIRNAME, TRACE_TREES_DIRNAME, `${treeDigest.slice("sha384:".length)}.json`);
    writeFileSync(treeFile, JSON.stringify({ role: "window", ref: "TAMPERED" }), "utf8");

    expect(() => readTreeBlob(traceDir, treeDigest)).toThrow(TraceStoreError);
    expect(() => readTreeBlob(traceDir, treeDigest)).toThrow(/modified accessibility tree blob/i);
    expect(() => readTraceSession(traceDir)).toThrow(/modified accessibility tree blob/i);

    // Tamper with the screenshot blob on disk.
    const shotFile = path.join(traceDir, TRACE_BLOBS_DIRNAME, TRACE_SCREENSHOTS_DIRNAME, `${shotDigest.slice("sha384:".length)}.png`);
    writeFileSync(shotFile, new Uint8Array([0, 0, 0, 0]));
    expect(() => readScreenshotBlob(traceDir, shotDigest)).toThrow(/modified screenshot blob/i);

    // Reject path-traversal digest strings.
    expect(() => readTreeBlob(traceDir, "sha384:../../etc/passwd" as `sha384:${string}`)).toThrow(/invalid blob digest/i);
  });

  it("refuses shared/world-accessible folders before writing anything and creates private 0700 folders", () => {
    if (isPosix) {
      for (const badMode of [0o755, 0o777, 0o770, 0o750]) {
        const sharedDir = path.join(tempRoot, `shared-${badMode.toString(8)}`);
        mkdirSync(sharedDir, { mode: badMode });
        chmodSync(sharedDir, badMode);

        expect(() =>
          createTraceStoreWriter({
            traceDir: sharedDir,
            sessionId: "sess-shared",
          }),
        ).toThrow(TraceStoreError);

        // Refused BEFORE anything was written!
        expect(existsSync(path.join(sharedDir, TRACE_JSONL_FILENAME))).toBe(false);
        expect(readdirSync(sharedDir)).toEqual([]);
      }

      // Symlink trace folder refused before writing.
      const realPrivate = path.join(tempRoot, "real-private");
      mkdirSync(realPrivate, { mode: 0o700 });
      chmodSync(realPrivate, 0o700);
      const linkDir = path.join(tempRoot, "link-trace");
      symlinkSync(realPrivate, linkDir);
      expect(() =>
        createTraceStoreWriter({
          traceDir: linkDir,
          sessionId: "sess-symlink",
        }),
      ).toThrow(/symbolic link/i);
      expect(existsSync(path.join(realPrivate, TRACE_JSONL_FILENAME))).toBe(false);

      // Existing 0700 folder accepted.
      expect(assertPrivateTraceDir(realPrivate)).toBe(path.resolve(realPrivate));
      const okWriter = createTraceStoreWriter({
        traceDir: realPrivate,
        sessionId: "sess-private-existing",
      });
      expect(existsSync(okWriter.traceFilePath)).toBe(true);
      expect(statSync(okWriter.traceFilePath).mode & 0o777).toBe(0o600);

      // New non-existent folder created with 0700 permissions.
      const freshDir = path.join(tempRoot, "fresh-private");
      ensurePrivateTraceDir(freshDir);
      expect(statSync(freshDir).mode & 0o777).toBe(0o700);
    }

    // Path inside the repository source tree is ALWAYS refused before creating anything.
    const insideRepo = path.resolve(__dirname, "../.tmp-forbidden-trace-dir");
    expect(() =>
      createTraceStoreWriter({
        traceDir: insideRepo,
        sessionId: "sess-in-repo",
      }),
    ).toThrow(/repository source tree/i);
    expect(existsSync(insideRepo)).toBe(false);
  });

  it("keeps a 50-step synthetic trace well under byte and line budgets and stops cleanly at caps", () => {
    const traceDir = path.join(tempRoot, "fifty-step-run");
    const writer = createTraceStoreWriter({
      traceDir,
      sessionId: "sess-50-steps",
    });

    const trees = Array.from({ length: 5 }, (_, idx) => ({
      role: "document",
      ref: `view-${idx}`,
      children: Array.from({ length: 20 }, (__, n) => ({
        role: "button",
        ref: `el-${idx}-${n}`,
      })),
    }));

    for (let step = 1; step <= 50; step++) {
      const beforeTree = trees[step % trees.length];
      const afterTree = trees[(step + 1) % trees.length];
      const outcome = writer.recordStep({
        step,
        action: step % 3 === 0 ? "type" : "click",
        ref: `el-${step % 5}-${step % 20}`,
        viewId: "view-plan-level-1",
        hotkey: step % 5 === 0 ? "Escape" : undefined,
        durationMs: 10 + (step % 25),
        result: "ok",
        beforeTree,
        afterTree,
        extra: {
          typedText: step % 3 === 0 ? `sample secret input ${step}` : undefined,
          url: `http://127.0.0.1:3359/m/showcase-demo?view=plan&secret=${step}#section-${step}`,
        },
      });
      expect(outcome.recorded).toBe(true);
      expect(outcome.stopped).toBe(false);
    }

    const usage = writer.usage();
    expect(usage.events).toBe(50);
    expect(usage.stopped).toBe(false);
    // 50 steps with 5 unique trees stays tiny compared to the 32 MiB budget.
    expect(usage.totalBytes).toBeLessThan(DEFAULT_TRACE_BUDGET.maxTotalBytes);
    expect(usage.totalBytes).toBeLessThan(128 * 1024);

    // Every single JSONL line is well under maxLineBytes (and under 2 KiB).
    const rawLines = readFileSync(writer.traceFilePath, "utf8").trim().split("\n");
    expect(rawLines).toHaveLength(51); // header + 50 steps
    for (const line of rawLines) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThan(DEFAULT_TRACE_BUDGET.maxLineBytes);
      expect(Buffer.byteLength(line, "utf8")).toBeLessThan(2048);
    }

    const readBack = readTraceSession(traceDir);
    expect(readBack.steps).toHaveLength(50);
    expect(readBack.badLines).toBe(0);
    expect(readBack.tornLastLine).toBe(false);
  });

  it("stops cleanly and writes one budget_exceeded marker for maxEvents, maxFiles, maxTotalBytes, and maxLineBytes", () => {
    // 1. maxEvents
    const evDir = path.join(tempRoot, "cap-events");
    const evWriter = createTraceStoreWriter({
      traceDir: evDir,
      sessionId: "sess-cap-events",
      budget: { maxEvents: 2 },
    });
    expect(evWriter.recordStep({ step: 1, action: "click" }).recorded).toBe(true);
    expect(evWriter.recordStep({ step: 2, action: "click" }).recorded).toBe(true);
    const evStop = evWriter.recordStep({ step: 3, action: "click" });
    expect(evStop.recorded).toBe(false);
    expect(evStop.stopped).toBe(true);
    expect(evStop.budgetExceeded?.limit).toBe("maxEvents");
    // Further appends refused without writing a duplicate budget_exceeded line.
    const sizeAfterStop = statSync(evWriter.traceFilePath).size;
    const evAgain = evWriter.recordStep({ step: 4, action: "click" });
    expect(evAgain.recorded).toBe(false);
    expect(evAgain.stopped).toBe(true);
    expect(statSync(evWriter.traceFilePath).size).toBe(sizeAfterStop);
    const evRead = readTraceSession(evDir);
    expect(evRead.stopped).toBe(true);
    expect(evRead.budgetExceeded?.limit).toBe("maxEvents");
    expect(evRead.steps).toHaveLength(2);

    // 2. maxFiles (trace.jsonl = 1, allow 1 blob -> total 2 files)
    const fileDir = path.join(tempRoot, "cap-files");
    const fileWriter = createTraceStoreWriter({
      traceDir: fileDir,
      sessionId: "sess-cap-files",
      budget: { maxFiles: 2 },
    });
    expect(fileWriter.recordStep({ step: 1, action: "click", beforeTree: { a: 1 } }).recorded).toBe(true);
    // Deduplicated blob does NOT consume a new file slot!
    expect(fileWriter.recordStep({ step: 2, action: "click", beforeTree: { a: 1 } }).recorded).toBe(true);
    // Distinct blob exceeds maxFiles -> stopped before writing the new blob!
    const fileStop = fileWriter.recordStep({ step: 3, action: "click", beforeTree: { a: 2 } });
    expect(fileStop.recorded).toBe(false);
    expect(fileStop.budgetExceeded?.limit).toBe("maxFiles");
    expect(readdirSync(path.join(fileDir, TRACE_BLOBS_DIRNAME, TRACE_TREES_DIRNAME))).toHaveLength(1);

    // 3. maxTotalBytes
    const byteDir = path.join(tempRoot, "cap-bytes");
    const byteWriter = createTraceStoreWriter({
      traceDir: byteDir,
      sessionId: "sess-cap-bytes",
      budget: { maxTotalBytes: 1_200 },
    });
    expect(byteWriter.recordStep({ step: 1, action: "click" }).recorded).toBe(true);
    const bigTree = { nodes: Array.from({ length: 100 }, (_, i) => ({ id: i, role: "cell" })) };
    const byteStop = byteWriter.recordStep({ step: 2, action: "click", beforeTree: bigTree });
    expect(byteStop.recorded).toBe(false);
    expect(byteStop.budgetExceeded?.limit).toBe("maxTotalBytes");

    // 4. maxLineBytes
    const lineDir = path.join(tempRoot, "cap-line");
    const lineWriter = createTraceStoreWriter({
      traceDir: lineDir,
      sessionId: "sess-cap-line",
      budget: { maxLineBytes: 120 },
    });
    const lineStop = lineWriter.recordStep({
      step: 1,
      action: "click",
      viewId: "view-long-identifier-exceeding-the-tiny-line-budget-for-this-test",
      ref: "ref-long-identifier-exceeding-the-tiny-line-budget-for-this-test",
    });
    expect(lineStop.recorded).toBe(false);
    expect(lineStop.budgetExceeded?.limit).toBe("maxLineBytes");
  });

  it("writes no blobs for suppressed steps in TraceStoreWriter", () => {
    const traceDir = path.join(tempRoot, "suppressed-writer");
    const writer = createTraceStoreWriter({
      traceDir,
      sessionId: "sess-suppressed",
      screenshotsOptIn: true,
    });
    const outcome = writer.recordStep({
      step: 1,
      action: "type",
      protectedField: true,
      beforeTree: { secret: "must-not-write" },
      beforeScreenshot: new Uint8Array([1, 2, 3, 4]),
      extra: { typedText: "super-secret-password" },
    });
    expect(outcome.recorded).toBe(true);
    expect(outcome.writtenBlobs).toBe(0);
    expect(existsSync(path.join(traceDir, TRACE_BLOBS_DIRNAME))).toBe(false);

    const rawFile = readFileSync(writer.traceFilePath, "utf8");
    expect(rawFile).not.toContain("super-secret-password");
    expect(rawFile).not.toContain("must-not-write");

    const session = readTraceSession(traceDir);
    expect(session.steps).toHaveLength(1);
    expect(session.steps[0]?.channel).toBe("suppressed");
  });

  it("skips a torn last line cleanly while preserving prior valid lines, and refuses completely damaged traces", () => {
    const traceDir = path.join(tempRoot, "torn-tail");
    const writer = createTraceStoreWriter({
      traceDir,
      sessionId: "sess-torn",
    });
    writer.recordStep({ step: 1, action: "click", ref: "btn-a" });
    writer.recordStep({ step: 2, action: "click", ref: "btn-b" });

    // Simulate a crash mid-write on line 4 (truncated JSON with no newline).
    appendFileSync(writer.traceFilePath, '{"type":"step","step":3,"action":"cli', "utf8");
    const bytesBeforeRead = readFileSync(writer.traceFilePath, "utf8");

    const recovered = readTraceSession(traceDir);
    expect(recovered.steps).toHaveLength(2);
    expect(recovered.badLines).toBe(1);
    expect(recovered.tornLastLine).toBe(true);
    expect(recovered.warnings).toHaveLength(1);
    // Reader NEVER overwrites or wipes the trace file on disk.
    expect(readFileSync(writer.traceFilePath, "utf8")).toBe(bytesBeforeRead);

    // A completely damaged trace file with no valid header is refused (never turned into an empty trace).
    const damagedDir = path.join(tempRoot, "damaged-trace");
    ensurePrivateTraceDir(damagedDir);
    const damagedPath = path.join(damagedDir, TRACE_JSONL_FILENAME);
    writeFileSync(damagedPath, "not-json-at-all\n{also-broken\n", "utf8");

    expect(() => readTraceSession(damagedDir)).toThrow(TraceStoreError);
    expect(() => readTraceSession(damagedDir)).toThrow(/damaged/i);
    expect(readFileSync(damagedPath, "utf8")).toBe("not-json-at-all\n{also-broken\n");
  });
});
