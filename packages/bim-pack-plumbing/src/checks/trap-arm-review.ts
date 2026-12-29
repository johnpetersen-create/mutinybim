// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { elementsOfKind, resolveConnectors } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { z } from "zod";
import { projectPlumbingSettings, savedPlumbingSettings } from "../routing/pipe/plumbing-catalog";
import { resolvePlumbingCodeRulesFromEntry } from "../routing/pipe/plumbing-settings";
import { analyzeVentLayout, type FixtureVenting, type VentLayoutFinding, type VentLayoutRule } from "./vent-layout";
import { isPlumbingFixturePart, partDefOf } from "./venting";

/**
 * Each fixture's trap arm as the venting checks measure it: the pipe from the
 * trap to the vent, along the pipe drawn. The numbers and the findings are the
 * trap-arm-length and trap-arm-fall rules' own (`analyzeVentLayout`), so a
 * script and the model check never disagree. A length nobody can measure is
 * null with the reason, and never counts as within the limit.
 */

const inputSchema = z.object({ fixtures: z.array(z.string().trim().min(1)).min(1).max(500).optional() }).strict();
const ARM_RULES: ReadonlySet<VentLayoutRule> = new Set<VentLayoutRule>(["trap-arm-length", "trap-arm-fall", "fixture-drain-vertical-before-vent"]);
const KINDS = ["level", "part", "part_type", "run_segment", "run_fitting", "mep_system", "load_point"] as const;

export type TrapArmStatus = "within" | "too_long" | "excessive_fall" | "drops_before_vent" | "no_limit" | "not_known";

export interface TrapArm {
  readonly id: string;
  readonly mark: string;
  /** From the drain connector, or the first pipe where the connector states no size. */
  readonly trapSize: Measure | null;
  /** own: at the fixture's vent connector; dry: a vent pipe on its drain; wet: a wet vent; stack: a stack vent. */
  readonly ventedBy: FixtureVenting["ventedBy"];
  readonly length: Measure | null;
  /** drain_pipe: along the drain drawn, trap to vent. vent_pipe: only the level vent pipe after the fixture's own vent connector. */
  readonly measuredFrom: "drain_pipe" | "vent_pipe" | null;
  readonly fall: Measure | null;
  /** The project's trap-to-vent limit for this trap size. */
  readonly limit: Measure | null;
  readonly status: TrapArmStatus;
  /** Why the status is not_known or no_limit. */
  readonly why: string | null;
  /** The pipes measured. */
  readonly pipeIds: readonly string[];
  /** What the trap arm checks say about this fixture. */
  readonly problems: readonly { readonly rule: string; readonly severity: "error" | "warning"; readonly message: string; readonly fix: string }[];
}

