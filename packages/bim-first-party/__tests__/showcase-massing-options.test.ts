// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet C-121: three massing options on Lot M-1, each a group of
 * slabs with a live massing fit block. The bar and the L are inside the
 * envelope, the tower breaks the height cap by 12 ft and is drawn as asked.
 * Moving a floor changes the printed page, the undo prints it again exactly,
 * and the page prints without collisions.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { copyOfShowcase } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, planCommit, renderCalcBlock, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { evaluateMassingFit, type MassingFitResult } from "@permitzip/bim-pack-civil";
import { EXCLUDE_SHOWCASE_STUDIES } from "../src/seed/showcase-takeoff";
import { MASSING_OPTIONS, MASSING_SHEET, massingFitInput } from "../src/seed/showcase-massing-options";

installFirstPartyAddOns();

const SF = 304.8 * 304.8;
const sf = (mm2: number | null) => Math.round((mm2 ?? Number.NaN) / SF).toLocaleString("en-US");

function read(m: ModelState, id: string): MassingFitResult {
  const fit = evaluateMassingFit(m, massingFitInput(id), WHOLE_MODEL_READ_SCOPE);
  if ("refused" in fit) throw new Error(fit.refused);
  return fit;
}

function block(m: ModelState, i: number): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[`c121-fit-${i + 1}`];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("C-121 has no massing fit block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, MASSING_SHEET, { projectName: "Showcase" }));

describe("Showcase C-121: massing options in the zoning envelope", () => {
  const model = copyOfShowcase();

  it("shows each option's fit, the tower's height breach and the same figures the read works", () => {
    expect(model.elements[MASSING_SHEET]).toMatchObject({ kind: "sheet", number: "C-121" });
    const fits = MASSING_OPTIONS.map((id) => read(model, id));
    expect(fits.map((f) => [f.envelope, f.storeys, sf(f.grossAreaMm2)])).toEqual([
      ["inside", 4, "38,400"],
      ["inside", 5, "42,500"],
      ["outside", 7, "45,200"],
    ]);
    expect(fits[0]?.target).toMatchObject({ met: false });
    expect(fits[2]?.breaches.map((b) => b.control)).toEqual(["height"]);
    expect(fits[2]?.breaches[0]?.message).toBe("The top is 87 ft above the lowest floor, 12 ft over the 75 ft height cap.");
    const svg = page(model);
    MASSING_OPTIONS.forEach((_, i) => {
      const text = block(model, i);
      expect(text).toContain(`| ${sf(fits[i]!.grossAreaMm2)} | sf |`);
      expect(text).toContain(fits[i]!.envelope === "inside" ? "INSIDE THE ENVELOPE" : "OUTSIDE THE ENVELOPE");
    });
    expect(svg).toContain(">45,200<");
    expect(svg).toContain("OPTION C: PODIUM AND TOWER");
  });

  it("follows a moved floor on the printed page, and the undo prints it again exactly", () => {
    const actor = { id: "c121-test", name: "C-121 test", kind: "human" } as const;
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "c121-test-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-27T12:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const before = page(model);
    // The bar's top floor pushed 20 ft north: past the setback line.
    const top = model.elements["massing-opt-bar-s4"];
    if (top?.kind !== "slab" || top.placement?.kind !== "area") throw new Error("C-121 bar has no top floor");
    const placement = { ...top.placement, outline: top.placement.outline.map((p) => ({ x: p.x, y: p.y + 20 * 304.8 })) };
    const { model: moved, changeset } = commit(model, { type: "set_element_placement", elementId: top.id, placement } as unknown as Command);
    const fit = read(moved, "massing-opt-bar");
    expect(fit.envelope).toBe("outside");
    expect(fit.breaches[0]).toMatchObject({ control: "setbacks", elementIds: ["massing-opt-bar-s4"] });
    expect(block(moved, 0)).toContain("OUTSIDE THE ENVELOPE");
    expect(page(moved)).not.toBe(before);

    const { model: undone } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(block(undone, 0)).toBe(block(model, 0));
    expect(page(undone)).toBe(before);
  });

  it("keeps the options out of other views: each group is hidden by default", () => {
    for (const id of MASSING_OPTIONS) expect(model.elements[id]).toMatchObject({ kind: "organization" });
  });

  it("prints without collisions, overhangs or overlaps", () => {
    const proof = sheetProof(model, MASSING_SHEET, { projectName: "Showcase" });
    expect(proof.counts.collision).toBe(0);
    expect(proof.counts.tight).toBe(0);
    expect(proof.counts.viewport_overhang).toBe(0);
    expect(proof.counts.viewport_overlap).toBe(0);
    expect(proof.counts.title_block_overflow).toBe(0);
    expect(proof.counts.note_overhang).toBe(0);
  });
});


it("keeps all three alternatives out of both campus quantity schedules", () => {
  for (const group of MASSING_OPTIONS) expect(EXCLUDE_SHOWCASE_STUDIES.flatMap(filter => filter.value)).toContain(group);
});
