// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { elbowFrame, fittingBody, len3, lengthText, partLabelOf, runLabel, runNeighbours, runNodeElementId, shortestRunPath, straightPiece, sub3, unitSystemOf, type BimElement, type ModelState, type RunPoint, type RunSize } from "@permitzip/bim-kernel";
import { z } from "zod";

/**
 * `mech.dryer_exhaust_length`: the developed length of one designated clothes
 * dryer exhaust duct against the length its named basis allows.
 *
 * The limit and the fitting allowances belong to the basis (the dryer maker's
 * instructions, the adopted code or the power ventilator maker's
 * instructions), so there are none here: every one is given with its source.
 * Straight duct is measured between fitting faces, and a fitting's allowance
 * stands for its whole body, so no bend is counted twice.
 *
 * Anything missing or not covered leaves the route "unverified". What is
 * known can still put it over: the rest only adds length.
 */

const MM_PER_FT = 304.8;
const MM_PER_IN = 25.4;
const ANGLE_TOLERANCE_DEG = 0.5;
const SIZE_TOLERANCE_IN = 0.01;

const text = z.string().trim().min(1).max(300);
const id = z.string().min(1).max(200);
const feet = z.number().min(0).max(1000);
const elbow = {
  angle_deg: z.number().positive().max(180),
  construction: z.enum(["smooth", "mitered", "gored"]),
};

export const dryerExhaustInput = z
  .object({
    basis: z
      .object({
        kind: z.enum(["dryer_manufacturer", "adopted_code", "power_ventilator_manufacturer"]).describe("Whose length rule applies."),
        source: text.describe("The document and place the length comes from: the model's installation instructions and page, or the adopted code and section."),
        max_length_ft: z.number().positive().max(1000).optional().describe("The length that basis allows, before anything is taken off for fittings."),
        duct_diameter_in: z.number().positive().max(24).optional().describe("The duct diameter that length is for."),
        fitting_source: text.optional().describe("Where the fitting allowances come from. It can differ from source: an adopted code's table, when the maker gives none."),
        fittings: z
          .array(z.object({ ...elbow, radius_in: z.number().positive().max(120).optional().describe("Centerline radius the allowance is for. Left out: any radius."), allowance_ft: feet }).strict())
          .max(50)
          .default([])
          .describe("Length each elbow takes under this basis."),
        transition_counts: z.boolean().optional().describe("Whether the transition duct's length counts toward max_length_ft."),
        max_transition_ft: z.number().positive().max(100).optional().describe("The longest transition duct this basis, or its listing, allows."),
      })
      .strict(),
    route: z
      .object({
        start_id: id.describe("The dryer, or the first duct after the transition duct."),
        terminal_id: id.describe("The outlet terminal part, such as a dryer wall cap."),
        terminal_duct_ft: feet.optional().describe("Duct inside the terminal, from its collar to the outside, such as a cap's sleeve. 0 for none."),
        power_ventilator_id: id.optional().describe("The dryer exhaust power ventilator on this route."),
      })
      .strict()
      .optional()
      .describe("The route in the model. Name both ends. It is never searched for."),
    pieces: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("straight"), label: text, length_ft: feet }).strict(),
          z.object({ kind: z.literal("elbow"), label: text, ...elbow, radius_in: z.number().positive().max(120).optional() }).strict(),
        ]),
      )
      .max(100)
      .default([])
      .describe("The whole duct when there is no route, or duct the model leaves out. Don't repeat what the model has."),
    pieces_diameter_in: z.number().positive().max(24).optional().describe("Diameter of the duct in pieces."),
    transition_duct_ft: feet.optional().describe("Length of the transition duct between the dryer and the exhaust duct. 0 for none. Leave it out if it is modeled as flexible duct at the start of the route."),
  })
  .strict();

export type DryerExhaustInput = z.output<typeof dryerExhaustInput>;
type ElbowConstruction = z.output<typeof elbow.construction>;

export interface DryerExhaustPiece {
  readonly kind: "straight" | "elbow" | "transition_duct";
  readonly label: string;
  readonly elementId?: string;
  /** Measured or given length of straight or transition duct. An elbow has its centerline length, for information. */
  readonly lengthFt: number | null;
  /** What it adds to the developed length. Null: the basis has no allowance for it. */
  readonly countedFt: number | null;
  readonly angleDeg?: number;
  readonly construction?: ElbowConstruction;
  readonly radiusIn?: number;
}

