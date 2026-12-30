// SPDX-License-Identifier: Apache-2.0
import { buildViewScene, executeCommand, type BimElement, type Command, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { BUILDING_CODE_CHECKS, reviewBuildingCode, STAIR_KIND, type CodeCheckItem } from "@permitzip/bim-pack-architecture";

/**
 * G-924: what the building code checks say about a stair in a linked model. The linked file is
 * `scripts/bim/stair.ifc`, and `stair-short-landing.ifc` is the same stair reissued with a 600 mm landing (both by
 * `scripts/bim/write-stair-ifc.mjs`). `docs/CONNECT-AN-AGENT.md` gives the steps to do this live.
 *
 * A linked file is not part of the model, so this carries the host's index of each version and the stair the importer
 * makes of the first. The rows are what the checks return for them. `linked-stairs.test.ts` in the web app reads the
 * files and fails when these copies disagree.
 */
const SHEET = "sheet-g924-linked-stairs";
const VIEW = "view-g924-linked-stairs";
export const LINKED_STAIRS_SHOWCASE = { sheet: SHEET, view: VIEW } as const;

const LINK = "showcase-stair";
const FLIGHTS: LinkedSurfaceSource["elements"] = [
  { globalId: "3000000000000000000006", name: "Stair:Concrete Pan:1", ifcClass: "IFCSTAIRFLIGHT", kind: "other", box: [-75000, 60000, 0, -73800, 62812, 1829] },
  { globalId: "3000000000000000000007", name: "Stair:Concrete Pan:2", ifcClass: "IFCSTAIRFLIGHT", kind: "other", box: [-73600, 59988, 1829, -72400, 62800, 3658] },
];

/** The host's index of the linked file: as first issued, and as reissued with the short landing. */
export function linkedStairSource(version: "stair-1" | "stair-2"): LinkedSurfaceSource {
  return {
    linkId: LINK, modelId: LINK, versionId: version, versionIds: version === "stair-1" ? ["stair-1"] : ["stair-1", "stair-2"], label: "stair.ifc", discipline: "architecture",
    elements: [
      { globalId: "3000000000000000000008", name: "Landing", ifcClass: "IFCSLAB", kind: "slab", predefinedType: "LANDING", box: [-75000, 62800, 1779, -72400, version === "stair-1" ? 64050 : 63400, 1829] },
      ...FLIGHTS,
    ],
  };
}

/** The stair the importer makes of the first issue. */
export const IMPORTED_STAIR = {
  id: "imp.stair-1.3000000000000000000005", version: 0, authoredRev: {},
  partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
  provenance: {
    ifcGlobalId: "3000000000000000000005", ifcReferenceId: LINK, source: "stair-1",
    ifcSubtype: { classId: "arch.stair", entity: "IfcStair", predefinedType: "HALF_TURN_STAIR" },
    ifcPartGlobalIds: ["3000000000000000000006", "3000000000000000000007", "3000000000000000000008"],
  },
  kind: "architecture.stair", levelId: "L1", topLevelId: "L2", start: { x: -74400, y: 60000 }, end: { x: -74400, y: 62800 },
  widthMm: 1200, risers: 22, flight1Risers: 11, form: "u_shape", turn: "right", wellGapMm: 200, landingDepthMm: 1250,
};

/** The kernel's element type doesn't list an add-on's kinds. */
const isElement = (record: object): record is BimElement => "kind" in record && record.kind === STAIR_KIND;

const STAGES = [
  { stage: "1. Linked", landing: "1250 mm", ours: false, version: "stair-1" },
  { stage: "2. Brought in with Propose changes", landing: "1250 mm", ours: true, version: "stair-1" },
  { stage: "3. Link updated to a new issue", landing: "600 mm", ours: true, version: "stair-2" },
] as const;

/** Which stair a printed 3D view draws, read from the pictures themselves: with and without the link, with and without ours. */
function printedStair(levels: ModelState, model: ModelState, linked: LinkedSurfaceSource): string {
  const picture = (of: ModelState, linked3d: readonly LinkedSurfaceSource[]) => {
    const made = executeCommand(of, {
      type: "create_3d_view", viewId: "v3", name: "Stair", lookFrom: "south_west",
      cropBox: { center: { x: -73700, y: 62000, z: 1800 }, halfSize: { x: 3000, y: 4000, z: 4000 }, rotationDeg: 0 },
    });
    if (!made.ok) throw new Error(`showcase: G-924: ${made.error.message}`);
    return JSON.stringify(buildViewScene(made.model, "v3", [], { linked3d }).scene.primitives);
  };
  const alone = picture(model, []);
  const ours = alone !== picture(levels, []);
  if (picture(model, [linked]) === alone) return ours ? "Our stair only" : "Neither";
  return ours ? "Both" : "The linked stair";
}

/** One row per stage: the landing check on our stair, what the same check says of the linked one, and which of them prints in 3D. */
export function showcaseLinkedStairRows(model: ModelState): Record<string, string>[] {
  const limits = new Map(BUILDING_CODE_CHECKS.map((c) => [c.id, Object.fromEntries(Object.entries(c.params).map(([k, p]) => [k, p.default]))]));
  const levels: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([, el]) => el.kind === "level")) };
  const stair: object = IMPORTED_STAIR;
  if (!isElement(stair)) throw new Error("showcase: G-924 needs the imported stair.");
  const withOurs: ModelState = { ...levels, elements: { ...levels.elements, [IMPORTED_STAIR.id]: stair } };
  const said = (items: readonly CodeCheckItem[], none: string) => items.map((i) => `${i.status.toUpperCase()}: ${i.message}`).join(" ") || none;
  return STAGES.map(({ stage, landing, ours, version }) => {
    const source = linkedStairSource(version), now = ours ? withOurs : levels;
    const { linkId, modelId, versionId, label, elements } = source;
    const items = reviewBuildingCode(now, {
      params: (id) => limits.get(id) ?? {}, rules: ["architecture.stair_landing"],
      linked: [{ ...(linkId ? { linkId } : {}), modelId, ...(versionId ? { versionId } : {}), label, discipline: "architecture", storeys: [], elements: elements.map((e) => ({ ...e, kind: e.kind === "slab" ? "slab" : "other", storey: null })) }],
    });
    return {
      stage, landing,
      ours: said(items.filter((i) => !i.linked), "No stair of ours yet"),
      linked: said(items.filter((i) => i.linked), "Nothing: this version is the stair we check"),
      printed: printedStair(levels, now, source),
    };
  });
}

