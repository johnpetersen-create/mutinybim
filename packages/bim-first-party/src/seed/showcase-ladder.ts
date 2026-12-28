// SPDX-License-Identifier: Apache-2.0
import { carryRefusal, carryRefusalText, leanAgainst, leanProblemText, tripsFor, type Command, type PartTypeDefinition, type WalkGame } from "@permitzip/bim-kernel";
import { SERVICE_GROUP, SHOWCASE_SERVICE } from "./showcase-service";
import { showcaseTable } from "./showcase-table";
import { ON_ITS_OWN, yardPart, type YardPiece } from "./showcase-yard";

const sheetId = "sheet-g462-ladder";
/** Samples, so the building's own schedules leave them out. */
export const LADDER_GROUP = "group-g462-ladder";
const { origin, roofMm: { wide, deep, topMm } } = SHOWCASE_SERVICE;
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const FT = 304.8;
const id = (name: string) => `showcase-ladder-${name}`;

/** Where people begin, south-west of G-459's building, and where the work is, between its two units. */
const TRUCK = { x: -4500, y: -3200 } as const, WORK = { x: 5600, y: 3300 } as const;
const long = { lengthMm: 20 * FT }, short = { lengthMm: 10 * FT };

/** What lies by the truck. */
export const SHOWCASE_LADDER = {
  view: "view-g462-walk", riseMm: topMm, long, short, origin, from: TRUCK, work: WORK,
  things: [
    { id: id("long"), name: "Long ladder", hands: 2, kg: 18 }, { id: id("short"), name: "Short ladder", hands: 2, kg: 9 },
    { id: id("bag"), name: "Tool bag", hands: 1, kg: 8 }, { id: id("motor"), name: "Fan motor", hands: 1, kg: 12 }, { id: id("compressor"), name: "Compressor", hands: 2, kg: 45 },
  ],
} as const;
const [LONG, SHORT, BAG, MOTOR, COMPRESSOR] = SHOWCASE_LADDER.things;

const WIDE = 450;
/** Rails and rungs, drawn standing straight up. */
const ladder = (name: string, lengthMm: number): PartTypeDefinition => yardPart(name, [
  ...[-1, 1].map((s): YardPiece => ({ plan: [s * (WIDE / 2 - 15) - 15, -37.5, s * (WIDE / 2 - 15) + 15, 37.5], z: [0, lengthMm], material: "part.metal" })),
  ...Array.from({ length: Math.floor((lengthMm - 200) / 305) }, (_, i): YardPiece => ({ plan: [30 - WIDE / 2, -16, WIDE / 2 - 30, 16], z: [290 + 305 * i, 320 + 305 * i], material: "part.metal" })),
], [{ kind: "lean", lengthMm }]);
const bag = () => yardPart("Tool bag", [
  { plan: [-225, -115, 225, 115], z: [0, 240], material: "part.canvas" }, { plan: [-225, -20, 225, 20], z: [240, 262], material: "part.black" },
  ...[-1, 1].map((s): YardPiece => ({ plan: [s * 130 - 15, -15, s * 130 + 15, 15], z: [262, 330], material: "part.black" })), { plan: [-145, -15, 145, 15], z: [330, 360], material: "part.black" },
]);
const motor = () => yardPart("Fan motor", [
  { plan: [-130, -90, 130, 90], z: [30, 200], material: "part.blue" }, { plan: [130, -12, 200, 12], z: [103, 127], material: "part.metal" },
  ...[-1, 1].map((s): YardPiece => ({ plan: [s * 80 - 20, -100, s * 80 + 20, 100], z: [0, 30], material: "part.black" })), { plan: [-60, -45, 40, 45], z: [200, 250], material: "part.black" },
  // A lifting handle, which one hand closes round. Its type says nothing of it.
  ...[-1, 1].map((s): YardPiece => ({ plan: [s * 105 - 10, -10, s * 105 + 10, 10], z: [200, 300], material: "part.metal" })), { plan: [-115, -13, 115, 13], z: [300, 326], material: "part.metal" },
]);
const compressor = () => yardPart("Compressor", [
  { plan: [-160, -160, 160, 160], z: [40, 480], material: "part.black" }, { plan: [-190, -190, 190, 190], z: [0, 40], material: "part.metal" }, { plan: [-60, 160, 60, 210], z: [220, 340], material: "part.metal" },
]);

