// SPDX-License-Identifier: Apache-2.0
/**
 * A flat roof keeps a hole the file cuts as its own `IfcOpeningElement`, by the rule a floor keeps one by. One it can't
 * keep leaves the roof linked with the reason.
 */
import { asRoof } from "@permitzip/bim-pack-architecture";
import type { Slab } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

type Ring = readonly (readonly [number, number])[];
interface Cut { readonly ring: Ring; readonly from?: number; readonly tall?: number; readonly lean?: readonly [number, number, number]; readonly filled?: boolean; readonly round?: number }

const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const SQUARE = rect(0, 0, 8000, 8000);
const HATCH = rect(1000, 2000, 2200, 2900);
const VENT = rect(5000, 5000, 5300, 5300);

/** A 200 mm deck at 3 m with `cuts` through it, as `entity`, and what it came in as. */
function brought(entity: "IFCROOF" | "IFCSLAB", cuts: readonly Cut[], pieces: readonly Ring[] = [SQUARE], lean?: readonly [number, number, number]) {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const body = t.body(pieces.map((ring) => t.extrude(t.polygon(ring), 200, undefined, lean ? [...lean] : undefined)));
  const host = t.product("Level 1", entity, "Deck", [0, 0, 3000], body, entity === "IFCROOF" ? ".FLAT_ROOF." : ".FLOOR.");
  for (const { ring, from = -100, tall = 400, lean: tilt, filled, round } of cuts) {
    const profile = round ? t.add("IFCCIRCLEPROFILEDEF", `.AREA.,$,#${t.axis2([4000, 4000])},${round}.`) : t.polygon(ring);
    const shape = t.body([t.extrude(profile, tall, undefined, tilt ? [...tilt] : undefined)]);
    const opening = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Opening',$,$,#${t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([0, 0, 3000 + from]))},#${shape},$,.OPENING.`);
    t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${host},#${opening}`);
    if (!filled) continue;
    const pane = t.product("Level 1", "IFCWINDOW", "Skylight", [0, 0, 3000], t.body([t.extrude(t.polygon(ring), 100)]), "900.,1200.,.SKYLIGHT.,.NOTDEFINED.,$");
    t.add("IFCRELFILLSELEMENT", `${t.guid()},$,$,$,#${opening},#${pane}`);
  }
  const got = importIfc(t.text(), { model: hostModel(), referenceId: "ref", sourceKey: "sw", sourceId: "v1", label: "Other tool", disciplines: ["architecture"] });
  return {
    roofs: got.records.flatMap((r) => asRoof(r) ?? []),
    slabs: got.records.filter((r): r is Slab => r.kind === "slab"),
    linked: got.report.classes.flatMap((c) => c.linked.map((l) => l.reason)),
  };
}
const corners = (ring: readonly { readonly x: number; readonly y: number }[]) => ring.map(({ x, y }) => `${x},${y}`).sort();
const drawn = (ring: Ring) => ring.map(([x, y]) => `${x},${y}`).sort();
const holesIn = (cuts: readonly Cut[], pieces?: readonly Ring[]) => {
  const { roofs, linked } = brought("IFCROOF", cuts, pieces);
  expect(linked).toEqual([]);
  expect(roofs).toHaveLength(1);
  return (roofs[0]!.holes ?? []).map(corners);
};

describe("a flat roof's separate openings from IFC", () => {
  it("keeps each as the hole a floor would keep", () => {
    const cuts = [{ ring: HATCH }, { ring: VENT }];
    expect(holesIn(cuts)).toEqual([drawn(HATCH), drawn(VENT)]);
    const [floor] = brought("IFCSLAB", cuts).slabs;
    expect(floor?.placement).toMatchObject({ holes: brought("IFCROOF", cuts).roofs[0]!.holes });
  });

  it("leaves a roof with no opening as it was", () => {
    expect(brought("IFCROOF", []).roofs[0]).not.toHaveProperty("holes");
  });

  it("keeps one beside a hole the roof's own pieces leave, and one drawn both ways once", () => {
    const ring = [rect(0, 0, 8000, 3000), rect(0, 5000, 8000, 8000), rect(0, 3000, 3000, 5000), rect(5000, 3000, 8000, 5000)];
    const middle = rect(3000, 3000, 5000, 5000);
    expect(holesIn([{ ring: rect(1000, 1000, 1500, 1500) }], ring)).toEqual([drawn(middle), drawn(rect(1000, 1000, 1500, 1500))]);
    expect(holesIn([{ ring: middle }], ring)).toEqual([drawn(middle)]);
  });

  it.each<[string, readonly Cut[], RegExp]>([
    ["stops part way", [{ ring: HATCH, from: 100 }], /part way through it, and a roof here/],
    ["has sloped sides", [{ ring: HATCH, lean: [0.3, 0, 1] }], /upright solid/],
    ["is round", [{ ring: HATCH, round: 300 }], /is round, and a roof here/],
    ["crosses the edge", [{ ring: rect(7000, 1000, 9000, 2000) }], /can't be kept .*strictly inside/],
    ["overlaps another", [{ ring: HATCH }, { ring: rect(2000, 2500, 3000, 3500) }], /can't be kept .*overlap/],
    ["has a skylight in it", [{ ring: HATCH, filled: true }], /roof outline alone would fill them in/],
  ])("stays linked with the reason when one %s", (_name, cuts, reason) => {
    const { roofs, linked } = brought("IFCROOF", cuts);
    expect(roofs).toEqual([]);
    expect(linked).toContainEqual(expect.stringMatching(reason));
  });

  it("stays linked when the roof's own edges lean", () => {
    const { roofs, linked } = brought("IFCROOF", [{ ring: HATCH }], [SQUARE], [0.2, 0, 1]);
    expect(roofs).toEqual([]);
    expect(linked).toEqual([expect.stringContaining("edges lean")]);
  });
});

it("keeps the roof linked when an opening overlaps a hole its pieces leave but isn't that hole", () => {
  const ring = [rect(0, 0, 8000, 3000), rect(0, 5000, 8000, 8000), rect(0, 3000, 3000, 5000), rect(5000, 3000, 8000, 5000)];
  const { roofs, linked } = brought("IFCROOF", [{ ring: rect(3000.5, 3000, 5000.5, 5000) }], ring);
  expect(roofs).toEqual([]);
  expect(linked).not.toHaveLength(0);
});

it("takes one opening for a hole its pieces leave, and keeps the roof linked when two claim it", () => {
  const ring = [rect(0, 0, 8000, 3000), rect(0, 5000, 8000, 8000), rect(0, 3000, 3000, 5000), rect(5000, 3000, 8000, 5000)];
  const cut = (x: number) => ({ ring: rect(3000 + x, 3000, 5000 + x, 5000) });
  expect(brought("IFCROOF", [cut(0.1)], ring).roofs).toHaveLength(1);
  const two = brought("IFCROOF", [cut(-0.1), cut(0.1)], ring);
  expect(two.roofs).toEqual([]);
  expect(two.linked).not.toHaveLength(0);
});
