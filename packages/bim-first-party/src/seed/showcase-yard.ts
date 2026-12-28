// SPDX-License-Identifier: Apache-2.0
import { partDefinition, type Command, type PartTypeDefinition, type WalkGame, type WalkIf, type WalkProfile, type WalkRule } from "@permitzip/bim-kernel";
import { STEEL } from "./showcase-playable-parts";
import { showcaseTable } from "./showcase-table";
import { DUMPER_MM, siteDumper } from "./showcase-yard-dumper";

const sheetId = "sheet-g452-yard";
/** Samples, so the building's own schedules leave them out. */
export const YARD_GROUP = "group-g452-yard";
const groupId = YARD_GROUP;
const origin = { x: 60_000, y: 600_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

type Box = readonly [x0: number, y0: number, x1: number, y1: number];
const FLOOR: Box = [0, -6000, 44_000, 28_000];
const STORES = [24_000, 30_000].flatMap((x) => [11_000, 17_000].map((y) => ({ x, y })));
const BARRIERS = [...Array.from({ length: 6 }, (_, i) => 9600 + 2400 * i), 32_400, 34_800].map((x) => ({ x, y: 8300 }));
const round = ({ x, y }: { readonly x: number; readonly y: number }, w: number, d: number): Box => [x - w / 2, y - d / 2, x + w / 2, y + d / 2];
const BEAM = { x: 27_000, y: 14_000, under: 2300 } as const;

/**
 * The race's gates, in driving order: a rectangle of floor each, and the posts beside it. No machine gets from the south
 * of the yard to the north, or back, without crossing `east` or `west`, so the four in order are always a whole way round.
 */
const GATES = {
  east: { area: [23_000, 7000, 44_000, 8000], posts: [[24_900, 7500], [29_100, 7500], [36_300, 7500], [43_600, 7500]] },
  north: { area: [23_500, 20_500, 24_500, 27_500], posts: [[24_000, 20_250], [24_000, 27_750]] },
  west: { area: [0, 7800, 8400, 8800], posts: [[300, 8300], [8200, 8300]] },
  south: { area: [19_500, 500, 20_500, 7500], posts: [[20_000, 250], [20_000, 7750]] },
} as const satisfies Record<string, { readonly area: Box; readonly posts: readonly (readonly [number, number])[] }>;

type Way = readonly (readonly [x: number, y: number])[];
/** The two ways round, as the race marks them and the plan draws them: a whole lap by the alley, and what the long way does instead. */
const WAYS = {
  short: [[20_000, 4000], [27_000, 4000], [27_000, 24_000], [4200, 24_000], [4200, 4000], [20_000, 4000]],
  long: [[27_000, 4000], [40_000, 4000], [40_000, 24_000], [27_000, 24_000]],
} as const satisfies Record<string, Way>;
/** Walkers keep to a walk, 3.2 m/s, so either machine beats them round. Nobody runs, flies, or gets over a barrier. A view with a body of its own also starts the walk as it opens. */
const ON_FOOT: WalkProfile = { abilities: { sprint: false, fly: false, changeSpeed: false, jump: false, climb: false } };

const inner = { front: 845, top: 2110 } as const;
/**
 * Where `checks.move` says each machine stops, for the table. This package runs no checks, so bim-script's showcase-yard
 * test asks for real in this Showcase and fails when one of these is off.
 */
export const SHOWCASE_YARD = {
  forklift: { partId: "showcase-yard-forklift-1", meets: "showcase-yard-low-beam", travelMm: 20_000, stopsMm: 16_155, liftMm: 1000 },
  dumper: { partId: "showcase-yard-dumper-1", meets: "showcase-yard-barrier-2", travelMm: 12_000, stopsMm: 9350 },
  floor: "showcase-yard-floor", view: "view-g452-yard", origin, gates: GATES, beam: BEAM, dumperMm: DUMPER_MM,
  /** The inner rails rise half as far as the forks, so this is the most the forks can be raised and still go under. */
  liftLimitMm: 2 * (BEAM.under - inner.top),
  /** What stands on the floor, in plan. */
  solid: [...STORES.map((s) => round(s, 2400, 6000)), ...BARRIERS.map((b) => round(b, 2400, 600))],
  /** One lap on the lines marked in the race, by the alley under the beam or round the outside. */
  ways: { short: { lapMm: 2 * (22_800 + 20_000) }, long: { lapMm: 2 * (35_800 + 20_000) } },
} as const;

export type YardPiece = { readonly plan: Box; readonly z: readonly [number, number]; readonly material?: string };
const COLORS = {
  "part.red": ["Red", "#c8372d"], "part.white": ["White", "#eceae4"], "part.black": ["Black", "#24272b"], "part.yellow": ["Yellow", "#f0ae1d"],
  "part.green": ["Green", "#1f7a4d"], "part.blue": ["Blue", "#2f5f8f"], "part.rust": ["Rust red", "#9c4a34"], "part.metal": ["Bare metal", "#c3c7cb"], "part.canvas": ["Canvas", "#8a6a42"],
} as const;
type Color = keyof typeof COLORS;

/** For a study that stands on its own: another sheet's trees, streets and buildings stay out of its views. */
export const ON_ITS_OWN = { siteContext: { imagery: false, massing: false, scatter: false } } as const;

/** Plain boxes, which Moves reads exactly: a hit on one is a proven hit. */
export function yardPart(typeName: string, solids: readonly YardPiece[], behaviors?: PartTypeDefinition["behaviors"]): PartTypeDefinition {
  const used = new Set(solids.map((s) => s.material));
  return partDefinition("Site yard", {
    typeName, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: solids.map(({ plan: [x0, y0, x1, y1], z: [z0, z1], material }) => ({ kind: "box", center: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], size: [x1 - x0, y1 - y0, z1 - z0], ...(material ? { material } : {}) })),
    symbol: [{ kind: "rect", center: [0, (Math.min(...solids.map((s) => s.plan[1])) + Math.max(...solids.map((s) => s.plan[3]))) / 2], size: [2 * Math.max(...solids.map((s) => s.plan[2])), Math.max(...solids.map((s) => s.plan[3])) - Math.min(...solids.map((s) => s.plan[1]))] }],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "showcase-yard-1" },
    materials: (Object.keys(COLORS) as Color[]).filter((id) => used.has(id)).map((id) => ({ id, name: COLORS[id][0], color: COLORS[id][1], roughness: 0.6 })),
    ...(behaviors ? { behaviors } : {}),
  });
}

