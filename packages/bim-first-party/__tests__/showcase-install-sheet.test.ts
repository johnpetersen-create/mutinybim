/**
 * @jest-environment node
 *
 * Showcase sheet M-730 (#2288): RTU-1's install sheet. Three steps a person
 * wrote, stored on a live block; one isometric per step with earlier steps
 * greyed and later steps hidden. The block reads the model each time: an edit changes the print and
 * undo restores it exactly.
 */
import {
  buildSheetSceneFor, buildViewScene, planCommit, sceneToSvg, sheetProof, withUpgradePolicy,
  type Changeset, type Command, type ModelState, type ViewElement,
} from "@permitzip/bim-kernel";
import { installSequenceOf } from "@permitzip/bim-kernel/calc-sheets";
import { createShowcaseDemoModel } from "../src/seed";
import { INSTALL_SHEET, INSTALL_SHEET_BLOCK, INSTALL_SHEET_INPUT, INSTALL_SHEET_VIEW_PREFIX } from "../src/seed/showcase-install-sheet";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-install-sheet");
}, 300_000);

const scene = (m: ModelState) => buildSheetSceneFor(m, INSTALL_SHEET, { projectName: "Showcase" });
const print = (m: ModelState) => sceneToSvg(scene(m)).replace(/\u00a0/g, " ");
const words = (m: ModelState) => scene(m).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" | ");
const actor = { id: "m730-test", name: "Install sheet test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `m730-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase M-730: install sheet for RTU-1", () => {
  it("is one sheet with the live block and one picture per step", () => {
    expect(model.elements[INSTALL_SHEET]).toMatchObject({ kind: "sheet", number: "M-730" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "M-730")).toHaveLength(1);
    const block = model.elements[INSTALL_SHEET_BLOCK];
    // Live: the block stores the steps a person wrote, never the parts it read.
    const options = (block as unknown as { block: { calc: { template: string; options: Record<string, unknown> } } }).block.calc;
    expect(options.template).toBe("kernel.install_sequence");
    expect(Object.keys(options.options).sort()).toEqual(["assembly", "members", "step1.elements", "step1.note", "step1.title", "step2.elements", "step2.note", "step2.title", "step3.elements", "step3.note", "step3.title", "steps"]);
    expect(JSON.stringify(options.options)).not.toMatch(/ ea"|pc\)|\d'-/);
    for (const n of [1, 2, 3]) expect(model.elements[`${INSTALL_SHEET_VIEW_PREFIX}${n}`]).toMatchObject({ kind: "view", viewType: "three_d" });
  });

  it("reads the three steps complete, with each step's parts and quantities", () => {
    const seq = installSequenceOf(model, INSTALL_SHEET_INPUT);
    expect(seq.complete).toBe(true);
    expect(seq.steps.map((s) => s.parts.map((p) => [p.item, p.size, p.quantity]))).toEqual([
      [["Rooftop unit, packaged DX — Precedent YHK072 (6 ton, 460 V, 3Ø)", "", "1 ea"]],
      [
        ["Duct", "20\"x10\"", expect.stringMatching(/\(1 pc\)$/)],
        ["90° elbow", "20\"x10\"", "1 ea"],
        ["Duct", "18\"x12\"", expect.stringMatching(/\(1 pc\)$/)],
        ["90° elbow", "18\"x12\"", "1 ea"],
      ],
      [[expect.stringContaining("—"), "", "1 ea"]],
    ]);
    expect(seq.steps[0]!.parts[0]!.marks).toEqual(["RTU-1"]);
    expect(seq.steps[2]!.parts[0]!.marks).toEqual(["SD-RTU-1"]);
  });

  it("hides what isn't in yet: step 1 hides the ducts and disconnect, step 3 hides nothing", () => {
    const hidden = (n: number) => (model.elements[`${INSTALL_SHEET_VIEW_PREFIX}${n}`] as { props?: { hiddenElementIds?: string[] } }).props?.hiddenElementIds ?? [];
    expect([...hidden(1)].sort()).toEqual(["disc-rtu-1", "ra-curb-f1", "ra-curb-s1", "sa-main-f1", "sa-main-s1"]);
    expect(hidden(2)).toEqual(["disc-rtu-1"]);
    expect(hidden(3)).toEqual([]);
  });

  it("greys what earlier steps put in: step 1 greys nothing, step 3 greys the unit and its ducts", () => {
    const greyed = (n: number) => [...((model.elements[`${INSTALL_SHEET_VIEW_PREFIX}${n}`] as { props?: { halftoneElementIds?: string[] } }).props?.halftoneElementIds ?? [])].sort();
    expect(greyed(1)).toEqual([]);
    expect(greyed(2)).toEqual(["rtu-1"]);
    expect(greyed(3)).toEqual(["ra-curb-f1", "ra-curb-s1", "rtu-1", "sa-main-f1", "sa-main-s1"]);
  });

  it("hatches each step's own elements: the unit in step 1, its drops in step 2, the disconnect in step 3", () => {
    const hatched = (n: number) => [...((model.elements[`${INSTALL_SHEET_VIEW_PREFIX}${n}`] as { props?: { hatchedElementIds?: string[] } }).props?.hatchedElementIds ?? [])].sort();
    expect(hatched(1)).toEqual(["rtu-1"]);
    expect(hatched(2)).toEqual(["ra-curb-f1", "ra-curb-s1", "sa-main-f1", "sa-main-s1"]);
    expect(hatched(3)).toEqual(["disc-rtu-1"]);
  });

  it("prints step 3's disconnect hatched and the greyed unit without hatching; without the hatched list it prints its edges alone", () => {
    const view = `${INSTALL_SHEET_VIEW_PREFIX}3`;
    const at45 = (m: ModelState, id: string) => buildViewScene(m, view, [], { traceSources: true }).scene.primitives.filter((p) => {
      if (p.kind !== "line" || p.source?.elementId !== id) return false;
      const dx = p.b.x - p.a.x;
      const dy = p.b.y - p.a.y;
      return Math.hypot(dx, dy) > 0.05 && Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-6 * Math.hypot(dx, dy) + 1e-9 && dx * dy !== 0;
    }).length;
    expect(at45(model, "disc-rtu-1")).toBeGreaterThan(2);
    expect(at45(model, "rtu-1")).toBe(0);
    const el = model.elements[view] as ViewElement;
    const { hatchedElementIds: _hatched, ...props } = el.props ?? {};
    const plain: ModelState = { ...model, elements: { ...model.elements, [view]: { ...el, props } } };
    expect(at45(plain, "disc-rtu-1")).toBeLessThan(at45(model, "disc-rtu-1"));
  });

  it("prints step 2's unit halftone and the duct work beside it in ink; without the greyed list the unit prints in ink", () => {
    const view = `${INSTALL_SHEET_VIEW_PREFIX}2`;
    /** Each element's tones, from its lines only or from every primitive that draws it. */
    const tones = (m: ModelState, linesOnly = true) => {
      const out = new Map<string, Set<string>>();
      for (const prim of buildViewScene(m, view, [], { traceSources: true }).scene.primitives) {
        const id = prim.source?.elementId;
        if (!id || (linesOnly && prim.kind !== "line")) continue;
        out.set(id, (out.get(id) ?? new Set<string>()).add((prim as { readonly tone?: string }).tone ?? "ink"));
      }
      return out;
    };
    const drawn = tones(model);
    expect([...(drawn.get("rtu-1") ?? [])]).toEqual(["halftone"]);
    // Only the greyed id turns halftone: duct work beside it in the crop stays in ink.
    const all = tones(model, false);
    expect([...all].filter(([id, t]) => id !== "rtu-1" && t.has("ink")).length).toBeGreaterThan(0);
    const el = model.elements[view] as ViewElement;
    const { halftoneElementIds: _greyed, ...props } = el.props ?? {};
    const ungreyed: ModelState = { ...model, elements: { ...model.elements, [view]: { ...el, props } } };
    expect(tones(ungreyed).get("rtu-1")?.has("ink")).toBe(true);
  });

  it("prints each step, its instruction, parts and the CHECK row", () => {
    const w = words(model);
    expect(w).toContain("INSTALL SEQUENCE: RTU-1 (LIVE FROM THE MODEL)");
    expect(w).toContain("STEP 1: SET THE UNIT ON ITS CURB");
    expect(w).toContain("STEP 3: MOUNT THE DISCONNECT");
    expect(w).toContain("SD-RTU-1");
    expect(w.replace(/[\s|]+/g, " ")).toMatch(/every member is in the model and in exactly one step/i);
  });

  it("passes Print Proof without overlaps or text out of bounds", () => {
    const bad = sheetProof(model, INSTALL_SHEET, { projectName: "Showcase" }).findings.filter((f) => ["collision", "title_block_overflow", "viewport_overhang", "viewport_overlap", "note_overhang"].includes(f.kind));
    expect(bad.map((f) => `${f.kind}: ${f.message}`)).toEqual([]);
  });

  it("draws from the model each time: re-marking the disconnect changes the parts list, and undo restores the print exactly", () => {
    const before = print(model);
    const { model: edited, changeset } = commit(model, { type: "set_parameters", id: "disc-rtu-1", scope: "instance", mark: "DS-9" } as Command);
    expect(print(edited)).not.toBe(before);
    expect(words(edited)).toContain("DS-9");
    expect(words(model)).not.toContain("DS-9");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("names a deleted step element under CHECK rather than dropping it", () => {
    const gone = { ...model, elements: { ...model.elements, "disc-rtu-1": { ...model.elements["disc-rtu-1"]!, deleted: true } } } as ModelState;
    const w = words(gone);
    expect(w).toContain("Not in the model");
    expect(w).toContain("named in step 3");
    expect(w).toContain("Nothing to install");
  });
});
