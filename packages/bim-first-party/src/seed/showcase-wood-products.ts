// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  adoptedValues, asce7EditionOf, CONNECTOR_CATEGORY, CONNECTOR_CLASS, CONNECTOR_SHEET_ID, connectorPoints, connectorSetOf, connectorSettingValues, isRefused, lateralSystemOf, MEMBER_CATALOG_CATEGORY, MEMBER_CATALOG_CLASS,
  MEMBER_CATALOG_SHEET_ID, memberCatalogValues, ndsBasisOf, ndsCodeOfRecord, pathMemberGeometry, pathMemberKeys, readMemberCatalog, saveWoodDesignCommand, structuralLoadingStandardOfRecord, WOOD_DESIGN_SHEET_ID,
  type AnchorageSetting, type ConnectorSettings, type MemberCatalog, type MemberSideSetting,
} from "@permitzip/bim-pack-structural";
import { RESIDENTIAL_DESIGN_GROUP, RESIDENTIAL_DESIGN_IDS, RESIDENTIAL_DESIGN_LIBRARY } from "./showcase-residential-design";

/**
 * S-626: wood products and connections, on the house of S-613.
 *
 * A wood member catalog with its document and revision, and one floor joist
 * designed on a copy of a record in it. Then the hold-downs of the shear walls
 * again, in a connector set of their own: the product, the end posts it fastens
 * to (struct.wood_connected_member) and the anchors under it and under one
 * wall's sill (struct.wood_anchorage), each read off the lateral system. The
 * house's forces are ASD and ACI 318 takes strength level, so those anchor
 * loads are stated. No wall or footing is added. Every value is invented.
 */
const IN = 25.4;
const SYN = "Synthetic, stated for this sheet";
/** The house's corner, as showcase-residential-design.ts places it. */
const at = (xIn: number, yIn: number) => ({ x: Math.round(920_000 + xIn * IN), y: Math.round(820_000 + yIn * IN) });
const W = 288;
const D = 192;

export const WOOD_PRODUCTS_SHEET = "sheet-s626-wood-products";
export const WOOD_PRODUCTS_GROUP = "group-s626-wood-products";
export const WOOD_PRODUCTS_IDS = { catalog: "s626-catalog", connectors: "s626-connectors", plan: "view-s626-plan" } as const;
const ids = WOOD_PRODUCTS_IDS;
const JOIST_RECORD = "SYN No. 1";
const POST_RECORD = "SYN No. 2";

/** Revision B lowers the joist's bending value. */
export const woodProductsCatalog = (revision: "A" | "B" = "A"): MemberCatalog => {
  const lumber = (grade: string, fb_psi: number, e_psi: number, emin_psi: number) => ({
    family: "sawn_lumber" as const, species: "Synthetic species", grade, fb_psi, fv_psi: 150, fc_psi: 1300, fc_perp_psi: 450, e_psi, emin_psi, size_factors: { "2x10": { fb: 1.1, fc: 1 }, "2x6": { fb: 1.3, fc: 1.1 } },
  });
  return {
    source: { maker: "Synthetic Wood Co.", document: "Synthetic design values", revision: `Rev ${revision}`, obtained: { how: "typed_from_document", statement: "Made up for this sheet; from no document" } },
    records: {
      [JOIST_RECORD]: { values: lumber("No. 1", revision === "A" ? 1500 : 1400, 2_100_000, 770_000), table: "Table S1", verification: { status: "compared_with_document", on: "2026-12-01" } },
      [POST_RECORD]: { values: lumber("No. 2", 850, 1_400_000, 510_000), table: "Table S1", verification: { status: "compared_with_document", on: "2026-12-01" } },
      "SYN J-12": {
        values: { family: "i_joist", product: "J-12", depth_in: 11.875, flange_width_in: 2.5, moment_ftlb: 4000, shear_lb: 1500, end_reactions: [{ bearing_in: 1.75, lb: 1000, web_stiffeners: false }], ei_lb_in2: 300_000_000, shear_stiffness_lb: 6_000_000 }, table: "Table S2",
        verification: { status: "compared_with_document", on: "2026-12-01" }, limitations: ["Dry service only", "Flanges are never cut"],
        holes: {
          source: "Table S3", measuredFrom: "support_face", measuredTo: "hole_edge", minSpacing: { timesLarger: 2 }, minEdgeIn: 0.25, conditions: ["Uniform loads only"],
          rows: [{ shape: "round", maxHeightIn: 4, minFromSupportIn: 12 }, { shape: "round", maxHeightIn: 8, minFromSupportIn: 48, maxSpanFt: 18 }],
        },
      },
    },
  };
};
export const woodProductsCatalogValues = (revision: "A" | "B" = "A") => ok(memberCatalogValues(woodProductsCatalog(revision)));