const SIDES = [-1, 1] as const;
/** From `from` to `to` in equal lengths, in turn one color and the other. */
const stripes = (from: number, to: number, count: number, colors: readonly [Color, Color], box: (a: number, b: number) => Omit<YardPiece, "material">): YardPiece[] =>
  Array.from({ length: count }, (_, i) => ({ ...box(from + (to - from) * i / count, from + (to - from) * (i + 1) / count), material: colors[i % 2 ? 1 : 0] }));

/** A steel site store, 2,400 x 6,000 x 2,600 over its corner posts, with ribbed sides and doors at each end. */
const store = (color: Color) => yardPart(`Site store, ${COLORS[color][0].toLowerCase()}`, [
  { plan: [-1150, -2950, 1150, 2950], z: [100, 2550], material: color },
  ...SIDES.flatMap((s) => [
    ...SIDES.map((e): YardPiece => ({ plan: [s * 1140 - 60, e * 2940 - 60, s * 1140 + 60, e * 2940 + 60], z: [0, 2600], material: color })),
    ...[[0, 140], [2480, 2600]].flatMap(([low = 0, high = 0]): YardPiece[] => [
      { plan: [s * 1170 - 30, -2880, s * 1170 + 30, 2880], z: [low, high], material: color },
      { plan: [-1080, s * 2970 - 30, 1080, s * 2970 + 30], z: [low, high], material: color },
    ]),
    ...Array.from({ length: 14 }, (_, i): YardPiece => ({ plan: [s * 1165 - 15, -2720 + 400 * i, s * 1165 + 15, -2520 + 400 * i], z: [140, 2480], material: color })),
    ...[-810, -270, 270, 810].map((x): YardPiece => ({ plan: [x - 18, s * 2968 - 18, x + 18, s * 2968 + 18], z: [140, 2480], material: STEEL })),
  ]),
]);

