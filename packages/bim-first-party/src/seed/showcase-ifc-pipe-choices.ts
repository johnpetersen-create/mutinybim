// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, importElementId, landImport, planIfcImport, type Command, type ImportDecision, type ImportGroup, type ImportPoint, type ImportPort, type ImportProduct, type ImportSource, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";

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
 * - H-1 and H-2: hot water pipes meeting at an elbow, E-1, which the file classes as cold water. The IFC reader puts it
 *   in the system its pipes are in, so it comes in on them. `import-system-of-runs.test.ts` in bim-ifc reads the same
 *   three from an IFC file and holds this source to what the reader makes of it.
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
const HOT_WATER = "revit system: Domestic Hot Water / G-919 Hot Water";
/** The systems the import makes, which the building's own riser and isometric diagrams (P-101, P-102) leave out. */
export const IFC_PIPE_CHOICES_SANITARY_SYSTEM: string = importElementId(IFC_PIPE_CHOICES_SOURCE_KEY, SANITARY);
export const IFC_PIPE_CHOICES_WATER_SYSTEM: string = importElementId(IFC_PIPE_CHOICES_SOURCE_KEY, WATER);
export const IFC_PIPE_CHOICES_HOT_WATER_SYSTEM: string = importElementId(IFC_PIPE_CHOICES_SOURCE_KEY, HOT_WATER);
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

/** Where the hot water pipes meet, from the group's corner. */
const CORNER = { x: 8000, y: 0, z: 3000 };
const COPPER_OD = 15.875;
/** The hot water pipes and elbow, each with its two ends from the group's corner, end to end, and its own words in the file. */
export const IFC_PIPE_CHOICES_HOT = [
  { id: "g919-h1", name: "H-1", entity: "IfcPipeSegment", ends: [{ x: 5500, y: 0, z: 3000 }, CORNER], classification: "Domestic Hot Water" },
  { id: "g919-e1", name: "E-1", entity: "IfcPipeFitting", ends: [CORNER, CORNER], classification: "Domestic Cold Water" },
  { id: "g919-h2", name: "H-2", entity: "IfcPipeSegment", ends: [CORNER, { x: CORNER.x, y: 3000, z: 3000 }], classification: "Domestic Hot Water" },
] as const;
const HOT_NAMES = { "System Name": "G-919 Hot Water", "System Type": "Domestic Hot Water" };

