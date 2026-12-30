import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "organization"] },
  parameters: {},
  run(ctx) {
    const titleBlockRow = documents.titleBlockDefinition({
      projectFields: [{ key: "building_use", label: "Building use" }],
      slots: [
        { kind: "graphic", heightMm: 18, texts: [{ field: "building_use", text: "TBD", x: 4, y: 9, capMm: 3 }] },
        { kind: "graphic", heightMm: 18, variants: [
          { discipline: "architecture", texts: [{ text: "ARCHITECTURAL", x: 4, y: 9, capMm: 3 }] },
          { discipline: "structure", texts: [{ text: "STRUCTURAL", x: 4, y: 9, capMm: 3 }] },
        ] },
        { kind: "revisions" }, { kind: "sheet_id", heightMm: 35, titleCapMm: 3, numberCapMm: 9 },
      ],
    });
    documents.sheet(ctx, { number: "A-DEMO", name: "Floor plan", discipline: "architecture", titleBlockRow });
    documents.sheet(ctx, { number: "S-DEMO", name: "Framing", discipline: "structure", titleBlockRow });
    documents.setProjectParameters(ctx, { building_use: "OFFICE" });
    ctx.note({ publicNote: "Show shared project information on two sheets." });
    ctx.label("Add two sheets with shared building use");
  },
});
