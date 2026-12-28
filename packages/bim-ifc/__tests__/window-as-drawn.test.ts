/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeClassRegistry, classSolidsOf, landImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { WINDOW_PARTITIONING } from "@permitzip/bim-pack-architecture";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc4Architecture, importIfc, type StepFile } from "../src";
import { PROJECT, exported, num, ofType, ref, refs } from "./a13a-ifc-support";
import { hostModel } from "./i9-fixtures";

beforeAll(() => installFirstPartyAddOns());

const STOREFRONT = { "architecture.wall_function": "CURTAIN", "material.id": "architecture.curtain_wall_glass" };
const PARTITIONING = "architecture.window_partitioning";
const DEPTH = "architecture.frame_depth";
const OFFSET = "opening.fill_offset_mm";
type Values = Record<string, string | number | boolean>;

/** One window or door in a slanted wall, so each part must be turned back into its own axes. */
function model(values: Values, opts: { readonly wall?: Values; readonly kind?: "window" | "door"; readonly side?: 1 | -1 } = {}): ModelState {
  const m = twoLevels("as-drawn");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4800, y: 3600 } }, values: opts.wall ?? {} });
  m.ok({ type: "create_hosted", elementId: "o", mark: "W1", kind: "opening", openingType: opts.kind ?? "window", hostId: "wall", s: 1900, side: opts.side ?? 1,
    size: { widthMm: 1200, heightMm: 1500 }, values });
  return m.head;
}

function back(input: string): ModelState {
  const host = hostModel();
  const plan = importIfc(input, { model: host, referenceId: "ref", sourceKey: "test", sourceId: "v1", label: "As drawn", disciplines: ["architecture"] });
  const landed = withUpgradePolicy(() => true, () => landImport(host, plan.records));
  expect(landed.dropped).toEqual([]);
  return landed.model;
}

const only = (m: ModelState) => {
  const all = Object.values(m.elements).flatMap((e) => (e.kind === "opening" ? [e] : []));
  expect(all).toHaveLength(1);
  return all[0]!;
};

const r = (n: number) => Math.round(n * 10) / 10 + 0;
/** The solids the model draws, to 0.1 mm. */
const drawn = (m: ModelState) => classSolidsOf(only(m), { elements: m.elements, floorMm: 0 }, activeClassRegistry())!.map(({ shape, look }) =>
  [look ?? null, shape.form === "prism" ? [r(shape.z0), r(shape.z1), ...shape.outline.map((p) => `${r(p.x)},${r(p.y)}`).sort()] : shape.form]);

/** Each solid of the one window's body: its height, and whether it is styled as glass. */
function body(file: StepFile) {
  const [window, ...more] = ofType(file, "IFCWINDOW");
  expect(more).toHaveLength(0);
  const rep = file.entities.get(refs(file.entities.get(ref(window!, 6))!, 2)[0]!)!;
  const styles = ofType(file, "IFCSTYLEDITEM");
  return refs(rep, 3).map((id) => {
    const styled = styles.find((s) => ref(s, 0) === id);
    const shade = styled && file.entities.get(refs(file.entities.get(refs(styled, 1)[0]!)!, 2)[0]!);
    return [r(num(file.entities.get(id), 3)!), (num(shade, 1) ?? 0) > 0] as const;
  });
}

describe.each([["an ordinary wall", {}], ["a storefront", STOREFRONT]] as const)("a window in %s", (_where, wall) => {
  it.each(WINDOW_PARTITIONING)("partitioned %s goes out as the parts drawn, its panes as glass, and comes back the same", (partitioning) => {
    const m = model({ [PARTITIONING]: partitioning }, { wall });
    const { file, text } = exported(m);
    const parts = classSolidsOf(only(m), { elements: m.elements, floorMm: 0 }, activeClassRegistry())!;
    expect(parts.some((p) => p.look === "glazing")).toBe(true);
    expect(body(file)).toEqual(parts.map(({ shape, look }) => [shape.form === "prism" ? r(shape.z1 - shape.z0) : null, look === "glazing"]));
    const again = back(text);
    expect(drawn(again)).toEqual(drawn(m));
    expect(only(again).values).toEqual({ [PARTITIONING]: partitioning });
  });

  it.each([
    ["at the usual sill", {}], ["at a low sill", { "opening.sill_mm": 600 }], ["on the floor", { "opening.sill_mm": 0 }],
    ["with a shallow frame", { [DEPTH]: 90 }], ["off the wall's middle", { [OFFSET]: 40, [DEPTH]: 90 }], ["outside the wall", { [OFFSET]: -230, [DEPTH]: 90 }],
    ["measured on the wall's middle", { [OFFSET]: 0, [DEPTH]: 90 }], ["off the middle, as deep as the wall", { [OFFSET]: 25 }],
    ["in a hole larger all round", { "opening.cut_start_mm": 20, "opening.cut_end_mm": 20, "opening.cut_above_mm": 20, "opening.cut_below_mm": 20 }],
    ["in a hole larger at one end", { "opening.cut_start_mm": 60 }],
    ["off the middle in a hole larger at one end", { [OFFSET]: -30, [DEPTH]: 90, "opening.cut_end_mm": 60, "opening.cut_above_mm": 30 }],
  ] as const)("%s comes back with the same values, in the same place, drawn the same", (_what, values) => {
    for (const side of [1, -1] as const) {
      const m = model(values, { wall, side });
      const again = back(exported(m).text);
      expect(only(again)).toMatchObject({ offset: 1900, width: 1200, height: 1500, position: only(m).position });
      expect(only(again).values ?? {}).toEqual(values);
      expect(drawn(again)).toEqual(drawn(m));
    }
  });
});