function game(): WalkGame {
  const things = SHOWCASE_LADDER.things, part = (name: string) => name.toLowerCase().replace(" ", "-");
  return {
    version: 1, title: "Get it on the roof", intro: "RTU-21 needs a new fan motor. Everything is by the truck, and there is no way up but a ladder.",
    bindings: {
      levels: { ground: "L1", roof: "L2" }, parts: Object.fromEntries(things.map((t) => [part(t.name), t.id])),
      places: { truck: { level: "ground", ...at(TRUCK.x, TRUCK.y), radiusMm: 3000 }, work: { level: "roof", ...at(WORK.x, WORK.y), radiusMm: 1500 }, ...Object.fromEntries([LONG, SHORT].map((t, i) => [part(t.name), { level: "ground", ...at(TRUCK.x, TRUCK.y - 700 - 800 * i) }])) },
    },
    counters: [{ id: "trips", label: "Trips" }, { id: "loaded" }],
    roles: [{ id: "mechanic", name: "Mechanic", start: "truck", many: 4 }],
    items: things.map(({ name, hands, kg }, i) => ({ part: part(name), name, hands, kg, ...(i < 2 ? { at: part(name) } : {}) })),
    // Two hands and 23 kg, what the kernel takes for one person.
    carries: {},
    objectives: [
      { id: "bag", label: "Bring the tool bag to RTU-21", role: "mechanic", points: 10, kind: "bring", part: part(BAG.name), at: "work" },
      { id: "motor", label: "Bring the fan motor to RTU-21", role: "mechanic", points: 10, kind: "bring", part: part(MOTOR.name), at: "work" },
    ],
    // A trip is leaving the truck with something taken there.
    rules: [
      { id: "loaded", when: things.map(({ name }) => ({ kind: "pick", part: part(name) })), if: [{ kind: "inside", place: "truck" }], do: [{ kind: "count", counter: "loaded", to: 1 }] },
      { id: "trip", when: [{ kind: "leave", place: "truck" }], if: [{ kind: "counter", counter: "loaded", atLeast: 1 }], do: [{ kind: "count", counter: "trips", by: 1 }, { kind: "count", counter: "loaded", to: 0 }] },
    ],
  };
}

