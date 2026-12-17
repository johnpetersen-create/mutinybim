// SPDX-License-Identifier: Apache-2.0
import { AIR_DEVICE_SCHEDULE } from "@permitzip/bim-pack-mechanical";
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const IN = 25.4;
const FT = 304.8;
// Far outside the campus, east of the P-001 plumbing details.
const X0 = 320_000;
const Y = 250_000;

export const AIRFLOW_GROUP = "group-m401-airflow";
export const AIRFLOW_SYSTEM = "sys-m401-ea";
export const AIRFLOW_RUN = "m401-ea";
export const AIRFLOW_GRILLES = ["m401-eg-1", "m401-eg-2", "m401-eg-3"] as const;
/** EG-1 to EG-3: the grilles' marks. */
export const AIRFLOW_GRILLE_MARKS = AIRFLOW_GRILLES.map((_, i) => `EG-${i + 1}`);
export const AIRFLOW_TYPE_ID = "showcase:exhaust-grille-6x6@1";
export const AIRFLOW_SHEET = "sheet-m401";
export const AIRFLOW_VIEW = "view-m401-airflow";
export const AIRFLOW_SCHEDULE_VIEW = "view-m401-air-devices";
/** Design exhaust per bath, CFM. */
export const AIRFLOW_BATH_CFM = 50;

/**
 * A 6x6 ceiling exhaust grille drawn the way many library grilles are: a face
 * and a 4" neck, with no `airflow` parameter and no flow on its neck.
 */
const BARE_EXHAUST_GRILLE: PartTypeDefinition = {
  familyName: "Exhaust grille, ceiling",
  typeName: '6x6, 4" neck',
  category: "air_terminal",
  description: "Showcase bath exhaust grille with no airflow parameter: its design airflow is the Mechanical add-on's mechanical.airflow.",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [{ id: "neck", label: "Neck", domain: "duct", systemKind: "exhaust_air", position: [0, 0, 2 * IN], direction: [0, 0, 1], shape: "round", diameter: 4 * IN, endType: "mechanical.flanged", flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, IN], size: [6 * IN, 6 * IN, 2 * IN] }],
  symbol: [
    { kind: "rect", center: [0, 0], size: [6 * IN, 6 * IN], fill: "mask", pen: "medium" },
    { kind: "rect", center: [0, 0], size: [3.6 * IN, 3.6 * IN] },
  ],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

/**
 * M-401: three bath exhaust grilles on an ERV exhaust run (#1245). What
 * `mechanical.connectDiffusers(ctx, { from: grilles.map((part) => ({ part, cfm: 50 })), into })`
 * sends for a grille whose type has no `airflow` parameter: the design
 * airflow as `mechanical.airflow` on each grille, then one `connect_into`.
 * The run upstream of all three carries 150 CFM.
 */
export function showcaseAirTerminalAirflowRuns(): readonly Command[] {
  const level = "L1";
  return [
    {
      type: "route_run",
      idPrefix: AIRFLOW_RUN,
      levelId: level,
      domain: "duct",
      size: { shape: "round", diameter: 6 * IN },
      elevationMm: Math.round(10 * FT),
      system: { id: AIRFLOW_SYSTEM, kind: "exhaust_air", name: "ERV exhaust (M-401)" },
      points: [pt(X0, Y), pt(X0 + Math.round(36 * FT), Y)],
    },
    ...AIRFLOW_GRILLES.map(
      (partId, i): Command => ({
        type: "place_part",
        partId,
        typeId: AIRFLOW_TYPE_ID,
        partType: BARE_EXHAUST_GRILLE,
        levelId: level,
        position: pt(X0 + Math.round((8 + 10 * i) * FT), Y + Math.round(4 * FT)),
        offsetMm: Math.round(9 * FT),
        mark: AIRFLOW_GRILLE_MARKS[i],
      }),
    ),
    ...AIRFLOW_GRILLES.map((id): Command => ({ type: "set_element_values", elementIds: [id], values: { "mechanical.airflow": AIRFLOW_BATH_CFM } })),
    { type: "connect_into", from: AIRFLOW_GRILLES.map((elementId) => ({ elementId, port: "neck" })), into: `${AIRFLOW_RUN}-s1`, idPrefix: "m401-diff" },
  ];
}

/** M-401 with the plan of the run and grilles and an air device schedule whose CFM column reads each grille's design airflow. Run after `showcaseAirTerminalAirflowRuns`. */
export function showcaseAirTerminalAirflowSheet(ids: readonly string[]): readonly Command[] {
  const groupId = AIRFLOW_GROUP;
  return [
    { type: "create_group", groupId, name: "M-401 Air terminal design airflow", description: "Three bath exhaust grilles on an ERV exhaust run, shown only on M-401.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [...ids], groupId },
    { type: "create_sheet", sheetId: AIRFLOW_SHEET, number: "M-401", name: "AIR TERMINAL DESIGN AIRFLOW", discipline: "mechanical", group: "Mechanical", sortOrder: 406 },
    {
      type: "create_view",
      viewId: AIRFLOW_VIEW,
      name: "Bath exhaust grilles on ERV",
      viewType: "floor_plan",
      crop: { min: pt(X0 - 600, Y - 900), max: pt(X0 + Math.round(36 * FT) + 600, Y + Math.round(4 * FT) + 900) },
      props: { level: "Level 1", discipline: "mechanical", scale: 48, groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_view",
      viewId: AIRFLOW_SCHEDULE_VIEW,
      name: "Air Device Schedule (M-401)",
      viewType: "schedule",
      props: {
        discipline: "mechanical",
        scheduleV2: {
          ...AIR_DEVICE_SCHEDULE,
          name: "BATH EXHAUST GRILLES",
          filters: [...AIR_DEVICE_SCHEDULE.filters, { path: "group_id", op: "equals", value: AIRFLOW_GROUP }],
        },
      },
    },
    {
      type: "create_text_note",
      itemId: "note-m401-airflow",
      ownerId: AIRFLOW_SHEET,
      at: { x: 45, y: 60 },
      width: 340,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: DESIGN AIRFLOW ON LIBRARY AIR TERMINALS", bold: true }] },
        { runs: [{ text: `Grilles EG-1 to EG-3 are a library type with no airflow parameter. mechanical.connectDiffusers gives each ${AIRFLOW_BATH_CFM} CFM as mechanical.airflow, the Mechanical add-on's air terminal parameter, and connects them into the ERV exhaust run in one step.` }] },
        { runs: [{ text: `Each neck carries its grille's airflow up the run: the duct upstream of all three carries ${AIRFLOW_BATH_CFM * AIRFLOW_GRILLES.length} CFM, mechanical.sizeDucts sizes it from that flow, and the schedule's CFM column reads the same value.` }] },
        { runs: [{ text: "The air-terminal-design-airflow example builds this from a script. Check the exhaust rate the code and the project's engineer require." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-m401-airflow", sheetId: AIRFLOW_SHEET, viewId: AIRFLOW_VIEW, center: { x: 480, y: 300 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-m401-air-devices", sheetId: AIRFLOW_SHEET, viewId: AIRFLOW_SCHEDULE_VIEW, center: { x: 200, y: 420 } },
  ];
}
