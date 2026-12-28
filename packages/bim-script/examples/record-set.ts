// SPDX-License-Identifier: Apache-2.0
/**
 * Plan an as-built record set and put a live check of it on a sheet.
 *
 * At closeout the design team issues the record drawings: the sheets as
 * built, signed by the responsible person. This script draws two record
 * sheets, plans the record set from the as-built copy (each page's sha384
 * fingerprint as it prints now), and places a record set check on a third
 * sheet. Change either record sheet afterwards and the check says
 * CHANGED SINCE RECORD for that sheet.
 *
 * A script never holds a key and never signs. The person's host issues the
 * set, measures each PDF (sha512) and signs the manifest with ML-DSA-87.
 * Anyone can then check it, with no model:
 *
 *   const check = await documents.verifyRecordSet(manifest, pdfDigests, envelope, { trustedKeys });
 *   // check.status: "signed" | "unsigned" | "broken" | "unverifiable"; check.changedPages
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- record-set`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: plan an as-built record set and place a live record set check on a sheet." },
  run(ctx) {
    const plan1 = ctx.id("record-plan");
    const plan2 = ctx.id("record-details");
    const check = ctx.id("record-check");
    ctx.edit({ type: "create_sheet", sheetId: plan1, number: "R-901", name: "RECORD PLAN" });
    ctx.edit({ type: "create_sheet", sheetId: plan2, number: "R-902", name: "RECORD DETAILS" });
    ctx.edit({ type: "create_sheet", sheetId: check, number: "R-900", name: "RECORD SET CHECK" });
    ctx.edit({ type: "add_field_block", itemId: ctx.id("note"), sheetId: plan1, at: { x: 40, y: 40 }, block: { template: "As built: wall W1 moved 200 mm east." } });
    ctx.edit({ type: "add_field_block", itemId: ctx.id("note"), sheetId: plan2, at: { x: 40, y: 40 }, block: { template: "As built: footing F2 deepened to 900 mm." } });

    const plan = documents.recordSetPlan(ctx, { from: "as_built", sheets: ["R-901", "R-902"] });
    ctx.report("Record set plan", { ready: plan.ready, problems: plan.problems, sheets: plan.sheets.map((s) => ({ sheet: s.number, title: s.title, fingerprint: s.pageFingerprint })) });
    if (!plan.ready) return;

    const block = documents.recordSetCheck(ctx, { sheet: "R-900", record: plan });
    ctx.report("Record set check", { sheet: "R-900", block });
  },
});
