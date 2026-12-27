/** @jest-environment node */
import {
  canonicalJson, dist3, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE,
  lineHostTopMm, lineLengthsMm, readModelSnapshot, validateModel, type ModelState,
} from "@permitzip/bim-kernel";
import { asStair, checkStairArrival } from "@permitzip/bim-pack-architecture";
import { element, Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, runScript, sliceModel, units } from "../src";

const { mm } = units;
const stringers = ["south-stringer", "north-stringer"] as const;
const supports = ["lower-support", "upper-support"] as const;

async function flight(reverseBeam = false, reverseDatum = false) {
  const m = twoLevels("stringer-supports");
  m.ok({ type: "update_level", levelId: "L1", elevationMm: 1000 });
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["architecture.stair", "slab", "beam"] }, parameters: {},
    run(ctx) {
      ctx.edit({
        type: "create_element", kind: "slab", elementId: "landing", levelId: "L2", size: { thicknessMm: 200 },
        placement: { kind: "area", outline: [{ x: 4760, y: -1000 }, { x: 7000, y: -1000 }, { x: 7000, y: 1000 }, { x: 4760, y: 1000 }] },
      });
      building.stair(ctx, {
        id: "flight", level: "L1", topLevel: "L2", arrivalSlabId: "landing", risers: 18, width: mm(1000),
        from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) },
      });
      for (const id of stringers) {
        const y = mm(id === "south-stringer" ? -450 : 450);
        const reverse = reverseBeam && id === "south-stringer";
        building.beam(ctx, {
          id, level: "L1", width: mm(75), depth: mm(200),
          from: { x: mm(reverse ? 4760 : 0), y }, to: { x: mm(reverse ? 0 : 4760), y },
          startOffset: mm(reverse ? 3000 : 0), endOffset: mm(reverse ? 0 : 3000),
        });
      }
      for (const elementId of supports) {
        const upper = elementId === "upper-support";
        const x = upper ? 4760 : 0;
        const y = reverseDatum && upper ? 450 : -450;
        building.beam(ctx, {
          id: elementId, mark: elementId, width: mm(100), depth: mm(200), level: upper ? "L2" : "L1",
          from: { x: mm(x), y: mm(y) }, to: { x: mm(x), y: mm(-y) },
        });
      }
      ctx.label("Place two stringers and their support datums");
    },
  });
  const slice = sliceModel(m.head, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]);
  const out = await runScript(script, { slice, values: {}, scriptHash: "stringer-supports" });
  if (out.kind !== "edits") throw new Error("Expected stringer edits");
  for (const batch of out.batches) m.ok(batch);
  return m;
}

// The two horizontal beams supply named top-line datums only. Coincident
// placement endpoints say nothing about contact between solids or bearing.
function endpoints(model: ModelState, id: string) {
  const el = model.elements[id];
  if (el?.kind !== "beam" || el.placement?.kind !== "line" || el.placement.vertical !== "top") return null;
  if (model.elements[el.placement.levelId]?.kind !== "level") return null;
  const z0 = lineHostTopMm(model, id, 0);
  const z1 = lineHostTopMm(model, id, lineLengthsMm(el.placement).planMm);
  if (z0 === null || z1 === null) return null;
  return [{ ...el.placement.start, z: z0 }, { ...el.placement.end, z: z1 }] as const;
}

function compare(model: ModelState) {
  const [south, north] = stringers.map(id => endpoints(model, id));
  const [lowerLine, upperLine] = supports.map(id => endpoints(model, id));
  if (!south || !north || !lowerLine || !upperLine) {
    const lines = [south, north, lowerLine, upperLine];
    return { status: "Not checked", missing: [...stringers, ...supports].filter((_, i) => !lines[i]) };
  }

  if (south[0].z === south[1].z || north[0].z === north[1].z) {
    return { status: "Not checked", reason: "A flat stringer has no distinct lower and upper ends" };
  }

  // Orient each sloping beam by elevation, independent of its draw direction.
  const [southLow, southHigh] = south[0].z < south[1].z ? south : [south[1], south[0]] as const;
  const [northLow, northHigh] = north[0].z < north[1].z ? north : [north[1], north[0]] as const;
  type Line = NonNullable<ReturnType<typeof endpoints>>;
  function offset(supportId: string, [a, b]: Line, [left, right]: Line) {
    // Match one-to-one and report the worse end. Nearest-point queries could reuse one end.
    const displacementMm = Math.min(
      Math.max(dist3(left, a), dist3(right, b)),
      Math.max(dist3(left, b), dist3(right, a)),
    );
    return { supportId, displacementMm };
  }
  const offsets = [
    offset(supports[0], lowerLine, [southLow, northLow]),
    offset(supports[1], upperLine, [southHigh, northHigh]),
  ];
  // Exact equality is intentional for these integer millimetre coordinates.
  return { status: "Checked", offsets, mismatches: offsets.filter(row => row.displacementMm > 0) };
}