export interface DryerExhaustResult {
  readonly status: "within_limit" | "over_limit" | "unverified";
  readonly pieces: readonly DryerExhaustPiece[];
  readonly straightFt: number;
  readonly fittingAllowanceFt: number;
  readonly transitionFt: number | null;
  /** Everything that could be counted. It is the developed length only when nothing is missing or unsupported. */
  readonly countedFt: number;
  readonly developedFt: number | null;
  readonly allowableFt: number | null;
  readonly missing: readonly string[];
  readonly unsupported: readonly string[];
}

interface Findings {
  readonly missing: string[];
  readonly unsupported: string[];
}
interface ModelRoute {
  readonly equipmentConfirmed: boolean;
  readonly pieces: DryerExhaustPiece[];
  readonly transitionMm: number | null;
  readonly sizes: readonly RunSize[];
}

/** Where a run touches the part it is linked to. */
function endAt(el: BimElement | undefined, partId: string): RunPoint | null {
  if (el?.kind === "run_segment") return el.links.start?.elementId === partId ? el.start : el.links.end?.elementId === partId ? el.end : null;
  if (el?.kind === "run_fitting") return el.ports.find((p) => p.link?.elementId === partId)?.position ?? null;
  return null;
}

const CONSTRUCTION: Readonly<Record<string, ElbowConstruction>> = { radius_elbow: "smooth", mitred_elbow: "mitered", gored_elbow: "gored" };

