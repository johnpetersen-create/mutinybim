/**
 * @jest-environment node
 *
 * Showcase P-109: the door clearance check on the Showcase model itself. The drain stack in front of the exterior
 * entry door is an error, the sink in the interior door's swing a warning, and the pipe above the head and the sink
 * beside the door are clear. The sheet's note says what the check reports; this holds the note to the model.
 */
import { buildViewScene, componentPlanOutline, executeCommand, scheduleV2Paper, validateModel, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { DOOR_CLEARANCE_RULE, DOOR_CLEARANCE_RULES, DOOR_LANDING_SIDE_RULE, EXTERIOR_DOOR_LANDING_RULE } from "@permitzip/bim-pack-architecture";
import { installFirstPartyAddOns } from "../src";
import { createShowcaseDemoModel } from "../src/seed";
import { DOOR_CLEARANCE_ENTRY, DOOR_CLEARANCE_GROUP, DOOR_CLEARANCE_HARDWARE_TYPE, DOOR_CLEARANCE_IDS, DOOR_CLEARANCE_INTERIOR, DOOR_CLEARANCE_SHEET, DOOR_CLEARANCE_CABINET_TYPE, DOOR_CLEARANCE_SYSTEM, DOOR_CLEARANCE_VIEW } from "../src/seed/showcase-door-clearance";

describe("Showcase P-109: pipes and fixtures in front of doors", () => {
  let m: ModelState;
  let found: Finding[];
  let all: Finding[];
  beforeAll(() => {
    installFirstPartyAddOns();
    m = createShowcaseDemoModel();
    const engine = new LintEngine();
    engine.build(m);
    all = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } });
    found = all.filter((f) => DOOR_CLEARANCE_RULES.includes(f.rule));
  });
  const on = (id: string) => found.filter((f) => f.elementIds.includes(id));
  const involvesWall = (f: Finding) => f.elementIds.some((id) => m.elements[id]?.kind === "wall");

  it("keeps the entry door's footing and bars out of every schedule and takeoff", () => {
    const parts: string[] = [DOOR_CLEARANCE_IDS.footing, ...DOOR_CLEARANCE_IDS.bars];
    for (const id of parts) expect(m.elements[id]).toMatchObject({ groupId: DOOR_CLEARANCE_GROUP });
    const listed = Object.values(m.elements).flatMap((v) => {
      if (v.kind !== "view" || !v.props?.scheduleV2) return [];
      const paper = JSON.stringify(scheduleV2Paper(m, v.props.scheduleV2));
      return parts.filter((id) => paper.includes(`"${id}"`)).map((id) => `${v.id}: ${id}`);
    });
    expect(listed).toEqual([]);
  });

  it("reports the drain stack in the exterior entry door's landing as an error, citing the 2021 IBC the Showcase records as its building code", () => {
    const stack = on(DOOR_CLEARANCE_IDS.stack);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toMatchObject({ rule: EXTERIOR_DOOR_LANDING_RULE, severity: "error" });
    expect(stack[0]!.elementIds).toContain(DOOR_CLEARANCE_ENTRY);
    expect(stack[0]!.message).toMatch(/^Door P109-1 \(exterior\): .* is in its leaf swing and landing below the head \(clear floor: 2021 IBC 1010\.1\.5\/VCC 44 in\.\)$/);
    // No hard clash with the door or its wall: the gap this check closes.
    expect(all.filter((f) => f.rule === "clash-hard" && f.elementIds.includes(DOOR_CLEARANCE_IDS.stack))).toEqual([]);
  });

  it("reports the beam in the opposite landing as a separate exterior error", () => {
    // Try a beam on a copy of P-109 so this clearance case adds no framing to the building's gravity model.
    const entry = m.elements[DOOR_CLEARANCE_ENTRY];
    if (entry?.kind !== "opening") throw new Error("Missing P-109 entry");
    const { x, y } = entry.position;
    const beam = "trial-low-beam";
    const trial = withUpgradePolicy(() => true, () => executeCommand(m, {
      type: "create_element", elementId: beam, levelId: "L1", kind: "beam", classId: "struct.beam",
      placement: { kind: "line", start: { x: x - 914, y: y - 533 }, end: { x: x + 914, y: y - 533 } },
      baseOffsetMm: 914, size: { widthMm: 102, depthMm: 102 },
    }));
    if (!trial.ok) throw new Error(trial.error.message);
    const engine = new LintEngine();
    engine.build(trial.model);
    const hits = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES });
    expect(m.elements[beam]).toBeUndefined();
    expect(hits.filter(f => f.elementIds.includes(beam))).toEqual([expect.objectContaining({
      rule: EXTERIOR_DOOR_LANDING_RULE, severity: "error",
      elementIds: expect.arrayContaining([DOOR_CLEARANCE_ENTRY, beam]),
      message: expect.stringContaining("is in its landing below the head"),
    })]);
  });

  it("reports the sink in the interior door's leaf swing as a warning", () => {
    const sink = on(DOOR_CLEARANCE_IDS.sinkInSwing);
    expect(sink).toHaveLength(1);
    expect(sink[0]).toMatchObject({ rule: DOOR_CLEARANCE_RULE, severity: "warning" });
    expect(sink[0]!.elementIds).toContain(DOOR_CLEARANCE_INTERIOR);
    expect(sink[0]!.message).toMatch(/Door P109-2: ".*P109-C2" is in its leaf swing and landing below the head/);
  });

  it("warns on the rolling door's obstructed approach without implicating any game stands", () => {
    const { shutter, cabinetInApproach } = DOOR_CLEARANCE_IDS;
    expect(on(shutter)).toEqual([expect.objectContaining({
      rule: DOOR_CLEARANCE_RULE, severity: "warning",
      elementIds: expect.arrayContaining([shutter, cabinetInApproach]),
      message: expect.stringContaining("60 in. rolling door approach"),
    })]);
  });

  // What the check finds in the rest of the Showcase on its first run: real items in door landings (two
  // disconnects hung in a doorway, a server rack, a table, vanity corners, a bollard). A ratchet: this list may only shrink
  // as the Showcase is fixed. A new entry is a new obstruction (or a regression in the rule).
  const KNOWN: readonly (readonly [string, string])[] = [
    ["d-102", "sd-1e"], ["d-102", "sd-2d"], ["d-103", "vanity-l1"], ["d-106", "tbl-studio-4"],
    ["d-203", "vanity-l2"], ["d-dh-103", "site-bol-4"], ["d-dh-106", "dc-rack-dh2-F1"],
  ];
  it("finds the core wall shown at D105 on A-1099 and no other wall obstructions", () => {
    // The 203 mm core wall reaches 9.5 mm into the landing at the left jamb.
    const walls = found.filter(involvesWall);
    expect(walls).toEqual([expect.objectContaining({
      rule: DOOR_CLEARANCE_RULE, severity: "warning", elementIds: ["d-105", "w-l1-core"],
      message: expect.stringContaining("landing below the head"),
    })]);
  });

  it("reports A-1175's panel left in the new door as a real obstruction", () => {
    expect(on("a1175-door")).toEqual([expect.objectContaining({
      rule: DOOR_CLEARANCE_RULE, severity: "warning", elementIds: ["a1175-door", "a1175-e2"],
      message: expect.stringContaining('Door A1175-D1: "E-2" is in its leaf swing and landing below the head'),
    })]);
    expect(on("a1175-e1")).toEqual([]);
    expect(on("a1175-e3")).toEqual([]);
  });

  it("reports nothing else on the Showcase beyond the known obstructions", () => {
    const others = found.filter((f) => !/P109-/.test(f.message) && !f.elementIds.includes("a1175-door") && !involvesWall(f)).map((f) => [...f.elementIds].sort().join(" + "));
    const known = KNOWN.map((pair) => [...pair].sort().join(" + "));
    expect(others.filter((pair) => !known.includes(pair))).toEqual([]);
    // Wall-mounted items allowed as protruding objects (a dimmer beside D201) and a wall light above 80 in. are not among them.
    expect(on("site-cr-1")).toEqual([]); // The low curb ramp in front of D107 is not a rack.
    expect(found.some((f) => f.elementIds.includes("sw-e1") || f.elementIds.includes("lt-dh-ext-3"))).toBe(false);
  });

  it("only notes the steel channel beside the entry door, until it runs into the door's width", () => {
    expect(on(DOOR_CLEARANCE_IDS.sill)).toEqual([expect.objectContaining({ rule: DOOR_LANDING_SIDE_RULE, severity: "info", message: expect.stringMatching(/^Door P109-1 \(exterior\): .* stands 0'-2" outside the door's width, beside its landing$/) })]);
    const sill = m.elements[DOOR_CLEARANCE_IDS.sill];
    if (sill?.kind !== "part") throw new Error("Missing the P-109 channel");
    const engine = new LintEngine();
    engine.build({ ...m, elements: { ...m.elements, [sill.id]: { ...sill, position: { ...sill.position, x: sill.position.x - 152 } } } });
    const hits = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES }).filter((f) => f.elementIds.includes(sill.id));
    expect(hits).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE, severity: "error" })]);
  });

  it("leaves the pipe above the head and the sink beside the door alone", () => {
    expect(on(DOOR_CLEARANCE_IDS.overhead)).toEqual([]);
    expect(on(DOOR_CLEARANCE_IDS.sinkBeside)).toEqual([]);
  });

  it("leaves the entry door's own frame and levers alone only while the model says they are the door's", () => {
    // No clash with the wall either: both checks read the same statement.
    expect(all.filter((f) => f.elementIds.includes(DOOR_CLEARANCE_IDS.hardware))).toEqual([]);
    const type = m.elements[DOOR_CLEARANCE_HARDWARE_TYPE];
    if (type?.kind !== "part_type") throw new Error("Missing the P-109 hardware type");
    // From the inside face of the 6 in. wall: one lever stands wholly on each side of it.
    const across = type.definition.geometry.flatMap((g) => (g.kind === "box" ? [[Number(g.center[1]) - Number(g.size[1]) / 2, Number(g.center[1]) + Number(g.size[1]) / 2] as const] : []));
    expect(across.filter(([lo]) => lo >= -0.01)).toHaveLength(1);
    expect(across.filter(([, hi]) => hi <= -152.39)).toHaveLength(1);
    const undeclared = { ...m, elements: { ...m.elements, [type.id]: { ...type, definition: { ...type.definition, typeValues: { ...type.definition.typeValues, opening_accessory: false } } } } };
    const engine = new LintEngine();
    engine.build(undeclared);
    const hits = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES }).filter((f) => f.elementIds.includes(DOOR_CLEARANCE_IDS.hardware));
    expect(hits).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE, elementIds: expect.arrayContaining([DOOR_CLEARANCE_ENTRY]) })]);
  });

  it("leaves the footing and bars under the entry door alone, and names a bar that stands up through the floor", () => {
    const { bars, footing } = DOOR_CLEARANCE_IDS;
    expect([footing, ...bars].flatMap(on)).toEqual([]);
    expect(all.filter((f) => f.rule.startsWith("clash") && f.elementIds.some((id) => id === footing || bars.includes(id as never)))).toEqual([]);
    const bar = m.elements[bars[0]];
    if (bar?.kind !== "component" || bar.placement?.kind !== "point") throw new Error("Missing a P-109 bar");
    const engine = new LintEngine();
    engine.build({ ...m, elements: { ...m.elements, [bar.id]: { ...bar, placement: { ...bar.placement, offsetMm: 150 } } } });
    const hits = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: DOOR_CLEARANCE_RULES }).filter((f) => f.elementIds.includes(bar.id));
    expect(hits).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE, message: expect.stringContaining('"Rebar P109-F1-X1" is in its') })]);
  });

  it("draws all three cabinets on the plan and tags them by mark", () => {
    const { scene } = buildViewScene(m, DOOR_CLEARANCE_VIEW);
    const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    for (const [id, mark] of [[DOOR_CLEARANCE_IDS.sinkBeside, "P109-C1"], [DOOR_CLEARANCE_IDS.sinkInSwing, "P109-C2"], [DOOR_CLEARANCE_IDS.cabinetInApproach, "P109-C3"]] as const) {
      // A part with a body, so the IFC export writes one and the check reads its height; no fixture schedule lists it.
      expect(m.elements[id]).toMatchObject({ kind: "part", mark, typeId: DOOR_CLEARANCE_CABINET_TYPE });
      expect(texts.some((t) => t.includes(mark))).toBe(true);
    }
  });

  it("rotates the footprint about the component insertion point", () => {
    const corners = componentPlanOutline({ position: { x: 10, y: 20 }, size: { x: 8, y: 2 }, rotationDeg: 90 });
    expect(corners.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[11, 16], [11, 24], [9, 24], [9, 16]]);
  });

  it("puts the plan and its note on sheet P-109, and the demo adds no model problems", () => {
    const sheet = m.elements[DOOR_CLEARANCE_SHEET];
    expect(sheet).toMatchObject({ kind: "sheet", number: "P-109" });
    const viewports = Object.values(m.elements).filter((e) => e.kind === "viewport" && (e as { sheetId?: string }).sheetId === DOOR_CLEARANCE_SHEET);
    expect(viewports.map((v) => (v as { viewId?: string }).viewId)).toEqual([DOOR_CLEARANCE_VIEW]);
    // The demo stack keeps out of the P-102 DWV riser and isometric, and has its base cleanout (no plumbing finding of its own).
    for (const id of ["view-plumb-riser-dwv", "view-plumb-iso"]) {
      const view = m.elements[id];
      if (view?.kind === "view") expect(view.props?.diagram?.hints?.hidden).toContain(DOOR_CLEARANCE_SYSTEM);
    }
    expect(all.filter((f) => f.rule === "cleanout-required-missing" && f.elementIds.includes(DOOR_CLEARANCE_SYSTEM))).toEqual([]);
    const issues = validateModel(m).filter((i) => i.elementIds?.some((id) => String(id).startsWith("p109-")));
    expect(issues).toEqual([]);
  });
});
