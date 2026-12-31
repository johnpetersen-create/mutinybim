/**
 * @jest-environment node
 *
 * Opt-in Showcase calculation sheet (`FAB-001`) integration tests for `@permitzip/bim-pack-fabric`:
 * - With the add-on opted in, `FAB-001` is in `createShowcaseDemoModel`; without it, it is absent
 * - A MutinyBIM script discovers both `fabric.showcase_commands` and `fabric.force_density`
 * - Saddle (3D curved) and Flat (level corners + flat warning) sit side by side cleanly in metric & US units
 * - Every printed number matches running `fabric.force_density` directly
 * - Editing a case, saving (JSON round-trip), and reopening updates all printed numbers
 * - Feeding a bad case shows a refusal on the sheet and zero numbers (no stale figures left behind)
 */
import { createShowcaseDemoModel, showcaseInUnits } from "@permitzip/bim-first-party/seed";
import {
  buildSheetSceneFor,
  executeCommand,
  modelSetupOf,
  renderFieldBlock,
  sceneToSvg,
  withUpgradePolicy,
  type DrawingItem,
  type ModelState,
} from "@permitzip/bim-kernel";
import { PackSet, withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { installedFirstPartyPacks, runPackCalc, runPackConformance, withPackSet } from "@permitzip/bim-pack";
import { isPackRefusal } from "@permitzip/bim-pack/runtime";
import { defineScript, runScript, searchReference, sliceModel, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { qty, to } from "@permitzip/bim-units";
import {
  FABRIC_CALC,
  FABRIC_MANIFEST,
  FABRIC_PACK_READS,
  FABRIC_READ,
  FABRIC_SHEET,
  FABRIC_SHOWCASE_FLAT_INPUT,
  FABRIC_SHOWCASE_IDS,
  FABRIC_SHOWCASE_SADDLE_INPUT,
  FABRIC_SHOWCASE_SHEET_NUMBER,
  addOnPack,
  cableNetSheetOptions,
  type CableNetInput,
  type CableNetSolution,
} from "../src";

const PDF_META = {
  title: `${FABRIC_SHOWCASE_SHEET_NUMBER} CABLE-NET FORCE DENSITY CALCULATIONS`,
  subject: "Showcase structural calc sheet",
  snapshotSha256: "0".repeat(64),
  modelRevision: 0,
  renderer: "mutinybim-test",
};

function fieldBlockOf(model: ModelState, id: string): DrawingItem {
  const el = model.elements[id];
  if (!el || el.kind !== "drawing_item" || el.shape !== "field_block" || !el.block) {
    throw new Error(`Missing field block ${id}`);
  }
  return el;
}

/** All words printed on the sheet, tables then notes. Sheets print in capitals by default, and notes wrap. */
function wordsOn(scene: ReturnType<typeof buildSheetSceneFor>): string {
  const table = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
  const notes = (scene.textBlocks ?? []).flatMap((b) => b.layout.lines.map((line) => line.pieces.map((piece) => piece.text).join("")));
  return [...table, ...notes]
    .join(" ")
    .replace(/\s+/g, " ")
    .toUpperCase();
}

describe("@permitzip/bim-pack-fabric Showcase sheet (FAB-001)", () => {
  const showcase = createShowcaseDemoModel("fabric-showcase", { optIn: [addOnPack] });
  const packSet = PackSet.create([...installedFirstPartyPacks(), addOnPack]);

  it("passes pack conformance with the calc sheet template and showcase_commands read", () => {
    const conformance = runPackConformance(addOnPack);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);
  });

  it("adds FAB-001 when opted in and leaves the standard Showcase untouched when off", () => {
    expect(modelSetupOf(showcase).pins).toEqual(
      expect.arrayContaining([{ id: FABRIC_MANIFEST.id, version: FABRIC_MANIFEST.version }]),
    );

    const sheet = showcase.elements[FABRIC_SHOWCASE_IDS.sheetId];
    expect(sheet?.kind).toBe("sheet");
    if (sheet?.kind === "sheet") {
      expect(sheet.number).toBe(FABRIC_SHOWCASE_SHEET_NUMBER);
      expect(sheet.props?.discipline).toBe("structure");
    }
    expect(showcase.elements[FABRIC_SHOWCASE_IDS.saddleBlockId]).toBeDefined();
    expect(showcase.elements[FABRIC_SHOWCASE_IDS.flatBlockId]).toBeDefined();
    expect(showcase.elements[FABRIC_SHOWCASE_IDS.scopeNoteId]).toBeDefined();

    // Without the opt-in add-on, FAB-001 is completely absent.
    const plain = createShowcaseDemoModel("fabric-plain");
    expect(plain.elements[FABRIC_SHOWCASE_IDS.sheetId]).toBeUndefined();
    expect(
      Object.values(plain.elements).some((e) => e.kind === "sheet" && e.number === FABRIC_SHOWCASE_SHEET_NUMBER),
    ).toBe(false);
  });

  it("lets a script find both fabric.showcase_commands and fabric.force_density and runs the opt-in showcase example", async () => {
    const readHits = withPackSet(packSet, () => searchReference("fabric showcase", 10).map((h) => h.name));
    expect(readHits).toContain(FABRIC_READ.showcaseCommands);

    const probe = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const readRow = ctx.reads().find((r) => r.id === FABRIC_READ.showcaseCommands);
        const calcRow = ctx.calcs().find((c) => c.id === FABRIC_CALC.forceDensity);
        if (!readRow) throw new Error("fabric.showcase_commands not listed in ctx.reads()");
        if (!calcRow) throw new Error("fabric.force_density not listed in ctx.calcs()");
        const level = ctx.model.levels()[0];
        if (!level) throw new Error("Missing Showcase level");
        const out = ctx.read<{ commands: { type: string }[] }>(FABRIC_READ.showcaseCommands, {
          levelId: level.id,
          idPrefix: "probe",
        });
        const calcOut = ctx.calc({ calc: FABRIC_CALC.forceDensity, inputs: FABRIC_SHOWCASE_SADDLE_INPUT });
        if (!calcOut.ok) throw new Error(calcOut.reason);
        ctx.report("fabric_probe", {
          readId: readRow.id,
          calcId: calcRow.id,
          commandTypes: out.commands.map((c) => c.type),
          saddlePlanar: calcOut.run.values.find((v) => v.key === "planar")?.value,
        });
      },
    });

    const res = (await runScript(probe, {
      slice: sliceModel(showcase, probe.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:fabric-probe",
      packs: packSet,
    } as never)) as ScriptOutput;
    const entry = (res.report ?? []).find((r) => r.label === "fabric_probe")?.value as {
      readId: string;
      calcId: string;
      commandTypes: string[];
      saddlePlanar: boolean;
    };
    expect(entry).toMatchObject({
      readId: FABRIC_READ.showcaseCommands,
      calcId: FABRIC_CALC.forceDensity,
      saddlePlanar: false,
    });
    expect(entry.commandTypes).toContain("create_sheet");
    expect(entry.commandTypes).toContain("add_field_block");

    // Also run the repo's generic opt-in showcase example script end-to-end.
    const { default: showcaseExample } = (await import("../../bim-script/examples/opt-in/showcase")) as {
      default: ScriptDefinition;
    };
    const exOut = (await runScript(showcaseExample, {
      slice: sliceModel(showcase, showcaseExample.manifest.reads, [], SERVER_FEATURES),
      values: {},
      scriptHash: "sha256:fabric-opt-in-showcase",
      packs: packSet,
    } as never)) as ScriptOutput;
    const proposed = (exOut.report ?? []).find((r) => r.label === "Proposed Showcase edits")?.value as {
      read: string;
      commands: string[];
    };
    expect(proposed.read).toBe(FABRIC_READ.showcaseCommands);
    expect(proposed.commands).toContain("create_sheet");
  });

  it("refuses invalid fabric.showcase_commands inputs", () => {
    const readDef = FABRIC_PACK_READS.find((r) => r.id === FABRIC_READ.showcaseCommands);
    expect(readDef).toBeDefined();
    expect(isPackRefusal(readDef!.run(showcase, { levelId: "NO_SUCH_LEVEL" }))).toBe(true);
    expect(isPackRefusal(readDef!.run(showcase, { levelId: FABRIC_SHOWCASE_IDS.sheetId }))).toBe(true);
    expect(isPackRefusal(readDef!.run(showcase, { levelId: "" }))).toBe(true);
  });

  for (const units of ["metric", "imperial"] as const) {
    it(`prints FAB-001 cleanly in ${units} units with exact fabric.force_density numbers, zero overlap, and vector PDF`, async () => {
      const model = showcaseInUnits(showcase, units);
      const saddleCalc = runPackCalc(packSet, {
        calc: FABRIC_CALC.forceDensity,
        inputs: FABRIC_SHOWCASE_SADDLE_INPUT,
      });
      const flatCalc = runPackCalc(packSet, {
        calc: FABRIC_CALC.forceDensity,
        inputs: FABRIC_SHOWCASE_FLAT_INPUT,
      });
      expect(saddleCalc.ok).toBe(true);
      expect(flatCalc.ok).toBe(true);
      if (!saddleCalc.ok || !flatCalc.ok) return;

      const saddleSol = saddleCalc.run.detail as CableNetSolution;
      const flatSol = flatCalc.run.detail as CableNetSolution;

      const scene = withPackSet(packSet, () =>
        buildSheetSceneFor(model, FABRIC_SHOWCASE_IDS.sheetId, { projectName: "Showcase" }),
      );

      const saddleBounds = scene.itemBounds?.[FABRIC_SHOWCASE_IDS.saddleBlockId];
      const flatBounds = scene.itemBounds?.[FABRIC_SHOWCASE_IDS.flatBlockId];
      const scopeBounds = scene.itemBounds?.[FABRIC_SHOWCASE_IDS.scopeNoteId];
      expect(saddleBounds).toBeDefined();
      expect(flatBounds).toBeDefined();
      if (!saddleBounds || !flatBounds) return;

      // Side-by-side without horizontal overlap, inside border and clear of right-hand title block strip.
      expect(saddleBounds.x + saddleBounds.w + 8).toBeLessThan(flatBounds.x);
      expect(flatBounds.x + flatBounds.w).toBeLessThan(scene.paper.x - 110);
      // Both blocks stay cleanly above the bottom scope note and inside the sheet border.
      const bottomY = Math.max(saddleBounds.y + saddleBounds.h, flatBounds.y + flatBounds.h);
      const scopeY = scopeBounds?.y ?? 545;
      expect(bottomY + 8).toBeLessThan(scopeY);
      expect(scopeY + (scopeBounds?.h ?? 20)).toBeLessThan(scene.paper.y - 12.7);

      const printed = sceneToSvg(scene).replace(/\u00a0/g, " ");
      const forceUnit = units === "metric" ? "kN" : "kip";
      const lenUnit = units === "metric" ? "m" : "ft";
      const toForce = (kN: number) => (units === "metric" ? kN : to(qty("force", kN, "kN"), "kip"));
      const toLen = (m: number) => (units === "metric" ? m : to(qty("length", m, "m"), "ft"));

      expect(printed).toMatch(new RegExp(`Tension \\(${forceUnit}\\)`, "i"));
      expect(printed).toMatch(new RegExp(`Length \\(${lenUnit}\\)`, "i"));
      expect(printed).toMatch(new RegExp(`Mag \\(${forceUnit}\\)`, "i"));
      expect(printed).toContain(toForce(saddleSol.branches[0]!.tension_kN).toFixed(3));
      expect(printed).toContain(toLen(saddleSol.branches[0]!.length_m).toFixed(3));
      expect(printed).toContain(toForce(flatSol.branches[0]!.tension_kN).toFixed(3));
      expect(printed).toContain("WARNING: FLAT");
      expect(wordsOn(scene)).toContain(
        "PIN-JOINTED CABLE NET, FORCE DENSITY METHOD (SCHEK 1974). IT DOESN'T COVER MEMBRANE STRESS, STRETCH, WIND OR CUTTING PATTERNS.",
      );
      if (units === "imperial") {
        // US print must not leak metric metres in the flat warning row.
        expect(printed).not.toContain("over span 4.243 m");
      }

      const pdf = await renderSheetPdf(scene, PDF_META);
      expect(pdf.bytes.length).toBeGreaterThan(5000);
    });
  }

  it("follows an edited case after save/reopen and shows only a refusal with no stale numbers on bad input", () => {
    const metricModel = showcaseInUnits(showcase, "metric");
    const beforeBlock = fieldBlockOf(metricModel, FABRIC_SHOWCASE_IDS.saddleBlockId);
    const beforeRender = withModelStatePacks(metricModel, () =>
      withPackSet(packSet, () => renderFieldBlock(metricModel, beforeBlock.block!)),
    );
    expect(beforeRender.unresolved).toEqual([]);

    // 1. Edit Saddle case: double every branch force density q -> tensions & anchor pulls must double.
    const doubledInput: CableNetInput = {
      ...FABRIC_SHOWCASE_SADDLE_INPUT,
      branches: FABRIC_SHOWCASE_SADDLE_INPUT.branches.map((b) => ({
        ...b,
        q_kN_per_m: b.q_kN_per_m * 2,
      })),
    };
    const expectedDoubled = runPackCalc(packSet, {
      calc: FABRIC_CALC.forceDensity,
      inputs: doubledInput,
    });
    expect(expectedDoubled.ok).toBe(true);
    if (!expectedDoubled.ok) return;
    const expectedSol = expectedDoubled.run.detail as CableNetSolution;

    const edited = withPackSet(packSet, () =>
      withUpgradePolicy(
        () => true,
        () =>
          executeCommand(metricModel, {
            type: "edit_field_block",
            itemId: FABRIC_SHOWCASE_IDS.saddleBlockId,
            calc: {
              template: FABRIC_SHEET.cableNet,
              options: cableNetSheetOptions("Saddle (2x prestress)", doubledInput, "model"),
            },
          }),
      ),
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    // Save (JSON serialize) and reopen cleanly.
    const reopened = JSON.parse(JSON.stringify(edited.model)) as ModelState;
    const reopenedBlock = fieldBlockOf(reopened, FABRIC_SHOWCASE_IDS.saddleBlockId);
    const afterRender = withPackSet(packSet, () => renderFieldBlock(reopened, reopenedBlock.block!));
    expect(afterRender.unresolved).toEqual([]);
    expect(afterRender.text).not.toBe(beforeRender.text);
    const doubledMaxT = expectedSol.branches[0]!.tension_kN.toFixed(3);
    expect(afterRender.text).toContain(doubledMaxT);
    expect(afterRender.text).not.toContain(
      (expectedSol.branches[0]!.tension_kN / 2).toFixed(3),
    );

    // 2. Feed a bad case (non-positive q_kN_per_m = -2): sheet prints refusal and NO numbers (none left from before).
    const badEdited = withPackSet(packSet, () =>
      withUpgradePolicy(
        () => true,
        () =>
          executeCommand(reopened, {
            type: "edit_field_block",
            itemId: FABRIC_SHOWCASE_IDS.saddleBlockId,
            calc: {
              template: FABRIC_SHEET.cableNet,
              options: cableNetSheetOptions(
                "Saddle (broken)",
                {
                  ...FABRIC_SHOWCASE_SADDLE_INPUT,
                  branches: [
                    { from: "A1", to: "C", q_kN_per_m: -2 },
                    ...FABRIC_SHOWCASE_SADDLE_INPUT.branches.slice(1),
                  ],
                },
                "model",
              ),
            },
          }),
      ),
    );
    expect(badEdited.ok).toBe(true);
    if (!badEdited.ok) return;

    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const badSaved = JSON.parse(JSON.stringify(badEdited.model)) as ModelState;
      const badBlock = fieldBlockOf(badSaved, FABRIC_SHOWCASE_IDS.saddleBlockId);
      const badRender = withPackSet(packSet, () => renderFieldBlock(badSaved, badBlock.block!));

      expect(badRender.unresolved).toEqual([FABRIC_SHEET.cableNet]);
      expect(badRender.text).toMatch(/Refused/i);
      expect(badRender.text).toMatch(/q_kN_per_m|positive/i);
      // Zero table rows, zero branch tensions, and NONE of the old numbers left behind!
      expect(badRender.text).not.toContain("Max branch tension");
      expect(badRender.text).not.toContain("Branches (lengths & tensions)");
      expect(badRender.text).not.toContain("Anchor pulls");
      expect(badRender.text).not.toContain(doubledMaxT);
      expect(badRender.text).not.toContain((expectedSol.branches[0]!.tension_kN / 2).toFixed(3));

      // Also verify the printed sheet scene itself shows the refusal and no stale Saddle figures.
      const badScene = withPackSet(packSet, () =>
        buildSheetSceneFor(badSaved, FABRIC_SHOWCASE_IDS.sheetId, { projectName: "Showcase" }),
      );
      const badPrinted = wordsOn(badScene);
      expect(badPrinted).toContain("REFUSED (SADDLE (BROKEN))");
      expect(badPrinted).not.toContain(doubledMaxT);
    } finally {
      logged.mockRestore();
    }
  });
});
