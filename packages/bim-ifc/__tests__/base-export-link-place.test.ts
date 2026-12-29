/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` without the import's record and without `--base-placement`, for objects without property sets:
 * nothing marks them as untouched, so one somebody moved to where the file has it doesn't prove that the link sat at
 * 0,0,0,0 when more of the others are off by one shift. Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { BimElement, Command, ModelState } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfcOntoBase, type BasePlacement, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { LINK, names, went } from "./base-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";
import { importInto, run } from "./record-fixtures";

beforeAll(() => installFirstPartyAddOns());

type Spot = readonly [x: number, y: number];
const FIVE: readonly Spot[] = [[0, 0], [4000, 0], [0, 5000], [4000, 5000], [9000, 2000]];
const ZERO: BasePlacement = { dx: 0, dy: 0, dz: 0, rotationDeg: 0 };
const SHIFT: BasePlacement = { ...ZERO, dx: 12_000, dy: -7000 };
/** As `went` gives it: x, y, z and the turn. */
const FIVE_METRES = [5000, 0, 0, 0, 0];
const EXACT_PLACE = "read the link's exact place in the app (Linked models, Adjust position), if it wasn't moved since the import";
const NOT_CERTAIN = "Nothing certain in the model shows that it was there.";
const ASSUMED = "The link was taken to sit at 0,0,0,0, and nothing certain in the model shows that.";

/** Diffusers D1, D2, … at `spots`; those in `marked` have a property set, so the import marks them. */
function file(spots: readonly Spot[] = FIVE, marked: readonly string[] = []): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  t.storey("Level 2", 3500);
  spots.forEach(([x, y], i) => {
    const name = `D${i + 1}`;
    const id = t.product("Level 1", "IFCAIRTERMINAL", name, [x, y, 2700], t.body([t.extrude(t.rect(600, 400), 300)]), ".DIFFUSER.", { tag: name });
    if (marked.includes(name)) t.pset("Pset_AirTerminalTypeCommon", [id], { Reference: name });
  });
  return t.text();
}
/** With the levels already there, a raised link shows on the objects and not on the levels. */
const HOST = hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3500 }]);
const withRecord = (text: string, link?: BasePlacement): ModelState => importInto(HOST, text, "v1", link, { meshFiles: true }).model;
const imported = (text: string, link?: BasePlacement): ModelState => {
  const m = withRecord(text, link);
  return { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([, el]) => String(el.kind) !== "ifc_import")) };
};
function part(m: ModelState, text: string, name: string) {
  const el = Object.values(m.elements).find((e) => e.kind === "part" && e.provenance?.ifcGlobalId === names(text).get(name));
  if (el?.kind !== "part") throw new Error(`no ${name}`);
  return el;
}
const patched = (m: ModelState, el: BimElement): ModelState => ({ ...m, elements: { ...m.elements, [el.id]: el } });
const move = (m: ModelState, text: string, list: readonly string[], x: number, y = 0): ModelState =>
  run(m, { type: "move_elements", ids: list.map((name) => part(m, text, name).id), delta: { x, y } } as Command);
/** `name` moved to where the file has it with the link at 0,0,0,0. */
const putBack = (m: ModelState, text: string, name: string): ModelState => {
  const { position, rotationDeg, offsetMm } = part(imported(text), text, name);
  return patched(m, { ...part(m, text, name), position, rotationDeg, offsetMm });
};
const back = (m: ModelState, text: string, placement?: BasePlacement): IfcBaseExportResult =>
  exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text), ...(placement ? { placement } : {}) });
const moved = (r: IfcBaseExportResult): unknown[] => r.report.moved.map((o) => o.name);
const said = (r: IfcBaseExportResult): string => r.report.warnings.join("\n");
function refusal(m: ModelState, text: string, placement?: BasePlacement): string {
  try {
    back(m, text, placement);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return err.message;
    throw err;
  }
  return "it went through";
}

describe.each<[string, BasePlacement, string]>([
  ["moved", SHIFT, "12,-7,0,0"],
  ["moved and turned", LINK, "12.3456,-7.0123,0,30"],
  ["raised", { ...ZERO, dz: 1200 }, "0,0,1.2,0"],
])("a link that was %s, with one object put back by its shift", (_how, link, place) => {
  it("stops, gives both ways out, and goes through with the link's place", () => {
    const text = file();
    const m = putBack(imported(text, link), text, "D1");
    const words = refusal(m, text);
    expect(words).toContain("4 imported objects are moved or turned together from where the file has them, and only 1 is in place.");
    expect(words).toContain(`If the link was moved or turned before the import, try --base-placement ${place} (x, y, z in metres, then degrees), or ${EXACT_PLACE}. That number is wrong if those objects were also moved in the model.`);
    expect(words).toContain("If the link was never moved, and you moved those objects together, give --base-placement 0,0,0,0.");
    const r = back(m, text, link);
    expect(moved(r)).toEqual(["D1"]);
    // One line about the place, not two.
    expect(said(r)).toContain(NOT_CERTAIN);
    expect(said(r)).not.toContain(ASSUMED);
    expect(said(back(imported(text, link), text, link))).not.toContain(NOT_CERTAIN);
  });

  it("stops when another object was moved elsewhere too", () => {
    const text = file();
    const m = move(putBack(imported(text, link), text, "D1"), text, ["D2"], 300);
    expect(refusal(m, text)).toMatch(new RegExp(`^3 imported objects are moved or turned together .*--base-placement ${place} `));
    expect(moved(back(m, text, link))).toEqual(["D1", "D2"]);
  });
});

it("counts objects as off by one shift when the import rounded their places apart", () => {
  // Places are kept to 0.1 mm, so with this link some are off by 12000.4 and some by 12000.5.
  const text = file([[0, 0], [4000, 0], [0.06, 5000], [4000.06, 5000], [9000, 2000]]);
  const m = putBack(imported(text, { ...SHIFT, dx: 12_000.45 }), text, "D1");
  const offs = ["D2", "D3", "D4", "D5"].map((name) => (part(m, text, name).position.x - part(imported(text), text, name).position.x).toFixed(1));
  expect(new Set(offs).size).toBe(2);
  expect(refusal(m, text)).toMatch(/^4 imported objects are moved or turned together .*--base-placement 12\.000[45],-7,0,0 /);
});

it("an object in the turn's centre that was itself turned half round isn't taken for proof", () => {
  const text = file([[2000, 2500], [0, 0], [4000, 1000], [9000, 2000]]);
  const link: BasePlacement = { dx: 4000, dy: 5000, dz: 0, rotationDeg: 180 };
  const m = imported(text, link);
  const centre = part(m, text, "D1");
  const turned = patched(m, { ...centre, rotationDeg: (centre.rotationDeg + 180) % 360 });
  expect(refusal(turned, text)).toMatch(/^3 imported objects are moved or turned together .*--base-placement 4,5,0,-?180 /);
  expect(moved(back(turned, text, link))).toEqual(["D1"]);
});

it("says that the suggested place can be wrong, in the error and in the report of an export with it", () => {
  const text = file([...FIVE, [13_000, 0], [13_000, 5000], [17_000, 0], [17_000, 5000]]);
  const edited = ["D2", "D3", "D4", "D5", "D6"];
  const m = move(putBack(imported(text, SHIFT), text, "D1"), text, edited, 500);
  const words = refusal(m, text);
  // The five were moved after the import, so the place that fits them isn't the link's.
  expect(words).toMatch(/^5 imported objects .*try --base-placement 12\.5,-7,0,0 .*That number is wrong if those objects were also moved in the model\./);
  const wrong = back(m, text, { ...SHIFT, dx: 12_500 });
  expect(moved(wrong)).toEqual(["D1", "D7", "D8", "D9"]);
  expect(said(wrong)).toContain(`${NOT_CERTAIN} If it wasn't, objects nobody touched are written as moved, and real moves can be missing.`);
  expect(moved(back(m, text, SHIFT))).toEqual(["D1", ...edited]);
});

