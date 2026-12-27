/**
 * @jest-environment node
 *
 * The live model joins and cuts walls by what stands in the phase it shows, as
 * the printed views do. Before, a wall in Existing was already mitred to an
 * addition and already had the hole of a door from New construction. A new
 * phase must also rebuild the walls the last one left in the solids cache.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { DisplayContext, ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { liveStandingOf } from "../src/live-display";
import { modelSolids, type Solid } from "../src/native-geometry";

installFirstPartyAddOns();

function renovation(withNew = true): ModelState {
  const m = twoLevels("live-phase-joins");
  const wall = (id: string, a: [number, number], b: [number, number], phaseCreated: string) => {
    m.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] } } });
    m.ok({ type: "set_element_phases", ids: [id], phaseCreated });
  };
  wall("old", [0, 0], [6000, 0], "phase-existing");
  if (withNew) {
    wall("new", [6000, 0], [6000, 4000], "phase-new");
    m.ok({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "old", s: 3000, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    m.ok({ type: "set_element_phases", ids: ["door"], phaseCreated: "phase-new" });
  }
  m.ok({ type: "add_construction_stage", stageId: "st-old", name: "Survey", phaseId: "phase-existing", plannedStart: "2027-01-04", plannedFinish: "2027-02-26" });
  m.ok({ type: "add_construction_stage", stageId: "st-new", name: "Build", phaseId: "phase-new", plannedStart: "2027-05-03", plannedFinish: "2027-08-27" });
  return m.head as ModelState;
}

/** The old wall's bodies, without the version stamp (it counts edits, not shape). */
const oldWall = (m: ModelState, ctx: DisplayContext | null): Omit<Solid, "version">[] =>
  modelSolids(m, undefined, undefined, liveStandingOf(m, ctx)).filter((s) => s.elementId === "old").map(({ version: _version, ...s }) => s);

describe("the live model's walls in a phase", () => {
  const EXISTING: DisplayContext = { phaseId: "phase-existing" };
  const NEW: DisplayContext = { phaseId: "phase-new" };

  it("draws an existing wall whole until the door and the wall that join it are built", () => {
    const m = renovation();
    const alone = oldWall(renovation(false), EXISTING);
    expect(oldWall(m, NEW)).not.toEqual(alone);
    expect(oldWall(m, EXISTING)).toEqual(alone);
    expect(oldWall(m, NEW)).not.toEqual(alone);
  });

  it("draws the free model, which shows every phase, with everything joined", () => {
    const m = renovation();
    expect(liveStandingOf(m, null)).toBeUndefined();
    expect(oldWall(m, null)).toEqual(oldWall(m, NEW));
  });

  it("follows the phase 4D playback has reached", () => {
    const m = renovation();
    const on = (plannedDate: string): DisplayContext => ({ phaseId: "phase-new", plannedDate, followPlannedPhase: true });
    expect(oldWall(m, on("2027-02-01"))).toEqual(oldWall(m, EXISTING));
    expect(oldWall(m, on("2027-06-01"))).toEqual(oldWall(m, NEW));
  });
});
