// SPDX-License-Identifier: Apache-2.0
import { compareCostSources, type BidLevelingComparison, type Command, type CostRate, type CostSourceDef, type ModelState } from "@permitzip/bim-kernel";
import { BID_PACKAGES, BID_PACKAGES_PHASE } from "./showcase-bid-packages";

/**
 * G-971: two HVAC bids leveled within the HVAC bid package (#2284, second slice).
 *
 * The same packages as G-990. Two made-up HVAC bids are leveled with
 * `compareCostSources` twice: against all of Building B's work, and within
 * BP-23 alone (`scope`). Against all the work, every other trade's code reads
 * as a gap in an HVAC bid. Within the package only its elements are priced
 * and checked, so the one gap left is real: bid B has no rate for the cooling
 * machines, so it prices the 23 64 26 line in part.
 *
 * The bids are price books held by this function, as a reader's are: they are
 * never stored in the model, so the table is worked once when the Showcase is
 * built, from the feature's answer. No amount prints: only which bid priced a
 * line, the low bid among bids for its whole quantity, and which bid left a code out or priced it in part.
 */
export const BIDS_PER_PACKAGE_SHEET = "sheet-g971-bids-per-package";
export const BIDS_PER_PACKAGE_TABLE = "block-g971-bids-per-package";
export const BIDS_PER_PACKAGE_ID = "BP-23";

const READER = "showcase-estimator";
const CSI = "firm:csi_2018";
const provenance = { ownedBy: { party: READER }, source: "made-up HVAC bids", date: "2026-12-01" };
const rate = (code: string, measure: string, per: string, dollars: number, extra: Partial<CostRate> = {}): CostRate => ({
  classification: { system: CSI, code }, measure, per, unitRate: { minor: dollars * 100, currency: "USD" }, provenance, ...extra,
});
const bid = (id: string, label: string, rates: readonly CostRate[]): CostSourceDef => ({
  id, party: { kind: "gc", id: READER, label }, basis: "bid", currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" }, rates: () => rates,
});
/** Made-up rates. Bid B prices the cooling pipe and leaves out the machines on the same code. */
const BIDS: readonly CostSourceDef[] = [
  bid("hvac-a", "HVAC bid A", [rate("23 64 26", "qto.length", "ft", 320), rate("23 64 26", "qto.count", "ea", 68_000, { classId: "mep.mechanical_equipment" }), rate("23 74 00", "qto.count", "ea", 24_250)]),
  bid("hvac-b", "HVAC bid B", [rate("23 64 26", "qto.length", "ft", 295), rate("23 74 00", "qto.count", "ea", 23_900)]),
];
const IDS = BIDS.map((b) => b.id);

/** The two leveled answers G-971 prints: against all the phase's work, and within BP-23. */
export function showcaseBidsPerPackage(model: ModelState): { readonly whole: BidLevelingComparison; readonly within: BidLevelingComparison } {
  const hvac = BID_PACKAGES.find((p) => p.id === BIDS_PER_PACKAGE_ID);
  if (!hvac) throw new Error(`showcase: G-971 needs package ${BIDS_PER_PACKAGE_ID}`);
  const options = { phaseId: BID_PACKAGES_PHASE, sources: BIDS };
  return { whole: compareCostSources(model, IDS, READER, options), within: compareCostSources(model, IDS, READER, { ...options, scope: hvac }) };
}

const MEASURE: Readonly<Record<string, string>> = { "qto.length": "length", "qto.count": "count", "qto.area": "area", "qto.volume": "volume" };
const LABEL: Readonly<Record<string, string>> = { "hvac-a": "Bid A", "hvac-b": "Bid B" };

/** Sheet G-971: the two answers, side by side in words and one table. Run after the data hall is coded (and after G-990). */
export function showcaseBidsPerPackageSheet(model: ModelState): Command[] {
  const { whole, within } = showcaseBidsPerPackage(model);
  // The seed checks its own story: other trades are gaps against the whole phase, and within BP-23 only bid B's part line is.
  const inside = within.scopeGaps.map((g) => `${g.code}:${g.missingInSources.join("+")}/${(g.partialInSources ?? []).join("+")}`);
  if (inside.join() !== "23 64 26:/hvac-b" || whole.scopeGaps.length <= within.scopeGaps.length || within.scope?.packageId !== BIDS_PER_PACKAGE_ID) {
    throw new Error(`showcase: G-971 expects only 23 64 26 priced in part by hvac-b within ${BIDS_PER_PACKAGE_ID}, read [${inside.join(", ")}] and ${whole.scopeGaps.length} against the whole phase`);
  }
  const otherCodes = whole.scopeGaps.filter((g) => !g.code.startsWith("23")).map((g) => g.code);
  const cell = (line: BidLevelingComparison["lines"][number], id: string) => (line.bySource[id] ? "Priced" : "Not priced");
  const qty = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  const rows = within.lines.map((l) => `${l.code} | ${MEASURE[l.measure] ?? l.measure} | ${qty(l.quantity)} ${l.per} | ${IDS.map((id) => cell(l, id)).join(" | ")} | ${l.lowestSourceId ? (LABEL[l.lowestSourceId] ?? l.lowestSourceId) : "-"}`);
  return [
    { type: "create_sheet", sheetId: BIDS_PER_PACKAGE_SHEET, number: "G-971", name: "BIDS LEVELED WITHIN ONE PACKAGE", discipline: "general", group: "General", sortOrder: 971 },
    {
      type: "create_text_note", itemId: "note-g971-bids-per-package", ownerId: BIDS_PER_PACKAGE_SHEET, at: { x: 41, y: 58 }, width: 520, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "BUILDING B — TWO HVAC BIDS LEVELED WITHIN THE HVAC BID PACKAGE", bold: true }] },
        { runs: [{ text: `Two HVAC bids are leveled against Building B's work (the data center phase). Against all of it, an HVAC bid reads every other trade as a gap: ${whole.scopeGaps.length} codes, ${otherCodes.length} of them other trades' (${otherCodes.join(", ")}).` }] },
        { runs: [{ text: `Within ${within.scope.packageId} (${within.scope.label}, the same package as G-990) only its ${within.scope.elementIds.length} elements are priced and checked. CRAH-1, taken out of the package, is no gap here. One gap is left, and it is real: bid B has no rate for the cooling machines, so it prices the 23 64 26 line in part.` }] },
        { runs: [{ text: "The bids are made-up price books held outside the model, as a reader's are, so this table is worked when the Showcase is built. No amounts print. A script levels the same way with cost.compareBids and scope: a package from cost.bidPackages (the bids-per-package example)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: BIDS_PER_PACKAGE_TABLE, sheetId: BIDS_PER_PACKAGE_SHEET, at: { x: 41, y: 116 }, textSize: 2.4,
      block: {
        title: `HVAC BIDS WITHIN ${within.scope.packageId} (MADE-UP BIDS, NO AMOUNTS)`, graphics: { maxWidthMm: 220 },
        template: [
          `Code | Measure | Quantity | ${IDS.map((id) => LABEL[id] ?? id).join(" | ")} | Low bid (whole lines)`,
          ...rows,
          ...within.scopeGaps.map((g) => `Gap: ${g.code} | | | ${IDS.map((id) => ((g.partialInSources ?? []).includes(id) ? "In part" : g.missingInSources.includes(id) ? "Left out" : "Whole")).join(" | ")} |`),
          `Gaps within ${within.scope.packageId}: ${within.scopeGaps.length} | | | | | Against all the work: ${whole.scopeGaps.length}`,
        ].join("\n"),
      },
    },
  ];
}