it("leaves out 0,0,0,0 when objects with a mark don't fit there", () => {
  const text = file(FIVE, ["D5"]);
  const m = putBack(imported(text, SHIFT), text, "D1");
  const words = refusal(m, text);
  expect(words).toMatch(/^3 imported objects .*try --base-placement 12,-7,0,0 /);
  expect(words).not.toMatch(/0,0,0,0|Nothing in the model shows/);
  expect(refusal(m, text, ZERO)).not.toBe("it went through");
  const r = back(m, text, SHIFT);
  expect(moved(r)).toEqual(["D1"]);
  expect(said(r)).not.toContain(NOT_CERTAIN);
});

it("points to the app when the suggested place is too rounded to fit", () => {
  const text = file([[0, 0], [1000, 0], [0, 1500], [4000, 3000]]);
  const link: BasePlacement = { dx: 23_456.7, dy: -8765.4, dz: 0, rotationDeg: 17.123 };
  const place = /--base-placement (\S+) /.exec(refusal(putBack(imported(text, link), text, "D1"), text))?.[1]?.split(",").map(Number) ?? [];
  const [x = 0, y = 0, z = 0, rotationDeg = 0] = place;
  expect(rotationDeg).not.toBe(17.123);
  const words = refusal(imported(text, link), text, { dx: x * 1000, dy: y * 1000, dz: z * 1000, rotationDeg });
  expect(words).toMatch(/^Not one object is where the file has it, /);
  expect(words).toContain(`${EXACT_PLACE}.`);
});

