// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
// @mutinybim-bare-kernel

import { PassThrough } from "node:stream";
import { canonicalBytes, parseContentDigest, sha384Digest } from "@permitzip/bim-authorship";
import {
  buildConsentTraceHeader,
  checkGrantForAction,
  computeConsentRequestDigest,
  computePolicyManifestDigest,
  createScreenConsentRequest,
  formatTerminalConsentPrompt,
  isModeCovered,
  issueScreenConsentGrant,
  promptTerminalConsent,
  revokeScreenConsentGrant,
  ScreenConsentGrantSchema,
  ScreenConsentRequestSchema,
  timingSafeEqualDigest,
  verifyScreenConsentGrant,
  type ScreenConsentMode,
  type ScreenConsentRequest,
} from "../screen-consent-grant";

const BASE_TIME = Date.UTC(2026, 11, 30, 12, 0, 0);

const SAMPLE_POLICY_MANIFEST = {
  version: 1,
  name: "mutinybim-showcase-qc",
  approvalControlsRefused: true,
  allowPasswordFields: false,
};

const POLICY_DIGEST = computePolicyManifestDigest(SAMPLE_POLICY_MANIFEST);
const CHANGED_POLICY_DIGEST = computePolicyManifestDigest({
  ...SAMPLE_POLICY_MANIFEST,
  allowPasswordFields: true,
});

function makeRequest(overrides?: {
  mode?: ScreenConsentMode;
  allowedTargets?: readonly string[];
  policyManifestDigest?: string;
  limits?: { maxSteps: number; maxDurationMs: number; maxActions: number };
  summary?: string;
  requestExpiryMs?: number;
  idleTimeoutMs?: number;
  absoluteTimeoutMs?: number;
  now?: () => number;
}): ScreenConsentRequest {
  return createScreenConsentRequest({
    mode: overrides?.mode ?? "read_only",
    policyManifestDigest: overrides?.policyManifestDigest ?? POLICY_DIGEST,
    allowedTargets: overrides?.allowedTargets ?? ["127.0.0.1:3357"],
    limits: overrides?.limits ?? {
      maxSteps: 10,
      maxDurationMs: 120_000,
      maxActions: 20,
    },
    summary: overrides?.summary ?? "Read-only visual QC of Showcase on 127.0.0.1:3357",
    requestExpiryMs: overrides?.requestExpiryMs ?? 120_000,
    idleTimeoutMs: overrides?.idleTimeoutMs ?? 30_000,
    absoluteTimeoutMs: overrides?.absoluteTimeoutMs ?? 120_000,
    now: overrides?.now ?? (() => BASE_TIME),
  });
}

function approveRequest(
  request: ScreenConsentRequest,
  channel: "terminal_prompt" | "editor_dialog" = "terminal_prompt",
  nowMs = BASE_TIME + 1_000,
) {
  const result = issueScreenConsentGrant({
    request,
    answer: {
      channel,
      approved: true,
      requestDigest: request.requestDigest,
      answeredAt: nowMs,
    },
    currentPolicyManifestDigest: request.policyManifestDigest,
    nowMs,
  });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return result.grant;
}

