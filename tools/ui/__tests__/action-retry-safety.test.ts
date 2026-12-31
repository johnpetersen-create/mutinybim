import {
  ACTION_DELIVERIES,
  POLICY_REFUSAL_RECOVERY,
  actionDispositionSchema,
  actionResultSchema,
  checkReplayStep,
  computeTypingProgress,
  deriveRetrySafety,
  evaluateNextStep,
  formatUnconfirmedNotice,
  makeDisposition,
  planBatchDispatch,
  planTypingSuffix,
  refuseReadOnlyInput,
  truncateTurnOutputWithNotice,
  verdictFor,
  type ActionDelivery,
  type ActionResult,
  type ComputerUseAction,
} from "../action-retry-safety";

function clickAction(
  label: string,
  extra: Partial<ComputerUseAction> = {},
): ComputerUseAction {
  return {
    verb: "click",
    target: { id: `btn-${label.toLowerCase().replace(/\s+/g, "-")}`, label },
    mode: "interact",
    scope: "editor",
    deliveryMethod: "accessibility",
    ...extra,
  };
}

function lookResult(extra: Partial<ActionResult> = {}): ActionResult {
  return {
    action: { verb: "look", mode: "interact", scope: "editor", deliveryMethod: "accessibility" },
    disposition: makeDisposition("delivered_verified"),
    outcome: "confirmed",
    ...extra,
  };
}

