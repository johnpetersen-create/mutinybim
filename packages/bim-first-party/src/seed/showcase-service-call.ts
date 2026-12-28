// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";
import { LADDER_GROUP, SHOWCASE_LADDER } from "./showcase-ladder";
import { PANEL, playable, STEEL } from "./showcase-playable-parts";
import { SERVICE_GROUP, SHOWCASE_SERVICE } from "./showcase-service";
import { RECORDED_SERVICE_ANSWERS, RECORDED_SERVICE_CALLS } from "./showcase-service-call.recorded";
import { showcaseTable } from "./showcase-table";
import { ON_ITS_OWN } from "./showcase-yard";

const sheetId = "sheet-g464-service-call";
export const SERVICE_CALL_GROUP = "group-g464-service-call";
const { origin } = SHOWCASE_SERVICE;
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

/** One game for each of G-459's units, played with what lies by G-462's truck. */
export const SHOWCASE_SERVICE_CALL = { control: "showcase-service-control", calls: ["view-g464-call-1", "view-g464-call-2"], from: SHOWCASE_LADDER.from } as const;

/** The first unit's own control, on the wall by the ground: its cover flips up. */
function control(): PartTypeDefinition {
  return playable("Unit control",
    [{ name: "cover", label: "Cover angle", kind: "angle", min: 0, max: 110, default: 0 }],
    [{ id: "case", plan: [-110, -20, 110, 20], z: [0, 150], material: PANEL }, { id: "cover", plan: [-100, -32, 100, -22], z: [6, 144], material: STEEL }],
    [{ id: "cover", name: "Cover", piece: "cover", joint: { kind: "revolute", axis: { at: { x: 0, y: -22, z: 144 }, along: "x" }, value: { formula: "-cover" } } }],
    [{ id: "cover", name: "The control's cover", trigger: "use", body: "cover", seconds: 0.4, states: [{ name: "Shut", action: "Shut", values: { cover: 0 } }, { name: "Open", action: "Open", values: { cover: 100 } }] }], "Service ground");
}

/** What the games need besides G-459's building and G-462's things. The recording runs this first. */
export const serviceCallGround = (): Command[] => [
  { type: "place_part", partId: SHOWCASE_SERVICE_CALL.control, typeId: "showcase-service-control-type", partType: control(), levelId: "L1", position: at(8000, -20), offsetMm: 1300, mark: "TC-21" },
];

/** G-464: a job on each of two units, and what the building says about it. The games are recorded from `games.serviceCall`. Run after G-459's and G-462's sheets. */
export function showcaseServiceCallSheet(): Command[] {
  const show = { discipline: "architecture", groupDisplay: { [SERVICE_CALL_GROUP]: "show", [SERVICE_GROUP]: "show", [LADDER_GROUP]: "show" }, visualStyle: "shaded_edges", detailLevel: "fine", atmosphere: ON_ITS_OWN } as const;
  const made = [...serviceCallGround(), ...RECORDED_SERVICE_CALLS], aboveId = "view-g464-above";
  const can = { true: "Yes", false: "No", null: "Not proven" } as const;
  return [
    { type: "create_group", groupId: SERVICE_CALL_GROUP, name: "G-464 The service call", description: "Synthetic; show on its own views only.", defaultVisibility: "hide" },
    ...made,
    { type: "assign_elements_to_group", groupId: SERVICE_CALL_GROUP, ids: made.flatMap((c) => (c.type === "place_part" ? [c.partId] : [])) },
    ...SHOWCASE_SERVICE_CALL.calls.map((viewId): Command => ({ type: "set_view_properties", viewId, props: show })),
    {
      type: "create_3d_view", viewId: aboveId, name: "The service call, from above", projection: "perspective", showCropBox: false,
      camera: { eye: { ...at(-3500, -13_500), z: 16_000 }, target: { ...at(2600, -300), z: 700 }, up: { x: 0, y: 0, z: 1 }, fovDeg: 44, orthoHeightMm: 9000 },
      cropBox: { center: { ...at(2500, -500), z: 3000 }, halfSize: { x: 11_700, y: 8700, z: 3500 }, rotationDeg: 0 },
    },
    { type: "set_view_properties", viewId: aboveId, props: show },
    { type: "create_sheet", sheetId, number: "G-464", name: "THE SERVICE CALL", discipline: "general", group: "Coordination", sortOrder: 8464, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g464-above", sheetId, viewId: aboveId, center: { x: 180, y: 87 }, scale: 175 },
    showcaseTable(sheetId, "note-g464-answers", 2.6, 22, 170, 318, "CAN THE JOB BE DONE, MEASURED ON THIS ROOF ALONE", [
      "Unit | Way | Possible | Trips from the truck | What stops them",
      ...RECORDED_SERVICE_ANSWERS.flatMap(({ unit, ways, stops }) => ways.map(({ label, possible, trips }) =>
        `${unit} | ${label} | ${can[`${possible}`]} | ${trips.map((trip, i) => `${i + 1}: ${trip.join(" and ")}`).join(". ") || "None"} | ${possible === false ? stops.join(" ") : "Nothing measured"}`)),
    ]),
    {
      type: "create_text_note", itemId: "note-g464-service-call", ownerId: sheetId, at: { x: 22, y: 215 }, width: 318, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: "PLAY IT", bold: true }] },
        { runs: [{ text: "Open the view Service RTU-21 or Service RTU-22 and start a walk. You begin at the truck and carry what two hands and 50 lb allow. Stand the long ladder against the wall, go back for the tool bag, then climb and open the unit. RTU-21's fault also shows at TC-21 by the ground, and the end compares the two ways in trips and minutes. RTU-22 can't be opened, and the end lists why. That list is what to fix in the design." }] },
        { runs: [{ text: "A script makes such a game from equipment already in a model with games.serviceCall, and gets the same list with the ids of what is in the way. Anything it can't read, such as an attached model that isn't loaded, is listed as not checked, with the reason, and is never counted as possible or not. Sizes are made up, no maker's." }] },
      ],
    },
  ];
}
