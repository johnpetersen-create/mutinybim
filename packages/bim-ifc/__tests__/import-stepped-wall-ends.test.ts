/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport, lengthText, type BimElement } from "@permitzip/bim-kernel";
import { importIfc, readIfcSource } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

/**
 * Walls whose end the file writes as a step convert. Revit cuts back part of a wall's end where it joins others: in
 * the Medical-Dental Clinic sample a 54 mm furring wall's end runs 70 mm further on one half, filling the corner
 * between the two walls it meets. The footprint is one straight piece of one thickness but for that step, so the wall
 * converts with its line ending half way along the step (the square end of the same area), and the report says the
 * end is drawn off the file's outline. A step that reaches further than a 30-degree cut would stays linked.
 * Synthetic STEP only.
 *
 * Fails on the old code: a footprint of more than four corners (after dropping points on a straight edge) was never
 * one straight piece, so each such wall stayed linked ("its footprint isn't one straight piece of one thickness").
 */

beforeAll(() => installFirstPartyAddOns());

type Pt = readonly [number, number];

function wallOf(f: IfcText, name: string, pts: readonly Pt[], height = 4468): number {
  return f.product("Level 1", "IFCWALL", name, [0, 0, 0], f.body([f.extrude(f.polygon(pts), height)]), ".STANDARD.");
}

function plan(f: IfcText, model = hostModel()) {
  const text = f.text();
  const opts = { model, referenceId: "ref", sourceKey: "v1", sourceId: "v1", label: "Steps", disciplines: ["architecture"] };
  const planned = importIfc(text, opts);
  const products = readIfcSource(text, opts).products;
  const byName = new Map<string, BimElement>();
  for (const [sourceId, id] of planned.converted) {
    const r = planned.records.find((x) => x.id === id);
    const name = products.find((p) => p.sourceId === sourceId)?.name;
    if (r && name) byName.set(name, r);
  }
  const landed = landImport(model, planned.records);
  expect(landed.dropped).toEqual([]);
  const linked = planned.report.classes.flatMap((c) => c.linked.map((l) => l.reason));
  return { byName, notes: planned.report.notes, linked };
}

// The Clinic's furring wall 355969 and the two walls at its stepped end, moved to the origin: the furring runs north,
// 54 thick, and its west half runs on 70 mm past the partition's end, to the second furring wall's face.
const FURRING: Pt[] = [[54, 290], [27, 290], [27, 360], [0, 360], [0, 0], [54, 0], [54, 290]];
const PARTITION: Pt[] = [[5698, 414], [27, 414], [27, 290], [5698, 290]];
const FURRING_WEST: Pt[] = [[-646, 360], [27, 360], [27, 414], [-646, 414]];

describe("walls with a stepped end on import", () => {
  it("a furring wall stepped where two walls meet it converts, its line ending half way along the step", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "Furring", FURRING);
    wallOf(f, "Partition", PARTITION);
    wallOf(f, "Furring west", FURRING_WEST);
    const { byName, notes, linked } = plan(f);
    expect(linked).toEqual([]);
    expect([...byName.keys()].sort()).toEqual(["Furring", "Furring west", "Partition"]);
    const wall = byName.get("Furring");
    expect(wall).toMatchObject({ kind: "wall", thickness: 54, height: 4468 });
    if (wall?.kind !== "wall") throw new Error("not a wall");
    expect([wall.start, wall.end].map((p) => `${p.x},${p.y}`).sort()).toEqual(["27,0", "27,325"]);
    expect(notes.filter((n) => n.startsWith("Furring:"))).toEqual([
      expect.stringMatching(/^Furring: the file ends it in more than one cut \(a step, or two angles\) where it meets other walls, and one end is drawn up to .+ off the file's outline \(.+\); check that corner$/),
    ]);
  });

  it("a lone wall with a step at each end converts, and the report says both ends are drawn off the file", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "Both", [[-70, -27], [6000, -27], [6000, 0], [6070, 0], [6070, 27], [0, 27], [0, 0], [-70, 0]]);
    const { byName, notes, linked } = plan(f);
    expect(linked).toEqual([]);
    expect(byName.get("Both")).toMatchObject({ kind: "wall", start: { x: -35, y: 0 }, end: { x: 6035, y: 0 }, thickness: 54 });
    expect(notes).toEqual([expect.stringMatching(/^Both: the file ends it in more than one cut .+ both ends are drawn up to .+ \(no wall meeting it there came in on the same level, so that end is drawn square\); check those corners$/)]);
  });

  it("reports the actual departure from the end face of a thick wall, independent of the corner spacing", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "Wide", [[0, -150], [6000, -150], [6000, 0], [6020, 0], [6020, 150], [0, 150]]);
    const { notes, byName } = plan(f);
    expect(byName.get("Wide")).toMatchObject({ kind: "wall", thickness: 300 });
    expect(notes).toEqual([expect.stringContaining(`drawn up to ${lengthText(10)} off`)]);
  });

  it("reports the asymmetric departure in the host model's metric units", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "Unequal", [[0, -120], [5200, -120], [5200, 60], [5280, 60], [5280, 120], [0, 120]], 3100);
    const host = hostModel();
    const { byName, notes } = plan(f, { ...host, settings: { ...host.settings, unitSystem: "metric" } });
    // Three quarters end at 5200, the rest at 5280. The equal-area end at 5220 misses by 20 and 60 mm.
    expect(byName.get("Unequal")).toMatchObject({ kind: "wall", end: { x: 5220, y: 0 }, thickness: 240, height: 3100 });
    expect(notes).toEqual([expect.stringContaining("one end is drawn up to 60 mm off")]);
  });

  it("counts recesses at both ends even when every drawn corner is on a source side", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "Recesses", [
      [0, -120], [6000, -120], [6000, -60], [5940, -60], [5940, 60], [6000, 60],
      [6000, 120], [0, 120], [0, 60], [60, 60], [60, -60], [0, -60],
    ]);
    const { byName, notes } = plan(f);
    expect(byName.get("Recesses")).toMatchObject({ kind: "wall", start: { x: 30, y: 0 }, end: { x: 5970, y: 0 } });
    expect(notes).toEqual([expect.stringContaining(`both ends are drawn up to ${lengthText(30)} off`)]);
    expect(notes[0]).toContain("check those corners");
  });

  it("a step reaching further than a 30-degree cut would stays linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    wallOf(f, "Long step", [[0, -27], [6000, -27], [6000, 0], [6100, 0], [6100, 27], [0, 27]]);
    const { byName, linked } = plan(f);
    expect(byName.has("Long step")).toBe(false);
    expect(linked).toEqual([expect.stringMatching(/^its footprint isn't one straight piece of one thickness/)]);
  });
});
