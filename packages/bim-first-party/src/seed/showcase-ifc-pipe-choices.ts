// SPDX-License-Identifier: Apache-2.0
import { importElementId, landImport, planIfcImport, type Command, type ImportDecision, type ImportGroup, type ImportProduct, type ImportSource, type ModelState, type RunSegment } from "@permitzip/bim-kernel";

/**
 * G-919: pipes come in as the person chose where the file is unclear.
 *
 * A small synthetic linked model, as the IFC reader gives a Revit export, comes in through the kernel's own import
 * path twice, as the Propose changes dialog does: once to read what is unclear, then with the person's choices
 * (`planIfcImport` → `landImport`). On Level 1:
 *
 * - D-1 and D-2: 1½ in drains whose only material is "Plastic", drawn at 48.26 mm, the outside diameter of several
 *   schedule 40 products. The person chose PVC DWV, schedule 40 for "Plastic"; both come in as that.
 * - D-3: a "Plastic" pipe drawn at 15.875 mm, a size PVC DWV doesn't make. It stays linked, and says so.
 * - W-1: a copper pipe labelled 15 mm (½ in) and drawn at 12.7 mm, its nominal size. The person reviewed that size;
 *   it comes in as ½ in type L copper at its real 15.875 mm outside diameter.
 *
 * Each run that came in by a choice says what was chosen (`provenance.importChoices`, read by `ifc.importChoices`).
 * Sheet G-919 holds a plan and those choices, read from the landed model. Synthetic, in its own group, shown only
 * on G-919.
 */

// 100 m east of G-917, more than 61 m from everything else (the outside-the-footprint check's reach).
export const IFC_PIPE_CHOICES_X0 = 860_000;
export const IFC_PIPE_CHOICES_Y0 = 330_000;
const X0 = IFC_PIPE_CHOICES_X0;
const Y0 = IFC_PIPE_CHOICES_Y0;

export const IFC_PIPE_CHOICES_GROUP = "group-g919-ifc-pipe-choices";
export const IFC_PIPE_CHOICES_SHEET = "sheet-g919";
export const IFC_PIPE_CHOICES_PLAN_VIEW = "view-g919-plan";
/** The import's key: every element it lands is `imp.g919.<GlobalId>`. */
export const IFC_PIPE_CHOICES_SOURCE_KEY = "g919";
/** What the person chose in the dialog: the product for "Plastic", and the ½ in copper size. */
export const IFC_PIPE_CHOICES_PRODUCT = "PVC DWV, schedule 40";

const STOREY = "g919-storey";
const SANITARY = "g919-sanitary";
const WATER = "g919-cold-water";
/** The two systems the import makes, which the building's own riser and isometric diagrams (P-101, P-102) leave out. */
export const IFC_PIPE_CHOICES_SANITARY_SYSTEM: string = importElementId(IFC_PIPE_CHOICES_SOURCE_KEY, SANITARY);
export const IFC_PIPE_CHOICES_WATER_SYSTEM: string = importElementId(IFC_PIPE_CHOICES_SOURCE_KEY, WATER);
const LENGTH = 4000;
/** A drain slopes 1/4 in per ft or more: 100 mm in 4 m is a little steeper. */
const FALL = 100;

/** A round pipe from (x, y, z) east `LENGTH`, falling `fall`, as the reader gives one: one circle pushed along its line. */
function pipe(sourceId: string, name: string, y: number, z: number, fall: number, outsideMm: number, system: string, extra: Partial<ImportProduct>): ImportProduct {
  const r = outsideMm / 2;
  const centre = { x: X0, y: Y0 + y, z };
  const along = { x: LENGTH, y: 0, z: -fall };
  const base = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * 2 * Math.PI;
    return { x: centre.x, y: centre.y + r * Math.cos(a), z: centre.z + r * Math.sin(a) };
  });
  return {
    sourceId, entity: "IfcPipeSegment", physical: true, predefinedType: null, objectType: null, name, longName: null, tag: null, storeyId: STOREY,
    typeId: null, typeName: null, hostId: null, groupIds: [system],
    geometry: {
      extrusions: [{ base, along, circle: { centre, radius: r } }],
      bounds: { min: { x: X0, y: centre.y - r, z: z - fall - r }, max: { x: X0 + LENGTH, y: centre.y + r, z: z + r } },
      unread: null,
    },
    properties: {}, overall: { width: null, height: null }, material: null, ports: [],
    ...extra,
  };
}