/** The hot water pipes and elbow as the reader gives them: joined port to port, all three in the pipes' system. */
function hotWater(): ImportProduct[] {
  const at = (p: ImportPoint): ImportPoint => ({ x: X0 + p.x, y: Y0 + p.y, z: p.z });
  const portId = (piece: number, end: number) => `${IFC_PIPE_CHOICES_HOT[piece]?.id}-p${end}`;
  return IFC_PIPE_CHOICES_HOT.map(({ id, name, entity, ends, classification }, i) => {
    const [a, b] = [at(ends[0]), at(ends[1])];
    const r = COPPER_OD / 2;
    // The elbow's two ends are both at the corner; its body is a short stub there.
    const [dx, dy] = entity === "IfcPipeFitting" ? [0, 20] : [b.x - a.x, b.y - a.y];
    const length = Math.hypot(dx, dy);
    const facing = (end: 0 | 1): ImportPoint => {
      if (entity === "IfcPipeFitting") return end === 0 ? { x: -1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      const sign = end === 0 ? -1 : 1;
      return { x: (sign * dx) / length, y: (sign * dy) / length, z: 0 };
    };
    const port = (end: 0 | 1, joined: string | null): ImportPort => ({ id: portId(i, end), name: null, position: end === 0 ? a : b, flow: null, connectedTo: joined === null ? [] : [joined], direction: facing(end) });
    const base = Array.from({ length: 12 }, (_, step) => {
      const angle = (step / 12) * 2 * Math.PI;
      return { x: a.x - (dy / length) * r * Math.cos(angle), y: a.y + (dx / length) * r * Math.cos(angle), z: a.z + r * Math.sin(angle) };
    });
    return {
      sourceId: id, entity, physical: true, ...(entity === "IfcPipeFitting" ? { generalEntities: ["IfcFlowFitting"], predefinedType: "BEND" } : { predefinedType: null }), objectType: null, name, longName: null, tag: null, storeyId: STOREY,
      typeId: null, typeName: null, hostId: null, groupIds: [HOT_WATER],
      geometry: {
        extrusions: [{ base, along: { x: dx, y: dy, z: 0 }, circle: { centre: a, radius: r } }],
        bounds: { min: { x: a.x - r, y: a.y - r, z: a.z - r }, max: { x: b.x + r, y: b.y + r, z: b.z + r } },
        unread: null,
      },
      properties: { Mechanical: { ...HOT_NAMES, "System Classification": classification } },
      overall: { width: null, height: null }, material: "Copper",
      ports: [port(0, i > 0 ? portId(i - 1, 1) : null), port(1, i < IFC_PIPE_CHOICES_HOT.length - 1 ? portId(i + 1, 0) : null)],
      ...(entity === "IfcPipeSegment" ? { runSizing: { nominalMm: 12.7 } } : {}),
    };
  });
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
      system(HOT_WATER, "G-919 Hot Water", "Domestic Hot Water", IFC_PIPE_CHOICES_HOT.map((piece) => piece.id)),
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
      ...hotWater(),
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

const runs = (model: ModelState): RunSegment[] => elementsOfKind(model.elements, "run_segment")
  .filter((e) => e.id.startsWith(`imp.${IFC_PIPE_CHOICES_SOURCE_KEY}.`))
  .sort((a, b) => a.id.localeCompare(b.id));

const fittings = (model: ModelState): RunFitting[] => elementsOfKind(model.elements, "run_fitting").filter((e) => e.id.startsWith(`imp.${IFC_PIPE_CHOICES_SOURCE_KEY}.`));
const systemName = (model: ModelState, id: string): string => {
  const found = model.elements[id];
  return found?.kind === "mep_system" ? found.name : id;
};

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
  const elbow = fittings(model).map((f) => `${mark(f.provenance?.ifcGlobalId ?? f.id)}: THE FILE CLASSES IT AS COLD WATER; IT CAME IN AS PART OF "${systemName(model, f.systemId).toUpperCase()}", ITS PIPES' SYSTEM`);
  return [...came, ...elbow, ...left];
}

/** The plan and sheet G-919. Run after `landIfcPipeChoices`. */
export function showcaseIfcPipeChoicesSheet(model: ModelState, linked: ReadonlyMap<string, string>): readonly Command[] {
  const show = { [IFC_PIPE_CHOICES_GROUP]: "show" as const };
  return [
    { type: "create_group", groupId: IFC_PIPE_CHOICES_GROUP, name: "G-919 IFC pipe choices", description: "Pipes from a synthetic IFC file that came in as the person chose; shown only on G-919.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [...runs(model), ...fittings(model)].map((r) => r.id), groupId: IFC_PIPE_CHOICES_GROUP },
    {
      type: "create_view",
      viewId: IFC_PIPE_CHOICES_PLAN_VIEW,
      name: "IFC pipe choices plan",
      viewType: "floor_plan",
      crop: { min: { x: X0 - 1000, y: Y0 - 1000 }, max: { x: X0 + CORNER.x + 1000, y: Y0 + 5500 } },
      props: {
        level: "Level 1", scale: 24, discipline: "plumbing", groupDisplay: show,
        // H-2 runs up the page: its size label stands clear of the line.
        runLabelMoves: { [importElementId(IFC_PIPE_CHOICES_SOURCE_KEY, "g919-h2")]: { size: { x: -12, y: 0 } } },
      },
    },
    { type: "create_sheet", sheetId: IFC_PIPE_CHOICES_SHEET, number: "G-919", name: "IFC PIPE CHOICES", discipline: "general", group: "Coordination", sortOrder: 919 },
    { type: "place_viewport", viewportId: "vp-g919-plan", sheetId: IFC_PIPE_CHOICES_SHEET, viewId: IFC_PIPE_CHOICES_PLAN_VIEW, center: { x: 383, y: 330 } },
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
        { runs: [{ text: "4. WHERE THE FILE CLASSES A FITTING OR VALVE OTHERWISE THAN THE PIPES OF ITS OWN SYSTEM NAME AND TYPE, THE PIPES DECIDE, AND IT COMES IN ON THEM. IT KEEPS THE FILE'S OWN WORDS." }] },
        { runs: [{ text: "5. SYNTHETIC DEMONSTRATION ELEMENTS, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