/** G-462: a ladder to fetch, stand against G-459's building and climb, and more to bring up than one person carries at once. Run after that sheet and G-446, whose pickup it borrows. */
export function showcaseLadderSheet(): Command[] {
  const show = { discipline: "architecture", groupDisplay: { [LADDER_GROUP]: "show", [SERVICE_GROUP]: "show" } } as const, diagramId = "view-g462-lean";
  const place = (partId: string, type: string, x: number, y: number, mark: string, partType?: PartTypeDefinition, side = false): Command =>
    ({ type: "place_part", partId, typeId: type, levelId: "L1", position: at(x, y), mark, ...(side ? { mount: "on_side", offsetMm: WIDE / 2 } : { offsetMm: 0 }), ...(partType ? { partType } : {}) });
  const parts = [
    // Each ladder lies on its edge, its middle abreast of where people begin.
    place(LONG.id, id("long-type"), TRUCK.x + long.lengthMm / 2, TRUCK.y - 700, LONG.name, ladder("Ladder, 20 ft", long.lengthMm), true),
    place(SHORT.id, id("short-type"), TRUCK.x + short.lengthMm / 2, TRUCK.y - 1500, SHORT.name, ladder("Ladder, 10 ft", short.lengthMm), true),
    place(BAG.id, id("bag-type"), TRUCK.x - 900, TRUCK.y - 2200, BAG.name, bag()), place(MOTOR.id, id("motor-type"), TRUCK.x, TRUCK.y - 2200, MOTOR.name, motor()), place(COMPRESSOR.id, id("compressor-type"), TRUCK.x + 900, TRUCK.y - 2200, COMPRESSOR.name, compressor()),
    place(id("truck"), "showcase-vehicle-truck-type", TRUCK.x - 2000, TRUCK.y - 4200, "PICKUP-2"),
  ];
  const outline = [at(-9000, -9000), at(wide + 2000, -9000), at(wide + 2000, deep + 2000), at(-9000, deep + 2000)];
  const view = (viewId: string, name: string, eye: readonly [number, number, number], to: readonly [number, number, number], fovDeg: number, by: number, walkGame?: WalkGame): Command[] => [
    {
      type: "create_3d_view", viewId, name, projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(eye[0], eye[1]), z: eye[2] }, target: { ...at(to[0], to[1]), z: to[2] }, up: { x: 0, y: 0, z: 1 }, fovDeg, orthoHeightMm: 9000 },
      cropBox: { center: { ...at((wide - 7000) / 2, (deep - 7000) / 2), z: 3000 }, halfSize: { x: (wide + 11_000) / 2 + by, y: (deep + 11_000) / 2 + by, z: 3300 + by }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId, props: { ...show, visualStyle: "shaded_edges", detailLevel: "fine", atmosphere: ON_ITS_OWN, ...(walkGame ? { walkGame } : {}) } },
  ];
  // Both ladders against the edge, from the numbers a walk stands them up by.
  const [reaches, falls] = [long, short].map((l) => leanAgainst(l, { riseMm: topMm }));
  if (!reaches || !falls) return [];
  let drawn = 0;
  const draw = (item: Omit<Extract<Command, { type: "add_drawing_item" }>, "type" | "itemId" | "ownerId" | "points">, points: readonly (readonly [number, number])[]): Command =>
    ({ type: "add_drawing_item", itemId: `g462-lean-${++drawn}`, ownerId: diagramId, ...item, points: points.map(([x, y]) => ({ x, y })) });
  const FALLS = 5000;
  const leaning = (x: number, { footMm }: { readonly footMm: number }, lengthMm: number, topAt: number) => {
    const run = (topAt / Math.sqrt(lengthMm ** 2 - topAt ** 2)), top: readonly [number, number] = [x - footMm + topAt / run, topAt];
    return [
      draw({ shape: "polyline", lineStyle: { weight: "wide" } }, [[x, 0], [x, topMm], [x + 1500, topMm]]), draw({ shape: "line", lineStyle: { weight: "medium" } }, [[x - 2100, 0], [x + 1500, 0]]),
      draw({ shape: "line", lineStyle: { weight: "wide" } }, [[x - footMm, 0], top]),
      draw({ shape: "dimension", dim: { kind: "aligned", offsetMm: 0 } }, [[x - footMm, -450], [x, -450]]),
      draw({ shape: "dimension", dim: { kind: "aligned", offsetMm: 0 } }, [[x + 1150, 0], [x + 1150, topMm]]),
    ];
  };
  const topOf = (pastMm: number | null) => topMm + (pastMm ?? 0), longTop = topOf(reaches.pastMm), shortTop = topOf(falls.pastMm);
  const diagram = [
    ...leaning(0, reaches, long.lengthMm, longTop), draw({ shape: "dimension", dim: { kind: "aligned", offsetMm: 0 } }, [[1150, topMm], [1150, longTop]]),
    ...leaning(FALLS, falls, short.lengthMm, shortTop), draw({ shape: "dimension", dim: { kind: "aligned", offsetMm: 0 } }, [[FALLS - 1800, 0], [FALLS - 1800, shortTop]]),
  ];
  const needed = [LONG, BAG, MOTOR], { trips } = tripsFor({}, needed), heavy = carryRefusal({}, [], COMPRESSOR), [problem] = falls.problems;
  return [
    { type: "create_group", groupId: LADDER_GROUP, name: "G-462 Ladder and trips", description: "Synthetic yard at G-459's building; show on its own views only.", defaultVisibility: "hide" },
    { type: "create_element", elementId: id("ground"), levelId: "L1", kind: "slab", placement: { kind: "area", outline }, size: { thicknessMm: 100 } },
    ...parts,
    { type: "assign_elements_to_group", groupId: LADDER_GROUP, ids: [id("ground"), ...parts.flatMap((c) => (c.type === "place_part" ? [c.partId] : []))] },
    ...view(SHOWCASE_LADDER.view, "Get it on the roof", [TRUCK.x, TRUCK.y + 500, 1650], [3000, 0, 2600], 65, 4000, game()),
    ...view("view-g462-above", "Get it on the roof, from above", [-15_500, 1500, 10_500], [900, -2600, 600], 44, 200),
    { type: "create_view", viewId: diagramId, name: "Which ladder gets up there", viewType: "detail", crop: { min: { x: -2200, y: -900 }, max: { x: FALLS + 1800, y: longTop + 300 } }, props: { discipline: "architecture", scale: 95 } },
    ...diagram,
    { type: "create_sheet", sheetId, number: "G-462", name: "LADDER AND TRIPS", discipline: "general", group: "Coordination", sortOrder: 8462, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g462-above", sheetId, viewId: "view-g462-above", center: { x: 98, y: 80 }, scale: 165 },
    { type: "place_viewport", viewportId: "vp-g462-lean", sheetId, viewId: diagramId, center: { x: 280, y: 74 }, scale: 95 },
    showcaseTable(sheetId, "note-g462-answers", 2.6, 22, 160, 318, "ONE PERSON: TWO HANDS AND 50 LB", [
      "What | Answer | Why",
      `${LONG.name} to the roof | Gets up there | Its top comes well past the edge, so there is something to hold while stepping off`,
      `${SHORT.name} to the roof | Doesn't | ${problem ? leanProblemText(SHORT.name, problem) : ""}`,
      `The ladder, the bag and the motor | ${trips.length} trips | ${trips.map((trip, i) => `${i + 1}: ${trip.map((n) => needed[n]?.name).join(" and ")}`).join(". ")}`,
      `${COMPRESSOR.name} | Not alone | ${heavy ? carryRefusalText(COMPRESSOR.name, heavy) : ""}`,
    ]),
    {
      type: "create_text_note", itemId: "note-g462-ladder", ownerId: sheetId, at: { x: 22, y: 206 }, width: 318, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "TRY IT", bold: true }] },
        { runs: [{ text: "Open the 3D view Get it on the roof and start a walk. Pick up the long ladder and carry it to the building. Look up at the wall and press E to stand it there, then walk into it to climb. Everyone in the walk sees it and can use it. Go back for the tool bag and the motor: one goes in each hand, by its handle." }] },
        { runs: [{ text: "Take the short ladder first and the walk says why it won't do. A ladder takes both hands, so nothing else comes along with it. Nothing here edits the model. Leaving the walk puts everything back." }] },
        { runs: [{ text: "A script asks the same with games.trips and games.lean, and a part type says that it leans with PartBuilder.leans. Weights and sizes are made up, no maker's. Whether a ladder would slip isn't checked." }] },
      ],
    },
  ];
}
