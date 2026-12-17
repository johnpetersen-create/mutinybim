/**
 * @jest-environment node
 *
 * #5: a session created a parcel zone and an existing-ground surface while the
 * model had only Existing and New construction, then inserted Phase 1 and
 * Phase 2 after Existing. Both had been created in New construction, so plans
 * set to Phase 1 or Phase 2 silently dropped the property line and the
 * existing contours. Site context is existing conditions: the civil add-on
 * marks parcels, setbacks, easements and existing ground on
 * `EXISTING_CONDITIONS_POINT`, the shared commit path creates them in the
 * first phase, and create_phase says when it hides work that already exists.
 */
import { DEFAULT_SETTINGS, displayResolver, executeCommand, organizationOf, phaseCreatedOf, withUpgradePolicy, type BimElement, type Command, type ExecuteOk, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "../src/pack";
import { SITE_LAYOUT_CLASS } from "../src/site-layout";

const SET = PackSet.create([CIVIL_PACK]);
const FT = 304.8;

function run(model: ModelState, command: unknown): ExecuteOk {
  const r = withPackSet(SET, () => withUpgradePolicy(() => true, () => executeCommand(model, command as Command)));
  if (!r.ok) throw new Error(`${(command as Command).type}: ${r.error.message}`);
  return r;
}

const square = (x0: number, y0: number, size: number) => [
  { x: x0, y: y0 },
  { x: x0 + size, y: y0 },
  { x: x0 + size, y: y0 + size },
  { x: x0, y: y0 + size },
];

function zone(zoneId: string, purpose: string, x0 = 0): Record<string, unknown> {
  return { type: "create_zone", zoneId, name: zoneId, purpose, outline: { levelId: "L1", outline: square(x0, 0, 100 * FT) } };
}

function surface(id: string, role: "existing" | "proposed"): Record<string, unknown> {
  return {
    type: "civil.build_grading_surface",
    id,
    name: id,
    role,
    spotPoints: [
      { xMm: 0, yMm: 0, elevationMm: 100 * FT },
      { xMm: 100 * FT, yMm: 0, elevationMm: 101 * FT },
      { xMm: 100 * FT, yMm: 100 * FT, elevationMm: 103 * FT },
      { xMm: 0, yMm: 100 * FT, elevationMm: 102 * FT },
    ],
  };
}

function siteContext(): ModelState {
  let m: ModelState = { modelId: "phase-5", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }).model;
  m = run(m, zone("parcel", SITE_LAYOUT_CLASS.parcel)).model;
  m = run(m, zone("easement", SITE_LAYOUT_CLASS.easement)).model;
  m = run(m, zone("parking", SITE_LAYOUT_CLASS.parkingBay)).model;
  m = run(m, surface("eg", "existing")).model;
  m = run(m, surface("fg", "proposed")).model;
  return m;
}

const createdIn = (m: ModelState, id: string) => phaseCreatedOf(organizationOf(m), m.elements[id] as BimElement);
const drawnIn = (m: ModelState, phaseId: string, id: string) => withPackSet(SET, () => displayResolver(m, { phaseId, phaseFilterId: "pf-all" })(m.elements[id] as BimElement));

describe("site context is created as existing conditions (#5)", () => {
  it("puts a parcel, an easement and existing ground in Existing; proposed work stays in the active phase", () => {
    const m = siteContext();
    expect(createdIn(m, "parcel")).toBe("phase-existing");
    expect(createdIn(m, "easement")).toBe("phase-existing");
    expect(createdIn(m, "eg")).toBe("phase-existing");
    // Controls: a parking bay and finished grade are new work.
    expect(createdIn(m, "parking")).toBe("phase-new");
    expect(createdIn(m, "fg")).toBe("phase-new");
  });

  it("the session's script: Phase 1 and Phase 2 after Existing still draw the parcel and the existing contours", () => {
    let m = siteContext();
    m = run(m, { type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-existing" }).model;
    m = run(m, { type: "create_phase", phaseId: "ph-2", name: "Phase 2", after: "ph-1" }).model;
    for (const phase of ["ph-1", "ph-2"]) {
      expect(drawnIn(m, phase, "parcel").visible).toBe(true);
      expect(drawnIn(m, phase, "eg").visible).toBe(true);
      // Show all draws existing conditions halftone.
      expect(drawnIn(m, phase, "parcel").halftone).toBe(true);
      // New construction comes after both: not built yet.
      expect(drawnIn(m, phase, "fg").visible).toBe(false);
    }
  });

  it("create_phase says which work a view of the new phase won't draw, and how to move existing work earlier", () => {
    const m = siteContext();
    const r = run(m, { type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-existing" });
    expect(r.summary).toEqual([
      '"Phase 1" comes before phases that already hold 2 elements ("New construction": 2), so a view set to "Phase 1" won\'t draw them: they don\'t exist yet in that phase. If any of them already exist (a parcel, existing ground, existing walls), create them in "Existing" instead: set_element_phases with phaseCreated "phase-existing".',
    ]);
    // A phase added last hides nothing: no message.
    expect(run(m, { type: "create_phase", phaseId: "ph-9", name: "Future expansion" }).summary ?? []).toEqual([]);
  });

  it("a parcel drawn while a later phase is active still lands in Existing; a parking bay takes the active phase", () => {
    let m = siteContext();
    m = run(m, { type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-existing" }).model;
    m = run(m, { type: "set_active_phase", phaseId: "ph-1" }).model;
    m = run(m, zone("parcel-2", SITE_LAYOUT_CLASS.parcel, 200 * FT)).model;
    m = run(m, zone("parking-2", SITE_LAYOUT_CLASS.parkingBay, 200 * FT)).model;
    expect(createdIn(m, "parcel-2")).toBe("phase-existing");
    expect(createdIn(m, "parking-2")).toBe("ph-1");
  });

  it("an explicit phase still wins: a parcel moved to Phase 1 stays there", () => {
    let m = siteContext();
    m = run(m, { type: "create_phase", phaseId: "ph-1", name: "Phase 1", after: "phase-existing" }).model;
    m = run(m, { type: "set_element_phases", ids: ["parcel"], phaseCreated: "ph-1" }).model;
    expect(createdIn(m, "parcel")).toBe("ph-1");
  });

  it("without the civil add-on, a model's own zones keep the old rule (control)", () => {
    let m: ModelState = { modelId: "phase-5-plain", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const plain = (c: unknown) => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, c as Command));
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    };
    plain({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    plain({ type: "create_zone", zoneId: "fire-1", name: "Fire area", purpose: "fire_area", outline: { levelId: "L1", outline: square(0, 0, 1000) } });
    expect(createdIn(m, "fire-1")).toBe("phase-new");
  });
});
