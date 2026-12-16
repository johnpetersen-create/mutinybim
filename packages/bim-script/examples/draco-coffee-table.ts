/**
 * Inspect the coffee table in Design Studio 104 on A-101. Open the saved
 * "3D — Studio coffee table" view to see its marble top and brass tripod.
 * Supply a replacement GLB URI only on a disposable Showcase copy. Both
 * the studio and mezzanine tables share this type and its plan symbol.
 */
import { defineScript, rendering } from "@permitzip/bim-script";

const typeId = "showcase:coffee-table-marble@1";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["part_type"] },
  parameters: {
    uri: { type: "text", label: "Replacement GLB URI (leave blank to inspect)", default: "", maxLength: 400 },
  },
  run(ctx, { uri }) {
    const table = ctx.model.find(typeId);
    if (table?.kind !== "part_type") {
      ctx.report("Coffee table", "Open the Showcase model and look for Design Studio 104 on A-101.");
      return;
    }
    ctx.report("Coffee table", { typeId, format: table.definition.visualAsset?.format, solids: table.definition.geometry.length });
    if (uri.trim()) {
      ctx.note({ publicNote: "Replace the shared coffee table mesh and keep its plan symbol and fallback solids." });
      rendering.attachVisualAsset(ctx, typeId, { uri: uri.trim(), format: "glb" });
    }
  },
});