it.each([
  ["with a shallow frame", { [DEPTH]: 90 }], ["off the wall's middle", { [OFFSET]: 40, [DEPTH]: 90 }],
  ["in a hole larger at one end", { "opening.cut_start_mm": 60, "opening.cut_above_mm": 30 }],
] as const)("a glazed door %s comes back where it was, on either side", (_what, values) => {
  for (const side of [1, -1] as const) {
    const m = model({ ...values, "architecture.glazed_leaf": true }, { kind: "door", side });
    const again = back(exported(m).text);
    expect(only(again)).toMatchObject({ offset: 1900, position: only(m).position, values });
    expect(drawn(again)).toEqual(drawn(m));
  }
});

it("stands where it did in a wall with a sloped top, which comes back running the other way", () => {
  const m = model({ [OFFSET]: 40, [DEPTH]: 90, "opening.cut_start_mm": 60 });
  const wall = m.elements.wall!;
  const sloped = { ...m, elements: { ...m.elements, wall: { ...wall, bodyProfile: [{ atMm: 0, baseMm: 0, topMm: 3000 }, { atMm: 6000, baseMm: 0, topMm: 4000 }] } as typeof wall } };
  const again = back(exported(sloped).text);
  expect(only(again)).toMatchObject({ offset: 4100, position: only(m).position, values: { [OFFSET]: -40, [DEPTH]: 90, "opening.cut_end_mm": 60 } });
  // The same solids, whichever way each outline runs.
  expect(drawn(again)).toEqual(expect.arrayContaining(drawn(sloped)));
});

it("reads a frame's depth from the window's type", () => {
  const m = twoLevels("typed");
  m.ok({ type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_element_type", typeId: "type", name: "Slim", forKinds: ["opening"], values: { [DEPTH]: 90 } });
  m.ok({ type: "create_hosted", elementId: "o", mark: "W1", kind: "opening", openingType: "window", hostId: "wall", typeId: "type", s: 1900, side: 1, size: { widthMm: 1200, heightMm: 1500 } });
  expect(drawn(back(exported(m.head).text))).toEqual(drawn(m.head));
});

it("a file that says none of it, as one box, comes in measured as before", () => {
  const m = model({ [OFFSET]: 40, [DEPTH]: 90 });
  const { file, text } = exported(m);
  // The window's own placement, with one plain box for a body, as this program wrote it before.
  const window = ofType(file, "IFCWINDOW")[0]!;
  const add = [
    "#900001=IFCCARTESIANPOINT((0.,0.));", "#900002=IFCAXIS2PLACEMENT2D(#900001,$);", "#900003=IFCRECTANGLEPROFILEDEF(.AREA.,$,#900002,1200.,90.);",
    "#900004=IFCCARTESIANPOINT((0.,0.,0.));", "#900005=IFCAXIS2PLACEMENT3D(#900004,$,$);", "#900006=IFCDIRECTION((0.,0.,1.));", "#900007=IFCEXTRUDEDAREASOLID(#900003,#900005,#900006,1500.);",
    `#900008=IFCSHAPEREPRESENTATION(#${ref(file.entities.get(refs(file.entities.get(ref(window, 6))!, 2)[0]!)!, 0)},'Body','SweptSolid',(#900007));`, "#900009=IFCPRODUCTDEFINITIONSHAPE($,$,(#900008));",
  ].join("\n");
  const old = text.replaceAll("'FillOffset'", "'Other'").replaceAll("'FrameDepth'", "'Another'")
    .replace(new RegExp(`(#${window.id}=IFCWINDOW\\([^;]*?),#${ref(window, 6)},`), "$1,#900009,").replace(/ENDSEC;\s*END-ISO/, `${add}\nENDSEC;\nEND-ISO`);
  expect(only(back(old)).values).toEqual({ [OFFSET]: 40, [DEPTH]: 90 });
});

it("writes a window as drawn in the IFC4 architecture profile too", () => {
  const { text } = exportIfc4Architecture({ model: model({}), project: PROJECT, timeStamp: "2026-11-04T00:00:00" });
  // The window's six solids and the wall.
  expect(text.match(/IFCSTYLEDITEM\(/g)?.length).toBe(7);
});