const system = (sourceId: string, name: string, kind: string, memberIds: readonly string[]): ImportGroup => ({
  sourceId, entity: "IfcDistributionSystem", name, predefinedType: null, objectType: kind, memberIds,
  madeFrom: "the system name its pieces carry in their Revit property sets",
});

/** The synthetic linked model. */
export function ifcPipeChoicesSource(): ImportSource {
  const plastic = { material: "Plastic", properties: { Mechanical: { "System Classification": "Sanitary", "System Name": "G-919 Sanitary", Material: "Plastic" } } };
  return {
    id: "g919-source",
    label: "G-919 Revit pipes (synthetic IFC)",
    disciplines: ["plumbing"],
    storeys: [{ sourceId: STOREY, name: "Level 1", elevationMm: 0 }],
    groups: [
      system(SANITARY, "G-919 Sanitary", "Sanitary", ["g919-d1", "g919-d2", "g919-d3"]),
      system(WATER, "G-919 Cold Water", "Domestic Cold Water", ["g919-w1"]),
    ],
    unreadable: [],
    products: [
      pipe("g919-d1", "D-1", 0, 2800, FALL, 48.26, SANITARY, plastic),
      pipe("g919-d2", "D-2", 1500, 2800, FALL, 48.26, SANITARY, plastic),
      pipe("g919-d3", "D-3", 3000, 2800, FALL, 15.875, SANITARY, plastic),
      pipe("g919-w1", "W-1", 4500, 3000, 0, 12.7, WATER, {
        material: "Copper",
        properties: { Mechanical: { "System Classification": "Domestic Cold Water", "System Name": "G-919 Cold Water" }, Dimensions: { Size: "15 mmø" } },
        runSizing: { nominalMm: 12.7, nominalFromLabel: true },
      }),
    ],
  };
}

/** The import landed on `model` with the person's choices, and why what stayed linked did. */
export function landIfcPipeChoices(model: ModelState): { readonly model: ModelState; readonly linked: ReadonlyMap<string, string> } {
  const source = ifcPipeChoicesSource();
  const options = { model, referenceId: "g919-linked", sourceKey: IFC_PIPE_CHOICES_SOURCE_KEY };
  // First the report, as the dialog shows it; then the same file with what the person picked from it.
  const first = planIfcImport(source, options);
  const product = first.report.pipeMaterialReview?.materials.find((m) => m.wordings.includes("Plastic"))?.products.find((g) => g.product === IFC_PIPE_CHOICES_PRODUCT);
  const size = first.report.pipeSizeReview?.groups.find((g) => g.nominalMm === 12.7);
  if (!product || !size) throw new Error("G-919: the import no longer offers the PVC product or the ½ in copper size");
  const plan = planIfcImport(source, { ...options, chosenPipeMaterialGroups: [product.id], reviewedPipeSizeGroups: [size.id], collectLinkedReasons: true });
  const landed = landImport(model, plan.records);
  if (landed.dropped.length > 0 || landed.dependents.length > 0) throw new Error(`G-919: the import set records aside: ${JSON.stringify([...landed.dropped, ...landed.dependents])}`);
  return { model: landed.model, linked: plan.linked ?? new Map() };
}

const runs = (model: ModelState): RunSegment[] => Object.values(model.elements)
  .filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith(`imp.${IFC_PIPE_CHOICES_SOURCE_KEY}.`))
  .sort((a, b) => a.id.localeCompare(b.id));

const mark = (sourceId: string): string => sourceId.slice("g919-".length).toUpperCase().replace(/^([A-Z])(\d)/, "$1-$2");

function choiceText(choice: ImportDecision): string {
  return choice.kind === "pipe_material"
    ? `THE FILE SAYS ${choice.fileMaterial === null ? "NO MATERIAL" : `"${choice.fileMaterial.toUpperCase()}"`}; CHOSEN: ${choice.product.toUpperCase()}`
    : `DRAWN ${choice.drawnMm} MM ACROSS AT ITS NOMINAL SIZE; REVIEWED: ${choice.product.toUpperCase()} ${choice.nominalMm} MM, ${choice.outsideMm} MM OUTSIDE`;
}