/** A striped beam across the alley on two posts, which stand against the stores and leave the way clear. */
const lowBeam = () => yardPart("Low beam", [
  ...stripes(-1800, 1800, 12, ["part.yellow", "part.black"], (a, b) => ({ plan: [a, 0, b, 100], z: [BEAM.under, BEAM.under + 120] })),
  ...SIDES.map((s): YardPiece => ({ plan: [s * 1750 - 50, 0, s * 1750 + 50, 100], z: [0, BEAM.under], material: STEEL })),
]);
const barrier = () => yardPart("Barrier", stripes(-1200, 1200, 3, ["part.red", "part.white"], (a, b) => ({ plan: [a, -300, b, 300], z: [0, 1000] })));

/** A post with a flag. The flag's bars say which gate it is; the last one, where a lap ends, is checkered. */
function gatePost(n: number): PartTypeDefinition {
  const bar = (i: number): YardPiece => ({ plan: [-240 + 110 * i, -30, -180 + 110 * i, 30], z: [2320, 2680], material: "part.white" });
  const flag: YardPiece[] = n < 4
    ? [{ plan: [-300, -20, 300, 20], z: [2200, 2800], material: "part.green" }, ...Array.from({ length: n }, (_, i) => bar(i))]
    : Array.from({ length: 4 }, (_, row) => stripes(-300, 300, 4, row % 2 ? ["part.black", "part.white"] : ["part.white", "part.black"], (a, b) => ({ plan: [a, -20, b, 20], z: [2200 + 150 * row, 2350 + 150 * row] }))).flat();
  return yardPart(`Gate ${n}, ${Object.keys(GATES)[n - 1]}`, [
    ...Array.from({ length: 4 }, (_, i): YardPiece => ({ plan: [-150, -150, 150, 150], z: [300 * i, 300 * (i + 1)], material: i % 2 ? "part.white" : n < 4 ? "part.green" : "part.black" })),
    { plan: [-35, -35, 35, 35], z: [1200, 2800], material: STEEL }, ...flag,
  ]);
}

const gateArea = ([x0, y0, x1, y1]: Box) => ({ ...at((x0 + x1) / 2, (y0 + y1) / 2), sizeMm: { x: x1 - x0, y: y1 - y0 } });
const passed = (atLeast: number, atMost = atLeast): WalkIf => ({ kind: "counter", counter: "gate", atLeast, atMost });

/** What each gate says once it counts: the way to the next. */
const NEXT = { east: "Next: north, two bars", north: "Next: west, three bars", west: "Next: south, checkered", south: "That's a lap. Next: east, one bar" } as const satisfies Record<keyof typeof GATES, string>;

/**
 * Three laps, each person counted apart. The gates count only in order: any other one starts the lap again, so turning
 * back never scores. Being driven doesn't matter, so a lap on foot counts too.
 */