function readRoute(model: ModelState, input: DryerExhaustInput, out: Findings): ModelRoute | null {
  const route = input.route;
  if (!route) return null;
  const elements = model.elements;
  const units = unitSystemOf(model);
  const start = elements[route.start_id];
  const terminal = elements[route.terminal_id];
  const named = (el: BimElement | undefined, node: string): string =>
    el?.kind === "run_segment" || el?.kind === "run_fitting" ? `${runLabel(elements, el)} (${el.id})` : el?.kind === "part" ? `${partLabelOf(elements, el)} (${el.id})` : runNodeElementId(node);
  if (start?.kind !== "part" && start?.kind !== "run_segment") out.missing.push(`route.start_id: ${route.start_id} isn't a placed part or duct in this model`);
  if (terminal?.kind !== "part") out.missing.push(`route.terminal_id: ${route.terminal_id} isn't a placed part in this model, so the route has no outlet terminal`);
  if (route.terminal_duct_ft === undefined) out.missing.push("route.terminal_duct_ft");
  if ((start?.kind !== "part" && start?.kind !== "run_segment") || terminal?.kind !== "part") return null;
  if (route.start_id === route.terminal_id) {
    out.missing.push("a different start_id and terminal_id");
    return null;
  }
  const path = shortestRunPath(elements, route.start_id, route.terminal_id);
  if (!path) {
    out.missing.push(`a connected duct from ${route.start_id} to ${route.terminal_id}. Join the open ends`);
    return null;
  }

  const onPath = new Set(path);
  const ends = new Set([route.start_id, route.terminal_id]);
  const pieces: DryerExhaustPiece[] = [];
  const sizes: RunSize[] = [];
  let transitionMm: number | null = null;
  let rigidSeen = false;
  let equipmentConfirmed = true;
  const crossed = new Set<string>();
  for (const [i, node] of path.entries()) {
    const el = elements[runNodeElementId(node)];
    // A second way in or out is a shared duct, a loop, or a route that starts further back than start_id.
    for (const next of runNeighbours(elements, node, { acrossSystems: true })) {
      const other = elements[runNodeElementId(next)];
      if (onPath.has(next) || other?.kind === "load_point") continue;
      if (el?.kind === "part" && other?.id === el.id) {
        // A linked through connector is a continuation even when the part was named as an endpoint.
        if (ends.has(el.id) && runNeighbours(elements, next).some((n) => runNodeElementId(n) !== el.id)) {
          equipmentConfirmed = false;
          out.unsupported.push(`${named(el, node)} is in line with more duct. Name the two ends of the entire route.`);
        }
        continue;
      }
      const pastStart = i === 0 && el?.kind === "run_segment" && !el.branches.some((b) => b === next);
      // Starting partway along the duct can leave a power ventilator out of the path.
      if (pastStart) equipmentConfirmed = false;
      out.unsupported.push(
        pastStart
          ? `The duct goes on past the start to ${named(other, next)}. Start the route at the dryer, or at the first duct after its transition duct.`
          : `${named(other, next)} also joins this duct at ${named(el, node)}. This check covers one duct from one dryer that joins nothing else. The branch isn't counted.`,
      );
    }
    if (!el || ends.has(el.id) && el.kind === "part") continue;
    if (el.kind === "part") {
      if (crossed.has(el.id)) continue;
      crossed.add(el.id);
      if (el.id !== route.power_ventilator_id) {
        equipmentConfirmed = false;
        out.unsupported.push(`${named(el, node)} is in the duct. A fan needs the power ventilator maker's basis and its id in power_ventilator_id. Nothing else can be checked in line.`);
        continue;
      }
      const a = endAt(elements[runNodeElementId(path[i - 1] ?? "")], el.id);
      const b = endAt(elements[runNodeElementId(path.slice(i).find((n) => runNodeElementId(n) !== el.id) ?? "")], el.id);
      const mm = a && b ? len3(sub3(b, a)) : null;
      if (mm === null) out.unsupported.push(`The distance through ${named(el, node)} can't be measured. Join duct to both of its sides.`);
      pieces.push({ kind: "straight", label: `Through ${partLabelOf(elements, el)}`, elementId: el.id, lengthFt: mm === null ? null : mm / MM_PER_FT, countedFt: mm === null ? null : mm / MM_PER_FT });
      rigidSeen = true;
      continue;
    }
    if (el.kind !== "run_segment" && el.kind !== "run_fitting") continue;
    const system = elements[el.systemId];
    if (el.domain !== "duct" || system?.kind !== "mep_system" || system.systemKind !== "exhaust_air") out.unsupported.push(`${named(el, node)} isn't exhaust duct.`);
    if (el.kind === "run_segment") {
      const mm = straightPiece(elements, el).lengthMm;
      if (mm < -0.01) out.unsupported.push(`The fittings at the ends of ${named(el, node)} overlap by ${lengthText(-mm, units)}. Move them apart.`);
      const lengthFt = Math.max(0, mm) / MM_PER_FT;
      sizes.push(el.size);
      if (el.flex && !rigidSeen) {
        transitionMm = (transitionMm ?? 0) + Math.max(0, mm);
        continue;
      }
      if (el.flex) out.unsupported.push(`${named(el, node)} is flexible duct past the start of the route. Only the transition duct at the dryer can be flexible here.`);
      rigidSeen = true;
      pieces.push({ kind: "straight", label: runLabel(elements, el), elementId: el.id, lengthFt, countedFt: lengthFt });
      continue;
    }
    const body = fittingBody(elements, el);
    const frame = el.fittingType === "elbow" ? elbowFrame(el, elements) : null;
    const construction = body.family ? CONSTRUCTION[body.family.geometry] : undefined;
    rigidSeen = true;
    if (!frame || !construction) {
      out.unsupported.push(`${named(el, node)} is on the route. Only elbows have an allowance here${el.fittingType === "transition" ? ", and the duct can't change size" : ""}.`);
      continue;
    }
    sizes.push(...el.ports.map((p) => p.size));
    const radiusMm = construction === "mitered" ? null : (body.radiusMm ?? null);
    pieces.push({
      kind: "elbow", label: runLabel(elements, el), elementId: el.id, angleDeg: frame.turnDeg, construction, countedFt: null,
      lengthFt: (radiusMm === null ? Object.values(body.takeoffs).reduce((sum, t) => sum + t, 0) : radiusMm * frame.turnDeg * (Math.PI / 180)) / MM_PER_FT,
      ...(radiusMm === null ? {} : { radiusIn: radiusMm / MM_PER_IN }),
    });
  }
  if (!sizes.length) out.missing.push("a modeled duct with a known diameter between the two ends");
  if (route.power_ventilator_id !== undefined && !crossed.has(route.power_ventilator_id)) {
    equipmentConfirmed = false;
    out.missing.push(`route.power_ventilator_id: ${route.power_ventilator_id} isn't between the two ends`);
  }
  if (route.terminal_duct_ft) pieces.push({ kind: "straight", label: `Inside ${partLabelOf(elements, terminal)}`, elementId: terminal.id, lengthFt: route.terminal_duct_ft, countedFt: route.terminal_duct_ft });
  return { pieces, transitionMm, sizes, equipmentConfirmed };
}