/** One line per pipe: what came in by whose choice, or why it stayed linked. */
function choiceLines(model: ModelState, linked: ReadonlyMap<string, string>): string[] {
  const came = runs(model).map((run) => {
    const id = run.provenance?.ifcGlobalId ?? run.id;
    const choices = run.provenance?.importChoices ?? [];
    return `${mark(id)}: ${choices.map(choiceText).join("; ") || "AS THE FILE SAYS"}`;
  });
  const left = [...linked].sort(([a], [b]) => a.localeCompare(b)).map(([id, reason]) => `${mark(id)}: STAYS LINKED: ${reason.toUpperCase()}`);
  return [...came, ...left];
}

/** The plan and sheet G-919. Run after `landIfcPipeChoices`. */
export function showcaseIfcPipeChoicesSheet(model: ModelState, linked: ReadonlyMap<string, string>): readonly Command[] {
  const show = { [IFC_PIPE_CHOICES_GROUP]: "show" as const };
  return [
    { type: "create_group", groupId: IFC_PIPE_CHOICES_GROUP, name: "G-919 IFC pipe choices", description: "Pipes from a synthetic IFC file that came in as the person chose; shown only on G-919.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: runs(model).map((r) => r.id), groupId: IFC_PIPE_CHOICES_GROUP },
    {
      type: "create_view",
      viewId: IFC_PIPE_CHOICES_PLAN_VIEW,
      name: "IFC pipe choices plan",
      viewType: "floor_plan",
      crop: { min: { x: X0 - 1000, y: Y0 - 1000 }, max: { x: X0 + LENGTH + 1000, y: Y0 + 5500 } },
      props: { level: "Level 1", scale: 24, discipline: "plumbing", groupDisplay: show },
    },
    { type: "create_sheet", sheetId: IFC_PIPE_CHOICES_SHEET, number: "G-919", name: "IFC PIPE CHOICES", discipline: "general", group: "Coordination", sortOrder: 919 },
    { type: "place_viewport", viewportId: "vp-g919-plan", sheetId: IFC_PIPE_CHOICES_SHEET, viewId: IFC_PIPE_CHOICES_PLAN_VIEW, center: { x: 300, y: 330 } },
    {
      type: "create_text_note",
      itemId: "note-g919-choices",
      ownerId: IFC_PIPE_CHOICES_SHEET,
      at: { x: 165, y: 150 },
      width: 560,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "WHAT EACH PIPE CAME IN AS (READ FROM THE MODEL)", bold: true }] },
        ...choiceLines(model, linked).map((text) => ({ runs: [{ text }] })),
      ],
    },
    {
      type: "create_text_note",
      itemId: "note-g919-basis",
      ownerId: IFC_PIPE_CHOICES_SHEET,
      at: { x: 165, y: 80 },
      width: 560,
      textSize: 2.3,
      paragraphs: [
        { runs: [{ text: "IFC PIPE CHOICES", bold: true }] },
        { runs: [{ text: "1. WHERE THE FILE NAMES A MATERIAL THIS MODEL DOESN'T KNOW (\"PLASTIC\") OR NONE, THE IMPORT REPORT OFFERS EVERY PRODUCT THAT MAKES A SIZE THE PIPE IS DRAWN AT. NOTHING IS PICKED FOR THE PERSON." }] },
        { runs: [{ text: "2. THE PIPES COME IN ONLY AS THE PRODUCT THE PERSON CHOSE, AT ITS EXACT LISTED SIZE. A PIPE THAT PRODUCT DOESN'T FIT STAYS LINKED AND SAYS WHY. A PIPE DRAWN AT ITS NOMINAL SIZE COMES IN ONLY BY A REVIEWED SIZE." }] },
        { runs: [{ text: "3. EACH RUN KEEPS WHAT WAS CHOSEN NEXT TO WHAT THE FILE SAID. A SCRIPT READS IT WITH IFC.IMPORTCHOICES; AN IFC EXPORT WRITES THE CHOSEN PRODUCT." }] },
        { runs: [{ text: "4. SYNTHETIC DEMONSTRATION ELEMENTS, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