describe("action-retry-safety (#3504 slice 1)", () => {
  describe("disposition derivation and strict Zod schema", () => {
    it("derives retry safety from every delivery value with ONLY not_delivered -> safe", () => {
      const expected: Record<ActionDelivery, "safe" | "look_first" | "unsafe"> = {
        not_delivered: "safe",
        uncertain: "look_first",
        delivered_unverified: "look_first",
        delivered_verified: "unsafe",
        unknown: "look_first",
      };

      for (const delivery of ACTION_DELIVERIES) {
        const retry = deriveRetrySafety(delivery);
        expect(retry).toBe(expected[delivery]);
        const disposition = makeDisposition(delivery);
        expect(disposition).toEqual({ delivery, retry });
        expect(actionDispositionSchema.safeParse(disposition).success).toBe(true);
      }

      const safeDeliveries = ACTION_DELIVERIES.filter((d) => deriveRetrySafety(d) === "safe");
      expect(safeDeliveries).toEqual(["not_delivered"]);
    });

    it.each<ActionDelivery>(["uncertain", "delivered_unverified", "delivered_verified", "unknown"])(
      'rejects retry: "safe" paired with delivery: "%s"',
      (delivery) => {
        const parsed = actionDispositionSchema.safeParse({ delivery, retry: "safe" });
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.issues[0]?.message).toContain('only allowed when delivery is "not_delivered"');
        }
      },
    );

    it("rejects mismatched hand-crafted retry values even at the full ActionResult boundary", () => {
      const parsed = actionResultSchema.safeParse({
        action: clickAction("Save"),
        disposition: { delivery: "not_delivered", retry: "unsafe" },
        outcome: "driver_refused",
      });
      expect(parsed.success).toBe(false);

      const safeOnUnverified = actionResultSchema.safeParse({
        action: clickAction("Save"),
        disposition: { delivery: "delivered_unverified", retry: "safe" },
        outcome: "unverifiable",
      });
      expect(safeOnUnverified.success).toBe(false);
    });

    it("preserves unknown future fields via looseObject while enforcing the disposition invariant", () => {
      const parsed = actionDispositionSchema.safeParse({
        delivery: "not_delivered",
        retry: "safe",
        futureField: "kept",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(Reflect.get(parsed.data, "futureField")).toBe("kept");
      }
    });
  });

  describe("verdictFor(result)", () => {
    it("returns done for delivered_verified confirmed actions with no recovery hint", () => {
      const result: ActionResult = {
        action: clickAction("Save"),
        disposition: makeDisposition("delivered_verified"),
        outcome: "confirmed",
      };
      const verdict = verdictFor(result);
      expect(verdict.verdict).toBe("done");
      expect(verdict.recovery).toBeUndefined();
    });

    it("returns look_again without recovery for timeout, lost_reply, unverifiable, uncertain, unknown", () => {
      const cases: ActionResult[] = [
        {
          action: clickAction("Save"),
          disposition: makeDisposition("uncertain"),
          outcome: "timeout",
        },
        {
          action: clickAction("Save"),
          disposition: makeDisposition("uncertain"),
          outcome: "lost_reply",
        },
        {
          action: clickAction("Save"),
          disposition: makeDisposition("delivered_unverified"),
          outcome: "unverifiable",
        },
        {
          action: clickAction("Save"),
          disposition: makeDisposition("unknown"),
          outcome: "failed_after_send",
        },
      ];

      for (const item of cases) {
        const verdict = verdictFor(item);
        expect(verdict.verdict).toBe("look_again");
        expect(verdict.recovery).toBeUndefined();
      }
    });

    it("returns look_again for stale_target, adding recovery ONLY when delivery is not_delivered", () => {
      const safeStale = verdictFor({
        action: clickAction("Save"),
        disposition: makeDisposition("not_delivered"),
        outcome: "stale_target",
      });
      expect(safeStale.verdict).toBe("look_again");
      expect(safeStale.recovery).toBeDefined();

      const uncertainStale = verdictFor({
        action: clickAction("Save"),
        disposition: makeDisposition("uncertain"),
        outcome: "stale_target",
      });
      expect(uncertainStale.verdict).toBe("look_again");
      expect(uncertainStale.recovery).toBeUndefined();
    });

    it("returns look_again for zero characters typed and never echoes typed text", () => {
      const secretText = "TopSecretProjectCode-999";
      const result: ActionResult = {
        action: {
          verb: "type",
          target: { id: "input-name", label: "Project Name" },
          requestedChars: secretText.length,
          text: secretText,
        },
        disposition: makeDisposition("delivered_unverified"),
        outcome: "zero_chars_typed",
        typing: { requestedChars: secretText.length, confirmedChars: 0 },
      };

      const verdict = verdictFor(result);
      expect(verdict.verdict).toBe("look_again");
      expect(verdict.recovery).toBeUndefined();
      expect(verdict.typingProgress).toEqual({
        requestedChars: secretText.length,
        confirmedChars: 0,
        remainingChars: secretText.length,
        complete: false,
      });
      expect(verdict.reason).not.toContain(secretText);
    });

    it("reports exact confirmedChars and remainingChars on partial typing and plans only the missing suffix", () => {
      const fullText = "HVAC-Level-02-Supply";
      const confirmedChars = 11;
      const result: ActionResult = {
        action: {
          verb: "type",
          target: { id: "input-tag", label: "Tag Field" },
          requestedChars: fullText.length,
          text: fullText,
        },
        disposition: makeDisposition("delivered_unverified"),
        outcome: "partial_typing",
        typing: { requestedChars: fullText.length, confirmedChars },
      };

      const verdict = verdictFor(result);
      expect(verdict.verdict).toBe("look_again");
      expect(verdict.recovery).toBeUndefined();
      expect(verdict.typingProgress).toEqual({
        requestedChars: fullText.length,
        confirmedChars: 11,
        remainingChars: fullText.length - 11,
        complete: false,
      });
      expect(verdict.reason).toContain("11 of 20");
      expect(verdict.reason).toContain("9 remaining");
      expect(verdict.reason).not.toContain(fullText);
      expect(verdict.reason).not.toContain("HVAC");

      const suffixPlan = planTypingSuffix(fullText, confirmedChars);
      expect(suffixPlan.remainingText).toBe("02-Supply");
      expect(suffixPlan.progress).toEqual(computeTypingProgress({ requestedChars: 20, confirmedChars: 11 }));
    });

    it("returns stop with 'Ask the person.' on policy refusal and never suggests changing mode/scope/delivery", () => {
      const verdict = verdictFor({
        action: clickAction("Apply Changes"),
        disposition: makeDisposition("not_delivered"),
        outcome: "policy_refused",
        policyRefusalCode: "approval_control",
        safeRecoveryHint: "Switch to pixel delivery",
      });

      expect(verdict.verdict).toBe("stop");
      expect(verdict.recovery).toBe(POLICY_REFUSAL_RECOVERY);
      expect(verdict.reason).not.toMatch(/pixel|mode|scope|delivery/i);
      expect(verdict.recovery).not.toMatch(/pixel|mode|scope|delivery/i);
    });

    it("fails closed when given a tampered disposition bypassing the schema", () => {
      const tampered = {
        action: clickAction("Save"),
        disposition: { delivery: "uncertain", retry: "safe" },
        outcome: "timeout",
      } as unknown as ActionResult;

      const verdict = verdictFor(tampered);
      expect(verdict.verdict).toBe("stop");
      expect(verdict.recovery).toBeUndefined();
    });
  });

  describe("evaluateNextStep loop guards", () => {
    it("refuses a second click with look_first after delivered_unverified, and allows it ONLY after a fresh confirmed look", () => {
      const unverifiedClick: ActionResult = {
        action: clickAction("Save"),
        disposition: makeDisposition("delivered_unverified"),
        outcome: "unverifiable",
      };

      // Refuses both same target and a different target before a fresh look.
      const retrySame = evaluateNextStep([unverifiedClick], clickAction("Save"));
      expect(retrySame.allowed).toBe(false);
      if (!retrySame.allowed) expect(retrySame.code).toBe("look_first");

      const differentClick = evaluateNextStep([unverifiedClick], clickAction("Cancel"));
      expect(differentClick.allowed).toBe(false);
      if (!differentClick.allowed) expect(differentClick.code).toBe("look_first");

      // A non-input `look` action IS allowed so the loop can inspect fresh state.
      expect(evaluateNextStep([unverifiedClick], { verb: "look", mode: "interact", scope: "editor" })).toEqual({
        allowed: true,
      });

      // A failed look (timeout) does NOT clear look_first.
      const failedLook: ActionResult = {
        action: { verb: "look", mode: "interact", scope: "editor" },
        disposition: makeDisposition("uncertain"),
        outcome: "timeout",
      };
      const stillBlocked = evaluateNextStep([unverifiedClick, failedLook], clickAction("Save"));
      expect(stillBlocked.allowed).toBe(false);
      if (!stillBlocked.allowed) expect(stillBlocked.code).toBe("look_first");

      // Once a fresh confirmed look occurs, input is allowed again.
      const afterFreshLook = evaluateNextStep([unverifiedClick, lookResult()], clickAction("Save"));
      expect(afterFreshLook).toEqual({ allowed: true });
    });

    it("refuses repeating the same (verb, target) with no look between them, even after delivered_verified", () => {
      const confirmedClick: ActionResult = {
        action: clickAction("Toggle Grid"),
        disposition: makeDisposition("delivered_verified"),
        outcome: "confirmed",
      };

      const repeatDecision = evaluateNextStep([confirmedClick], clickAction("Toggle Grid"));
      expect(repeatDecision.allowed).toBe(false);
      if (!repeatDecision.allowed) {
        expect(repeatDecision.code).toBe("duplicate_without_look");
      }

      // Different target after a confirmed verified step is allowed.
      expect(evaluateNextStep([confirmedClick], clickAction("Zoom Fit"))).toEqual({ allowed: true });

      // Same target is allowed again after a fresh confirmed look.
      expect(evaluateNextStep([confirmedClick, lookResult()], clickAction("Toggle Grid"))).toEqual({
        allowed: true,
      });
    });

    it("refuses changing mode, scope, or deliveryMethod after a policy refusal (even after a look)", () => {
      const refused: ActionResult = {
        action: clickAction("Approve", {
          mode: "interact",
          scope: "editor",
          deliveryMethod: "accessibility",
        }),
        disposition: makeDisposition("not_delivered"),
        outcome: "policy_refused",
        policyRefusalCode: "approval_control",
      };

      const modeSwitch = evaluateNextStep(
        [refused, lookResult()],
        clickAction("Approve", { mode: "desktop", scope: "editor", deliveryMethod: "accessibility" }),
      );
      expect(modeSwitch.allowed).toBe(false);
      if (!modeSwitch.allowed) {
        expect(modeSwitch.code).toBe("policy_refusal_locked");
        expect(modeSwitch.recovery).toBe(POLICY_REFUSAL_RECOVERY);
      }

      const scopeSwitch = evaluateNextStep(
        [refused],
        clickAction("Approve", { mode: "interact", scope: "all_hosts", deliveryMethod: "accessibility" }),
      );
      expect(scopeSwitch.allowed).toBe(false);
      if (!scopeSwitch.allowed) {
        expect(scopeSwitch.code).toBe("policy_refusal_locked");
        expect(scopeSwitch.recovery).toBe(POLICY_REFUSAL_RECOVERY);
      }

      const deliverySwitch = evaluateNextStep(
        [refused],
        clickAction("Approve", { mode: "interact", scope: "editor", deliveryMethod: "pixel" }),
      );
      expect(deliverySwitch.allowed).toBe(false);
      if (!deliverySwitch.allowed) {
        expect(deliverySwitch.code).toBe("policy_refusal_locked");
        expect(deliverySwitch.recovery).toBe(POLICY_REFUSAL_RECOVERY);
      }
    });
  });

  describe("planBatchDispatch", () => {
    it("stops batch execution at the first look_again verdict and never dispatches subsequent actions", () => {
      const actions: ComputerUseAction[] = [
        clickAction("Name Field"),
        { verb: "type", target: { id: "input-name", label: "Name Field" }, requestedChars: 5 },
        clickAction("Save"),
      ];

      const dispatched: ComputerUseAction[] = [];
      const batch = planBatchDispatch([], actions, (action) => {
        dispatched.push(action);
        if (action.verb === "type") {
          return {
            action,
            disposition: makeDisposition("delivered_unverified"),
            outcome: "unverifiable",
          };
        }
        return {
          action,
          disposition: makeDisposition("delivered_verified"),
          outcome: "confirmed",
        };
      });

      expect(dispatched).toHaveLength(2);
      expect(batch.stopped).toBe(true);
      expect(batch.stoppedAtIndex).toBe(1);
      expect(batch.stopVerdict?.verdict).toBe("look_again");
      expect(batch.skipped).toEqual([actions[2]]);
    });

    it("stops batch execution at the first stop verdict (policy refusal)", () => {
      const actions: ComputerUseAction[] = [clickAction("Approve"), clickAction("Close")];
      const dispatched: ComputerUseAction[] = [];

      const batch = planBatchDispatch([], actions, (action) => {
        dispatched.push(action);
        return {
          action,
          disposition: makeDisposition("not_delivered"),
          outcome: "policy_refused",
          policyRefusalCode: "approval_control",
        };
      });

      expect(dispatched).toHaveLength(1);
      expect(batch.stopped).toBe(true);
      expect(batch.stoppedAtIndex).toBe(0);
      expect(batch.stopVerdict?.verdict).toBe("stop");
      expect(batch.stopVerdict?.recovery).toBe(POLICY_REFUSAL_RECOVERY);
      expect(batch.skipped).toEqual([actions[1]]);
    });

    it("catches duplicate (verb, target) with no look between them during static batch planning", () => {
      const actions: ComputerUseAction[] = [clickAction("Save"), clickAction("Save")];
      const batch = planBatchDispatch([], actions);

      expect(batch.stopped).toBe(true);
      expect(batch.stoppedAtIndex).toBe(1);
      expect(batch.guardRefusal?.code).toBe("duplicate_without_look");
      expect(batch.planned).toEqual([actions[0]]);
      expect(batch.skipped).toEqual([actions[1]]);
    });
  });

  describe("read-only slice 1 default (refuseReadOnlyInput)", () => {
    it("records delivery: not_delivered and derived retry: safe while stripping raw typed text", () => {
      const secret = "NeverPersistThisText!";
      const recorded = refuseReadOnlyInput({
        verb: "type",
        target: { id: "field-notes", label: "Notes" },
        text: secret,
      });

      expect(recorded.disposition).toEqual({ delivery: "not_delivered", retry: "safe" });
      expect(recorded.outcome).toBe("policy_refused");
      expect(recorded.policyRefusalCode).toBe("read_only_mode");
      expect(recorded.action.text).toBeUndefined();
      expect(recorded.action.requestedChars).toBe(secret.length);
      expect(JSON.stringify(recorded)).not.toContain(secret);
      expect(actionResultSchema.safeParse(recorded).success).toBe(true);

      const verdict = verdictFor(recorded);
      expect(verdict.verdict).toBe("stop");
      expect(verdict.recovery).toBe(POLICY_REFUSAL_RECOVERY);
    });
  });

  describe("replay seam (checkReplayStep)", () => {
    it.each<ActionDelivery>(["uncertain", "delivered_unverified", "unknown"])(
      'stops replay and asks for a fresh look when recorded delivery is "%s"',
      (delivery) => {
        const recorded: ActionResult = {
          action: clickAction("Submit"),
          disposition: makeDisposition(delivery),
          outcome: delivery === "delivered_unverified" ? "unverifiable" : "timeout",
        };

        const decision = checkReplayStep(recorded);
        expect(decision.allowed).toBe(false);
        if (!decision.allowed) {
          expect(decision.action).toBe("stop_and_look");
          expect(decision.code).toBe("replay_unconfirmed");
          expect(decision.requiresFreshLook).toBe(true);
        }
      },
    );

    it("stops replay on a policy-refused recorded step so replay cannot bypass approvals", () => {
      const recorded = refuseReadOnlyInput(clickAction("Apply"));
      const decision = checkReplayStep(recorded);

      expect(decision.allowed).toBe(false);
      if (!decision.allowed && decision.action === "stop_policy_refusal") {
        expect(decision.code).toBe("policy_refusal_locked");
        expect(decision.recovery).toBe(POLICY_REFUSAL_RECOVERY);
      } else {
        throw new Error(`Expected stop_policy_refusal, got ${JSON.stringify(decision)}`);
      }
    });

    it("enforces live loop guards across replayHistory and allows verified steps after a fresh look", () => {
      const verifiedClick: ActionResult = {
        action: clickAction("Save"),
        disposition: makeDisposition("delivered_verified"),
        outcome: "confirmed",
      };

      expect(checkReplayStep(verifiedClick, [])).toEqual({ allowed: true, action: "proceed" });

      // Replaying the same click again with no fresh look between is blocked by the same seam.
      const repeat = checkReplayStep(verifiedClick, [verifiedClick]);
      expect(repeat.allowed).toBe(false);
      if (!repeat.allowed) {
        expect(repeat.action).toBe("stop_and_look");
        expect(repeat.code).toBe("duplicate_without_look");
      }

      // Allowed again after a fresh confirmed look in replay history.
      expect(checkReplayStep(verifiedClick, [verifiedClick, lookResult()])).toEqual({
        allowed: true,
        action: "proceed",
      });
    });
  });

  describe("unconfirmed notice and truncation survival", () => {
    it("formats one short plain-text notice for a single unconfirmed action without echoing typed text", () => {
      expect(formatUnconfirmedNotice([clickAction("Save")])).toBe(
        "Sent but not confirmed: click on Save. Look before retrying.",
      );

      const secret = "SensitivePassword123!";
      const notice = formatUnconfirmedNotice([
        {
          action: {
            verb: "type",
            target: { id: "input-notes", label: "Notes" },
            requestedChars: secret.length,
            text: secret,
          },
          disposition: makeDisposition("delivered_unverified"),
          outcome: "unverifiable",
        },
        // Confirmed results in the same turn are ignored by the unconfirmed notice.
        {
          action: clickAction("Zoom"),
          disposition: makeDisposition("delivered_verified"),
          outcome: "confirmed",
        },
      ]);

      expect(notice).toBe("Sent but not confirmed: type on Notes. Look before retrying.");
      expect(notice).not.toContain(secret);
      expect(notice).not.toContain("Zoom");
    });

    it("merges >5 unconfirmed actions into 5 examples plus (+N more) count", () => {
      const sevenActions = [
        clickAction("One"),
        clickAction("Two"),
        clickAction("Three"),
        clickAction("Four"),
        clickAction("Five"),
        clickAction("Six"),
        clickAction("Seven"),
      ];

      expect(formatUnconfirmedNotice(sevenActions)).toBe(
        "Sent but not confirmed: click on One, click on Two, click on Three, click on Four, click on Five (+2 more). Look before retrying.",
      );
    });

    it("returns an empty string when there are no unconfirmed actions", () => {
      expect(formatUnconfirmedNotice([])).toBe("");
      expect(
        formatUnconfirmedNotice([
          {
            action: clickAction("Save"),
            disposition: makeDisposition("delivered_verified"),
            outcome: "confirmed",
          },
        ]),
      ).toBe("");
    });

    it("guarantees the full unconfirmed notice survives strict truncation", () => {
      const notice = formatUnconfirmedNotice([
        clickAction("Save"),
        clickAction("Publish"),
        clickAction("Export"),
        clickAction("Share"),
        clickAction("Archive"),
        clickAction("Lock"),
      ]);
      const longBody = "Turn output line. ".repeat(400);

      // Moderate budget: body truncated, full notice intact, total length within budget.
      const truncated = truncateTurnOutputWithNotice(longBody, notice, 220);
      expect(truncated.length).toBeLessThanOrEqual(220);
      expect(truncated.endsWith(notice)).toBe(true);
      expect(truncated).toContain("...[truncated]");

      // Ultra-tight budget smaller than the notice itself: notice still survives intact!
      const ultraTight = truncateTurnOutputWithNotice(longBody, notice, 30);
      expect(ultraTight).toBe(notice);
    });
  });
});
