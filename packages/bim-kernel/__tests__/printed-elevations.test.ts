/**
 * @jest-environment node
 *
 * An elevation prints as it is modelled, to 1/16 in. One that still isn't what
 * the words say carries a ±. Level heads used to round to 1/2 in. and tags to
 * a whole inch, with nothing to show it: a level at 22'-7 3/8" printed
 * EL. 22'-7 1/2".
 */
import { buildViewScene, DEFAULT_DIMENSION_STYLE, dimensionLabels, elevationText, formatLength, tagFieldValue, tagLines, type DrawingItem, type ModelState } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const IN = 25.4;
const FT = 304.8;
const at = (feet: number, inches: number) => feet * FT + inches * IN;
const LEVELS = [["Mezzanine", at(8, 5.75)], ["Upper", at(22, 7.375)], ["Pit", -at(1, 2.125)], ["Odd", at(15, 0) + 0.7]] as const;

function building(levels: readonly (readonly [string, number])[] = LEVELS): Log {
  const m = twoLevels("printed-elevations");
  for (const [name, elevationMm] of levels) m.ok({ type: "create_level", levelId: name, name, elevationMm });
  for (const [viewId, viewType] of [["sec", "section"], ["elev", "elevation"]] as const) {
    m.ok({
      type: "create_view", viewId, name: viewId, viewType, crop: { min: { x: -1000, y: -1000 }, max: { x: 9000, y: 9000 } },
      props: { scale: 50, section: { start: { x: -1000, y: 2000 }, end: { x: 9000, y: 2000 }, depthMm: 3000, direction: 1 } },
    });
  }
  return m;
}
const metric = (model: ModelState): ModelState => ({ ...model, settings: { ...model.settings, unitSystem: "metric" } });
/** The line printed under each level's name. */
function heads(model: ModelState, viewId: string): Record<string, string> {
  const texts = buildViewScene(model, viewId).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text.replace(/[\u00a0\u202f]/g, " ")] : []));
  return Object.fromEntries(texts.flatMap((t, i) => (t.startsWith("EL. ") ? [[texts[i - 1], t]] : [])));
}

describe("elevationText", () => {
  it.each([
    [at(22, 7.375), `22'-7 3/8"`],
    [at(8, 5.75), `8'-5 3/4"`],
    [at(8, 5.0625), `8'-5 1/16"`],
    [-at(8, 5.75), `-8'-5 3/4"`],
    [0, `0'-0"`],
    // Kept to the whole millimetre, as levels are: 9'-0" is stored as 2743.
    [2743, `9'-0"`],
    [3353, `11'-0"`],
    // Between two sixteenths.
    [at(9, 0) + 0.7, `9'-0"±`],
    [-at(9, 0) - 0.7, `-9'-0"±`],
    [at(9, 0) + 0.9, `9'-0 1/16"±`],
  ])("prints %d mm as %s", (mm, text) => expect(elevationText(mm)).toBe(text));

  it("prints whole millimetres in a metric model, as before", () => {
    for (const mm of [2743, 2743.4, -350]) expect(elevationText(mm, "metric").replace(/[\u00a0\u202f]/g, " ")).toBe(`${mm < 0 ? "-" : ""}${Math.abs(mm) >= 1000 ? "2 743" : "350"} mm`);
  });
});

describe("printed on a drawing", () => {
  it.each(["sec", "elev"])("the level heads of the %s view print each level's own elevation", (viewId) => {
    expect(heads(building().head, viewId)).toMatchObject({
      UPPER: `EL. 22'-7 3/8"`, MEZZANINE: `EL. 8'-5 3/4"`, PIT: `EL. -1'-2 1/8"`, ODD: `EL. 15'-0"±`, "LEVEL 1": `EL. 0'-0"`,
    });
    expect(heads(metric(building().head), viewId)).toMatchObject({ UPPER: "EL. 6 893 mm", MEZZANINE: "EL. 2 584 mm", ODD: "EL. 4 573 mm" });
  });

  const spot = (style?: Record<string, unknown>): DrawingItem => ({ id: "s", dim: { kind: "spot_elevation", offsetMm: 0, ...(style ? { style } : {}) }, points: [{ x: 0, y: at(8, 5.8125) }, { x: 500, y: 3000 }] } as unknown as DrawingItem);
  it("a spot elevation prints to 1/16 in., or as its own style says", () => {
    const { head } = building();
    const view = element(head, "sec");
    if (view.kind !== "view") throw new Error("not a view");
    expect(dimensionLabels(head, view, spot())).toEqual([`EL. +8'-5 13/16"`]);
    expect(dimensionLabels(head, view, spot({ textSizeMm: 2 }))).toEqual([`EL. +8'-5 13/16"`]);
    expect(dimensionLabels(head, view, spot({ roundTo: 1 }))).toEqual([`EL. +8'-6"`]);
    expect(dimensionLabels(head, view, spot({ units: "ft", roundTo: 0.01 }))).toEqual([`EL. +8.48'`]);
    expect(dimensionLabels(metric(head), view, spot())).toEqual(["EL. +2586"]);
  });

  it("a tag's elevation field and a ceiling's height print to 1/16 in.", () => {
    const m = building();
    m.ok({ type: "route_run", idPrefix: "run", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 2 * IN, material: "copper" }, elevationMm: at(8, 5.75), system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, points: [{ x: 500, y: 500 }, { x: 3000, y: 500 }] });
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }], heightMm: at(8, 5.75) }] });
    const run = element(m.head, "run-s1");
    const elevation = (model: ModelState, units?: "ft_in" | "in" | "ft") => tagFieldValue(model, run, "elevation", units ? { units } : {});
    expect([elevation(m.head), elevation(m.head, "ft_in"), elevation(m.head, "in")]).toEqual([`8'-5 3/4"`, `8'-5 3/4"`, `101 3/4"`]);
    expect(elevation(m.head, "ft")).toBe("8.48'");
    expect(elevation(metric(m.head))).toBe("2584");
    expect(tagLines(m.head, { elementId: "clg", template: "mark", leader: false })).toEqual([`8'-5 3/4"`]);
  });
});

// A dimension and an elevation on one sheet, set to the same 1/16 in., read alike: the zero inch stays in 5'-0 3/8".
it.each([[at(5, 0.375), `5'-0 3/8"`], [at(5, 0.0625), `5'-0 1/16"`], [at(0, 0.375), `0'-0 3/8"`], [at(5, 0), `5'-0"`], [at(4, 11.99), `5'-0"`]])("prints %d mm as a dimension does", (mm, text) => {
  expect(elevationText(mm)).toBe(text);
  expect(formatLength(mm, { ...DEFAULT_DIMENSION_STYLE, roundTo: 1 / 16 })).toBe(text);
});
