/**
 * @jest-environment node
 *
 * Showcase A-1109: a gable roof hosts openings for two ducts, an L-shaped chase
 * for two more, a hatch and a skylight across its ridge. Each duct and curb comes up through its opening,
 * so the clash check is quiet; close the openings and it names all six.
 */
import { asElementId, buildViewScene, executeCommand, measureElement, modelToPaper, paperTextWidth, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, elementShape, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";
import { installFirstPartyAddOns } from "../src";
import { ROOF_LEAN_TO, ROOF_OPENINGS, ROOF_OPENINGS_CHASE, roofOpeningsEnergy, roofOpeningsRoom, ROOF_OPENINGS_DUCTS, ROOF_OPENINGS_IDS, ROOF_OPENINGS_SHEET, ROOF_OPENINGS_VIEWS } from "../src/seed/showcase-roof-openings";

const { roof, hatch, skylight } = ROOF_OPENINGS_IDS;
const DUCTS = Object.values(ROOF_OPENINGS_DUCTS).map((id) => `${id}-s1`);
const THROUGH = [...DUCTS, hatch, skylight];

function clashes(m: ModelState, host: string = roof, ids: readonly string[] = [roof, ...THROUGH]): string[] {
  const engine = new LintEngine();
  engine.build(m);
  return engine
    .check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" }, onlyRules: ["clash-hard", "clash-soft"], ids })
    .filter((f) => f.elementIds.includes(host))
    .flatMap((f) => f.elementIds.filter((id) => id !== host))
    .sort();
}

/** The same roof with no openings. */
function closeOpenings(m: ModelState, id: string): ModelState {
  const el = m.elements[id] as unknown as { readonly outline: readonly { readonly x: number; readonly y: number }[]; readonly levelId: string; readonly baseOffsetMm?: number };
  const closed = executeCommand(m, { type: "set_element_placement", elementId: id, placement: { kind: "area", levelId: el.levelId, vertical: "bottom", offsetMm: el.baseOffsetMm ?? 0, outline: el.outline, holes: [] } } as unknown as Command);
  if (!closed.ok) throw new Error(closed.error.message);
  return closed.model;
}

describe("Showcase A-1109: openings through a pitched roof", () => {
  let m: ModelState;
  beforeAll(() => {
    installFirstPartyAddOns();
    m = createShowcaseDemoModel();
  });

  it("passes everything through its opening, and reports each one with the openings closed", () => {
    expect(THROUGH.filter((id) => !m.elements[id])).toEqual([]);
    expect(clashes(m)).toEqual([]);
    expect(clashes(closeOpenings(m, roof))).toEqual([...THROUGH].sort());
  });

  it("clears the rake flashing in the roof's thickness, and reports it moved in from the edge, where its leg goes down through the roof", () => {
    const { flashing } = ROOF_OPENINGS_IDS;
    expect(m.elements[flashing]).toMatchObject({ mark: "RF-1", classId: "arch.roof_part" });
    expect(clashes(m, roof, [flashing])).toEqual([]);
    const moved = executeCommand(m, { type: "move_elements", ids: [flashing], delta: { x: 100, y: 0 } } as unknown as Command);
    if (!moved.ok) throw new Error(moved.error.message);
    expect(clashes(moved.model, roof, [flashing])).toEqual([flashing]);
  });

  it("clears the ducts of Building B's rooftop unit and fans through the flat roofing, and reports them with it closed", () => {
    const ids = ["roof-dh-flat"];
    expect(clashes(m, "roof-dh-flat", ids)).toEqual([]);
    expect(clashes(closeOpenings(m, "roof-dh-flat"), "roof-dh-flat", ids)).toEqual(["ba201-break-s1", "ba201-exhaust-s1", "ba201-main-s1"]);
  });

  it("takes its thickness from its type, and keeps its openings when the type changes", () => {
    const before = m.elements[roof];
    expect(before).toMatchObject({ typeId: ROOF_OPENINGS_IDS.type, thicknessMm: 254, holes: { length: 5 } });
    expect(before).not.toHaveProperty("size");
    const changed = withUpgradePolicy(() => true, () => [
      { type: "create_element_type", typeId: "R-2", name: "R-2", forKinds: ["architecture.roof"], size: { thicknessMm: 300 } },
      { type: "set_element_type", elementIds: [roof], typeId: "R-2" },
    ].reduce((model, command) => {
      const result = executeCommand(model, command as unknown as Command);
      if (!result.ok) throw new Error(result.error.message);
      return result.model;
    }, m));
    expect(changed.elements[roof]).toEqual({ ...before, typeId: "R-2", thicknessMm: 300, version: expect.any(Number), authoredRev: expect.anything() });
    expect(clashes(changed)).toEqual([]);
  });

  it("measures the roof less its openings, on its slopes too", () => {
    const FT2 = 0.3048 ** 2;
    const openings = Object.values(ROOF_OPENINGS).reduce((sum, o) => sum + (o.widthIn * o.depthIn) / 144, 0)
      + ROOF_OPENINGS_CHASE.corners.reduce((sum, [x, y], i, all) => { const [nx, ny] = all[(i + 1) % all.length]!; return sum + (x * ny - nx * y) / 2; }, 0);
    const values = measureElement(m.elements, m.elements[asElementId(roof)]!)?.values;
    // The kernel's plan unit is a whole millimetre, so the openings' edges round.
    expect((values?.["qto.area"] ?? 0) / FT2).toBeCloseTo(960 - openings, 0);
    expect((values?.["qto.area_surface"] ?? 0) / (values?.["qto.area"] ?? 1)).toBeCloseTo(Math.hypot(1, 1 / 3), 3);
  });

  it("reads the skylight as glass, the hatch as opaque and the ducts' openings as roof in the energy model", () => {
    const run = (model: ModelState, commands: readonly Command[]) => commands.reduce((state, command) => {
      const result = executeCommand(state, command);
      if (!result.ok) throw new Error(result.error.message);
      return result.model;
    }, model);
    // Each unit is 1 in clear of its opening all round, and longer along its slope than in plan.
    const along = (o: { readonly widthIn: number; readonly depthIn: number }) => (o.widthIn - 2) * (o.depthIn - 2) * 0.0254 ** 2 * Math.hypot(1, 1 / 3);
    const drawn = roofOpeningsEnergy(roofOpeningsRoom(m, run));
    const closed = roofOpeningsEnergy(roofOpeningsRoom(m, run, true));
    expect(drawn.skylightM2).toBeCloseTo(along(ROOF_OPENINGS.skylight), 2);
    expect(drawn.hatchM2).toBeCloseTo(along(ROOF_OPENINGS.hatch), 2);
    // The chase is one opening, so one of its two ducts stands for it.
    expect(drawn.countedAsRoof).toHaveLength(3);
    expect(DUCTS).toEqual(expect.arrayContaining(drawn.countedAsRoof));
    expect(closed).toMatchObject({ skylightM2: 0, hatchM2: 0, countedAsRoof: [] });
    expect(drawn.coolingW).toBeGreaterThan(closed.coolingW + 300);
    const note = m.elements["note-a1109-roof-openings"];
    expect(JSON.stringify(note)).toMatch(/peak cooling goes from [\d,]+ Btu\/h uncut to [\d,]+ Btu\/h/);
  });

  it("fills each slope as one piece in the sections, with no seam where another opening divides the body", () => {
    // Both slopes are cut along their pitch, so a level rectangle (the mask behind the level's name) is not one of them.
    const pitched = (points: readonly { readonly x: number; readonly y: number }[]) => new Set(points.map((q) => q.y.toFixed(2))).size > 2;
    const fills = (viewId: string) => buildViewScene(m, viewId).scene.primitives.filter((p) => p.kind === "fill" && p.points.length === 4 && pitched(p.points)).length;
    // Each slope is one piece either side of its duct, and one piece up to the skylight at the ridge.
    expect([fills(ROOF_OPENINGS_VIEWS.ducts), fills(ROOF_OPENINGS_VIEWS.ridge)]).toEqual([4, 2]);
  });

  it("keeps the lean-to's slope mark on the strip that shows beside the main roof", () => {
    const { scene: { primitives: prims }, frame } = buildViewScene(m, ROOF_OPENINGS_VIEWS.plan);
    const text = prims.find((p) => p.kind === "text" && p.text === "2 in 12");
    if (text?.kind !== "text") throw new Error("the lean-to has no slope mark");
    expect(clashes(m, ROOF_OPENINGS_IDS.leanTo, [roof, ROOF_OPENINGS_IDS.leanTo])).toEqual([]);
    const paperX = (xFt: number) => modelToPaper(frame, { x: 640_000 + xFt * 304.8, y: -300_000 }).x;
    const half = paperTextWidth(text.text, text.size) / 2;
    expect(text.at.x - half).toBeGreaterThan(paperX(ROOF_LEAN_TO.x0));
    expect(text.at.x + half).toBeLessThan(paperX(0));
    // The arrow: a level shaft within its strip, and none of it runs through the text.
    const shaft = prims.filter((p) => p.kind === "line" && p.pen === "thin" && Math.abs(p.a.y - p.b.y) < 1e-6 && p.b.x < paperX(0) && p.a.x > paperX(ROOF_LEAN_TO.x0) && p.b.x > p.a.x);
    expect(shaft).toHaveLength(1);
    expect(shaft.every((p) => p.kind === "line" && (p.a.y > text.at.y || p.a.y < text.at.y - text.size))).toBe(true);
  });

  it("draws on its own sheet and nowhere near anything else", () => {
    expect(m.elements[ROOF_OPENINGS_SHEET]).toMatchObject({ number: "A-1109" });
    const lines = buildViewScene(m, ROOF_OPENINGS_VIEWS.plan).scene.primitives.flatMap((p) => (p.kind === "line" && p.pen === "medium" && Math.abs(p.a.y - p.b.y) < 1e-6 ? [p] : []));
    // The main roof's south and north eaves, the lean-to's two ends, and the ridge in two parts, one each side of the skylight.
    // Then the hatch's and the skylight's curbs, two edges each, one in line with an end of the lean-to.
    const at = new Map<string, number>();
    for (const l of lines) at.set(l.a.y.toFixed(2), (at.get(l.a.y.toFixed(2)) ?? 0) + 1);
    expect([...at.values()].sort()).toEqual([1, 1, 1, 1, 1, 1, 2, 2]);
    const schedule = JSON.stringify(buildViewScene(m, ROOF_OPENINGS_VIEWS.area).scene);
    expect(schedule).toContain("924 ft²");
    expect(schedule).toContain("R-1");
    const near = Object.values(m.elements).filter((el) => {
      const points = elementShape(m.elements, el, () => 0)?.pieces().flatMap((piece) => piece.points) ?? [];
      return points.some((p) => p.x > 620_000 && p.x < 672_000 && p.y > -320_000 && p.y < -272_000);
    }).map((el) => el.id).filter((id) => !id.startsWith("a1109"));
    expect(near).toEqual([]);
  });
});
