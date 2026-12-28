// SPDX-License-Identifier: Apache-2.0
import { bidPackageSplit, type BidPackageDef, type BidPackageSplit, type Command, type ModelState } from "@permitzip/bim-kernel";
import { BID_PACKAGES_SHEET_ID, bidPackagesSheetOptions, type BidPackagesInput } from "@permitzip/bim-kernel/calc-sheets";

/**
 * G-990: Building B's work split into five bid packages by trade (#2284).
 *
 * A live calculation block (`kernel.bid_packages`): it stores only the
 * packages (a CSI MasterFormat prefix each, in the firm's `firm:csi_2018`
 * list) and the phase, and splits the takeoff again each time the sheet
 * draws or prints, with the read `cost.bidPackages` gives a script. CRAH-1
 * is taken out of the HVAC package on purpose, so the check has one gap to
 * show. Quantities only: no amount prints, and no price is stored.
 */
export const BID_PACKAGES_SHEET = "sheet-g990-bid-packages";
export const BID_PACKAGES_BLOCK = "block-g990-bid-packages";
/** Building B is the data center phase. */
export const BID_PACKAGES_PHASE = "phase-2-data-center";
/** The element taken out of BP-23 on purpose: the one gap the sheet shows. */
export const BID_PACKAGES_LEFT_OUT = "dc-crah-1";

const CSI = "firm:csi_2018";
export const BID_PACKAGES: readonly BidPackageDef[] = [
  { id: "BP-03", label: "Concrete", system: CSI, codes: ["03"] },
  { id: "BP-05", label: "Structural steel", system: CSI, codes: ["05"] },
  { id: "BP-23", label: "HVAC", system: CSI, codes: ["23"], exclude: [BID_PACKAGES_LEFT_OUT] },
  { id: "BP-26", label: "Electrical", system: CSI, codes: ["26"] },
  { id: "BP-27", label: "Communications", system: CSI, codes: ["27"] },
];

/** What the G-990 block splits. */
export const BID_PACKAGES_INPUT: BidPackagesInput = { packages: BID_PACKAGES, options: { phaseId: BID_PACKAGES_PHASE } };

/** The split G-990 prints, on `model` as it stands. */
export function showcaseBidPackages(model: ModelState): BidPackageSplit {
  return bidPackageSplit(model, BID_PACKAGES, BID_PACKAGES_INPUT.options);
}

/** Sheet G-990: what the packages are, and the live coverage block. Run after the data hall is coded. */
export function showcaseBidPackagesSheet(model: ModelState): Command[] {
  const options = bidPackagesSheetOptions(BID_PACKAGES_INPUT);
  if ("refused" in options) throw new Error(`showcase: G-990 ${options.refused}`);
  // The seed checks its own story: one gap (CRAH-1), nothing twice, no empty package.
  const split = showcaseBidPackages(model);
  const gapIds = [...new Set(split.unassigned.flatMap((l) => l.elementIds))];
  if (gapIds.join() !== BID_PACKAGES_LEFT_OUT || split.doubleAssigned.length > 0 || split.empty.length > 0) {
    throw new Error(`showcase: G-990 expects only ${BID_PACKAGES_LEFT_OUT} in no package, read gaps [${gapIds.join(", ")}], ${split.doubleAssigned.length} twice, empty [${split.empty.join(", ")}]`);
  }
  return [
    { type: "create_sheet", sheetId: BID_PACKAGES_SHEET, number: "G-990", name: "BID PACKAGES BY TRADE", discipline: "general", group: "General", sortOrder: 990 },
    {
      type: "create_text_note", itemId: "note-g990-bid-packages", ownerId: BID_PACKAGES_SHEET, at: { x: 41, y: 58 }, width: 520, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "BUILDING B — BID PACKAGES BY TRADE AND THE COVERAGE CHECK", bold: true }] },
        { runs: [{ text: "Five packages split Building B's work (the data center phase) by CSI MasterFormat code in the firm's list: 03 concrete, 05 structural steel, 23 HVAC, 26 electrical and 27 communications. Each code line of the takeoff lands in one package." }] },
        { runs: [{ text: "The check names every line in no package, every element in two, and every package with nothing in it. CRAH-1 is taken out of BP-23 on purpose, so one line has no package. Elements with no CSI code are counted apart: code them or name them in a package." }] },
        { runs: [{ text: "The table is worked again from the model each time the sheet draws or prints. Quantities only: no amounts are printed, and no price is stored in the model. A script reads the same split with cost.bidPackages (the bid-packages example)." }] },
      ],
    },
    {
      // Live: the block stores the packages and the phase, nothing it measured.
      type: "add_field_block", itemId: BID_PACKAGES_BLOCK, sheetId: BID_PACKAGES_SHEET, at: { x: 41, y: 110 }, textSize: 2.4,
      block: {
        template: "Bid package coverage", title: "BID PACKAGE COVERAGE (LIVE FROM THE MODEL)",
        calc: { template: BID_PACKAGES_SHEET_ID, options: { ...options } },
      },
    },
  ];
}