export function yardRace(): WalkGame {
  const wrong = (gate: keyof typeof GATES, from: number, to: number): WalkRule => ({
    id: `${gate}-early`, when: [{ kind: "enter", place: gate }], if: [passed(from, to)],
    do: [{ kind: "count", counter: "gate", to: 0 }, { kind: "sound", sound: "buzzer", place: gate }, { kind: "say", text: "Out of order. Start again at the east gate", place: gate }],
  });
  const next = (gate: keyof typeof GATES, from: number): WalkRule => ({
    id: gate, when: [{ kind: "enter", place: gate }], if: [passed(from)],
    do: [{ kind: "count", counter: "gate", to: from + 1 }, { kind: "sound", sound: "chime", place: gate }, { kind: "say", text: NEXT[gate], place: gate }],
  });
  return {
    version: 1, title: "The Yard: three laps", scoreEach: true, timeLimitSeconds: 240,
    intro: "Walk up to any machine and press E. Follow the flags: east, north, west, then the checkered south gate. That is a lap, and the first to three wins. The alley is shorter, but only a forklift with its forks down fits under the beam.",
    bindings: {
      places: {
        ...Object.fromEntries(Object.entries(GATES).map(([gate, { area }]) => [gate, gateArea(area)])),
        // Beside FORKLIFT-1 and facing it, so E gets on at once.
        start: { ...at(25_000, -3000), turnDeg: 0 }, alley: at(27_000, 14_000), outside: at(40_000, 14_000),
      },
      // The two ways round: a runner goes by the alley, which is shorter.
      aisles: [
        { points: WAYS.short.map(([x, y]) => at(x, y)) },
        { points: WAYS.long.map(([x, y]) => at(x, y)) },
      ],
    },
    counters: [{ id: "gate", label: "Gates passed", each: true }, { id: "laps", label: "Laps", each: true }],
    roles: [{ id: "driver", name: "Driver", start: "start", many: 8, does: [{ kind: "patrol", places: ["alley", "north", "west", "south"] }] }],
    rules: [
      { id: "ready", when: [{ kind: "begin" }], do: [{ kind: "say", text: "First gate: east, one bar, straight ahead", seconds: 8 }] },
      next("east", 0),
      // East always starts a lap, so whoever went wrong is back in the race there, and hears why their count dropped.
      { id: "east-again", when: [{ kind: "enter", place: "east" }], if: [passed(2, 3)], do: [{ kind: "count", counter: "gate", to: 1 }, { kind: "sound", sound: "buzzer", place: "east" }, { kind: "say", text: `You missed a gate. New lap from here. ${NEXT.east}`, place: "east" }] },
      next("north", 1), wrong("north", 3, 3), next("west", 2), wrong("west", 1, 1),
      { id: "south", when: [{ kind: "enter", place: "south" }], if: [passed(3)], do: [{ kind: "count", counter: "gate", to: 0 }, { kind: "count", counter: "laps", by: 1 }, { kind: "count", counter: "score", by: 100 }, { kind: "sound", sound: "bell", place: "south" }, { kind: "say", text: NEXT.south, place: "south" }] },
      wrong("south", 1, 2),
      { id: "won", when: [{ kind: "counter", counter: "laps", atLeast: 3 }], do: [{ kind: "say", text: "Three laps! That's the race" }, { kind: "sound", sound: "cheer" }, { kind: "end", won: true }] },
    ],
  };
}