describe("screen-consent-grant (#3501)", () => {
  describe("request creation & CNSA 2.0 sha384 canonical digest", () => {
    it("creates a valid Zod-verified request bound to @permitzip/bim-authorship sha384 canonical JSON", () => {
      const req = makeRequest({ allowedTargets: ["LOCALHOST:3357", "127.0.0.1:3357", "localhost:3357"] });

      expect(req.schemaVersion).toBe(1);
      expect(req.nonce).toMatch(/^[0-9a-f]{32}$/);
      expect(req.allowedTargets).toEqual(["localhost:3357", "127.0.0.1:3357"]);
      expect(parseContentDigest(req.requestDigest)?.alg).toBe("sha384");
      expect(parseContentDigest(req.policyManifestDigest)?.alg).toBe("sha384");

      const { requestDigest, ...payload } = req;
      const expected = sha384Digest(canonicalBytes(payload));
      expect(requestDigest).toBe(expected);
      expect(computeConsentRequestDigest(payload)).toBe(expected);
      expect(timingSafeEqualDigest(expected, requestDigest)).toBe(true);
      expect(ScreenConsentRequestSchema.safeParse(req).success).toBe(true);
    });

    it("generates distinct nonces and digests for separate requests", () => {
      const a = makeRequest();
      const b = makeRequest();
      expect(a.nonce).not.toBe(b.nonce);
      expect(a.requestDigest).not.toBe(b.requestDigest);
    });

    it("rejects wildcard targets and malformed browser hosts", () => {
      expect(() => makeRequest({ allowedTargets: ["*"] })).toThrow(/wildcard/i);
      expect(() => makeRequest({ allowedTargets: ["*.mutinybim.com"] })).toThrow(/wildcard/i);
      expect(() => makeRequest({ allowedTargets: ["http://127.0.0.1:3357"] })).toThrow(/scheme|bare host/i);
      expect(() => makeRequest({ allowedTargets: ["127.0.0.1:3357/path"] })).toThrow(/path|bare host/i);
      expect(() => makeRequest({ allowedTargets: [] })).toThrow();
    });

    it("rejects non-sha384 policy manifest digests (e.g. sha256 or bare hex)", () => {
      expect(() =>
        makeRequest({ policyManifestDigest: `sha256:${"a".repeat(64)}` }),
      ).toThrow(/sha384/i);
      expect(() => makeRequest({ policyManifestDigest: "a".repeat(96) })).toThrow(/sha384/i);
    });

    it("produces identical sha384 digests regardless of object key order (RFC 8785 canonical JSON)", () => {
      const req = makeRequest();
      const { requestDigest, ...payload } = req;
      const reordered = {
        absoluteTimeoutMs: payload.absoluteTimeoutMs,
        summary: payload.summary,
        limits: {
          maxActions: payload.limits.maxActions,
          maxSteps: payload.limits.maxSteps,
          maxDurationMs: payload.limits.maxDurationMs,
        },
        idleTimeoutMs: payload.idleTimeoutMs,
        requestExpiresAt: payload.requestExpiresAt,
        issuedAtIso: payload.issuedAtIso,
        issuedAt: payload.issuedAt,
        allowedTargets: [...payload.allowedTargets],
        policyManifestDigest: payload.policyManifestDigest,
        mode: payload.mode,
        nonce: payload.nonce,
        schemaVersion: payload.schemaVersion,
      };
      expect(computeConsentRequestDigest(reordered)).toBe(requestDigest);
    });
  });

  describe("trusted channel & answer verification", () => {
    it("issues a valid grant on trusted terminal_prompt or editor_dialog approval and builds a secret-free trace header", () => {
      for (const channel of ["terminal_prompt", "editor_dialog"] as const) {
        const req = makeRequest({ mode: "interact", allowedTargets: ["127.0.0.1:3357"] });
        const grant = approveRequest(req, channel, BASE_TIME + 2_000);

        expect(ScreenConsentGrantSchema.safeParse(grant).success).toBe(true);
        expect(grant.channel).toBe(channel);
        expect(grant.requestDigest).toBe(req.requestDigest);

        const actionCheck = checkGrantForAction({
          grant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "interact",
          target: "127.0.0.1:3357",
          nowMs: BASE_TIME + 5_000,
        });
        expect(actionCheck.ok).toBe(true);
        if (!actionCheck.ok) throw new Error(actionCheck.message);

        const header = buildConsentTraceHeader(actionCheck.grant);
        expect(header).toEqual({
          schemaVersion: 1,
          requestDigest: req.requestDigest,
          summary: req.summary,
          answeredAt: new Date(BASE_TIME + 2_000).toISOString(),
          mode: "interact",
          policyManifestDigest: POLICY_DIGEST,
        });
        // Trace header must never leak the random nonce or grantId.
        expect(JSON.stringify(header)).not.toContain(req.nonce);
        expect(JSON.stringify(header)).not.toContain(grant.grantId);
      }
    });

    it.each(["env", "config_file", "tool_arg", "model_message", "cli_flag", ""])(
      "refuses untrusted consent channel %p",
      (untrustedChannel) => {
        const req = makeRequest({ mode: "interact" });
        const res = issueScreenConsentGrant({
          request: req,
          answer: {
            channel: untrustedChannel,
            approved: true,
            requestDigest: req.requestDigest,
            answeredAt: BASE_TIME + 1_000,
          },
          currentPolicyManifestDigest: POLICY_DIGEST,
          nowMs: BASE_TIME + 1_000,
        });
        expect(res.ok).toBe(false);
        if (res.ok) return;
        expect(res.code).toBe("untrusted_channel");
      },
    );

    it("refuses explicit denial or non-boolean approval", () => {
      const req = makeRequest();
      const denied = issueScreenConsentGrant({
        request: req,
        answer: {
          channel: "terminal_prompt",
          approved: false,
          requestDigest: req.requestDigest,
          answeredAt: BASE_TIME + 500,
        },
        currentPolicyManifestDigest: POLICY_DIGEST,
        nowMs: BASE_TIME + 500,
      });
      expect(denied).toMatchObject({ ok: false, code: "denied" });

      const truthyString = issueScreenConsentGrant({
        request: req,
        answer: {
          channel: "editor_dialog",
          approved: "yes",
          requestDigest: req.requestDigest,
          answeredAt: BASE_TIME + 500,
        },
        currentPolicyManifestDigest: POLICY_DIGEST,
        nowMs: BASE_TIME + 500,
      });
      expect(truthyString).toMatchObject({ ok: false, code: "denied" });
    });

    it("refuses digest mismatch in answer or tampered request payload", () => {
      const req = makeRequest();
      const otherReq = makeRequest();

      const wrongAnswerDigest = issueScreenConsentGrant({
        request: req,
        answer: {
          channel: "terminal_prompt",
          approved: true,
          requestDigest: otherReq.requestDigest,
          answeredAt: BASE_TIME + 1_000,
        },
        currentPolicyManifestDigest: POLICY_DIGEST,
        nowMs: BASE_TIME + 1_000,
      });
      expect(wrongAnswerDigest).toMatchObject({ ok: false, code: "digest_mismatch" });

      const tamperedRequest: ScreenConsentRequest = {
        ...req,
        mode: "desktop",
      };
      const tamperedRes = issueScreenConsentGrant({
        request: tamperedRequest,
        answer: {
          channel: "terminal_prompt",
          approved: true,
          requestDigest: req.requestDigest,
          answeredAt: BASE_TIME + 1_000,
        },
        currentPolicyManifestDigest: POLICY_DIGEST,
        nowMs: BASE_TIME + 1_000,
      });
      expect(tamperedRes).toMatchObject({ ok: false, code: "digest_mismatch" });
    });

    it("refuses an expired consent request", () => {
      const req = makeRequest({ requestExpiryMs: 60_000 });
      const res = issueScreenConsentGrant({
        request: req,
        answer: {
          channel: "terminal_prompt",
          approved: true,
          requestDigest: req.requestDigest,
          answeredAt: BASE_TIME + 60_000,
        },
        currentPolicyManifestDigest: POLICY_DIGEST,
        nowMs: BASE_TIME + 60_000,
      });
      expect(res).toMatchObject({ ok: false, code: "request_expired" });
    });

    it("refuses when policyManifestDigest changed before approval or after grant issuance", () => {
      const req = makeRequest();
      const atIssuance = issueScreenConsentGrant({
        request: req,
        answer: {
          channel: "terminal_prompt",
          approved: true,
          requestDigest: req.requestDigest,
          answeredAt: BASE_TIME + 1_000,
        },
        currentPolicyManifestDigest: CHANGED_POLICY_DIGEST,
        nowMs: BASE_TIME + 1_000,
      });
      expect(atIssuance).toMatchObject({ ok: false, code: "policy_manifest_changed" });

      const grant = approveRequest(req);
      const afterChange = verifyScreenConsentGrant({
        grant,
        currentPolicyManifestDigest: CHANGED_POLICY_DIGEST,
        nowMs: BASE_TIME + 2_000,
      });
      expect(afterChange).toMatchObject({ ok: false, code: "policy_manifest_changed" });
    });
  });

  describe("expiry, idle timeout, revocation, mode isolation, target scope & limits", () => {
    it("enforces idle timeout and extends idle deadline on activity up to (never past) absolute expiry", () => {
      const req = makeRequest({
        idleTimeoutMs: 20_000,
        absoluteTimeoutMs: 50_000,
        limits: { maxSteps: 10, maxDurationMs: 50_000, maxActions: 10 },
      });
      const grant = approveRequest(req, "terminal_prompt", BASE_TIME);
      expect(grant.absoluteExpiresAt).toBe(BASE_TIME + 50_000);
      expect(grant.idleExpiresAt).toBe(BASE_TIME + 20_000);

      // No activity for 20s -> idle timeout triggers.
      const idleExpired = checkGrantForAction({
        grant,
        currentPolicyManifestDigest: POLICY_DIGEST,
        mode: "read_only",
        target: "127.0.0.1:3357",
        nowMs: BASE_TIME + 20_000,
      });
      expect(idleExpired).toMatchObject({ ok: false, code: "grant_expired_idle" });

      // Activity at +15s extends idle deadline to +35s (< +50s absolute cap).
      const step1 = checkGrantForAction({
        grant,
        currentPolicyManifestDigest: POLICY_DIGEST,
        mode: "read_only",
        target: "127.0.0.1:3357",
        nowMs: BASE_TIME + 15_000,
      });
      expect(step1.ok).toBe(true);
      if (!step1.ok) throw new Error(step1.message);
      expect(step1.grant.idleExpiresAt).toBe(BASE_TIME + 35_000);

      // Activity at +34s extends idle deadline, clamped to +50s absolute cap (not +54s!).
      const step2 = checkGrantForAction({
        grant: step1.grant,
        currentPolicyManifestDigest: POLICY_DIGEST,
        mode: "read_only",
        target: "127.0.0.1:3357",
        nowMs: BASE_TIME + 34_000,
      });
      expect(step2.ok).toBe(true);
      if (!step2.ok) throw new Error(step2.message);
      expect(step2.grant.idleExpiresAt).toBe(BASE_TIME + 50_000);

      // At +50s, absolute expiry refuses even though idle window had 16s left.
      const absoluteExpired = checkGrantForAction({
        grant: step2.grant,
        currentPolicyManifestDigest: POLICY_DIGEST,
        mode: "read_only",
        target: "127.0.0.1:3357",
        nowMs: BASE_TIME + 50_000,
      });
      expect(absoluteExpired).toMatchObject({ ok: false, code: "grant_expired_absolute" });
    });

    it("permanently latches revocation (stop key) and refuses all subsequent checks", () => {
      const req = makeRequest({ mode: "interact" });
      const grant = approveRequest(req, "editor_dialog", BASE_TIME);
      const revoked = revokeScreenConsentGrant(grant, {
        reason: "Person pressed Escape stop key",
        nowMs: BASE_TIME + 3_000,
      });

      expect(revoked.revoked).toBe(true);
      expect(revoked.revokedAt).toBe(BASE_TIME + 3_000);

      // Re-revoking preserves original timestamp & reason.
      const revokedAgain = revokeScreenConsentGrant(revoked, {
        reason: "Another reason",
        nowMs: BASE_TIME + 9_000,
      });
      expect(revokedAgain.revokedAt).toBe(BASE_TIME + 3_000);
      expect(revokedAgain.revokedReason).toBe("Person pressed Escape stop key");

      const check = checkGrantForAction({
        grant: revoked,
        currentPolicyManifestDigest: POLICY_DIGEST,
        mode: "read_only",
        target: "127.0.0.1:3357",
        nowMs: BASE_TIME + 4_000,
      });
      expect(check).toMatchObject({ ok: false, code: "grant_revoked" });
    });

    it("refuses tampered grant fields (idle past absolute cap or altered request mode)", () => {
      const req = makeRequest({ mode: "read_only" });
      const grant = approveRequest(req, "terminal_prompt", BASE_TIME);

      const extendedIdle = {
        ...grant,
        idleExpiresAt: grant.absoluteExpiresAt + 60_000,
      };
      expect(
        verifyScreenConsentGrant({
          grant: extendedIdle,
          currentPolicyManifestDigest: POLICY_DIGEST,
          nowMs: BASE_TIME + 1_000,
        }),
      ).toMatchObject({ ok: false, code: "invalid_grant" });

      const escalatedMode = {
        ...grant,
        request: {
          ...grant.request,
          mode: "desktop",
        },
      };
      expect(
        verifyScreenConsentGrant({
          grant: escalatedMode,
          currentPolicyManifestDigest: POLICY_DIGEST,
          nowMs: BASE_TIME + 1_000,
        }),
      ).toMatchObject({ ok: false, code: "invalid_grant" });
    });

    it("enforces strict mode isolation: read_only cannot interact/desktop, interact cannot desktop, desktop requires its own grant", () => {
      expect(isModeCovered("read_only", "read_only")).toBe(true);
      expect(isModeCovered("read_only", "interact")).toBe(false);
      expect(isModeCovered("read_only", "desktop")).toBe(false);
      expect(isModeCovered("interact", "read_only")).toBe(true);
      expect(isModeCovered("interact", "interact")).toBe(true);
      expect(isModeCovered("interact", "desktop")).toBe(false);
      expect(isModeCovered("desktop", "desktop")).toBe(true);
      expect(isModeCovered("desktop", "interact")).toBe(false);
      expect(isModeCovered("desktop", "read_only")).toBe(false);

      const readOnlyGrant = approveRequest(makeRequest({ mode: "read_only" }));
      expect(
        checkGrantForAction({
          grant: readOnlyGrant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "interact",
          target: "127.0.0.1:3357",
          nowMs: BASE_TIME + 2_000,
        }),
      ).toMatchObject({ ok: false, code: "mode_not_covered" });

      expect(
        checkGrantForAction({
          grant: readOnlyGrant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "desktop",
          target: "com.permitzip.mutinybim",
          nowMs: BASE_TIME + 2_000,
        }),
      ).toMatchObject({ ok: false, code: "mode_not_covered" });

      const interactGrant = approveRequest(makeRequest({ mode: "interact" }));
      expect(
        checkGrantForAction({
          grant: interactGrant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "desktop",
          target: "com.permitzip.mutinybim",
          nowMs: BASE_TIME + 2_000,
        }),
      ).toMatchObject({ ok: false, code: "mode_not_covered" });

      const desktopGrant = approveRequest(
        makeRequest({
          mode: "desktop",
          allowedTargets: ["com.permitzip.mutinybim"],
          summary: "Desktop inspection of MutinyBIM desktop shell",
        }),
      );
      expect(
        checkGrantForAction({
          grant: desktopGrant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "desktop",
          target: "com.permitzip.mutinybim",
          nowMs: BASE_TIME + 2_000,
        }),
      ).toMatchObject({ ok: true });
    });

    it("refuses out-of-scope hosts/apps and step/action/duration limits", () => {
      const grant = approveRequest(
        makeRequest({
          mode: "interact",
          allowedTargets: ["127.0.0.1:3357"],
          limits: { maxSteps: 2, maxDurationMs: 25_000, maxActions: 2 },
          idleTimeoutMs: 30_000,
          absoluteTimeoutMs: 60_000,
        }),
        "terminal_prompt",
        BASE_TIME,
      );

      expect(
        checkGrantForAction({
          grant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "interact",
          target: "evil.example.com",
          nowMs: BASE_TIME + 1_000,
        }),
      ).toMatchObject({ ok: false, code: "target_not_allowed" });

      // Step 1/2, Action 1/2 -> OK
      const s1 = checkGrantForAction({
        grant,
        currentPolicyManifestDigest: POLICY_DIGEST,
        mode: "interact",
        target: "127.0.0.1:3357",
        stepCost: 1,
        actionCost: 1,
        nowMs: BASE_TIME + 1_000,
      });
      expect(s1.ok).toBe(true);
      if (!s1.ok) throw new Error(s1.message);

      // Step 2/2, Action 2/2 -> OK
      const s2 = checkGrantForAction({
        grant: s1.grant,
        currentPolicyManifestDigest: POLICY_DIGEST,
        mode: "interact",
        target: "127.0.0.1:3357",
        stepCost: 1,
        actionCost: 1,
        nowMs: BASE_TIME + 2_000,
      });
      expect(s2.ok).toBe(true);
      if (!s2.ok) throw new Error(s2.message);

      // Step 3 exceeds maxSteps=2 -> refused
      expect(
        checkGrantForAction({
          grant: s2.grant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "interact",
          target: "127.0.0.1:3357",
          stepCost: 1,
          actionCost: 0,
          nowMs: BASE_TIME + 3_000,
        }),
      ).toMatchObject({ ok: false, code: "step_limit_exceeded" });

      // Action 3 exceeds maxActions=2 -> refused
      expect(
        checkGrantForAction({
          grant: s2.grant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "interact",
          target: "127.0.0.1:3357",
          stepCost: 0,
          actionCost: 1,
          nowMs: BASE_TIME + 3_000,
        }),
      ).toMatchObject({ ok: false, code: "action_limit_exceeded" });

      // Duration exceeds maxDurationMs=25_000 -> refused even before idle/absolute expiry
      expect(
        checkGrantForAction({
          grant,
          currentPolicyManifestDigest: POLICY_DIGEST,
          mode: "read_only",
          target: "127.0.0.1:3357",
          nowMs: BASE_TIME + 25_000,
        }),
      ).toMatchObject({ ok: false, code: "duration_limit_exceeded" });
    });
  });

  describe("terminal prompt for #3447 read-only QC runner", () => {
    it("displays mode, targets, limits, policy digest prefix, summary, exact requestDigest, and [y/N]", () => {
      const req = makeRequest({ mode: "read_only" });
      const text = formatTerminalConsentPrompt(req);
      expect(text).toContain("read_only");
      expect(text).toContain("127.0.0.1:3357");
      expect(text).toContain("10 steps");
      expect(text).toContain("20 actions");
      expect(text).toContain(req.summary);
      expect(text).toContain(req.requestDigest);
      expect(text).toContain(`sha384:${POLICY_DIGEST.slice("sha384:".length, "sha384:".length + 16)}`);
      expect(text).toContain("[y/N]");
      expect(text).toContain("Never approves BIM model edits");
    });

    it("requires explicit confirmation even for read_only mode and quotes requestDigest on yes", async () => {
      const req = makeRequest({ mode: "read_only" });
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      let rendered = "";
      stdout.on("data", (chunk: Buffer) => {
        rendered += chunk.toString("utf8");
      });

      const pending = promptTerminalConsent({
        request: req,
        currentPolicyManifestDigest: POLICY_DIGEST,
        stdin,
        stdout,
        now: () => BASE_TIME + 1_000,
        timeoutMs: 5_000,
      });

      stdin.write("yes\n");
      const res = await pending;
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.message);
      expect(res.grant.channel).toBe("terminal_prompt");
      expect(res.grant.requestDigest).toBe(req.requestDigest);
      expect(res.grant.request.mode).toBe("read_only");
      expect(rendered).toContain(req.requestDigest);
    });

    it.each(["\n", "   \n", "n\n", "no\n", "maybe\n", "true\n"])(
      "defaults to Deny on blank or non-yes input %p",
      async (input) => {
        const req = makeRequest({ mode: "read_only" });
        const stdin = new PassThrough();
        const stdout = new PassThrough();

        const pending = promptTerminalConsent({
          request: req,
          currentPolicyManifestDigest: POLICY_DIGEST,
          stdin,
          stdout,
          now: () => BASE_TIME + 1_000,
          timeoutMs: 5_000,
        });

        stdin.write(input);
        const res = await pending;
        expect(res).toMatchObject({ ok: false, code: "denied" });
      },
    );

    it("defaults to Deny on EOF", async () => {
      const req = makeRequest({ mode: "read_only" });
      const stdin = new PassThrough();
      const stdout = new PassThrough();

      const pending = promptTerminalConsent({
        request: req,
        currentPolicyManifestDigest: POLICY_DIGEST,
        stdin,
        stdout,
        now: () => BASE_TIME + 1_000,
        timeoutMs: 5_000,
      });

      stdin.end();
      const res = await pending;
      expect(res).toMatchObject({ ok: false, code: "denied" });
    });

    it("defaults to Deny on timeout without hanging", async () => {
      const req = makeRequest({ mode: "read_only" });
      const stdin = new PassThrough();
      const stdout = new PassThrough();

      const res = await promptTerminalConsent({
        request: req,
        currentPolicyManifestDigest: POLICY_DIGEST,
        stdin,
        stdout,
        now: () => BASE_TIME + 1_000,
        timeoutMs: 25,
      });

      expect(res).toMatchObject({ ok: false, code: "denied" });
      stdin.destroy();
    });

    it("refuses immediately when request is already expired or prompt is aborted", async () => {
      const req = makeRequest({ mode: "read_only", requestExpiryMs: 10_000 });
      const stdin = new PassThrough();
      const stdout = new PassThrough();

      const expired = await promptTerminalConsent({
        request: req,
        currentPolicyManifestDigest: POLICY_DIGEST,
        stdin,
        stdout,
        now: () => BASE_TIME + 10_000,
      });
      expect(expired).toMatchObject({ ok: false, code: "request_expired" });

      const controller = new AbortController();
      const pending = promptTerminalConsent({
        request: req,
        currentPolicyManifestDigest: POLICY_DIGEST,
        stdin,
        stdout,
        now: () => BASE_TIME + 1_000,
        timeoutMs: 5_000,
        signal: controller.signal,
      });
      controller.abort();
      const aborted = await pending;
      expect(aborted).toMatchObject({ ok: false, code: "denied" });
      stdin.destroy();
    });
  });
});
