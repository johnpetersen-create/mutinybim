/** @jest-environment node */
import { drawingCaps } from "@permitzip/bim-kernel";
// Showcase sheet G-460: one hollow metal opening, from its inputs to a shop drawing. Each number here is worked by hand from the sizes.
import { MeshCache } from "@permitzip/bim-geometry";
import {
  buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, dimensionLabels, elementsOfKind, executeCommand, partBodyMeshes, partSymbolLines, sceneToSvg, setPartMeshProvider, sheetProof, unitSystemOf, withUpgradePolicy,
  type Command, type DrawingItem, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { HOLLOW_METAL_BODY, HOLLOW_METAL_DEFAULT, hollowMetalDetail, hollowMetalPieceTypes, type HollowMetalOpening } from "@permitzip/bim-pack-architecture";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { installFirstPartyAddOns } from "../src";
import { HOLLOW_METAL_GROUP, HOLLOW_METAL_HOLE_GROUP, SHOWCASE_HOLLOW_METAL, showcaseHollowMetalSheet } from "../src/seed/showcase-hollow-metal";

const { sheet, views } = SHOWCASE_HOLLOW_METAL;

/** The sheet's own commands on a level and nothing else. */
function built(opening?: HollowMetalOpening): ModelState {
  const commands: readonly Command[] = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, ...showcaseHollowMetalSheet(opening)];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((model, command) => {
    const result = executeCommand(model, commandSchema.parse(command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return { ...result.model, revision: (model.revision + 1) as Revision };
  }, { modelId: "g460", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}
/** Half the elevation's width: its x runs from there to the left of the door's middle. */
const HALF = 600;
const options = { projectName: "MutinyBIM Showcase" } as const;
function printed(model: ModelState): string {
  const scene = buildSheetSceneFor(model, sheet, options);
  if (!scene) throw new Error("no sheet");
  return sceneToSvg(scene);
}

/** What a dimension prints on the sheet. */
function label(model: ModelState, item: DrawingItem): string {
  const view = model.elements[item.ownerId];
  if (view?.kind !== "view") throw new Error(`${item.id} is on no view`);
  return dimensionLabels(model, view, item)[0] ?? "";
}

const cases: readonly (readonly [string, HollowMetalOpening])[] = [
  ["LHR in a 124 wall", HOLLOW_METAL_DEFAULT],
  ["RHR in a 190 wall", { ...HOLLOW_METAL_DEFAULT, hand: "RHR", wall: { kind: "steel_stud", thicknessMm: 190 } }],
];
const models = new Map<string, ModelState>();
const modelOf = (name: string) => {
  const model = models.get(name);
  if (!model) throw new Error(`no ${name}`);
  return model;
};
const asDrawn = () => modelOf("LHR in a 124 wall");

beforeAll(async () => {
  installFirstPartyAddOns();
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  for (const [name, opening] of cases) models.set(name, built(opening));
}, 60_000);
afterAll(() => setPartMeshProvider(null));

it("prints the blank's width, the throat, both measurements of the top hinge, and what is wrong with the frame that is too shallow", () => {
  const svg = printed(asDrawn());
  // 267.2 of flat steel and eight bends of 3.569; 124 of wall and 2 each side; 2147 and 2144 less 1900; 130 and 4, less 150 and 26.
  for (const text of ["295.75", "THROAT 128", "247", "244", "10 mm deeper", "SOFFIT 69", "850.5", "56.97", "42.37", "111.91"]) expect(svg).toContain(drawingCaps(text));
});

it.each(cases)("%s: measures every dimension, in millimeters on a sheet in feet and inches", (name) => {
  const model = modelOf(name);
  expect(unitSystemOf(model.settings)).toBe("imperial");
  const dimensions = elementsOfKind(model.elements, "drawing_item").filter(({ shape }) => shape === "dimension");
  expect(dimensions.length).toBeGreaterThan(45);
  for (const item of dimensions) {
    const { id, points, dim } = item, [a, b] = points;
    if (!a || !b || !dim) throw new Error(`${id} has no points`);
    const apart = Math.abs(dim.direction === "horizontal" ? b.x - a.x : b.y - a.y);
    // Nothing typed over it, so moving a point changes what it says.
    expect({ id, typed: dim.textOverride, close: Math.abs(Number(label(model, item).split(" ").at(-1)) - apart) < 0.0051 }).toEqual({ id, typed: undefined, close: true });
    const moved = { ...item, points: [a, { x: b.x + Math.sign(b.x - a.x || 1) * 10, y: b.y + Math.sign(b.y - a.y || 1) * 10 }] };
    expect({ id, moved: Math.abs(Number(label(model, moved).split(" ").at(-1)) - apart - 10) < 0.0051 }).toEqual({ id, moved: true });
  }
});

it.each(cases)("%s: prints clean, with nothing on top of anything else", (name) => {
  expect(sheetProof(modelOf(name), sheet, options).findings.map(({ kind, message }) => `${kind}: ${message}`)).toEqual([]);
});

// The sums, the solid in the wall, the blank on the floor, the drawings and the cut list are each read for themselves.
it.each(cases)("%s: the door that swings, the flat steel, the drawings and the cut list are the same frame", (name, opening) => {
  const model = modelOf(name), worked = hollowMetalDetail(opening);
  if (!worked.ok) throw new Error(worked.problems.join(" "));
  const { size, profile, members, mechanism, h } = worked.detail;
  const typeOf = (partId: string) => {
    const part = model.elements[partId], type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
    if (type?.kind !== "part_type") throw new Error(`no ${partId}`);
    return type.definition;
  };
  const round = (n: number) => Math.round(n * 100) / 100 + 0;
  const unique = (list: readonly number[]) => [...new Set(list.map(round))].sort((a, b) => a - b);
  const span = (list: readonly number[]) => [round(Math.min(...list)), round(Math.max(...list))];

  // In 3D: how big the hinge jamb is, and where its hinge seats stop, from the corners of its solid.
  const door = typeOf(SHOWCASE_HOLLOW_METAL.opening.partId);
  const corners = (body: string) => {
    const mesh = partBodyMeshes(door, { open_deg: 0 }).find(({ id }) => id === body)?.mesh;
    if (!mesh) throw new Error(`no ${body}`);
    return Array.from({ length: mesh.positions.length / 3 }, (_, i) => [0, 1, 2].map((k) => mesh.positions[3 * i + k] ?? 0));
  };
  const jamb = corners(HOLLOW_METAL_BODY.hingeJamb), across = jamb.map(([x = 0]) => -h * x);
  expect([span(across)[1], span(jamb.map(([, y = 0]) => y)), span(jamb.map(([, , z = 0]) => z))]).toEqual([size.frameWidth / 2, [0, size.depth], [0, size.frameHeight]]);
  const seatEnds = (body: string) => unique(corners(body).filter(([, y = 0]) => Math.abs(y - opening.hinges.seatMm) < 0.01).map(([, , z = 0]) => z));
  const seats = opening.hinges.centresMm.flatMap((z) => [z - opening.hinges.heightMm / 2, z + opening.hinges.heightMm / 2]);
  expect(seatEnds(HOLLOW_METAL_BODY.hingeJamb)).toEqual(seats);
  // The leaf's seats are at the same heights, so its hinges meet the frame's.
  expect(seatEnds("leaf")).toEqual(seats);

  // On the floor: the same seats along the flat jamb, and folding it puts them the same distance from the pull face.
  const flats = elementsOfKind(model.elements, "part").filter(({ id }) => id.startsWith(SHOWCASE_HOLLOW_METAL.piece));
  const flat = flats.find(({ mark }) => mark === members.HJ.mark);
  const [outline = [], ...holes] = (partSymbolLines(typeOf(flat?.id ?? ""), {}, "plan", "fine") ?? []).flatMap((line) => (line.kind === "polyline" && line.closed ? [line.points as readonly (readonly [number, number])[]] : []));
  expect(unique(holes.flat().map(([x]) => x))).toEqual(seats);
  expect([span(outline.map(([x]) => x))[1], span(outline.map(([, y]) => y))[1]]).toEqual([size.frameHeight, round(profile.blankWidth)]);
  const rabbet = profile.faces.find(({ id }) => id === "R1");
  if (!rabbet) throw new Error("no rabbet");
  // The free edge of the pull-side return is at the top of the blank for one hand and the bottom for the other.
  const fromEdge = holes.flat().map(([, y]) => (h === 1 ? profile.blankWidth - y : y));
  expect(Math.max(...fromEdge) - rabbet.u[0] + rabbet.p[0]).toBeCloseTo(opening.hinges.seatMm, 2);

  // On paper: the heights the elevation is measured to, and the words beside the blanks and the profile.
  const dimensions = (view: string) => elementsOfKind(model.elements, "drawing_item").filter(({ ownerId, shape }) => ownerId === view && shape === "dimension");
  const heights = unique(dimensions(views.elevation).filter(({ dim }) => dim?.direction === "vertical").flatMap(({ points }) => points.map(({ y }) => y)));
  for (const z of [...opening.hinges.centresMm, size.rabbetHeight, span(jamb.map(([, , z = 0]) => z))[1]]) expect(heights).toContain(z);
  // On the hinge side, whichever hand it is.
  const hingeDims = dimensions(views.elevation).filter(({ points }) => opening.hinges.centresMm.some((z) => points.some(({ y }) => y === z)));
  expect(unique(hingeDims.flatMap(({ points }) => points.map(({ x }) => x)))).toEqual([HALF - (h * size.frameWidth) / 2]);
  const wordsOn = (view: string) => dimensions(view).map((item) => label(model, item));
  expect(wordsOn(views.flat)).toEqual(expect.arrayContaining([...opening.hinges.centresMm, size.frameHeight, round(profile.blankWidth)].map(String)));
  expect(wordsOn(views.jamb)).toEqual(expect.arrayContaining([`DEPTH ${span(jamb.map(([, y = 0]) => y))[1]}`, `THROAT ${size.throat}`]));

  // On the list: what was placed, at the blank's own size.
  const view = model.elements[views.cut];
  if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("no cut list");
  const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).rows();
  const column = (heading: RegExp) => Array.from<unknown>(rows.values.get(rows.columns.find((c) => heading.test(c.heading))?.id ?? "")?.values ?? []);
  const row = column(/MARK/).indexOf(members.HJ.mark);
  expect([column(/WIDTH/)[row], column(/LENGTH/)[row]]).toEqual([round(profile.blankWidth), size.frameHeight]);
  // At 90 degrees the leaf's thickness and the lever leave the width the sheet prints.
  expect(printed(model)).toContain(String(round(mechanism.clearAt90)));
});

it("moves only the depth when the wall changes: the thicker wall's preps are cut in the same places", () => {
  const svg = printed(modelOf("RHR in a 190 wall"));
  for (const text of ["361.75", "THROAT 194", "SOFFIT 135", "56.97", "42.37", "111.91", "247", "244"]) expect(svg).toContain(text);
});

it("places every piece on the cut list, as many as it says", () => {
  const parts = elementsOfKind(asDrawn().elements, "part").filter(({ id }) => id.startsWith(SHOWCASE_HOLLOW_METAL.piece));
  const counts: Record<string, number> = {};
  for (const { mark } of parts) counts[mark ?? "none"] = (counts[mark ?? "none"] ?? 0) + 1;
  expect(counts).toEqual({ "HM-1-HJ": 1, "HM-1-SJ": 1, "HM-1-HD": 1, "HM-1-P1": 3, "HM-1-P2": 1, "HM-1-P3": 1, "HM-1-S1": 6, "HM-1-S2": 2, "HM-1-A1": 8, "HM-1-A2": 2 });
  const svg = printed(asDrawn());
  for (const text of ["CUT LIST, ONE HM-1 FRAME", "Hinge plate", "Stud clip", "206.6", "Hinge plate shim", "164, 336, 989, 1161, 1814, 1986", "351.5 from hinge-side end"]) expect(svg).toContain(drawingCaps(text));
});

it("lists only its own frame's pieces once another frame's are placed beside them", () => {
  const listed = (model: ModelState) => {
    const view = model.elements[views.cut];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("no cut list");
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).rows();
    return Array.from<unknown>(rows.values.get(rows.columns.find((c) => c.heading === "MARK")?.id ?? "")?.values ?? []);
  };
  const own = listed(asDrawn());
  expect(own).toHaveLength(10);
  const detail = hollowMetalDetail({ ...HOLLOW_METAL_DEFAULT, mark: "HM-1-A" });
  if (!detail.ok) throw new Error("no second frame");
  const second = hollowMetalPieceTypes(detail.detail);
  expect(second.length).toBeGreaterThan(0);
  const both = withUpgradePolicy(() => true, () => second.reduce<ModelState>((model, { mark, definition }) => {
    const result = executeCommand(model, commandSchema.parse({ type: "place_part", partId: `second-${mark}`, typeId: `second-type-${mark}`, partType: definition, levelId: "L1", position: SHOWCASE_HOLLOW_METAL.origin, mark }));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, { ...asDrawn(), revision: (asDrawn().revision + 1) as Revision }));
  expect(listed(both)).toEqual(own);
});

it("stays off every other sheet, and never draws the hole in its wall", () => {
  const { elements } = asDrawn();
  for (const id of [HOLLOW_METAL_GROUP, HOLLOW_METAL_HOLE_GROUP]) expect(elements[id]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
  for (const el of Object.values(elements)) {
    if (el.kind === "part" || el.kind === "wall" || el.kind === "slab") expect(el.groupId).toBe(HOLLOW_METAL_GROUP);
    if (el.kind === "opening") expect(el.groupId).toBe(HOLLOW_METAL_HOLE_GROUP);
  }
  const shown = elementsOfKind(elements, "view").flatMap(({ props }) => Object.keys(props?.groupDisplay ?? {}));
  expect(new Set(shown)).toEqual(new Set([HOLLOW_METAL_GROUP]));
  expect(Object.keys(views)).toHaveLength(8);
});
