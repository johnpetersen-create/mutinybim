/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { straightBarMat } from "@permitzip/bim-pack-structural";
import { evaluateClashReport, units, type RawClashReportOptions } from "../src";

installFirstPartyAddOns();

const IN = 25.4;
const FT = 12 * IN;
type Solid = PartTypeDefinition["geometry"][number];
const rod = (axis: "x" | "y" | "z", lengthIn: number, radiusIn = 0.5): Solid => ({ kind: "cylinder", center: [0, 0, 0], radius: radiusIn * IN, height: lengthIn * IN, axis }) as unknown as Solid;
const box = (x: number, y: number, z: number): Solid => ({ kind: "box", center: [0, 0, 0], size: [x * IN, y * IN, z * IN] }) as unknown as Solid;

let model: ModelState;
beforeEach(() => {
  model = { modelId: "structural-parts", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
});

function ok(...commands: Command[]): void {
  withUpgradePolicy(() => true, () => {
    for (const command of commands) {
      const done = executeCommand(model, command);
      if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
      model = done.model;
    }
  });
}

interface At { readonly x?: number; readonly y?: number; readonly z?: number; readonly turn?: number; readonly classId?: string | null }

/** A placed part, inches from the origin, classed as structure unless `classId` is null. */
function place(id: string, solid: Solid, { x = 0, y = 0, z = 48, turn = 0, classId = "struct.framing_part" }: At = {}): void {
  ok({
    type: "place_part", partId: id, typeId: `type-${id}`, levelId: "L1", mark: id, position: { x: x * IN, y: y * IN }, offsetMm: z * IN, rotationDeg: turn,
    partType: {
      familyName: id, typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [solid],
      symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    },
  } as unknown as Command);
  if (classId) ok({ type: "set_element_class", elementIds: [id], classId } as Command);
}

const RULE = "structural-part-clash";
const report = (options: RawClashReportOptions = {}) => evaluateClashReport(model, { types: ["structural_parts"], detail: "full", maxFindings: 100, ...options });
const found = (options: RawClashReportOptions = {}) => (report(options).findings ?? []).map((f) => ({ rule: f.rule, severity: f.severity, ids: [...f.elementIds].sort().join(" ") }));
const bars = (over: Partial<Parameters<typeof straightBarMat>[1]> = {}, prefix = "bar") => straightBarMat("L1", {
  at: { x: units.mm(0), y: units.mm(0) }, xLength: units.mm(64 * IN), yLength: units.mm(64 * IN), xCount: 2, yCount: 2,
  spacing: units.mm(14 * IN), diameter: units.mm(IN / 2), lower: "x", bottomCenter: units.mm(-24 * IN), clearGap: units.mm(0), mark: "M", ...over,
}, (suffix) => `${prefix}-${suffix}`);
const footing = (id: string, widthMm = 6 * FT, thicknessMm: number | null = 24 * IN): Command => ({
  type: "create_element", elementId: id, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
  placement: { kind: "point", position: { x: 0, y: 0 } }, baseOffsetMm: 0, size: { widthMm, depthMm: widthMm }, values: { mark: id, ...(thicknessMm === null ? {} : { "struct.footing_thickness_mm": thicknessMm }) },
}) as Command;

describe("structural parts against each other (#386)", () => {
  it("finds a tendon crossing a tie rod once, whichever comes first, and the ordinary checks still leave it out", () => {
    place("tendon", rod("x", 120));
    place("a-rod", rod("z", 60));
    expect(found()).toEqual([{ rule: RULE, severity: "error", ids: "a-rod tendon" }]);
    expect(evaluateClashReport(model).by_rule[RULE]).toBeUndefined();
    expect(evaluateClashReport(model, { types: ["hard", "self", "structure"] }).total).toBe(0);
    for (const id of ["tendon", "a-rod"]) expect(found({ ids: [id], involving: true })).toHaveLength(1);
    expect(evaluateClashReport(model, { onlyRules: [RULE] }).by_rule).toEqual({ [RULE]: 1 });
  });

  it("is quiet when the solids are clear, though their boxes overlap", () => {
    // Two round rods at 45 degrees, 3 in. apart square to their length: one box covers the other's middle.
    place("a", rod("x", 120), { turn: 45 });
    place("b", rod("x", 120), { turn: 45, x: 3 });
    place("c", rod("x", 120), { z: 60 });
    expect(found()).toEqual([]);
  });

  it("measures a turned part where it stands", () => {
    place("plate", box(24, 1, 12));
    place("rod", rod("z", 60), { x: 8, y: 8 });
    expect(found()).toEqual([]);
    ok({ type: "delete_elements", ids: ["plate"] } as Command);
    place("plate2", box(24, 1, 12), { turn: 45 });
    expect(found()).toEqual([{ rule: RULE, severity: "error", ids: "plate2 rod" }]);
  });

  it("reads touching as contact, and a set tolerance as the limit", () => {
    place("a", box(12, 12, 1));
    place("b", box(12, 12, 1), { z: 49 });
    expect(found()).toEqual([]);
    place("c", box(12, 12, 1), { z: 49.75 });
    expect(found()).toEqual([{ rule: RULE, severity: "error", ids: "b c" }]);
    expect(found({ ruleParams: { [RULE]: { contact_in: 0.3 } } })).toEqual([]);
  });

  it("excuses no pair for sharing a group", () => {
    place("a", rod("x", 60));
    place("b", rod("y", 60));
    ok({ type: "create_group", groupId: "g", name: "Tie-down 1", defaultVisibility: "show" } as Command, { type: "assign_elements_to_group", ids: ["a", "b"], groupId: "g" } as Command);
    expect(found()).toHaveLength(1);
  });

  it("leaves alone two pieces that are never there together", () => {
    place("a", rod("x", 60));
    place("b", rod("y", 60));
    for (const phaseId of ["p-1", "p-2"]) ok({ type: "create_phase", phaseId, name: phaseId });
    ok({ type: "set_element_phases", ids: ["a"], phaseCreated: "p-1", phaseDemolished: "p-2" }, { type: "set_element_phases", ids: ["b"], phaseCreated: "p-2" });
    expect(found()).toEqual([]);
    ok({ type: "set_element_phases", ids: ["b"], phaseCreated: "p-1" });
    expect(found()).toHaveLength(1);
  });

  it("leaves alone two pieces the model joins", () => {
    place("a", rod("x", 60));
    place("b", rod("y", 60));
    expect(found()).toHaveLength(1);
    const [a, b] = [model.elements["a"], model.elements["b"]];
    if (a?.kind !== "part" || b?.kind !== "part") throw new Error("no parts");
    model = { ...model, elements: { ...model.elements, a: { ...a, links: { P: { elementId: b.id, port: "P" } } }, b: { ...b, links: { P: { elementId: a.id, port: "P" } } } } };
    expect(found()).toEqual([]);
  });

  it("leaves a cage in the host it names, reports what comes out, and still reports anything else through it", () => {
    place("pier", box(24, 24, 48));
    place("cage", box(18, 18, 40));
    expect(found()).toEqual([{ rule: RULE, severity: "error", ids: "cage pier" }]);
    ok({ type: "set_cast_in", partIds: ["cage"], hostId: "pier" });
    expect(found()).toEqual([]);
    expect(found({ onlyRules: [RULE] })).toEqual([]);
    place("sleeve", rod("x", 60));
    expect(found().map((f) => f.ids).sort()).toEqual(["cage sleeve", "pier sleeve"]);
    ok({ type: "move_elements", ids: ["cage"], delta: { x: 6 * IN, y: 0 } });
    expect(found().filter((f) => f.ids === "cage pier")).toEqual([{ rule: "cast-in-host", severity: "error", ids: "cage pier" }]);
    // With the containment rule left out, the pair is this rule's again: it is never dropped.
    expect(found({ skipRules: ["cast-in-host"] }).filter((f) => f.ids === "cage pier")).toMatchObject([{ rule: RULE }]);
  });

  it("checks a part against a column and a footing, and leaves a part of another trade to the clash check", () => {
    ok(footing("F1"));
    place("anchor", rod("z", 12), { z: -6 });
    expect(found()).toEqual([{ rule: RULE, severity: "error", ids: "F1 anchor" }]);
    ok({ type: "set_cast_in", partIds: ["anchor"], hostId: "F1" });
    expect(found()).toEqual([]);
    place("duct-box", box(12, 12, 12), { z: 48, classId: null });
    place("strut", rod("x", 60));
    expect(found()).toEqual([]);
    expect(evaluateClashReport(model, { types: ["hard"] }).by_rule).toEqual({ "clash-hard": 1 });
  });
});

describe("structural check coverage", () => {
  it("states the assumed depth when a rod crosses a pad without a stated thickness", () => {
    ok(footing("pad", 6 * FT, null));
    place("rod", rod("x", 120), { z: -8 });
    const hit = report();
    expect(hit.total).toBe(1);
    expect(hit.findings?.[0]?.message).toMatch(/depth assumed at 18 in\.; no thickness stated/);
    expect(hit.not_checked).toMatchObject([{ type: "structural_parts", rule: RULE, elementIds: ["pad"] }]);
  });

  it("keeps the missing thickness visible even below the assumed pad", () => {
    ok(footing("pad", 6 * FT, null));
    place("rod", rod("x", 120), { z: -20 });
    const deep = report();
    expect(deep.total).toBe(0);
    expect(deep.not_checked).toMatchObject([{ type: "structural_parts", rule: RULE, elementIds: ["pad"] }]);
    expect(evaluateClashReport(model, { onlyRules: [RULE] }).not_checked).toEqual(deep.not_checked);
    expect(report({ skipRules: [RULE] }).not_checked).toBeUndefined();
    expect(report({ types: ["hard", "structural_parts"] }).not_checked).toMatchObject([{ rule: "clash-hard", count: 1 }]);
  });

  it("discloses a stored rule exclusion instead of counting a crossing as resolved", () => {
    place("a", rod("x", 120));
    place("b", rod("z", 60));
    expect(found()).toHaveLength(1);
    const before = model;
    ok({ type: "save_catalog_entry", entry: { type: "lint_settings", name: "Project", rules: { [RULE]: { enabled: false, note: "Separate review" } } } });
    const after = evaluateClashReport(model, { types: ["structural_parts"], scope: "all", compare: true }, [], before);
    expect(after.total).toBe(0);
    expect(after.turned_off).toMatchObject([{ rule: RULE, setBy: "project", note: "Separate review" }]);
    expect(after.changes).toBeUndefined();
    expect(after.warning).toContain("structural-part-clash did not run");
    expect(evaluateClashReport(model).turned_off).toBeUndefined();
  });
});

describe("native reinforcing bars (#386)", () => {
  it("lets the two layers of a mat touch, and finds a bar through another", () => {
    ok(...bars());
    expect(found()).toEqual([]);
    ok(...bars({ xCount: 1, yCount: 1, lower: "y" }, "crossed"));
    expect(found().some((f) => /bar-\S+ crossed-/.test(f.ids) && f.severity === "error")).toBe(true);
  });

  it("finds a tendon through a bar, and says the bars weren't read against their concrete", () => {
    ok(footing("F1"), ...bars());
    place("tendon", rod("z", 40), { x: 0, y: 7, z: -24 });
    const errors = found().filter((f) => f.severity === "error").map((f) => f.ids);
    expect(errors).toContain("F1 tendon");
    expect(errors.filter((ids) => ids.includes("bar-")).length).toBeGreaterThan(0);
    expect(errors.some((ids) => ids.includes("bar-") && ids.includes("F1"))).toBe(false);
    expect(report().not_checked).toEqual(expect.arrayContaining([expect.objectContaining({ rule: RULE, count: 4, message: expect.stringContaining("can't say what it is cast into") })]));
  });

  it("asks a person to look at a bar wholly inside a structural part, since it can't name one", () => {
    ok(...bars({ xLength: units.mm(20 * IN), yLength: units.mm(20 * IN), xCount: 1, yCount: 1 }));
    place("pier", box(36, 36, 36), { z: -24 });
    expect(found().map((f) => f.severity)).toEqual(["info", "info"]);
    ok({ type: "move_elements", ids: ["pier"], delta: { x: 20 * IN, y: 0 } });
    expect(found().some((f) => f.severity === "error")).toBe(true);
  });
});

it("counts a part whose shape can't be measured as not checked, never as clear", () => {
  place("rod", rod("x", 60));
  place("shapeless", rod("y", 60));
  const type = model.elements["type-shapeless"];
  if (type?.kind !== "part_type") throw new Error("No type");
  // A catalog model whose shape never arrived.
  model = { ...model, elements: { ...model.elements, [type.id]: { ...type, definition: { ...type.definition, geometry: [] } } } };
  const [finding] = report().findings ?? [];
  expect(finding).toMatchObject({ rule: RULE, elementIds: ["shapeless"], message: expect.stringMatching(/not checked against other structure/) });
});

it("says a native tendon was not checked", () => {
  place("rod", rod("x", 60));
  model = { ...model, elements: { ...model.elements, t1: { id: "t1", kind: "bridge.tendon", levelId: "L1", classId: "bridge.tendon", values: {} } as unknown as (typeof model.elements)[string] } };
  expect(report().not_checked).toMatchObject([{ rule: RULE, count: 1, elementIds: ["t1"], message: expect.stringContaining("no solid this check can read") }]);
});
