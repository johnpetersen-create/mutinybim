// SPDX-License-Identifier: Apache-2.0
import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import {
  computeScreenSignature,
  computeScreenshotDigest,
  createLoopGuard,
  formatActionKey,
  normalizeAccessibilitySummary,
  oppositeScrollDirection,
  waitForScreenSettle,
  type LoopGuardClock,
} from "../loop-guard";

function createFakeClock(initialMs = Date.UTC(2026, 11, 31, 1, 45, 0)): LoopGuardClock & {
  advance(ms: number): void;
} {
  let current = initialMs;
  return {
    now: () => current,
    sleep: async (ms: number) => {
      current += ms;
    },
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function sig(label: string, screenshotBytes?: string) {
  return computeScreenSignature({
    accessibilitySummary: label,
    screenshotDigest: screenshotBytes !== undefined ? computeScreenshotDigest(utf8Bytes(screenshotBytes)) : undefined,
  });
}

describe("loop-guard screen signature", () => {
  test("masks 24h, 12h, ISO, and relative clock times so a ticking clock is not a screen change", () => {
    const baseA = [
      "MutinyBIM Editor  14:32:01  Page 1 of 3",
      "Status: synced 2:05 PM  (updated 3s ago)",
      "Last save: 2026-12-31T01:45:12Z",
      "Sheet A-101  Wall 12'-0\"  Items 40 of 240  Scale 1:50",
    ].join("\n");

    const baseB = [
      "MutinyBIM Editor  14:32:02  Page 1 of 3",
      "Status: synced 2:06 PM  (updated just now)",
      "Last save: 2026-12-31T01:45:59.412Z",
      "Sheet A-101  Wall 12'-0\"  Items 40 of 240  Scale 1:50",
    ].join("\n");

    const baseC = [
      "MutinyBIM Editor  02:32:09 PM  Page 1 of 3",
      "Status: synced 9:05 am  (updated 12 minutes ago)",
      "Last save: 2026-12-31 14:32 UTC",
      "Sheet A-101  Wall 12'-0\"  Items 40 of 240  Scale 1:50",
    ].join("\n");

    const sigA = computeScreenSignature({ accessibilitySummary: baseA });
    const sigB = computeScreenSignature({ accessibilitySummary: baseB });
    const sigC = computeScreenSignature({ accessibilitySummary: baseC });

    expect(sigA).toMatch(/^sha384:[a-f0-9]{96}$/);
    expect(sigB).toBe(sigA);
    expect(sigC).toBe(sigA);

    const normalized = normalizeAccessibilitySummary(baseA);
    expect(normalized).toContain("Page 1 of 3");
    expect(normalized).toContain("Sheet A-101");
    expect(normalized).toContain("12'-0\"");
    expect(normalized).toContain("40 of 240");
    expect(normalized).toContain("Scale 1:50");
    expect(normalized).not.toContain("14:32:01");
    expect(normalized).not.toContain("2:05 PM");
    expect(normalized).not.toContain("2026-12-31T01:45:12Z");
  });

  test("preserves page numbers, item counts, dimensions, scales, and model numbers as real changes", () => {
    const page1 = computeScreenSignature({ accessibilitySummary: "Schedule  Page 1 of 3  40 of 240  A-101  12'-0\"  Scale 1:50" });
    const page2 = computeScreenSignature({ accessibilitySummary: "Schedule  Page 2 of 3  40 of 240  A-101  12'-0\"  Scale 1:50" });
    const countChanged = computeScreenSignature({ accessibilitySummary: "Schedule  Page 1 of 3  41 of 240  A-101  12'-0\"  Scale 1:50" });
    const sheetChanged = computeScreenSignature({ accessibilitySummary: "Schedule  Page 1 of 3  40 of 240  A-102  12'-0\"  Scale 1:50" });
    const dimChanged = computeScreenSignature({ accessibilitySummary: "Schedule  Page 1 of 3  40 of 240  A-101  14'-0\"  Scale 1:50" });
    const scaleChanged = computeScreenSignature({ accessibilitySummary: "Schedule  Page 1 of 3  40 of 240  A-101  12'-0\"  Scale 1:20" });

    const distinct = new Set([page1, page2, countChanged, sheetChanged, dimChanged, scaleChanged]);
    expect(distinct.size).toBe(6);
  });

  test("counts a canvas-only change (identical accessibility tree, different sha384 screenshot digest) as a real change", () => {
    const axTree = "Viewport Canvas  Sheet A-101  14:32:01";
    const beforeCanvas = sha384Digest(utf8Bytes("canvas-frame-before"));
    const afterCanvas = sha384Digest(utf8Bytes("canvas-frame-after"));

    const sigBefore = computeScreenSignature({
      accessibilitySummary: axTree,
      screenshotDigest: beforeCanvas,
    });
    const sigAfter = computeScreenSignature({
      accessibilitySummary: axTree,
      screenshotDigest: afterCanvas,
    });
    const sigNoShot = computeScreenSignature({ accessibilitySummary: axTree });

    expect(sigBefore).not.toBe(sigAfter);
    expect(sigBefore).not.toBe(sigNoShot);
  });

  test("rejects weak or malformed screenshot digests (CNSA 2.0 fail-closed)", () => {
    expect(() =>
      computeScreenSignature({
        accessibilitySummary: "Editor",
        screenshotDigest: `sha256:${"a".repeat(64)}`,
      }),
    ).toThrow();

    expect(() =>
      computeScreenSignature({
        accessibilitySummary: "Editor",
        screenshotDigest: "md5:d41d8cd98f00b204e9800998ecf8427e",
      }),
    ).toThrow();

    expect(() =>
      computeScreenSignature({
        accessibilitySummary: "Editor",
        screenshotDigest: "not-a-digest",
      }),
    ).toThrow();
  });
});

describe("loop-guard state machine", () => {
  test("scroll at the end of a list stops after 2 no-change scrolls and suggests opposite direction only once", () => {
    const clock = createFakeClock();
    const guard = createLoopGuard({ clock });
    const listEnd = sig("Equipment List  Rows 201-240 of 240");

    // 1st no-change scroll down -> allow
    const step1 = guard.recordStep({
      beforeSignature: listEnd,
      action: { kind: "scroll", direction: "down", target: "list:equipment" },
      afterSignature: listEnd,
    });
    expect(step1.decision).toBe("allow");
    expect(step1.reason).toBe("ok");

    // 2nd no-change scroll down -> stuck + suggest scrolling up ONCE
    clock.advance(1000);
    const step2 = guard.recordStep({
      beforeSignature: listEnd,
      action: { kind: "scroll", direction: "down", target: "list:equipment" },
      afterSignature: listEnd,
    });
    expect(step2.decision).toBe("stop_step");
    expect(step2.reason).toBe("stuck");
    if (step2.decision !== "stop_step") throw new Error("Expected stop_step");
    expect(step2.suggestion).toEqual(
      expect.objectContaining({
        kind: "scroll",
        direction: "up",
        target: "list:equipment",
      }),
    );

    // 3rd no-change scroll down -> still stuck, NEVER repeats the suggestion
    clock.advance(1000);
    const step3 = guard.recordStep({
      beforeSignature: listEnd,
      action: { kind: "scroll", direction: "down", target: "list:equipment" },
      afterSignature: listEnd,
    });
    expect(step3.decision).toBe("stop_step");
    expect(step3.reason).toBe("stuck");
    if (step3.decision !== "stop_step") throw new Error("Expected stop_step");
    expect(step3.suggestion).toBeUndefined();

    // Even if the agent tries scrolling up twice and gets stuck there too, do not ping-pong back to "down"
    guard.recordStep({
      beforeSignature: listEnd,
      action: { kind: "scroll", direction: "up", target: "list:equipment" },
      afterSignature: listEnd,
    });
    const reverseStuck = guard.recordStep({
      beforeSignature: listEnd,
      action: { kind: "scroll", direction: "up", target: "list:equipment" },
      afterSignature: listEnd,
    });
    expect(reverseStuck.decision).toBe("stop_step");
    if (reverseStuck.decision !== "stop_step") throw new Error("Expected stop_step");
    expect(reverseStuck.suggestion).toBeUndefined();
  });

  test("oppositeScrollDirection covers all four directions", () => {
    expect(oppositeScrollDirection("down")).toBe("up");
    expect(oppositeScrollDirection("up")).toBe("down");
    expect(oppositeScrollDirection("left")).toBe("right");
    expect(oppositeScrollDirection("right")).toBe("left");
    expect(formatActionKey({ kind: "scroll", direction: "left" })).toBe("scroll:left");
  });

  test("dead button clicked twice triggers stuck, and a 3rd click on the same screen is refused by repeat_limit", () => {
    const clock = createFakeClock();
    const guard = createLoopGuard({ clock });
    const dialogScreen = sig("Export Dialog  [btn:apply]");
    const clickDeadButton = { kind: "click" as const, target: "btn:apply" };

    // Pre-check 1: allowed
    expect(guard.checkBeforeAction({ screenSignature: dialogScreen, action: clickDeadButton }).decision).toBe("allow");
    const step1 = guard.recordStep({
      beforeSignature: dialogScreen,
      action: clickDeadButton,
      afterSignature: dialogScreen,
    });
    expect(step1.decision).toBe("allow");

    // Pre-check 2: allowed; after 2nd no-change click -> stuck
    clock.advance(500);
    expect(guard.checkBeforeAction({ screenSignature: dialogScreen, action: clickDeadButton }).decision).toBe("allow");
    const step2 = guard.recordStep({
      beforeSignature: dialogScreen,
      action: clickDeadButton,
      afterSignature: dialogScreen,
    });
    expect(step2.decision).toBe("stop_step");
    expect(step2.reason).toBe("stuck");

    // 3rd attempt via pre-action gate -> refused by repeat_limit
    clock.advance(500);
    const preCheck3 = guard.checkBeforeAction({ screenSignature: dialogScreen, action: clickDeadButton });
    expect(preCheck3.decision).toBe("refuse");
    expect(preCheck3.reason).toBe("repeat_limit");
    expect(preCheck3.traceEntry.actionKey).toBe("click:btn:apply");
    expect(preCheck3.traceEntry.screenSignature).toBe(dialogScreen);

    // Direct 3rd recordStep (if a caller bypasses checkBeforeAction) also refuses
    const guardDirect = createLoopGuard({ clock });
    guardDirect.recordStep({ beforeSignature: dialogScreen, action: clickDeadButton, afterSignature: dialogScreen });
    const second = guardDirect.recordStep({ beforeSignature: dialogScreen, action: clickDeadButton, afterSignature: dialogScreen });
    expect(second.decision).toBe("stop_step");
    const third = guardDirect.recordStep({ beforeSignature: dialogScreen, action: clickDeadButton, afterSignature: dialogScreen });
    expect(third.decision).toBe("refuse");
    expect(third.reason).toBe("repeat_limit");
  });

  test("clicking the same control index on two different screens does not trigger stuck or repeat_limit", () => {
    const clock = createFakeClock();
    const guard = createLoopGuard({ clock });
    const screen1 = sig("Wizard Step 1 of 4");
    const screen2 = sig("Wizard Step 2 of 4");
    const screen3 = sig("Wizard Step 3 of 4");
    const screen4 = sig("Wizard Step 4 of 4");
    const sameControl = { kind: "click" as const, target: "idx:3" };

    for (const [before, after] of [
      [screen1, screen2],
      [screen2, screen3],
      [screen3, screen4],
    ] as const) {
      const pre = guard.checkBeforeAction({ screenSignature: before, action: sameControl });
      expect(pre.decision).toBe("allow");
      const result = guard.recordStep({ beforeSignature: before, action: sameControl, afterSignature: after });
      expect(result.decision).toBe("allow");
      expect(result.reason).toBe("ok");
    }
  });

  test("A-B-A-B-A cycle triggers circling on the 3rd return, ends run, and hands back to the person with a summary", () => {
    const clock = createFakeClock();
    const guard = createLoopGuard({ clock });
    const screenA = sig("View: Floor Plan Level 1");
    const screenB = sig("View: Sheet A-101");

    // A -> B (first visit to B, 0 returns)
    const s1 = guard.recordStep({
      beforeSignature: screenA,
      action: { kind: "click", target: "tab:sheet-a101" },
      afterSignature: screenB,
    });
    expect(s1.decision).toBe("allow");

    // B -> A (1st return)
    clock.advance(1000);
    const s2 = guard.recordStep({
      beforeSignature: screenB,
      action: { kind: "click", target: "tab:plan-l1" },
      afterSignature: screenA,
    });
    expect(s2.decision).toBe("allow");

    // A -> B (2nd return)
    clock.advance(1000);
    const s3 = guard.recordStep({
      beforeSignature: screenA,
      action: { kind: "click", target: "tab:sheet-a101" },
      afterSignature: screenB,
    });
    expect(s3.decision).toBe("allow");

    // B -> A (3rd return -> circling!)
    clock.advance(1000);
    const s4 = guard.recordStep({
      beforeSignature: screenB,
      action: { kind: "click", target: "tab:plan-l1" },
      afterSignature: screenA,
    });
    expect(s4.decision).toBe("end_run");
    expect(s4.reason).toBe("circling");
    if (s4.decision !== "end_run") throw new Error("Expected end_run");
    expect(s4.handoffToPerson).toBe(true);
    expect(s4.summary).toContain("3 consecutive times");
    expect(s4.summary).toContain("2 distinct screen(s)");
    expect(guard.isRunEnded()).toBe(true);

    // Subsequent calls remain ended (fail-closed)
    const afterEnd = guard.checkBeforeAction({
      screenSignature: screenA,
      action: { kind: "click", target: "btn:anything" },
    });
    expect(afterEnd.decision).toBe("end_run");
    expect(afterEnd.reason).toBe("circling");
  });

  test("trace entries are deterministic JSONL-serializable records with zero secrets", () => {
    const clock = createFakeClock(Date.UTC(2026, 11, 31, 2, 0, 0));
    const guard = createLoopGuard({ clock });
    const screen = sig("Properties Panel");

    guard.recordStep({
      beforeSignature: screen,
      action: { kind: "type", target: "field:mark" },
      afterSignature: screen,
    });
    clock.advance(250);
    guard.recordStep({
      beforeSignature: screen,
      action: { kind: "type", target: "field:mark" },
      afterSignature: screen,
    });

    const trace = guard.getTrace();
    expect(trace).toHaveLength(2);
    expect(trace[0]).toEqual({
      step: 1,
      decision: "allow",
      reason: "ok",
      screenSignature: screen,
      actionKey: "type:field:mark",
      timestamp: "2026-12-31T02:00:00.000Z",
    });
    expect(trace[1]).toEqual({
      step: 2,
      decision: "stop_step",
      reason: "stuck",
      screenSignature: screen,
      actionKey: "type:field:mark",
      timestamp: "2026-12-31T02:00:00.250Z",
    });

    // Each entry serializes cleanly as one JSONL line
    const jsonl = trace.map((entry) => JSON.stringify(entry)).join("\n");
    expect(jsonl.split("\n")).toHaveLength(2);

    // Extra secret/value fields on action are rejected by strict Zod schema
    expect(() =>
      guard.recordStep({
        beforeSignature: screen,
        action: { kind: "type", target: "field:password", value: "super-secret" } as unknown as {
          kind: "type";
          target: string;
        },
        afterSignature: screen,
      }),
    ).toThrow();
  });

  test("thresholds are immutable after creation and invalid thresholds are rejected by Zod", () => {
    const mutableThresholds = {
      stuckRepeatLimit: 2,
      clickRepeatLimit: 2,
      circlingReturnLimit: 3,
    };
    const guard = createLoopGuard({ thresholds: mutableThresholds });

    // Mutating caller input object does not affect the session guard
    mutableThresholds.stuckRepeatLimit = 10;
    mutableThresholds.clickRepeatLimit = 10;
    mutableThresholds.circlingReturnLimit = 20;

    expect(guard.thresholds).toEqual({
      stuckRepeatLimit: 2,
      clickRepeatLimit: 2,
      circlingReturnLimit: 3,
    });
    expect(Object.isFrozen(guard.thresholds)).toBe(true);
    expect(Object.isFrozen(guard)).toBe(true);
    expect(() => {
      (guard.thresholds as { clickRepeatLimit: number }).clickRepeatLimit = 99;
    }).toThrow(TypeError);

    // Invalid thresholds rejected fail-closed
    expect(() => createLoopGuard({ thresholds: { stuckRepeatLimit: 0 } })).toThrow();
    expect(() => createLoopGuard({ thresholds: { clickRepeatLimit: -1 } })).toThrow();
    expect(() => createLoopGuard({ thresholds: { circlingReturnLimit: 1.5 } })).toThrow();
    expect(() =>
      createLoopGuard({
        thresholds: { stuckRepeatLimit: 2, unknownLimit: 5 } as unknown as { stuckRepeatLimit: number },
      }),
    ).toThrow();
  });
});

describe("waitForScreenSettle with injected fake clock", () => {
  test("returns changed_and_settled once the screen changes and holds for holdDurationMs", async () => {
    const clock = createFakeClock();
    const baseline = sig("Initial View");
    const updated = sig("Updated View");
    const sequence = [baseline, updated, updated, updated];
    let index = 0;

    const result = await waitForScreenSettle({
      baselineSignature: baseline,
      sample: () => sequence[Math.min(index++, sequence.length - 1)] ?? updated,
      clock,
      pollIntervalMs: 50,
      holdDurationMs: 100,
      timeoutMs: 1000,
    });

    expect(result).toEqual({
      status: "changed_and_settled",
      signature: updated,
      polls: 4,
      elapsedMs: 150,
    });
  });

  test("returns still_changing when a flickering canvas never holds steady before timeoutMs", async () => {
    const clock = createFakeClock();
    const baseline = sig("Canvas", "frame-0");
    let frame = 0;

    const result = await waitForScreenSettle({
      baselineSignature: baseline,
      sample: () => {
        frame += 1;
        return sig("Canvas", `frame-${frame}`);
      },
      clock,
      pollIntervalMs: 50,
      holdDurationMs: 100,
      timeoutMs: 250,
    });

    expect(result.status).toBe("still_changing");
    expect(result.signature).not.toBe(baseline);
    expect(result.polls).toBe(6);
    expect(result.elapsedMs).toBe(250);
  });

  test("returns no_change explicitly on a dead control (never falsely reports settled)", async () => {
    const clock = createFakeClock();
    const baseline = sig("Dead Button Screen");

    const result = await waitForScreenSettle({
      baselineSignature: baseline,
      sample: () => baseline,
      clock,
      pollIntervalMs: 50,
      holdDurationMs: 100,
      timeoutMs: 200,
    });

    expect(result).toEqual({
      status: "no_change",
      signature: baseline,
      polls: 5,
      elapsedMs: 200,
    });
  });

  test("treats clock-only ticks during settle wait as no_change", async () => {
    const clock = createFakeClock();
    const baseline = computeScreenSignature({ accessibilitySummary: "Toolbar 14:32:01  Page 1 of 2" });
    let sec = 1;

    const result = await waitForScreenSettle({
      baselineSignature: baseline,
      sample: () => {
        sec += 1;
        return computeScreenSignature({
          accessibilitySummary: `Toolbar 14:32:${String(sec).padStart(2, "0")}  Page 1 of 2`,
        });
      },
      clock,
      pollIntervalMs: 100,
      holdDurationMs: 100,
      timeoutMs: 300,
    });

    expect(result).toEqual({
      status: "no_change",
      signature: baseline,
      polls: 4,
      elapsedMs: 300,
    });
  });
});
