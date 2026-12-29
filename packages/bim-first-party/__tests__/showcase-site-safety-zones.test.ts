/**
 * @jest-environment node
 *
 * C-120 (#2283): site safety zones marked on Showcase and listed live. The
 * table prints the zones the zone file writes, each centre reads back to the
 * model, and it is drawn from the model each time: an edit changes the print
 * and undo restores it.
 */
import { drawingCaps } from "@permitzip/bim-kernel";
import {
  SITE_ZONE_KEY, SITE_ZONE_TO_KEY, buildSheetSceneFor, evaluateFormSchedule, executeCommand, planCommit, readSiteZones, sceneToSvg, sheetProof, siteZoneCentroid, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { layoutBasisOf, layoutPointFromSite } from "@permitzip/bim-kernel/formats";
import { copyOfShowcase, showcaseInUnits } from "../src/seed";
import { SITE_SAFETY_CRANE_ZONE, SITE_SAFETY_MUSTER_ZONE, SITE_SAFETY_ROOMS_ZONE, SITE_SAFETY_SHOWCASE_SHEET, SITE_SAFETY_SHOWCASE_VIEW } from "../src/seed/showcase-site-safety-zones";
import { SITE_SAFETY_EXCAVATION_ZONE } from "../src/seed/showcase-site-safety-series";

let model: ModelState;
beforeAll(() => {
  model = copyOfShowcase("showcase-site-safety-zones");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, SITE_SAFETY_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const actor = { id: "c120-test", name: "Site safety zones test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `c120-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

function table(m: ModelState) {
  const view = m.elements[SITE_SAFETY_SHOWCASE_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing site safety form.");
  return evaluateFormSchedule(m, view.props.formSchedule);
}

function rowsOf(m: ModelState) {
  const { grid, problem } = table(m);
  if (problem) throw new Error(problem);
  return grid.rows.map((r, i) => ({ name: r[0], kind: r[1], level: r[2], bottom: r[3], top: r[4], window: r[5], outlines: r[6], easting: r[7], northing: r[8], ids: grid.rowIds[i] }));
}

describe("Showcase C-120: site safety zones", () => {
  it("is one civil sheet with one live table", () => {
    expect(model.elements[SITE_SAFETY_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "C-120", title: "SITE SAFETY ZONES" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "C-120")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === SITE_SAFETY_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([SITE_SAFETY_SHOWCASE_VIEW]);
    const svg = print(model);
    for (const w of ["CENTRE E", "Tower crane TC-1 swing", "Muster point", "Level 2 boundary", "EPSG:2283"]) expect(svg).toContain(drawingCaps(w));
  });

  it("lists three restricted zones, the stockpile hazard, the muster point and two level boundaries, as the zone file writes them", () => {
    const rows = rowsOf(model);
    expect(rows.map((r) => [r.name, r.kind, r.level, r.outlines, r.window])).toEqual([
      ["Energised electrical rooms", "Restricted", "Level 1", "3", "ALWAYS"],
      // C-129's excavation follows E&SC Stage 1: its window is the stage's planned dates.
      ["Excavation E-1 edge", "Restricted", "Level 1", "1", "2026-04-01 to 2026-06-15"],
      ["Tower crane TC-1 swing", "Restricted", "Level 1", "1", "2027-03-01 to 2027-09-30"],
      ["Topsoil Stockpile (TS-SP)", "Hazard", "Level 1", "1", "ALWAYS"],
      ["Muster point M-1", "Muster point", "Level 1", "1", "ALWAYS"],
      ["Level 1 boundary", "Level boundary", "Level 1", "1", "ALWAYS"],
      ["Level 2 boundary", "Level boundary", "Level 2", "1", "ALWAYS"],
    ]);
    expect(rows.map((r) => r.ids)).toEqual([[SITE_SAFETY_ROOMS_ZONE], [SITE_SAFETY_EXCAVATION_ZONE], [SITE_SAFETY_CRANE_ZONE], ["esc-stockpile-1"], [SITE_SAFETY_MUSTER_ZONE], ["slab-l1-main"], ["slab-l2-main"]]);
    // Project zero is 102 ft NAVD88; Level 1 runs up to Level 2, past the ceiling datum. The crane's own top is 60 ft up.
    const US_FT = 1_200_000 / 3937;
    const usft = (mm: number) => ((102 * 304.8 + mm) / US_FT).toFixed(4);
    const elev = (id: string) => { const l = model.elements[id]; if (l?.kind !== "level") throw new Error(id); return l.elevationMm; };
    expect(rows[4]).toMatchObject({ bottom: usft(0), top: usft(elev("L2")) });
    expect(rows[5]).toMatchObject({ bottom: usft(0), top: usft(elev("L2")) });
    expect(rows[2]).toMatchObject({ bottom: usft(0), top: usft(Math.round(60 * 304.8)) });
    expect(rows[6]).toMatchObject({ bottom: usft(elev("L2")), top: usft(elev("ROOF")) });
    // Each printed centre reads back to its zone's centre within 1 mm.
    const found = layoutBasisOf(model);
    if ("problem" in found) throw new Error(found.problem);
    const { features, skipped } = readSiteZones(model);
    expect(skipped).toEqual([]);
    rows.forEach((r, i) => {
      const f = features[i]!;
      let best = f.polygons[0]!;
      for (const ring of f.polygons) if (Math.abs(area(ring)) > Math.abs(area(best))) best = ring;
      const c = siteZoneCentroid(best);
      const back = layoutPointFromSite(found.basis, { easting: Number(r.easting), northing: Number(r.northing), elevation: 0 });
      expect(Math.hypot(back.x - c.x, back.y - c.y)).toBeLessThan(1);
    });
  });

  it("fits its sheet in both unit systems", () => {
    for (const units of ["imperial", "metric"] as const) {
      expect(sheetProof(showcaseInUnits(model, units), SITE_SAFETY_SHOWCASE_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
    }
  });

  it("draws from the model each time: an edit changes the print and undo restores it exactly", () => {
    const before = print(model);
    const { model: edited, changeset } = commit(model, { type: "set_element_values", elementIds: [SITE_SAFETY_CRANE_ZONE], values: { [SITE_ZONE_TO_KEY]: "2027-12-31" } } as Command);
    const after = print(edited);
    expect(after).toContain("2027-03-01 TO 2027-12-31");
    expect(after).not.toContain("2027-09-30");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("follows the survey basis and drops a zone once it is unmarked", () => {
    const run = (m: ModelState, c: Command) => withUpgradePolicy(() => true, () => executeCommand(m, c));
    const moved = run(model, { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 304800, northSouth: 0, elevation: 102 * 304.8 } });
    if (!moved.ok) throw new Error(moved.error.message);
    const a = rowsOf(model).find((r) => r.name === "Muster point M-1")!;
    const b = rowsOf(moved.model).find((r) => r.name === "Muster point M-1")!;
    expect(Number(b.easting) - Number(a.easting)).toBeCloseTo(304800 / (1_200_000 / 3937), 3);
    const unmarked = run(model, { type: "set_element_values", elementIds: [SITE_SAFETY_MUSTER_ZONE], values: { [SITE_ZONE_KEY]: null } } as Command);
    if (!unmarked.ok) throw new Error(unmarked.error.message);
    expect(rowsOf(unmarked.model).map((r) => r.name)).not.toContain("Muster point M-1");
  });
});

function area(ring: readonly { x: number; y: number }[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) { const p = ring[i]!; const q = ring[(i + 1) % ring.length]!; a += p.x * q.y - q.x * p.y; }
  return a / 2;
}