export interface TrapArmReview {
  /** The code basis and table the limits come from. */
  readonly limitSource: string;
  /** Length, fall and vertical drop problems come first, followed by unknown results. */
  readonly fixtures: readonly TrapArm[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "The trap itself. It is taken at the fixture's drain connector, or at the foot of a tailpiece that drops straight down from it.",
  "Pipe inside the fixture, such as from a sink bowl to a trap drawn as part of it.",
  "A second drain on the same fixture. The first connected one is measured.",
  "Fixtures drawn only as load points.",
] as const;
const ORDER: Readonly<Record<TrapArmStatus, number>> = { too_long: 0, excessive_fall: 1, drops_before_vent: 2, not_known: 3, within: 4, no_limit: 5 };

function armOf(f: FixtureVenting, problems: TrapArm["problems"], codes: ReadonlySet<string>): TrapArm {
  const own = f.ventedBy === "own";
  const base = {
    id: f.fixtureId, mark: f.mark, trapSize: f.trapIn > 0 ? measure("length", f.trapIn, "in") : null, ventedBy: f.ventedBy,
    limit: f.limitMm === null ? null : measure("length", f.limitMm, "mm"), pipeIds: f.armIds, problems,
  };
  if (f.ventedBy === null)
    return { ...base, length: null, measuredFrom: null, fall: null, status: "not_known", why: "No vent was found along its drain, so there is no trap arm to measure." };
  const measured = { ...base, length: measure("length", f.trapArmMm, "mm"), measuredFrom: own ? "vent_pipe" as const : "drain_pipe" as const, fall: own ? null : measure("length", f.fallMm, "mm") };
  if (f.selfSiphoning) return { ...measured, status: "no_limit", why: "Its trap siphons itself, so the table doesn't limit it." };
  if (codes.has("drain_vertical_before_vent")) return { ...measured, status: "drops_before_vent", why: null };
  if (codes.has("trap_arm_too_long")) return { ...measured, status: "too_long", why: null };
  if (codes.has("trap_arm_fall")) return { ...measured, status: "excessive_fall", why: null };
  if (f.limitMm === null) return { ...measured, status: "not_known", why: "The project's trap-to-vent table has no row for this trap size." };
  if (own) return { ...measured, status: "not_known", why: "Its vent joins the fixture's own vent connector, so the pipe from trap to vent isn't drawn. The length is only the level vent pipe after that." };
  return { ...measured, status: "within", why: null };
}

/** Read the trap arms of the named fixtures, or of every fixture. `refused` says what the call got wrong. */
export function reviewTrapArms(model: ModelState, input: unknown, scope?: PackReadScope): TrapArmReview | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input ?? {});
  if (!parsed.success) return { refused: "fixtures is a list of placed fixtures' ids. Leave it out to read every fixture." };
  const { elements } = model;
  if (scope) {
    const missing: string[] = KINDS.filter((k) => !scope.holdsAll(k));
    if (!scope.holdsAll("service_catalog") && !savedPlumbingSettings(elements)) missing.push("service_catalog");
    if (missing.length > 0) return { refused: `This follows each fixture's drain to its vent, so read it all: add ${missing.join(", ")} to reads.kinds.` };
  }
  const wanted = parsed.data.fixtures ? new Set(parsed.data.fixtures) : null;
  const fixtures = elementsOfKind(elements, "part").filter((p) => p.planned === undefined && isPlumbingFixturePart(elements, p));
  const known = new Set<string>(fixtures.map((p) => p.id));
  const stray = [...(wanted ?? [])].filter((id) => !known.has(id));
  if (stray.length > 0) return { refused: `${stray.slice(0, 5).join(", ")} ${stray.length === 1 ? "is not a plumbing fixture with a drain" : "are not plumbing fixtures with a drain"} in this read.` };

  const { fixtures: vented, findings } = analyzeVentLayout(model);
  const byId = new Map(vented.map((f) => [f.fixtureId, f]));
  const byFixture = new Map<string, VentLayoutFinding[]>();
  for (const finding of findings) {
    if (!ARM_RULES.has(finding.rule)) continue;
    const group = byFixture.get(finding.anchorId);
    if (group) group.push(finding);
    else byFixture.set(finding.anchorId, [finding]);
  }
  const rows = fixtures.filter((p) => !wanted || wanted.has(p.id)).map((part): TrapArm => {
    const f = byId.get(part.id);
    if (!f) {
      const def = partDefOf(elements, part);
      const indirect = def !== null && def !== undefined && !resolveConnectors(def, part.values).some((c) => c.domain === "pipe" && (c.systemKind === "sanitary" || c.systemKind === "grease_waste"));
      return {
        id: part.id, mark: part.mark.trim() || part.id, trapSize: null, ventedBy: null, length: null, measuredFrom: null, fall: null, limit: null, status: "not_known", pipeIds: [], problems: [],
        why: indirect ? "Its drain is indirect waste, which this doesn't measure." : "No drain pipe is on it.",
      };
    }
    const own = byFixture.get(part.id) ?? [];
    return armOf(f, own.map((x) => ({ rule: x.rule, severity: x.severity, message: x.message, fix: x.fixHint })), new Set(own.map((x) => x.code)));
  });
  rows.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.mark.localeCompare(b.mark, "en", { numeric: true }));
  const { codeBasis } = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(elements));
  return { limitSource: `${codeBasis}, the project's trap-to-vent table (plumbing.getCodeRules(ctx).venting)`, fixtures: rows, notChecked: NOT_CHECKED };
}
