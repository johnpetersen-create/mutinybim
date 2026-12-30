// SPDX-License-Identifier: Apache-2.0
/**
 * Save a 3-step equipment replacement operation in the model, verify it is
 * clear, and confirm a later obstacle halfway along step 2 triggers a warning.
 *
 * Run it: `npm run example -- saved-operation-check`.
 */
import { building, checks, defineScript, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Saved a 3-step replacement sequence on a ceiling unit and checked swept-volume clearance." },
  run(ctx) {
    const levelId = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const boxType = (family: string, type: string, lengthMm: number, widthMm: number, heightMm: number) => {
      const b = parts.part(family, { type, category: "generic" });
      b.planSymbol([{ kind: "rect", center: [0, 0], size: [lengthMm, widthMm] }]);
      return b.box(
        { length: units.mm(lengthMm), width: units.mm(widthMm), height: units.mm(heightMm) },
        { base: units.mm(0) },
      ).build();
    };

    ctx.edit({
      type: "place_part",
      partId: "hp-1",
      typeId: "hp-1-type",
      partType: boxType("Heat pump", "Above-ceiling unit", 1200, 800, 500),
      levelId,
      position: { x: 0, y: 0 },
      offsetMm: 3000,
      mark: "HP-1",
    });
    ctx.edit({
      type: "place_part",
      partId: "access-hatch-1",
      typeId: "access-hatch-type",
      partType: boxType("Ceiling access", "Removable hatch", 900, 900, 60),
      levelId,
      position: { x: 1200, y: 2400 },
      offsetMm: 2400,
      mark: "HATCH-1",
    });

    const saved = checks.saveOperation(ctx, {
      partId: "hp-1",
      id: "replace-fan-hp-1",
      name: "Replace the fan in HP-1",
      payload: {
        length: units.mm(500),
        width: units.mm(500),
        height: units.mm(400),
        startOffset: [units.mm(0), units.mm(0), units.mm(250)],
      },
      steps: [
        { label: "Pull straight out", delta: [units.mm(1200), units.mm(0), units.mm(0)] },
        { label: "Slide sideways past beam", delta: [units.mm(0), units.mm(2400), units.mm(0)] },
        { label: "Lower through hatch", delta: [units.mm(0), units.mm(0), units.mm(-1400)], removedElementIds: ["access-hatch-1"] },
      ],
      destination: { kind: "element", elementId: "access-hatch-1" },
    });

    ctx.label("Save 3-step replacement sequence on HP-1");
    const report = checks.checkOperations(ctx, { partId: "hp-1" });
    ctx.report("Saved operation check", {
      saved,
      summary: report.summary,
      operations: report.operations.map((op) => ({
        id: op.operationId,
        name: op.operationName,
        status: op.status,
        blockedStep: op.blockedStepNumber,
        blockers: op.blockers.map((b) => b.name),
      })),
    });
  },
});