const elbowText = (p: Pick<DryerExhaustPiece, "angleDeg" | "construction" | "radiusIn">): string =>
  `${round(p.angleDeg ?? 0, 1)}° ${p.construction} elbow${p.radiusIn === undefined ? "" : ` of ${round(p.radiusIn, 2)} in radius`}`;

/** The basis's own allowance for this elbow: one for its exact radius first, then one for any radius. */
function allowanceFor(p: DryerExhaustPiece, input: DryerExhaustInput, out: Findings): number | null {
  const rows = input.basis.fittings.filter((f) => f.construction === p.construction && Math.abs(f.angle_deg - (p.angleDeg ?? 0)) <= ANGLE_TOLERANCE_DEG);
  const radius = p.radiusIn;
  const exact = radius === undefined ? [] : rows.filter((f) => f.radius_in !== undefined && Math.abs(f.radius_in - radius) <= SIZE_TOLERANCE_IN);
  const found = exact.length ? exact : rows.filter((f) => f.radius_in === undefined);
  if (new Set(found.map((f) => f.allowance_ft)).size > 1) {
    out.missing.push(`one allowance for a ${elbowText(p)}: basis.fittings gives more than one`);
    return null;
  }
  if (found[0]) return found[0].allowance_ft;
  out.missing.push(`an allowance in basis.fittings for ${p.label}, a ${elbowText(p)}`);
  return null;
}

export function dryerExhaust(input: DryerExhaustInput, model: ModelState | null): DryerExhaustResult {
  const out: Findings = { missing: [], unsupported: [] };
  const { basis } = input;
  if (basis.max_length_ft === undefined) out.missing.push("basis.max_length_ft");
  if (basis.duct_diameter_in === undefined) out.missing.push("basis.duct_diameter_in");
  if (!input.route && !input.pieces.length) out.missing.push("the duct: a route in the model, or pieces");
  if (input.route && !model) out.missing.push("the model the route is in");

  const read = model ? readRoute(model, input, out) : null;
  const given = input.pieces.map((p): DryerExhaustPiece =>
    p.kind === "straight"
      ? { kind: "straight", label: p.label, lengthFt: p.length_ft, countedFt: p.length_ft }
      : { kind: "elbow", label: p.label, lengthFt: null, countedFt: null, angleDeg: p.angle_deg, construction: p.construction, ...(p.radius_in === undefined ? {} : { radiusIn: p.radius_in }) });
  const pieces = [...(read?.pieces ?? []), ...given].map((p) => (p.kind === "elbow" ? { ...p, countedFt: allowanceFor(p, input, out) } : p));
  if (pieces.some((p) => p.kind === "elbow" && p.countedFt !== null) && !basis.fitting_source) out.missing.push("basis.fitting_source");

  // A length for one size says nothing about another, so a wrong size can't be called over the limit either.
  const wanted = basis.duct_diameter_in;
  const diameters = (read?.sizes ?? []).map((s) => (s.shape === "round" ? s.diameter / MM_PER_IN : null));
  if (input.pieces.length) {
    if (input.pieces_diameter_in === undefined) out.missing.push("pieces_diameter_in");
    else diameters.push(input.pieces_diameter_in);
  }
  const wrongSize = wanted !== undefined && diameters.some((d) => d === null || Math.abs(d - wanted) > SIZE_TOLERANCE_IN);
  if (wrongSize) {
    const sizes = [...new Set(diameters.map((d) => (d === null ? "not round" : `${round(d, 2)} in`)))].join(", ");
    out.unsupported.push(`The basis is for ${wanted} in round duct and this duct is ${sizes}. Its length doesn't apply.`);
  }

  const powered = input.route?.power_ventilator_id !== undefined;
  const wrongBasis = powered !== (basis.kind === "power_ventilator_manufacturer") && !!input.route;
  if (wrongBasis) {
    out.unsupported.push(powered ? "This route has a power ventilator, so its length comes from the ventilator maker's instructions. Use the power_ventilator_manufacturer basis." : "The basis is a power ventilator's, and the route names none. Give power_ventilator_id.");
  }

  const modeled = read?.transitionMm ?? null;
  if (modeled !== null && input.transition_duct_ft !== undefined) out.missing.push("one transition duct length: the route already starts with flexible duct, so leave transition_duct_ft out");
  const transitionFt = modeled !== null ? modeled / MM_PER_FT : (input.transition_duct_ft ?? null);
  if (transitionFt === null) out.missing.push("transition_duct_ft");
  if (transitionFt && basis.transition_counts === undefined) out.missing.push("basis.transition_counts");
  if (transitionFt) pieces.unshift({ kind: "transition_duct", label: "Transition duct", lengthFt: transitionFt, countedFt: basis.transition_counts ? transitionFt : 0 });

  const sum = (kind: DryerExhaustPiece["kind"]): number => pieces.reduce((total, p) => total + (p.kind === kind ? (p.countedFt ?? 0) : 0), 0);
  const straightFt = sum("straight");
  const fittingAllowanceFt = sum("elbow");
  const countedFt = straightFt + fittingAllowanceFt + sum("transition_duct");
  const complete = !out.missing.some((m) => m !== "basis.max_length_ft") && !out.unsupported.length;
  // Never on rounded numbers. A billionth covers lengths converted from millimeters.
  const exceeds = (length: number, limit: number | undefined) => limit !== undefined && length > limit * (1 + 1e-9);
  // A known lower bound can exceed a valid limit even with missing fittings.
  // An unidentified through-part can change whose instructions govern both limits.
  const applicable = !wrongBasis && (!input.route || read?.equipmentConfirmed === true);
  const over = applicable && ((!wrongSize && exceeds(countedFt, basis.max_length_ft)) || exceeds(transitionFt ?? 0, basis.max_transition_ft));
  return {
    status: over ? "over_limit" : complete && basis.max_length_ft !== undefined ? "within_limit" : "unverified",
    pieces, straightFt, fittingAllowanceFt, transitionFt, countedFt,
    developedFt: complete ? countedFt : null,
    allowableFt: applicable ? basis.max_length_ft ?? null : null,
    missing: out.missing, unsupported: out.unsupported,
  };
}