function verify(m: Log, expected: object) {
  const saved = canonicalJson(m.head);
  const reopened = readModelSnapshot(saved, "stringer support fixture");
  expect(canonicalJson(reopened)).toBe(saved);
  expect(validateModel(reopened)).toEqual([]);
  for (const model of [m.head, reopened]) {
    // A flush landing stays valid even if a support is displaced or absent.
    const stair = asStair(element(model, "flight"));
    if (!stair) throw new Error("Expected a native stair");
    expect(checkStairArrival(model.elements, stair, model.settings.connectorToleranceMm)).toMatchObject({ status: "valid", slabId: "landing" });
    expect(compare(model)).toEqual(expected);
  }
  return new Log(reopened);
}

function shiftUpper(m: Log, dx: number, dy: number, dz: number) {
  const support = element(m.head, "upper-support");
  if (support.kind !== "beam" || support.placement?.kind !== "line") throw new Error("Missing upper support line");
  const p = support.placement;
  m.ok({
    type: "set_element_placement", elementId: support.id,
    placement: {
      ...p, start: { x: p.start.x + dx, y: p.start.y + dy }, end: { x: p.end.x + dx, y: p.end.y + dy },
      startOffsetMm: p.startOffsetMm + dz, endOffsetMm: p.endOffsetMm + dz,
    },
  });
}

const lower = { supportId: "lower-support", displacementMm: 0 };
const upper = { supportId: "upper-support", displacementMm: 0 };
const shifted = { supportId: "upper-support", displacementMm: 25 };

test.each([[false, false], [true, false], [false, true], [true, true]])(
  "only the shifted support differs (reverse stringer %s, reverse datum %s)",
  async (reverseBeam, reverseDatum) => {
    const m = verify(await flight(reverseBeam, reverseDatum), { status: "Checked", offsets: [lower, upper], mismatches: [] });
    // At y = ±450 the ends run from (0, y, 1000) to (4760, y, 4000) mm.
    // The upper datum moves to x = 4785. Both upper gaps are 4785 - 4760 = 25 mm.
    expect(endpoints(m.head, "south-stringer")).toEqual(expect.arrayContaining([
      { x: 0, y: -450, z: 1000 }, { x: 4760, y: -450, z: 4000 },
    ]));
    expect(endpoints(m.head, "north-stringer")).toEqual([
      { x: 0, y: 450, z: 1000 }, { x: 4760, y: 450, z: 4000 },
    ]);
    expect(endpoints(m.head, "lower-support")).toEqual([
      { x: 0, y: -450, z: 1000 }, { x: 0, y: 450, z: 1000 },
    ]);
    shiftUpper(m, 25, 0, 0);
    expect(endpoints(m.head, "upper-support")).toEqual(expect.arrayContaining([
      { x: 4785, y: -450, z: 4000 }, { x: 4785, y: 450, z: 4000 },
    ]));
    verify(m, { status: "Checked", offsets: [lower, shifted], mismatches: [shifted] });
  },
);

test.each([[0, 0, 25], [7, 0, 24], [12, 16, 15]])("compares plan and height together (dx %i, dy %i, dz %i mm)", async (dx, dy, dz) => {
  const m = await flight();
  shiftUpper(m, dx, dy, dz);
  // 25² = 7² + 24² = 12² + 16² + 15².
  verify(m, { status: "Checked", offsets: [lower, shifted], mismatches: [shifted] });
});

test("a 25 mm gap at just one lower endpoint is still a mismatch", async () => {
  const m = await flight();
  const support = element(m.head, "lower-support");
  if (support.kind !== "beam" || support.placement?.kind !== "line") throw new Error("Missing lower support line");
  // The north stringer ends at y = 450. Extending the datum to 475 still
  // contains that point, so a distance to the nearest point would give zero.
  m.ok({
    type: "set_element_placement", elementId: support.id,
    placement: { ...support.placement, end: { x: 0, y: 475 } },
  });
  const mismatch = { supportId: "lower-support", displacementMm: 25 };
  verify(m, { status: "Checked", offsets: [mismatch, upper], mismatches: [mismatch] });
});

test("a flat stringer cannot be oriented by elevation", async () => {
  const m = await flight();
  const beam = element(m.head, "south-stringer");
  if (beam.kind !== "beam" || beam.placement?.kind !== "line") throw new Error("Expected a stringer");
  m.ok({ type: "set_element_placement", elementId: beam.id, placement: { ...beam.placement, endOffsetMm: 0 } });
  verify(m, { status: "Not checked", reason: "A flat stringer has no distinct lower and upper ends" });
});

test.each([...supports, ...stringers])("a valid stair arrival cannot replace %s", async id => {
  const m = await flight();
  const datum = element(m.head, id);
  if (datum.kind !== "beam" || datum.placement?.kind !== "line") throw new Error("Expected a beam placement line");
  m.ok({ type: "delete_elements", ids: [id], policy: "refuse" });
  // An unrelated beam with identical coordinates cannot replace the required ID.
  m.ok({
    type: "create_element", kind: "beam", elementId: "unrelated", levelId: datum.placement.levelId,
    label: "Unrelated", placement: { kind: "line", start: datum.placement.start, end: datum.placement.end },
    baseOffsetMm: datum.placement.startOffsetMm, endOffsetMm: datum.placement.endOffsetMm,
  });
  verify(m, { status: "Not checked", missing: [id] });
});
