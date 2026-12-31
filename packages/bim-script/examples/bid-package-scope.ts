/**
 * Bid package scope cover sheet & deliberate furnish-and-install split (#2284).
 *
 * Marks two packages with distinct `splitRole` values (`"furnish"` and
 * `"install"`) so shared equipment lands in `deliberateSplits` rather than
 * `doubleAssigned`, reads one package's complete scope bundle with
 * `cost.bidPackageScope` (quantities, matching drawing sheets, unshown
 * elements, and open questions), and places a live cover-sheet block with
 * `cost.bidPackageScopeBlock` and `documents.placeCalcBlock`. Packages are
 * inputs: nothing is priced on the sheet and no money is stored in the model.
 *
 * Run it: npm run example -- bid-package-scope --showcase
 */
import { cost, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  notes: { publicNote: "Checks a deliberate furnish-and-install split and places a live bid package scope sheet with drawings and open questions." },
  parameters: {
    system: { type: "text", label: "Code system", default: "firm:csi_2018", maxLength: 80 },
    phaseId: { type: "text", label: "Phase (blank: every phase after Existing)", default: "phase-2-data-center", maxLength: 80 },
    equipmentPrefix: { type: "text", label: "Furnish/install code prefix", default: "23 64", maxLength: 40 },
  },
  run(ctx, { system, phaseId, equipmentPrefix }) {
    const packages = [
      { id: "BP-23-F", label: "Cooling Equipment Furnish", system, codes: [equipmentPrefix], splitRole: "furnish" },
      { id: "BP-23-I", label: "HVAC Install", system, codes: ["23"], splitRole: "install" },
    ];
    let options: { phaseId?: string } = phaseId.trim() !== "" ? { phaseId: phaseId.trim() } : {};
    let split;
    try {
      split = cost.bidPackages(ctx, packages, options);
    } catch (err) {
      if (options.phaseId === undefined || !String(err).includes("no phase")) throw err;
      ctx.report("Phase", `This model has no phase ${options.phaseId}: the whole job is split instead.`);
      options = {};
      split = cost.bidPackages(ctx, packages, options);
    }

    const furnish = split.packages[0]!;
    const scope = cost.bidPackageScope(ctx, furnish, { ...options, discipline: "mechanical" });

    ctx.report("Deliberate furnish/install split", {
      deliberateSplits: split.deliberateSplits.map((d) => ({
        element: d.elementId,
        packages: d.packages.map((p) => `${p.packageId} (${p.splitRole ?? "unmarked"})`),
      })),
      doubleAssigned: split.doubleAssigned.map((d) => ({ element: d.elementId, packages: d.packageIds })),
    });
    ctx.report("Package scope bundle", {
      package: `${scope.package.id} ${scope.package.label}`,
      splitRole: scope.package.splitRole,
      elements: scope.package.elementIds.length,
      sheets: scope.sheets.map((s) => ({ number: s.sheetNumber, title: s.sheetTitle, shown: s.matchedElementIds.length })),
      unshownElements: scope.unshownElementIds.length,
      openQuestions: scope.openQuestions.map((q) => ({ number: q.number, askOf: q.askOf, matchedBy: q.matchedBy, blocksIssue: q.blocksIssue })),
    });

    const block = cost.bidPackageScopeBlock(furnish, { ...options, discipline: "mechanical" });
    const sheet = documents.sheet(ctx, { number: "G-992", name: "BP-23-F SCOPE COVER (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(19), y: units.mm(40) }, {
      title: "BP-23-F — COOLING EQUIPMENT FURNISH",
      options: block.options,
      textSize: units.mm(2.4),
    });

    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
    ctx.label(
      `${furnish.id} (${furnish.splitRole ?? "scope"}): ${plural(split.deliberateSplits.length, "deliberate split")}, ` +
      `${plural(scope.sheets.length, "drawing sheet")}, ${plural(scope.openQuestions.length, "open question")}; live cover on G-992`,
    );
  },
});
