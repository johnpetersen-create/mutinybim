/**
 * A rooftop unit with a hollow curb and two short ducts: `in-casing` runs into
 * the casing (a real clash) and `in-curb` runs in the curb's hollow (clear).
 * The unit is trimmed to its footprint by an intersection, a shape only the
 * solid geometry engine can give. Read as its feature boxes the hollow counts
 * as solid, so a process without the engine reports both.
 */
import { DEFAULT_SETTINGS, asRevision, exampleRooftopUnit, executeCommand, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";

function duct(idPrefix: string, elevationMm: number): Command {
  return {
    type: "route_run", idPrefix, levelId: "L1", domain: "duct", size: { shape: "rect", width: 150, height: 100 }, elevationMm,
    system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: -300, y: 0 }, { x: 300, y: 0 }],
  };
}

function trimmedUnit(): PartTypeDefinition {
  const unit = exampleRooftopUnit();
  const { model } = unit;
  if (!model || "schema" in model) throw new Error("expected the sketch example");
  return { ...unit, model: { ...model, features: [...model.features, { kind: "extrude", id: "trim", name: "Trim", operation: "intersect", sketch: "footprint", start: 0, end: 5000 }] } };
}

const UNIT = { type: "place_part", partId: "rtu", typeId: "rtu-type", partType: trimmedUnit(), levelId: "L1", position: { x: 0, y: 0 }, mark: "RTU-1" } as const satisfies Command;

/** Install the first-party add-ons first. */
export function hollowUnitModel(modelId: string, unit = true): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, ...(unit ? [UNIT] : []), duct("in-curb", 150), duct("in-casing", 860),
  ];
  return commands.reduce<ModelState>((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

/** Reports the hard clashes a script reads. */
export const READ_CLASHES = `import { defineScript, checks } from "@permitzip/bim-script";
export default defineScript({ kind: "report", reads: { all: true }, parameters: {}, run(ctx) {
  ctx.report("clashes", checks.clashReport(ctx, { onlyRules: ["clash-hard"], scope: "all" }));
} });
`;

/** Places the unit over the ducts, then reports the hard clashes: the model had no modeled part before it. */
export const PLACE_UNIT = `import { defineScript, checks } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
  ctx.edit(${JSON.stringify(UNIT)});
  ctx.report("clashes", checks.clashReport(ctx, { onlyRules: ["clash-hard"], scope: "all" }));
} });
`;

export interface ReadClash {
  readonly rule: string;
  readonly elementIds: readonly string[];
  readonly message: string;
}

/** Each hard clash as `rule: ids (shape read)`, sorted: what every process must agree on. */
export function hardClashes(report: unknown): string[] {
  const findings = (report as { readonly findings?: readonly ReadClash[] } | undefined)?.findings;
  if (!findings) throw new Error(`No findings in ${JSON.stringify(report)?.slice(0, 500)}`);
  return findings.filter((f) => f.rule === "clash-hard" || f.rule === "clash-outline")
    .map((f) => `${f.rule}: ${[...f.elementIds].sort().join(" ")} (${/^(?:Approximate|Measured on an outline box) \(([^)]*)\)/.exec(f.message)?.[1] ?? "exact"})`).sort();
}

export const ONE_ANSWER = ["clash-hard: in-casing-s1 rtu (mesh hulls)"];
/** What a process without the engine says when asked for `clash-hard`: more, marked as measured on boxes, under a rule of its own. */
export const WITHOUT_ENGINE = ["clash-outline: in-casing-s1 rtu (feature boxes)", "clash-outline: in-curb-s1 rtu (feature boxes)"];
