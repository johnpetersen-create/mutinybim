/**
 * @jest-environment node
 *
 * A roof with openings goes to IFC as whole plates, its openings holes in their profiles, and comes back as the same
 * native roof with the same openings.
 *
 * Fails on the code before it: the body was written as the blocks a cut roof is drawn in, and it came back only as a
 * linked element ("it is made of several solids that aren't layers of one footprint").
 */
import { asRoof } from "@permitzip/bim-pack-architecture";
import { measureElement, roundBore, type Vec2 } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { importIfc } from "../src";
import { exported, ofType } from "./a13a-ifc-support";
import { hostModel, IfcText } from "./i9-fixtures";

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const OUTLINE = rect(0, 0, 10_000, 8000);
/** On one slope, a round bore on another, and one across the ridge (y = 4000). */
const HOLES = [rect(4000, 1000, 5000, 2000), roundBore({ x: 2500, y: 6500 }, 300).map(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) })), rect(6000, 3500, 7000, 4500)];

function trip(form: string, holes: readonly (readonly Vec2[])[] | undefined, outline = OUTLINE) {
  const m = twoLevels();
  m.ok({
    type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline, ...(holes ? { holes } : {}) }, size: { thicknessMm: 200 },
    values: { "architecture.roof_form": form, ...(form === "flat" ? {} : { "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 }) },
  });
  const before = m.head.elements.r;
  if (!before) throw new Error("no roof");
  const { file, text } = exported(m.head);
  const plan = importIfc(text, { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Roof", disciplines: ["architecture"] });
  return { before, area: measureElement(m.head.elements, before)?.values["qto.area"], file, back: plan.records.filter((r) => String(r.kind) === "architecture.roof"), linked: plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason)) };
}

/** A ring by its corners, whichever it starts at and whichever way it runs. */
const corners = (ring: readonly Vec2[]) => ring.map(({ x, y }) => `${Math.round(x)},${Math.round(y)}`).sort();

describe("a roof's openings through IFC", () => {
  it.each([["flat", 1], ["shed", 1], ["gable", 2], ["hip", 4]] as const)("writes a %s roof as whole plates and reads its openings back", (form, plates) => {
    const { before, area, file, back, linked } = trip(form, HOLES);
    expect(ofType(file, "IFCEXTRUDEDAREASOLID")).toHaveLength(plates);
    expect(ofType(file, "IFCARBITRARYPROFILEDEFWITHVOIDS").length).toBeGreaterThan(0);
    expect(linked).toEqual([]);
    expect(back).toHaveLength(1);
    const [was, now] = [asRoof(before), asRoof(back[0]!)];
    expect(corners(now?.outline ?? [])).toEqual(corners(was?.outline ?? []));
    expect((now?.holes ?? []).map(corners).sort()).toEqual(HOLES.map(corners).sort());
    expect(now?.thicknessMm).toBeCloseTo(200, 3);
    if (form !== "flat" && form !== "hip") expect(now).toMatchObject({ form, slope: { rise: 0.25 } });
    expect(measureElement({ [back[0]!.id]: back[0]! }, back[0]!)?.values["qto.area"]).toBeCloseTo(area ?? 0, 3);
  });

  it("reads an uncut roof back as it did, and keeps a concave roof's corner", () => {
    for (const form of ["flat", "shed", "gable", "hip"]) {
      const { back } = trip(form, undefined);
      expect(back).toHaveLength(1);
      expect(asRoof(back[0]!)?.holes).toBeUndefined();
    }
    const L = [{ x: 0, y: 0 }, { x: 9000, y: 0 }, { x: 9000, y: 3000 }, { x: 4000, y: 3000 }, { x: 4000, y: 8000 }, { x: 0, y: 8000 }];
    const { back } = trip("flat", [rect(1000, 5000, 2000, 6000)], L);
    expect(corners(asRoof(back[0]!)?.outline ?? [])).toEqual(corners(L));
  });

  it("leaves a roof linked when one of its holes can't be read", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const place = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([0, 0, 2400]));
    const line = (points: readonly (readonly [number, number])[]) => t.add("IFCPOLYLINE", `(${[...points, points[0]!].map((p) => `#${t.add("IFCCARTESIANPOINT", `(${p.map((n) => n.toFixed(1)).join(",")})`)}`).join(",")})`);
    const outer = line([[0, 0], [9000, 0], [9000, 6000], [0, 6000]]);
    const round = t.add("IFCCIRCLE", `#${t.add("IFCAXIS2PLACEMENT2D", `#${t.add("IFCCARTESIANPOINT", "(3000.0,3000.0)")},$`)},400.0`);
    const profile = t.add("IFCARBITRARYPROFILEDEFWITHVOIDS", `.AREA.,$,#${outer},(#${round})`);
    const body = t.body([t.extrude(profile, 200)]);
    const roof = t.add("IFCROOF", `${t.guid()},$,'Roof',$,$,#${place},#${body},$,.FLAT_ROOF.`);
    const storey = t.storeys.get("Level 1");
    if (storey) t.contained.set(storey, [roof]);
    const plan = importIfc(t.text(), { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Roof", disciplines: ["architecture"] });
    const roofs = plan.records.filter((r) => String(r.kind) === "architecture.roof").map((r) => asRoof(r)?.holes?.length ?? 0);
    const reasons = plan.report.classes.flatMap((c) => c.linked.map((l) => l.reason));
    // Read whole or not at all: never a solid roof with its opening filled in.
    expect(roofs.length ? roofs : reasons).toEqual(roofs.length ? [1] : [expect.stringMatching(/hole/)]);
  });
});