/** G-452: a yard to race forklifts and dumpers round, with a low beam on the short way. Away from the building and hidden everywhere but here. */
export function showcaseYardSheet(): readonly Command[] {
  const show = { discipline: "architecture", groupDisplay: { [groupId]: "show" } } as const;
  const { forklift, dumper, floor, liftLimitMm } = SHOWCASE_YARD;
  const mm = (n: number) => n.toLocaleString("en-US");
  const ids: string[] = [floor];
  const placed = new Set<string>();
  const place = (id: string, type: string, { x, y }: { readonly x: number; readonly y: number }, make?: () => PartTypeDefinition, more: { readonly rotationDeg?: number; readonly values?: Record<string, number> } = {}): Command => {
    const typeId = make ? `showcase-yard-${type}-type` : type, partId = `showcase-yard-${id}`;
    const partType = make && !placed.has(type) ? make() : undefined;
    placed.add(type);
    ids.push(partId);
    return { type: "place_part", partId, typeId, levelId: "L1", position: at(x, y), mark: id === "low-beam" ? "LOWBEAM-1" : id.toUpperCase(), rotationDeg: 0, ...more, ...(partType ? { partType } : {}) };
  };
  const parts: Command[] = [
    // The forklift is the one on G-444. The first waits with its forks up, facing the beam.
    place("forklift-1", "showcase-drive-truck-type", { x: BEAM.x, y: -3000 }, undefined, { values: { lift: forklift.liftMm } }),
    place("forklift-2", "showcase-drive-truck-type", { x: 23_000, y: -3000 }),
    ...[12_000, 16_800].map((x, i) => place(`dumper-${i + 1}`, "dumper", { x, y: -3000 }, siteDumper)),
    ...STORES.map((s, i) => { const color = i === 0 || i === 3 ? "part.blue" : "part.rust"; return place(`store-${i + 1}`, color.replace("part.", "store-"), s, () => store(color)); }),
    ...BARRIERS.map((b, i) => place(`barrier-${i + 1}`, "barrier", b, barrier)),
    place("low-beam", "low-beam", BEAM, lowBeam),
    // A flag faces whoever drives at it.
    ...Object.entries(GATES).flatMap(([gate, { posts }], n) => posts.map(([x, y], i) => place(`${gate}-${i + 1}`, `gate-${n + 1}`, { x, y }, () => gatePost(n + 1), { rotationDeg: gate === "north" || gate === "south" ? 90 : 0 }))),
  ];
  /** On the plan, lines and arrows from the race's own points: no view draws a game's ways yet. */
  const planId = "view-g452-plan";
  let drawn = 0;
  const draw = (item: Omit<Extract<Command, { type: "add_drawing_item" }>, "type" | "itemId" | "ownerId" | "points">, points: Way): Command =>
    ({ type: "add_drawing_item", itemId: `g452-plan-${++drawn}`, ownerId: planId, ...item, points: points.map(([x, y]) => at(x, y)) });
  const tag = (id: string, x: number, y: number, fields: readonly string[] = ["mark"]) => draw({ shape: "tag", tag: { elementId: `showcase-yard-${id}`, template: "fields", fields: [...fields], leader: false, mask: true, textSizeMm: 2.1 } }, [[x, y]]);
  /** An arrowhead halfway along each side of a way. */
  const arrows = (way: Way): Command[] => way.slice(1).map(([x1, y1], i) => {
    const [x0, y0] = way[i] ?? [x1, y1], long = Math.hypot(x1 - x0, y1 - y0), [u, v] = [(x1 - x0) / long, (y1 - y0) / long], [x, y] = [(x0 + x1) / 2, (y0 + y1) / 2];
    return draw({ shape: "region", fill: { pattern: "solid", grey: 0, tone: "ink" } }, [[x + 550 * u, y + 550 * v], [x - 550 * u - 380 * v, y - 550 * v + 380 * u], [x - 550 * u + 380 * v, y - 550 * v - 380 * u]]);
  });
  const plan = (): Command[] => [
    draw({ shape: "polyline", lineStyle: { weight: "wide" } }, WAYS.short), ...arrows(WAYS.short),
    draw({ shape: "polyline", lineStyle: { weight: "wide", pattern: "dashed" } }, WAYS.long), ...arrows(WAYS.long),
    ...Object.values(GATES).flatMap(({ posts }) => Array.from({ length: posts.length / 2 }, (_, i) => draw({ shape: "line", lineStyle: { weight: "thin", pattern: "dotted" } }, posts.slice(2 * i, 2 * i + 2)))),
    ...([["east-3", 32_700, 6100], ["north-2", 27_600, 25_800], ["west-1", 7200, 10_300], ["south-1", 23_600, 1500]] as const).map(([post, x, y]) => tag(post, x, y, ["type"])),
    tag("low-beam", BEAM.x, 12_400), tag("barrier-2", 13_600, 9800),
    tag("dumper-1", 8000, -3000), tag("dumper-2", 16_800, -5300), tag("forklift-2", 23_000, -5300), tag("forklift-1", 31_200, -3000),
  ];
  const view = (viewId: string, name: string, eye: readonly [number, number, number], to: readonly [number, number, number], fovDeg: number, box: { readonly by: number; readonly up: number }, walk?: { readonly game: WalkGame; readonly body: WalkProfile }): Command[] => {
    const [x0, y0, x1, y1] = FLOOR;
    return [
      {
        type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
        camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(to[0], to[1]), z: to[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 30_000 },
        cropBox: { center: { ...at((x0 + x1) / 2, (y0 + y1) / 2), z: box.up - 1000 }, halfSize: { x: (x1 - x0) / 2 + box.by, y: (y1 - y0) / 2 + box.by, z: box.up }, rotationDeg: 0 },
        ...(walk ? { walkProfile: walk.body } : {}),
      },
      { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine", ...(walk ? { walkGame: walk.game } : {}) } },
    ];
  };
  return [
    { type: "create_group", groupId, name: "G-452 The Yard", description: "Synthetic yard; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: floor, levelId: "L1", kind: "slab", placement: { kind: "area", outline: [at(FLOOR[0], FLOOR[1]), at(FLOOR[2], FLOOR[1]), at(FLOOR[2], FLOOR[3]), at(FLOOR[0], FLOOR[3])] }, size: { thicknessMm: 150 } },
    ...parts,
    { type: "assign_elements_to_group", groupId, ids },
    // The one to walk in goes 4 m past the floor, because a view's box cuts whatever leaves it.
    ...view(SHOWCASE_YARD.view, "The Yard", [24_600, -5400, 1700], [27_600, 6000, 1500], 65, { by: 4000, up: 6000 }, { game: yardRace(), body: ON_FOOT }),
    ...view("view-g452-above", "The Yard from above", [5000, -33_000, 24_000], [22_300, 9500, 0], 40, { by: 400, up: 2600 }),
    {
      type: "create_view", viewId: planId, name: "The Yard, plan", viewType: "floor_plan",
      crop: { min: at(FLOOR[0] - 400, FLOOR[1] - 400), max: at(FLOOR[2] + 400, FLOOR[3] + 400) }, props: { ...show, level: "Level 1", scale: 300, hiddenCategories: ["part_marks"] },
    },
    ...plan(),
    { type: "create_sheet", sheetId, number: "G-452", name: "THE YARD", discipline: "general", group: "Coordination", sortOrder: 8452, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g452-above", sheetId, viewId: "view-g452-above", center: { x: 102.5, y: 74 }, scale: 330 },
    { type: "place_viewport", viewportId: "vp-g452-plan", sheetId, viewId: planId, center: { x: 266, y: 77.5 }, scale: 300 },
    showcaseTable(sheetId, "note-g452-answers", 2.6, 22, 160, 318, "CONFIRMED CONTACTS", [
      "Drive straight ahead | Meets | Moves says | By hand",
      `FORKLIFT-1, forks raised ${mm(forklift.liftMm)} mm | Its inner rails meet LOWBEAM-1. The forks and guard pass under | ${mm(forklift.stopsMm)} mm | 14,000 + 3,000 - ${inner.front}. The rails top out at ${mm(inner.top)} + ${mm(forklift.liftMm)} / 2 = ${mm(inner.top + forklift.liftMm / 2)}, and the beam is at ${mm(BEAM.under)}`,
      `DUMPER-1 | Its skip meets BARRIER-2 | ${mm(dumper.stopsMm)} mm | 8,000 + 3,000 - ${mm(DUMPER_MM.skipFront)}`,
    ]),
    {
      type: "create_text_note", itemId: "note-g452-yard", ownerId: sheetId, at: { x: 22, y: 206 }, width: 318, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: `Open the 3D view The Yard and you are walking in it. Face FORKLIFT-1, press E and hold W. Moves stops it at the beam and the screen says what met what. Hold F for about a second to lower the forks, and the same truck goes under. The most it can lift and still fit is ${liftLimitMm} mm. A dumper never fits: its roll bar is ${mm(DUMPER_MM.top)} mm high.` }] },
        { runs: [{ text: "THE RACE. ", bold: true }, { text: `Play it from the same view: three laps, through the gates in order: east, north, west, south. A gate out of order starts the lap again. A lap is ${ways()}. The first to finish three ends it. Up to eight people play. There are four machines, so the others walk. A lap on foot counts, but either machine is faster.` }] },
        { runs: [{ text: "W A S D drives, Space brakes, and E gets on and off. R and F work the forks or the skip, and T and G tilt a mast. On G-456 the forks pick up loads. Sizes are made up, no maker's. The Showcase also holds things Moves can't read yet, so a way with nothing found in it reads not-proven, never clear. The yard-race script example checks both stops and plays the race." }] },
      ],
    },
  ];
}

function ways(): string {
  const { short, long } = SHOWCASE_YARD.ways;
  return `${short.lapMm / 1000} m by the alley, solid on the plan, and ${long.lapMm / 1000} m the long way, which is dashed`;
}
