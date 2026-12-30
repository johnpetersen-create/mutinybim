// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * A-1185 (#233): two placed sample basins, and what `rendering.reviewAssetIntake` says of five records for products
 * like them. The sheet's test asks for the review again in this model and holds the table to it. The maker, SKUs,
 * sizes and ratings are made up. The parts are in their own group and shown only here. Mirrors the asset-intake example.
 */
const at = (x: number, y: number) => ({ x: 640_000 + x, y: 260_000 + y });
export const ASSET_INTAKE = { sheetId: "sheet-a1185", viewId: "view-a1185-plan", groupId: "group-a1185", tableId: "note-a1185-records", typeA: "showcase:intake-basin-a@1", typeB: "showcase:intake-basin-b@1", placed: ["a1185-basin-1", "a1185-basin-2"] } as const;
const { sheetId, viewId, groupId, tableId, typeA, typeB, placed } = ASSET_INTAKE;

const common = { maker: "Sample Maker", revision: "3", source: "Supplier list" };
const rights = { license: "Used with written permission", holder: "Sample Maker", evidence: "Letter on file" };
/** What the sheet's test asks. Sizes in mm. */
export const ASSET_INTAKE_ASK = [
  { ...common, sku: "SB-100", rights, basis: "verified", partType: typeA },
  { ...common, sku: "SB-200", rights, basis: "verified" },
  { ...common, sku: "sb 200", revision: "2", rights, basis: "verified" },
  { ...common, sku: "SB-300", basis: "verified" },
  { ...common, sku: "SB-400", rights, basis: "illustrative", partType: typeB, replaces: typeA },
] as const;
/** The table's words for what the review answers, by problem. */
export const ASSET_INTAKE_WORDS: Readonly<Record<string, string>> = {
  duplicate_sku: "Two records, one product", rights_missing: "No right to use it shown", size_unverified: "Size not verified", replaces_placed: "2 placed parts would change", ports_differ: "Hot water port lost",
};
export const ASSET_INTAKE_ROWS = [
  { sku: "SB-100", status: "clear", problems: [], placed: 2 },
  { sku: "SB-200", status: "hold", problems: ["duplicate_sku"], placed: 0 },
  { sku: "sb 200", status: "hold", problems: ["duplicate_sku"], placed: 0 },
  { sku: "SB-300", status: "hold", problems: ["rights_missing"], placed: 0 },
  { sku: "SB-400", status: "review", problems: ["size_unverified", "replaces_placed", "ports_differ"], placed: 0 },
] as const;

const port = (id: string, label: string, systemKind: string, x: number, diameter: number) => ({
  id, label, domain: "pipe", systemKind, position: [x, 0, 500], direction: [0, 0, -1], shape: "round", diameter, flowDirection: "in",
});
const cold = port("cold", "Cold water", "domestic_cold_water", -100, 12.7), hot = port("hot", "Hot water", "domestic_hot_water", 100, 12.7), waste = port("waste", "Waste", "sanitary", 0, 31.75);
const basin = (typeName: string, connectors: readonly unknown[]) => ({
  category: "plumbing_fixture", familyName: "Sample basin", typeName, typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors,
  geometry: [{ kind: "box", center: [0, 0, 800], size: [500, 400, 150] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [500, 400] }, { kind: "circle", center: [0, 0], radius: 120 }], source: { kind: "script", key: "showcase" },
});

export function showcaseAssetIntake(): readonly Command[] {
  return [
    { type: "save_part_types", types: [{ typeId: typeA, definition: basin("A", [cold, hot, waste]) }, { typeId: typeB, definition: basin("B", [cold, waste]) }] },
    ...placed.map((partId, i) => ({ type: "place_part", partId, typeId: typeA, levelId: "L1", mark: `BA-${i + 1}`, position: at(i * 1000, 0), offsetMm: 0 })),
    { type: "create_group", groupId, name: "A-1185 Sample basins", description: "Two sample basins. Shown only on A-1185.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [...placed], groupId },
    { type: "create_view", viewId, name: "Sample basins placed", viewType: "floor_plan", crop: { min: at(-600, -500), max: at(1600, 500) }, props: { level: "Level 1", discipline: "plumbing", scale: 24, groupDisplay: { [groupId]: "show" } } },
    { type: "create_sheet", sheetId, number: "A-1185", name: "PRODUCTS BEFORE THEY GO IN", discipline: "architecture", group: "Architectural", sortOrder: 1185, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1185-plan", sheetId, viewId, center: { x: 184, y: 55 }, scale: 24 },
    showcaseTable(sheetId, tableId, 2.6, 22, 108, 320, "FIVE RECORDS LOOKED OVER", ["SKU | Answer | Why | Placed now", ...ASSET_INTAKE_ROWS.map((r) => `${r.sku} | ${r.status} | ${r.problems.map((p) => ASSET_INTAKE_WORDS[p]).join(". ") || "Nothing against it"} | ${r.placed}`)]),
    {
      type: "create_text_note", itemId: `${tableId}-basis`, ownerId: sheetId, at: { x: 22, y: 168 }, width: 320, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "The review reads the records a script gives it and changes nothing. A size or a rating counts as verified only with its source. A picture never gives a size, a port or a rating. The maker, SKUs and sizes are made up." }] },
        { runs: [{ text: "It doesn't ask the maker, and it sees only that a permission is named. Run the example asset-intake, or call rendering.reviewAssetIntake." }] },
      ],
    },
  ] as readonly unknown[] as readonly Command[];
}
