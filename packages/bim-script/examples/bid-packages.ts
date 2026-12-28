/**
 * Bid packages by trade, with a check that every line lands in exactly one (#2284, Showcase G-990).
 *
 * Splits the model's work into packages by cost code (cost.bidPackages): each
 * package is code prefixes in one code system, with elements taken out or put
 * in by id. It reports each package's lines and quantities, the lines in no
 * package, the elements in more than one, and the packages with nothing in
 * them. Then it places the same check on a new sheet as a live block
 * (cost.bidPackagesBlock with documents.placeCalcBlock) that splits the model
 * again each time the sheet draws or prints. Packages are inputs: nothing is
 * stored in the model, and no amounts are read or printed.
 *
 * The defaults split the Showcase's Building B (the data center phase) by
 * CSI MasterFormat division, and take CRAH-1 out of HVAC so the check has a gap.
 *
 * Run it: npm run example -- bid-packages --showcase
 */
import { cost, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  notes: { publicNote: "Splits the work into bid packages by cost code and checks the split. Quantities only." },
  parameters: {
    system: { type: "text", label: "Code system", default: "firm:csi_2018", maxLength: 80 },
    phaseId: { type: "text", label: "Phase (blank: every phase after Existing)", default: "phase-2-data-center", maxLength: 80 },
    leftOut: { type: "text", label: "Element taken out of HVAC (blank: none)", default: "dc-crah-1", maxLength: 80 },
  },
  run(ctx, { system, phaseId, leftOut }) {
    const packages = [
      { id: "BP-03", label: "Concrete", system, codes: ["03"] },
      { id: "BP-05", label: "Structural steel", system, codes: ["05"] },
      { id: "BP-23", label: "HVAC", system, codes: ["23"], ...(leftOut.trim() !== "" ? { exclude: [leftOut.trim()] } : {}) },
      { id: "BP-26", label: "Electrical", system, codes: ["26"] },
      { id: "BP-27", label: "Communications", system, codes: ["27"] },
    ];
    let options: { phaseId?: string } = phaseId.trim() !== "" ? { phaseId: phaseId.trim() } : {};
    let split;
    try {
      split = cost.bidPackages(ctx, packages, options);
    } catch (err) {
      // A model without that phase (a new one) is split for the whole job instead, and the report says so.
      if (options.phaseId === undefined || !String(err).includes("no phase")) throw err;
      ctx.report("Phase", `This model has no phase ${options.phaseId}: the whole job is split instead.`);
      options = {};
      split = cost.bidPackages(ctx, packages, options);
    }
    ctx.report("Bid packages", {
      packages: split.packages.map((p) => ({ id: p.id, label: p.label, lines: p.lines.length, elements: p.elementIds.length, unmatchedCodes: p.unmatchedCodes })),
      inNoPackage: split.unassigned.map((l) => ({ line: `${l.groupLabel} ${l.measure}`, value: l.value, unit: l.unit, elements: l.elementIds })),
      inTwoOrMore: split.doubleAssigned.map((d) => ({ element: d.elementId, packages: d.packageIds })),
      empty: split.empty,
      uncodedElements: new Set(split.uncoded.flatMap((l) => l.elementIds)).size,
      namedProblems: split.namedProblems,
    });
    const block = cost.bidPackagesBlock(packages, options);
    const sheet = documents.sheet(ctx, { number: "G-991", name: "BID PACKAGE COVERAGE (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(19), y: units.mm(40) }, { title: "BID PACKAGE COVERAGE", options: block.options, textSize: units.mm(2.4) });
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
    ctx.label(`${plural(split.packages.length, "bid package")}: ${plural(split.unassigned.length, "line")} in no package, ${plural(split.doubleAssigned.length, "element")} in two or more; live check on G-991`);
  },
});
