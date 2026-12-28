/** @jest-environment node */
// A frame that wraps the edge of its opening. It says the hole and the throat it is made for, and the clash check holds it, and its own steel, to them.
import { MeshCache } from "@permitzip/bim-geometry";
import { OPENING_SILL_KEY, OPENING_WRAP_OFFSET, OPENING_WRAP_PARAMS, openingWrapOf, setPartMeshProvider, withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { config, engineFor, Model } from "./fixtures";

const WRAP = { opening_wrap_width: 991, opening_wrap_height: 2182, opening_wrap_throat: 128, opening_wrap_offset: 77 };
type Stated = Partial<typeof WRAP> | null;
type Loop = readonly (readonly [number, number])[];
interface Steel { readonly plane: "base" | "center_lr" | "center_fb"; readonly loop: Loop; readonly from: number; readonly to: number; readonly cut?: true }

const stated = (values: Stated): Pick<PartTypeDefinition, "familyName" | "typeName" | "category" | "typeParams" | "typeValues" | "instanceParams" | "connectors" | "tagFields" | "symbol" | "source"> => ({
  familyName: "Frame", typeName: "Wrapped", category: "generic",
  typeParams: values ? [...OPENING_WRAP_PARAMS, OPENING_WRAP_OFFSET] : [], typeValues: values ?? {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  symbol: [{ kind: "rect", center: [0, 77], size: [1021, 154] }], source: { kind: "builtin", libraryVersion: "test" },
});
const bar = (x: readonly [number, number], y: readonly [number, number], z: readonly [number, number]): Steel => ({ plane: "base", loop: [[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]], from: z[0], to: z[1] });
/** 2 mm steel folded round a throat 128 wide, 13 in from each face and 77 back: `q` is out from the opening, 53 in all, and `y` is through the wall. */
const FOLD: Loop = [[0, 0], [53, 0], [53, 13], [51, 13], [51, 2], [2, 2], [2, 152], [51, 152], [51, 141], [53, 141], [53, 154], [0, 154]];

/** Two folded posts and a head, 1021 x 2197 outside and 154 deep, mitred at the corners, with one hole in a post. The wall runs 15 into it all round. */
function frame(values: Stated = WRAP, extra: readonly (readonly Steel[])[] = []): PartTypeDefinition {
  const post = (side: number): Steel => ({ plane: "base", loop: FOLD.map(([q, y]) => [side * (457.5 + q), y] as const), from: 0, to: 2197 });
  // Everything past the corner's 45 degree line, right through. This plane faces its low side, so y runs back from 0.
  const mitre = (side: number, past: readonly [number, number]): Steel => ({ plane: "center_fb", loop: [[side * 447.5, 2134], [side * 520.5, 2207], past], from: -160, to: 10, cut: true });
  const head: Steel = { plane: "center_lr", loop: FOLD.map(([q, y]) => [y, 2144 + q] as const), from: -510.5, to: 510.5 };
  const bodies: readonly (readonly Steel[])[] = [
    [post(-1), mitre(-1, [-447.5, 2207])], [post(1), mitre(1, [447.5, 2207]), { ...bar([450, 465], [20, 40], [900, 1000]), cut: true }], [head, mitre(-1, [-520.5, 2134]), mitre(1, [520.5, 2134])], ...extra,
  ];
  const steel = bodies.flatMap((solids, b) => solids.map((solid, n) => ({ ...solid, id: `b${b}_${n}` })));
  return {
    ...stated(values), geometry: [],
    model: {
      schema: 3, id: "frame", planDisplay: "symbol", referencePlanes: [], types: [], closures: [], symbols: [],
      sketches: steel.map(({ id, plane, loop }) => ({ id, name: id, plane, constraints: [], points: loop.map(([u, v], i) => ({ id: `p${i}`, u, v })), entities: [{ kind: "polyline", id: "e", points: loop.map((_, i) => `p${i}`), closed: true }] })),
      profiles: steel.map(({ id }) => ({ id: `${id}_o`, name: id, sketch: id, outer: { edges: ["e"] } })),
      features: steel.map(({ id, from, to, cut }) => ({ kind: "extrude", id: `${id}_s`, name: id, operation: cut ? "cut" : "join", profile: `${id}_o`, start: from, end: to })),
      // The first is the fixed piece.
      bodies: bodies.slice(1).map((solids, b) => ({ id: `b${b + 1}`, name: `b${b + 1}`, features: solids.map((_, n) => `b${b + 1}_${n}_s`) })),
      joints: bodies.slice(1).map((_, b) => ({ id: `j${b + 1}`, name: `j${b + 1}`, parent: "ground", child: `b${b + 1}`, kind: "fixed" })),
    },
  };
}
const HARD: unknown = expect.objectContaining({ rule: "clash-hard" });
/** Solid steel, 3000 long, 100 deep and 2400 tall. */
const block = (values: Stated): PartTypeDefinition => ({ ...stated(values), geometry: [{ kind: "box", center: [0, 77, 1200], size: [3000, 100, 2400] }] });

interface Case { readonly type?: PartTypeDefinition; readonly thick?: number; readonly hole?: readonly [number, number] | null; readonly at?: number; readonly off?: number; readonly turnDeg?: number; readonly skewDeg?: number }
/** What the check says of the frame. The wall runs at `turnDeg`, its middle 77 behind the frame's front. The frame is turned `skewDeg` out of it. */
function said({ type = frame(), thick = 124, hole = [991, 2182], at = 0, off = 0, turnDeg = 0, skewDeg = 0 }: Case = {}): readonly { readonly rule: string; readonly message: string; readonly hint: string }[] {
  const a = (turnDeg * Math.PI) / 180, on = (x: number, y: number) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
  const m = new Model();
  withUpgradePolicy(() => true, () => {
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", size: { thicknessMm: thick, heightMm: 2700 }, placement: { kind: "line", start: on(-1700, 77), end: on(1500, 77) } });
    if (hole) m.ok({ type: "create_hosted", elementId: "hole", kind: "opening", openingType: "opening", mark: "H-1", hostId: "w", s: 1700, side: 1, size: { widthMm: hole[0], heightMm: hole[1] }, values: { [OPENING_SILL_KEY]: 0 } });
    m.ok({ type: "place_part", partId: "frame", typeId: "frame-type", partType: type, levelId: "lvl-1", position: on(at, off), rotationDeg: turnDeg + skewDeg, mark: "F-1" });
  });
  return engineFor(m.head).check({ config: config({ ruleset: "issue" }) }).filter((f) => f.elementIds.some((id) => id === "frame") && f.rule.startsWith("clash-")).map((f) => ({ rule: f.rule, message: f.message, hint: f.fix?.hint ?? "" }));
}

it("passes in the hole it is made for, whichever way the wall runs", () => {
  for (const turnDeg of [0, 90, 180, 30]) expect({ turnDeg, said: said({ turnDeg }) }).toEqual({ turnDeg, said: [] });
});

it("is measured on its own steel when the type says nothing of a wrap, or only part of it", () => {
  const { opening_wrap_throat: _throat, ...partly } = WRAP;
  for (const type of [frame(null), frame(partly)]) {
    expect(openingWrapOf(type)).toBeNull();
    expect(said({ type })).toEqual([]);
    for (const amiss of [{ thick: 130 }, { off: 20 }, { at: 40 }]) expect({ amiss, said: said({ type, ...amiss }) }).toEqual({ amiss, said: [HARD] });
  }
});

it("asks for the hole it is made for, never one as big as the frame", () => {
  const [small] = said({ hole: [960, 2182] });
  expect(small).toMatchObject({ rule: "clash-hard", message: expect.stringContaining("opening H-1 is too small for it (needs 3'-3 1/16\" x 7'-1 15/16\" clear)") });
  // 991 mm is 39.02 in. A hole as big as the frame would be 40.2.
  expect(small?.hint).toMatch(/^enlarge opening H-1 to at least 3'-3 1\/16"/);
  expect(said({ hole: [993, 2184] })).toEqual([]);
});

it("says when it stands off the hole", () => {
  expect(said({ at: 40 })).toEqual([expect.objectContaining({ rule: "clash-hard", message: expect.stringContaining("off-centre") })]);
});

it("says when the wall is too thick for the throat, or off its middle", () => {
  expect(said({ thick: 130 })).toEqual([{ rule: "clash-hard", message: expect.stringMatching(/ has a throat of 5\.039", and wall Wall is 5\.118" thick$/), hint: "make the frame for a 5.118\" wall, or make the wall thinner" }]);
  // Two each side is all the room there is.
  expect(said({ off: 2 })).toEqual([]);
  expect(said({ off: 20 })).toEqual([expect.objectContaining({ rule: "clash-hard", message: expect.stringMatching(/has its throat 0\.787" off the middle of wall Wall/), hint: expect.stringContaining("across the wall") })]);
});

it("clashes where there is no hole, or its steel runs on into the wall", () => {
  expect(said({ hole: null })).toEqual([expect.objectContaining({ rule: "clash-hard", message: expect.stringMatching(/ into wall Wall$/) })]);
  expect(said({ type: frame(WRAP, [[bar([490, 710], [57, 97], [980, 1020])]]) })).toEqual([HARD]);
});

// What a type states is typed by hand or by a script, and the solid doesn't change with it.
describe.each([["no solid engine", false], ["a solid engine", true]])("with %s, no stated number hides a clash", (_, engine) => {
  beforeAll(async () => { if (engine) setPartMeshProvider(new MeshCache(await nodeManifoldEngine())); });
  afterAll(() => setPartMeshProvider(null));

  it("passes an honest frame, and says when its wall is too thick", () => {
    expect(said()).toEqual([]);
    expect(said({ thick: 400 })).toEqual([expect.objectContaining({ rule: "clash-hard", message: expect.stringContaining("has a throat of") })]);
  });

  it("clashes with a wall that swallows the frame, whatever throat is typed", () => {
    for (const opening_wrap_throat of [400, 500, 9999]) expect(said({ thick: 400, type: frame({ ...WRAP, opening_wrap_throat }) })).toEqual([HARD]);
  });

  it("clashes with a solid block in the wall, whatever hole is stated", () => {
    expect(said({ type: block(WRAP) })).toEqual([HARD]);
    expect(said({ type: block({ ...WRAP, opening_wrap_width: 100, opening_wrap_height: 100 }), hole: [100, 100] })).toEqual([HARD]);
  });

  it("clashes when steel fills the throat where the wall runs", () => {
    expect(said({ type: frame(WRAP, [[bar([495.5, 510.5], [15, 139], [0, 2000])]]) })).toEqual([HARD]);
  });

  it("clashes with a bar in the wall that has a leaning slot through it, its corners rounded", () => {
    const slot: Steel = { plane: "center_fb", loop: [[-527.71, 733.11], [-508.59, 727.26], [-333.16, 1301.04], [-352.29, 1306.89]], from: -160, to: 10, cut: true };
    expect(said({ type: frame(WRAP, [[bar([-1400, -300], [57, 97], [1000, 1040]), slot]]) })).toEqual([HARD]);
  });

  it("clashes when it is turned in the wall, however small the hole it states", () => {
    const tiny = frame({ ...WRAP, opening_wrap_width: 0.5, opening_wrap_height: 10, opening_wrap_throat: 9999 });
    for (const [type, skewDeg] of [[tiny, 45], [tiny, 1], [frame(), 1], [frame(), 90]] as const) expect({ skewDeg, said: said({ type, skewDeg }) }).toEqual({ skewDeg, said: [HARD] });
  });
});