const COLUMNS = [
  { key: "stage", label: "STAGE", widthMm: 52 },
  { key: "landing", label: "LANDING IN THE LINK", widthMm: 36 },
  { key: "ours", label: "OUR STAIR", widthMm: 88 },
  { key: "linked", label: "LINKED STAIR", widthMm: 96 },
  { key: "printed", label: "PRINTED 3D VIEW", widthMm: 38 },
];

/** Sheet G-924: a linked stair is never passed or failed, only reported as not checked. */
export function showcaseLinkedStairsSheet(model: ModelState): Command[] {
  return [
    {
      type: "create_view", viewId: VIEW, name: "Linked stairs: what the building code checks say", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "Linked stairs: what the building code checks say",
          source: { kind: "static", columns: COLUMNS.map(({ key, label }) => ({ key, label })), rows: showcaseLinkedStairRows(model) },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [
            "OUR STAIR is measured. LINKED STAIR can't be, so it is never a pass or a fail.",
            "At stage 3 our stair still has the old landing. Its pass says nothing about the new issue.",
            "PRINTED 3D VIEW: once a stair is ours, a printed 3D view leaves its linked copy out, also after the link is updated.",
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-924", name: "LINKED STAIRS NOT CHECKED", discipline: "general", group: "General", sortOrder: 924, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g924-linked-stairs", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A STAIR IN A LINKED MODEL IS REPORTED AS NOT CHECKED. ONLY OUR OWN STAIRS PASS OR FAIL.", bold: true }] },
        { runs: [{ text: "To see it live, link scripts/bim/stair.ifc and run the linked-stair-check script. Bring the stair in with Propose changes and run it on that branch: the stair passes and the warning goes. Then upload stair-short-landing.ifc as a new version of the link and, once it is ready, run it again: the stair still passes, and the warning is back." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g924-linked-stairs", sheetId: SHEET, viewId: VIEW, center: { x: 181, y: 80 }, title: "none" },
  ];
}