type Values = Readonly<Record<string, string | null>>;
function ok(r: { readonly values: Values } | { readonly refused: string }): Record<string, string> {
  if ("refused" in r) throw new Error(`S-626: ${r.refused}`);
  return Object.fromEntries(Object.entries(r.values).flatMap(([k, v]) => (v === null ? [] : [[k, v]])));
}
const record = (elementId: string, category: string, classId: string, yIn: number, values: Values): Command =>
  ({ type: "create_element", elementId, levelId: "L2", kind: "component", category, classId, placement: { kind: "point", position: at(-30, yIn), rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values } as Command);

const { HD5 } = RESIDENTIAL_DESIGN_LIBRARY;
const settings: ConnectorSettings = {
  library: HD5 ? { HD5 } : {}, connections: [],
  scope: { lateralSystem: RESIDENTIAL_DESIGN_IDS.lateral, duration: { floor_live: 1, roof_live: 1.25, snow: 1.15, lateral: 1.6, source: "NDS Table 2.3.2" } },
};
/** The catalog, and the connector set with nothing in it yet. */
export function showcaseWoodProducts(): readonly Command[] {
  return [record(ids.catalog, MEMBER_CATALOG_CATEGORY, MEMBER_CATALOG_CLASS, -110, woodProductsCatalogValues()), record(ids.connectors, CONNECTOR_CATEGORY, CONNECTOR_CLASS, -130, ok(connectorSettingValues(settings)))];
}

const concrete = { fc_psi: 3000, lambda: 1, cracked: true, thickness_in: 10, cover_in: 1.5, aggregate_in: 0.75, source: SYN };
const rod = { type: "cast_in_headed", diameter_in: 0.625, stress_area_in2: 0.226, bearing_area_in2: 0.671, fya_psi: 36_000, futa_psi: 58_000, ductile: true, torqued: false, source: SYN };
const common = { seismic: { sdc: "B", source: SYN }, concentric: true };

/** The hold-downs with their product, their posts and their anchors, and the joist's design, all as the house now has them. */
export function showcaseWoodProductsDesign(m: ModelState): readonly Command[] {
  const el = m.elements[ids.connectors];
  const catalogEl = m.elements[ids.catalog];
  const lateralEl = m.elements[RESIDENTIAL_DESIGN_IDS.lateral];
  const transfer = m.elements[RESIDENTIAL_DESIGN_IDS.transfer];
  const lateral = lateralEl ? lateralSystemOf(m.elements, lateralEl) : null;
  const catalog = catalogEl ? readMemberCatalog(catalogEl).catalog : null;
  if (!el || !lateral || !catalog || !transfer) throw new Error("S-626: S-613's house or this sheet's records are missing.");
  const values = (name: string) => adoptedValues(ids.catalog, catalog, name) ?? (() => { throw new Error(`S-626: no record ${name}`); })();

  const connections = [{ id: "HD1", product: "HD5", at: { lateral: RESIDENTIAL_DESIGN_IDS.lateral, chords: connectorPoints(m.elements, el).filter((p) => p.kind === "chord" && p.demands.length).map((p) => p.label) } }];
  const memberSides: MemberSideSetting[] = [{ connection: "HD1", direction: "up", member: {
    values: values(POST_RECORD), nominal: "2x6", plies: 2, across_grain: "none",
    tension: { ft_psi: 600, ft_source: SYN, hole_in: 0.6875, rows: [3], spacing_in_row_in: 3, end_distance_in: 7, goes_through: true, off_center: { checked_in: "Synthetic: the end post's own design" } },
  } }];
  const segment = lateral.segments.find((s) => s.counted);
  if (!segment) throw new Error("S-626: S-613 has no counted shear wall.");
  // Independent strength-level envelopes for both actions. The house's ASD
  // reactions remain a coverage check, not a conversion to strength loads.
  const anchorages: AnchorageSetting[] = [
    { id: "AB1", at: { connection: "HD1" }, demands: [
      { name: "0.9D + 1.0W", kind: "wind", tension_lb: 4000, along_lb: 0, across_lb: 0, source: SYN },
      { name: "Seismic envelope", kind: "seismic", tension_lb: 3500, along_lb: 0, across_lb: 0, source: SYN },
    ], anchorage: { ...common, concrete: { ...concrete, edges_in: { along: [12, 60], across: [12, 12] } }, anchors: { ...rod, embedment_in: 8, in_shear: 1 } } },
    { id: "AB2", at: { sill: [segment.id] }, demands: [
      { name: "1.0W", kind: "wind", tension_lb: 0, along_lb: 4400, across_lb: 0, source: SYN },
      { name: "Seismic envelope", kind: "seismic", tension_lb: 0, along_lb: 3500, across_lb: 0, source: SYN },
    ], anchorage: { ...common, concrete: { ...concrete, edges_in: { along: [12, 12], across: [12, 12] } }, anchors: { ...rod, embedment_in: 7, along: { count: 3, spacing_in: 32 }, in_shear: 3 } } },
  ];
  // What each was checked for is read back, then recorded, as the script kit does.
  const read = (s: ConnectorSettings) => {
    const r = connectorSetOf({ ...m.elements, [el.id]: { ...el, values: ok(connectorSettingValues(s)) } as typeof el }, { ...el, values: ok(connectorSettingValues(s)) } as typeof el);
    if (!r) throw new Error("S-626: the connector set can't be read back.");
    return r;
  };
  const stated: ConnectorSettings = { ...settings, connections, memberSides, anchorages };
  const first = read(stated);
  const chosenFor = first.connections[0]?.signature;
  const checked: ConnectorSettings = {
    ...stated,
    connections: connections.map((c) => ({ ...c, ...(chosenFor ? { chosenFor } : {}) })),
    memberSides: memberSides.map((s, i) => ({ ...s, checkedFor: first.connections[0]?.memberSides[i]?.signature ?? "" })),
    anchorages: anchorages.map((a, i) => ({ ...a, checkedFor: first.anchorages[i]?.signature ?? "" })),
  };

  const code = ndsCodeOfRecord(m.elements);
  const std = structuralLoadingStandardOfRecord(m);
  const edition = asce7EditionOf(std.edition);
  if (!code.ok || !edition) throw new Error(`S-626: ${code.ok ? std.message : code.reason}`);
  const joist = woodProductsJoist(m);
  const g = pathMemberGeometry(m.elements, transfer, joist, "imperial");
  if (isRefused(g) || g.kind !== "beam") throw new Error(`S-626: ${isRefused(g) ? g.refused : "the joist is no beam"}`);
  return [
    { type: "set_element_values", elementIds: [ids.connectors], values: ok(connectorSettingValues(checked)) } as Command,
    commandSchema.parse(saveWoodDesignCommand({
      framingId: transfer.id, openingId: null, memberKey: joist, path: true, savedAt: "2026-12-26", revision: "A",
      input: {
        method: "ASD", values: values(JOIST_RECORD), ...g.geometry, supports: g.geometry.supports.map((s) => ({ ...s, bearing_length_in: 5.5 })), repetitive_member: true, load_source: "Gravity path of S-613, by case", self_weight: "in_loads",
        top_edge: "continuously_braced", bottom_edge: "at_supports", live_deflection_limit: 360, total_deflection_limit: 240, creep_factor: 1.5, nds: ndsBasisOf(code.record), asce7: { edition, source_reference: std.sourceReference ?? "the project's ASCE 7 Code of Record" },
      },
    })),
  ];
}
/** A floor joist of S-613 from wall to wall. */
export function woodProductsJoist(m: ModelState): string {
  const transfer = m.elements[RESIDENTIAL_DESIGN_IDS.transfer];
  const keys = transfer ? pathMemberKeys(m.elements, transfer, "imperial") : [];
  const key = keys.find((k) => k.startsWith("beam:") && /~J\d+:/.test(k));
  if (!key) throw new Error(`S-626: S-613 has no floor joist on its path (${keys.slice(0, 5).join(", ")}).`);
  return key;
}

/** The plan, the schedules and the sheet. */
export function showcaseWoodProductsSheet(m: ModelState): readonly Command[] {
  const sheetId = WOOD_PRODUCTS_SHEET;
  const block = (itemId: string, x: number, y: number, subjectId: string, title: string, template: string, options?: Record<string, unknown>): Command =>
    ({ type: "add_field_block", itemId, sheetId, at: { x, y }, textSize: 1.5, block: { template: title, subjectId, title, calc: { template, ...(options ? { options } : {}) } } } as Command);
  const { footings, transfer } = RESIDENTIAL_DESIGN_IDS;
  return [
    { type: "create_group", groupId: WOOD_PRODUCTS_GROUP, name: "S-626 Wood Products and Connections", description: "A synthetic wood product catalog and the hold-downs of S-613 checked into wood and concrete; shown only on S-626.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: WOOD_PRODUCTS_GROUP, ids: [ids.catalog, ids.connectors] },
    {
      type: "create_view", viewId: ids.plan, name: "Hold-Downs of S-613, Level 1", viewType: "floor_plan", crop: { min: at(-36, -36), max: at(W + 36, D + 36) },
      props: { groupDisplay: { [RESIDENTIAL_DESIGN_GROUP]: "show" as const, [WOOD_PRODUCTS_GROUP]: "show" as const }, discipline: "structure", level: "Level 1", scale: 32, detailLevel: "medium", hiddenElementIds: [transfer, footings[2], footings[3]] },
    } as Command,
    { type: "create_sheet", sheetId, number: "S-626", name: "WOOD PRODUCTS AND CONNECTIONS", discipline: "structure", group: "Structural", sortOrder: 367.99999 },
    { type: "place_viewport", viewportId: "vp-s626-plan", sheetId, viewId: ids.plan, center: { x: 168, y: 140 } },
    block("calc-s626-catalog", 326, 24, ids.catalog, "WOOD MEMBER CATALOG (SYNTHETIC)", MEMBER_CATALOG_SHEET_ID),
    block("calc-s626-joist", 326, 300, transfer, "FLOOR JOIST OF S-613 ON THE CATALOG'S VALUES (SYNTHETIC)", WOOD_DESIGN_SHEET_ID, { member: woodProductsJoist(m) }),
    block("calc-s626-connections", 500, 24, ids.connectors, "HOLD-DOWNS: PRODUCT, WOOD AND CONCRETE (SYNTHETIC)", CONNECTOR_SHEET_ID),
    {
      type: "create_text_note", itemId: "note-s626-basis", ownerId: sheetId, at: { x: 24, y: 300 }, width: 280, textSize: 2.1,
      paragraphs: [{ runs: [{ text: "THREE THINGS HAVE TO HOLD AT A HOLD-DOWN", bold: true }] }, ...[
        "1. THE PRODUCT, ON ITS STATED CAPACITY. THE END POST IT IS FASTENED TO. THE ANCHOR AND THE CONCRETE ROUND IT. THE CONNECTION IS AS GOOD AS THE WORST.",
        "2. THE WALL FORCES ARE ASD. ACI 318 ANCHORS TAKE STRENGTH-LEVEL LOADS: THEY ARE STATED BY THE ENGINEER AND NEVER CONVERTED HERE.",
        "3. SEISMIC DESIGN OF ANCHORS IN CATEGORIES C TO F, A HOOKED BOLT'S PULLOUT AND ANCHORS DRILLED IN LATER ARE NOT COVERED. SUCH A CHECK SAYS INCOMPLETE.",
        "4. A DESIGN KEEPS A COPY OF THE CATALOG'S VALUES. A NEW REVISION CHANGES NO DESIGN; IT MAKES IT STALE.",
        "SYNTHETIC. NOT FOR CONSTRUCTION.",
      ].map((text) => ({ runs: [{ text }] }))],
    } as Command,
  ];
}
