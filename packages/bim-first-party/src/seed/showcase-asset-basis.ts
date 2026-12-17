import { generateAssetBasis, type Command } from "@permitzip/bim-kernel";

/** A paper inspection of what the shared generator knows and what it leaves unstated. */
export function showcaseAssetBasisPlate(): Command[] {
  const shape = (key: string, label: string, unit: "m" | "ft", span: number, bay: number, floor: number, rise: number) => generateAssetBasis({
    assetId: key, name: label, revision: "first-study", unit, datum: { mode: "local" },
    grid: { x: [{ id: "x0", label: "X0", at: 0 }, { id: "x1", label: "X1", at: span }], y: [{ id: "y0", label: "Y0", at: 0 }, { id: "y1", label: "Y1", at: bay }] },
    zones: [{ id: "main", label, x0: "x0", x1: "x1", y0: "y0", y1: "y1", floor: 0, top: floor * 2,
      reference: { state: "specified", basis: `sha256:${"3".repeat(64)}` } }],
    members: [{ id: "axis", label: "Graded line", a: { x: "x0", y: "y1", height: floor }, b: { x: "x1", y: "y1", height: floor + rise },
      reference: { state: "provisional", why: "Awaiting member profile" } }],
    sections: [{ id: "edge-cut", axis: "x", station: "x1" }],
  });
  const examples = [shape("propagation-hall", "Growing hall", "m", 12, 10, 3, -0.072), shape("transfer-depot", "Transfer depot", "ft", 52, 41, 11, 0.13)];
  return [
    { type: "create_sheet", sheetId: "sheet-g057-asset-basis", number: "G-057", name: "ASSET GENERATION BASIS",
      discipline: "general", group: "Coordination", sortOrder: 815 },
    { type: "create_text_note", itemId: "note-g057-asset-basis", ownerId: "sheet-g057-asset-basis", at: { x: 41, y: 58 }, width: 660,
      paragraphs: [
        { runs: [{ text: "SAME DESIGN-BASIS GENERATOR, TWO DIFFERENT ASSETS", bold: true }] },
        ...examples.map((r) => {
          const member = r.members[0]!, cut = r.sections[0]!.intersections[0]!.points[0]!;
          return { runs: [{ text: `${r.name} (${r.sourceUnit} source) · ${r.planBounds.max.x} × ${r.planBounds.max.y} mm. ${member.riseMm} mm rise over ${member.runMm} mm. Far section elevation ${cut.elevationMm} mm.` }] };
        }),
        { runs: [{ text: "Both axes remain reference-only because no member profiles were provided. A source receipt identifies the inputs, not an engineering approval." }] },
        { runs: [{ text: "Open the asset-generation script example for native rectangular candidate bodies, revision comparison, and controlled placement." }] },
      ],
    },
  ];
}
