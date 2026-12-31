// SPDX-License-Identifier: Apache-2.0
/**
 * Firm and project check rule settings per stage (author, review, issue):
 * - Firm sets severity floors (`review: "warning"`, `issue: "error"`) on `labels-collide-on-sheet`,
 *   and `requireAvailable: true` on `no-host` so an unavailable required check fails with an error
 *   finding instead of silently passing.
 * - Stage floors raise severity only (`info` → `warning` → `error`) and never lower a finding;
 *   omitting `stage` preserves default behavior.
 * - Project settings can raise a firm stage floor or add a floor on a stage the firm left unset,
 *   but lowering a firm stage floor, disabling a firm-staged/required rule, or clearing
 *   `requireAvailable: false` is refused in plain words when set.
 */
import { building, checks, defineScript, documents, units } from "@permitzip/bim-script";

const LABEL_RULE = "labels-collide-on-sheet";
const HOST_RULE = "no-host";

const square = (x: number, y: number, w: number) => [
  { x: units.ft(x), y: units.ft(y) },
  { x: units.ft(x + w), y: units.ft(y) },
  { x: units.ft(x + w), y: units.ft(y + w) },
  { x: units.ft(x), y: units.ft(y + w) },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Configure firm stage floors and verify project cannot lower them");
    ctx.note({
      publicNote:
        "Sets firm stage severity floors (review: warning, issue: error) on labels-collide-on-sheet and requireAvailable on no-host, verifies project lowering is refused, raises project author floor, and checks at review vs issue stage.",
    });

    const level = building.level(ctx, { name: "Stage Rule Sample L1", elevation: units.ft(0) });
    building.space(ctx, { level, number: "R-994A", name: "Office", outline: square(2, 2, 12) });
    building.space(ctx, { level, number: "R-994B", name: "Storage", outline: square(6, 6, 4) });
    const plan = documents.planView(ctx, { level, name: "Stage Rule Sample Plan", scale: 48 });
    const sheet = documents.sheet(ctx, { number: "G-994", name: "STAGE RULE SETTINGS SAMPLE", discipline: "general" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(250) });

    // 1. Firm sets per-stage severity floors and requireAvailable.
    checks.configureRules(ctx, {
      layer: "firm",
      rules: {
        [LABEL_RULE]: { stages: { review: "warning", issue: "error" } },
        [HOST_RULE]: { stages: { issue: "error" }, requireAvailable: true },
      },
      note: "Firm stage floors for review and issue gates",
    });

    // 2. Project attempting to lower a firm floor or clear requireAvailable is refused in plain words.
    let lowerRefusal = "";
    try {
      checks.configureRules(ctx, {
        layer: "project",
        rules: { [LABEL_RULE]: { stages: { review: "info" } } },
      });
    } catch (err) {
      lowerRefusal = err instanceof Error ? err.message : String(err);
    }

    let clearAvailableRefusal = "";
    try {
      checks.configureRules(ctx, {
        layer: "project",
        rules: { [HOST_RULE]: { requireAvailable: false } },
      });
    } catch (err) {
      clearAvailableRefusal = err instanceof Error ? err.message : String(err);
    }

    // 3. Project can add a floor on an unset stage (author) or raise above the firm's floor.
    checks.configureRules(ctx, {
      layer: "project",
      rules: {
        [LABEL_RULE]: { stages: { author: "info" } },
      },
      note: "Project adds author stage floor while preserving firm review/issue floors",
    });

    const severitiesAt = (stage?: "author" | "review" | "issue") =>
      [
        ...new Set(
          checks
            .clashes(ctx, {
              ruleset: "documents",
              ids: [sheet],
              onlyRules: [LABEL_RULE],
              ...(stage ? { stage } : {}),
              maxFindings: 100,
            })
            .filter((f) => f.rule === LABEL_RULE)
            .map((f) => f.severity),
        ),
      ];

    // Omitting stage preserves default severity; author ("info") never lowers the natural warning;
    // review holds at warning; issue raises the warning to error.
    const defaultSeverities = severitiesAt();
    const authorSeverities = severitiesAt("author");
    const reviewSeverities = severitiesAt("review");
    const issueSeverities = severitiesAt("issue");

    // When no-host cannot run (e.g. a model with no ceilings), requireAvailable: true emits an error finding.
    const hostCheck = checks.clashReport(ctx, {
      onlyRules: [HOST_RULE],
      stage: "issue",
      scope: "all",
      detail: "compact",
    });

    ctx.report("Refused project attempts to weaken firm floor", {
      lowerStageFloor: lowerRefusal,
      clearRequireAvailable: clearAvailableRefusal,
    });
    ctx.report("Label collision severities by stage", {
      omitted: defaultSeverities,
      author: authorSeverities,
      review: reviewSeverities,
      issue: issueSeverities,
    });
    ctx.report("Required availability check (no-host at issue stage)", {
      total: hostCheck.total,
      bySeverity: hostCheck.by_severity,
      firstFinding: hostCheck.findings?.[0]?.message ?? null,
    });
    ctx.report(
      "Effective rules at issue stage",
      checks.rules(ctx, { ids: [LABEL_RULE, HOST_RULE], stage: "issue" }).map((r) => ({
        id: r.id,
        defaultSeverity: r.defaultSeverity,
        severity: r.severity,
        stages: r.stages,
        requireAvailable: r.requireAvailable,
        setBy: r.setBy,
      })),
    );
  },
});