const RESULT_WORDS: Readonly<Record<DryerExhaustResult["status"], string>> = { within_limit: "Within the limit", over_limit: "Over the limit", unverified: "Not verified" };
const BASIS_WORDS: Readonly<Record<DryerExhaustInput["basis"]["kind"], string>> = {
  dryer_manufacturer: "Dryer maker's instructions",
  adopted_code: "Adopted code",
  power_ventilator_manufacturer: "Power ventilator maker's instructions",
};
const MEASURED = methodCite("Measured duct", "straight duct between fitting faces. A fitting's allowance stands for its whole body");

export const dryerExhaustCalc = defineCalc({
  id: "mech.dryer_exhaust_length",
  version: "1.0.0",
  domain: "mechanical",
  title: "Clothes dryer exhaust duct length",
  summary:
    "Measures one clothes dryer exhaust duct, from the dryer or its transition duct to the outlet terminal you name, and compares its developed length with the length your basis allows: the dryer maker's instructions, the adopted code or a power ventilator maker's instructions. You give that length, the diameter it is for and each elbow's allowance with their source, because they differ. None is built in. Reports straight duct, elbow allowances and transition duct apart. A missing length, an elbow without an allowance, a branch, a size change or an unnamed fan gives `Not verified`. Doesn't check duct material, joints, supports, where the duct ends, makeup air or the dryer's airflow.",
  codeFamily: null,
  needsModel: true,
  modelKinds: ["run_segment", "run_fitting", "mep_system", "part", "part_type", "load_point", "service_catalog"],
  input: dryerExhaustInput,
  example: {
    basis: { kind: "dryer_manufacturer", source: "Example only: installation instructions, exhaust length table", max_length_ft: 40, duct_diameter_in: 4, fitting_source: "Example only: the same table", fittings: [{ angle_deg: 90, construction: "smooth", allowance_ft: 6 }] },
    pieces: [{ kind: "straight", label: "Riser", length_ft: 8 }, { kind: "elbow", label: "Turn at ceiling", angle_deg: 90, construction: "smooth" }, { kind: "straight", label: "To wall cap", length_ft: 14 }],
    pieces_diameter_in: 4,
    transition_duct_ft: 0,
  },
  run: (input, ctx) => {
    const r = dryerExhaust(input, ctx.model ?? null);
    const basis: Citation = methodCite(BASIS_WORDS[input.basis.kind], input.basis.source, "as given, not checked against the document");
    const fittings: Citation = methodCite("Fitting allowances", input.basis.fitting_source ?? "source not given", "as given, not checked against the document");
    const units = ctx.model ? unitSystemOf(ctx.model) : undefined;
    const length = (feet: number, rounding?: "up" | "down") => lengthText(feet * MM_PER_FT, units, rounding && { round: rounding });
    const value = (key: string, label: string, v: number | null, unit: CalcValue["unit"], cite: readonly Citation[]): CalcValue => ({ key, label, value: v === null ? null : round(v, 4), unit, cite: [...cite] });
    const used = r.developedFt === null || r.allowableFt === null ? null : r.developedFt / r.allowableFt;
    const elbows = r.pieces.filter((p) => p.kind === "elbow");
    const values: CalcValue[] = [
      value("straight_ft", "Straight duct", r.straightFt, "ft", [MEASURED]),
      value("elbows", "Elbows", elbows.length, null, [MEASURED]),
      value("fitting_allowance_ft", "Elbow allowances", elbows.some((p) => p.countedFt === null) ? null : r.fittingAllowanceFt, "ft", [fittings]),
      value("transition_duct_ft", input.basis.transition_counts ? "Transition duct, counted" : "Transition duct, not counted", r.transitionFt, "ft", [basis]),
      value("developed_ft", "Developed length", r.developedFt, "ft", [MEASURED, fittings]),
      value("allowable_ft", "Allowed length", r.allowableFt, "ft", [basis]),
      value("utilization_pct", "Length used", used === null ? null : used * 100, "pct", [basis]),
      { key: "result", label: "Result", value: RESULT_WORDS[r.status], unit: null, cite: [basis] },
    ];
    const steps: CalcStep[] = r.pieces.map((p) => ({
      label: p.label,
      detail:
        p.kind === "elbow" ? `${elbowText(p)}: ${p.countedFt === null ? "no allowance given" : `${length(p.countedFt)} allowance`}`
          : p.kind === "transition_duct" ? `${length(p.lengthFt ?? 0)}, ${input.basis.transition_counts === undefined ? "the basis doesn't say if it counts" : p.countedFt ? "counted" : "not counted by this basis"}`
            : p.lengthFt === null ? "not measured" : length(p.lengthFt),
      cite: [p.kind === "elbow" ? fittings : p.kind === "transition_duct" ? basis : MEASURED],
    }));
    steps.push({ label: "Developed length", detail: `${length(r.countedFt)} ${r.developedFt === null ? "counted so far" : "developed"}, ${r.allowableFt === null ? "allowed length not given" : `${length(r.allowableFt)} allowed`}: ${RESULT_WORDS[r.status].toLowerCase()}`, cite: [basis] });
    const issues: CalcIssue[] = [];
    const maxTransition = input.basis.max_transition_ft;
    if (r.status === "over_limit" && r.transitionFt && maxTransition !== undefined && r.transitionFt > maxTransition * (1 + 1e-9)) {
      issues.push({ severity: "error", message: `The transition duct is ${length(r.transitionFt, "up")} and its limit is ${length(maxTransition, "down")}. Move the dryer closer to the exhaust duct.`, cite: [basis] });
    }
    if (r.status === "over_limit" && r.allowableFt !== null && r.countedFt > r.allowableFt * (1 + 1e-9)) {
      issues.push({ severity: "error", message: `This duct is ${r.developedFt === null ? "at least " : ""}${length(r.countedFt, "up")} long by its basis, and ${length(r.allowableFt, "down")} is allowed. Shorten it or take out elbows.`, cite: [basis] });
    }
    if (r.missing.length) issues.push({ severity: "error", message: `${r.developedFt === null ? "Not verified. " : ""}Still to give: ${r.missing.join("; ")}.`, cite: [basis] });
    for (const message of r.unsupported) issues.push({ severity: "error", message, cite: [basis] });
    if (r.transitionFt && maxTransition === undefined) issues.push({ severity: "warning", message: "The transition duct's own limit wasn't given, so its length isn't checked. Compare it with its listing and the basis.", cite: [basis] });
    return { values, steps, issues, detail: r };
  },
});
