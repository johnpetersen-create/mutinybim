import { defineScript, documents, ifc, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, linked: true, kinds: ["part", "part_type", "view"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0];
    const links = ctx.model.linkedModels();
    if (!level || links.length === 0) {
      ctx.report("Linked IFC conversion", "Attach a linked IFC model with architectural fixtures and walls on Level 1.");
      return;
    }

    ctx.note({ publicNote: "Convert linked IFC fixtures 1-for-1 to native MEP parts with provenance and apply background halftone preset." });

    const converted = ifc.convertLinkedParts(ctx, {
      level: level.id,
      rules: [
        { ifcClass: "IfcSanitaryTerminal", match: "closet", partType: "builtin:water-closet-floor@1", markPrefix: "WC-", hostOnLinkedWall: { maxDistance: units.in(18) } },
        { ifcClass: "IfcSanitaryTerminal", partType: "builtin:lavatory-wall@1", markPrefix: "LAV-", hostOnLinkedWall: { maxDistance: units.in(18) } },
        { ifcClass: "IfcLightFixture", partType: "builtin:troffer-2x4-led-em@1", markPrefix: "LT-" },
        { ifcClass: "IfcOutlet", partType: "builtin:duplex-receptacle@1", markPrefix: "R-", height: units.in(18), hostOnLinkedWall: { maxDistance: units.in(18) } },
      ],
    });

    const deltas = ifc.linkedCopyDeltas(ctx, { onlyChanged: true });
    const planView = ctx.model.ofKind("view").find((v) => v.viewType === "floor_plan");
    const preset = planView
      ? documents.setLinkedDisplay(ctx, { views: planView.id, preset: "background_halftone" })
      : null;

    ctx.report("Linked IFC conversion", {
      counts: converted.counts,
      converted: converted.converted.map((c) => ({ partId: c.partId, mark: c.mark, globalId: c.globalId, hostedOnLinkedWall: c.hostedOnLinkedWall })),
      deltas: deltas.summary,
      backgroundPreset: preset,
    });
  },
});