it("says that a rounded place can be why untouched objects seem to differ, before anyone adds --keep-original", () => {
  const text = file([[0, 0], [4000, 0], [0, 5000], [4000.06, 5000], [9000.06, 2000]]);
  const link: BasePlacement = { ...SHIFT, dx: 12_345.66 };
  const m = imported(text, link);
  // The error suggests numbers to a tenth of a millimetre, and here that isn't quite the link's place.
  expect(refusal(m, text)).toContain(`${EXACT_PLACE}. That number is right only if the link was moved or turned in the app`);
  const x = Number(/--base-placement ([\d.]+),-7,0,0 /.exec(refusal(m, text))?.[1]) * 1000;
  expect(Math.abs(x - link.dx)).toBeGreaterThan(0.01);
  const words = refusal(m, text, { ...link, dx: x });
  expect(words).toContain(`add --keep-original. A rounded --base-placement can cause this too, so give the link's exact place first: ${EXACT_PLACE}.`);
  expect(textOfBytes(back(m, text, link).bytes)).toBe(text);
  // With no place given it can't be why.
  const nudged = refusal(move(imported(text), text, ["D1"], 0.05), text);
  expect(nudged).toContain("add --keep-original.");
  expect(nudged).not.toContain("rounded");
});

describe("objects a person moved together, with the link never moved", () => {
  const text = file();
  it("more than are left stop, and go through with 0,0,0,0", () => {
    const m = move(imported(text), text, ["D1", "D2", "D3", "D4"], 5000);
    expect(refusal(m, text)).toMatch(/^4 imported objects are moved or turned together .* only 1 is in place\..*you moved those objects together, give --base-placement 0,0,0,0\./);
    const r = back(m, text, ZERO);
    expect(went(text, textOfBytes(r.bytes))).toEqual({ D1: FIVE_METRES, D2: FIVE_METRES, D3: FIVE_METRES, D4: FIVE_METRES });
    expect(said(r)).not.toContain(ASSUMED);
  });
  it("fewer than are left go through, and the report says where the link was taken to sit", () => {
    const r = back(move(imported(text), text, ["D1", "D2"], 5000), text);
    expect(went(text, textOfBytes(r.bytes))).toEqual({ D1: FIVE_METRES, D2: FIVE_METRES });
    expect(said(r)).toContain(ASSUMED);
  });
  it("more than are left, each moved another way, go through too", () => {
    const m = ["D1", "D2", "D3", "D4"].reduce((at, name, i) => move(at, text, [name], 500 * (i + 1), 70), imported(text));
    expect(moved(back(m, text))).toEqual(["D1", "D2", "D3", "D4"]);
  });
  it("nothing moved gives the file back, without that line", () => {
    const r = back(imported(text), text);
    expect(textOfBytes(r.bytes)).toBe(text);
    expect(said(r)).not.toContain(ASSUMED);
  });
});

it.each([["two objects", FIVE.slice(0, 2), ["D1"]], ["as many off as in place", FIVE.slice(0, 4), ["D1", "D2"]]] as const)("%s: nothing can tell, so it goes through and the report says so", (_what, spots, list) => {
  const text = file(spots);
  const r = back(move(imported(text), text, list, 5000), text);
  expect(moved(r)).toEqual(list);
  expect(said(r)).toContain(ASSUMED);
});

describe("what shows the place for sure", () => {
  it("an untouched object with a mark: objects moved together go through, without that line", () => {
    const text = file(FIVE, ["D5"]);
    const r = back(move(imported(text), text, ["D1", "D2", "D3", "D4"], 5000), text);
    expect(moved(r)).toEqual(["D1", "D2", "D3", "D4"]);
    expect(said(r)).not.toContain(ASSUMED);
  });
  it("the import's record: the same, and an object put back is the only one moved", () => {
    const text = file();
    const r = back(move(withRecord(text), text, ["D1", "D2", "D3", "D4"], 5000), text);
    expect(moved(r)).toEqual(["D1", "D2", "D3", "D4"]);
    expect(said(r)).not.toContain(ASSUMED);
    expect(moved(back(putBack(withRecord(text, SHIFT), text, "D1"), text))).toEqual(["D1"]);
  });
});

it("does not let a separate half-turn hide three matching translations", () => {
  const text = file();
  const base = putBack(imported(text, SHIFT), text, "D1");
  // D2 would also have the same origin shift, but only after turning the whole link.
  // Its pose cannot be used in a fit to the untouched D3, D4 and D5.
  const turned = part(imported(text, { ...SHIFT, rotationDeg: 180 }), text, "D2");
  const m = patched(base, { ...part(base, text, "D2"), position: turned.position, rotationDeg: turned.rotationDeg });
  expect(refusal(m, text)).toMatch(/^3 imported objects are moved or turned together .*--base-placement 12,-7,0,0 /);
  expect(moved(back(m, text, SHIFT))).toEqual(["D1", "D2"]);
});

it("counts 100 mm between outer objects even when the middle one is first", () => {
  for (const offsets of [[0, -50, 50], [-50, 0, 50], [50, -50, 0]]) {
    const text = file([[0, 0], ...offsets.map((x): Spot => [4000 + x, 5000])]);
    const m = putBack(imported(text, SHIFT), text, "D1");
    expect(refusal(m, text)).toMatch(/^3 imported objects are moved or turned together .*--base-placement 12,-7,0,0 /);
    expect(moved(back(m, text, SHIFT))).toEqual(["D1"]);
  }
  const close = file([[0, 0], [4000, 5000], [3951, 5000], [4049, 5000]]);
  expect(said(back(putBack(imported(close, SHIFT), close, "D1"), close))).toContain(ASSUMED);
});
