/**
 * @jest-environment node
 *
 * Showcase sheet E-170 (#2323): two declared simultaneous-load scenarios on
 * LP-1's saved circuits, as a live calculation block. The block stores the
 * scenarios only; the totals are worked out from the circuits each time the
 * sheet draws, match the `electrical.loads` read, and follow an edit: a load
 * change reprints them and undo restores the identical print.
 */
import { ELECTRICAL_SCRIPT_READS } from "@permitzip/bim-pack-electrical";
import { buildSheetSceneFor, planCommit, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { LOAD_SCENARIOS, LOAD_SCENARIOS_BLOCK, LOAD_SCENARIOS_PANEL, LOAD_SCENARIOS_SHEET } from "../src/seed/showcase-load-scenarios";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-load-scenarios");
}, 300_000);

type Row = { name: string; simultaneousVa: number | null; simultaneousA: number | null; perPhase: { phase: string; simultaneousVa: number; simultaneousA: number }[] | null; unresolved: string[] };
const scenarios = (m: ModelState) =>
  (ELECTRICAL_SCRIPT_READS.find((r) => r.id === "electrical.loads")!.run(m, { panel: "LP-1", scenarios: LOAD_SCENARIOS }) as { scenarios: { rows: Row[]; largest: string | null } }).scenarios;
const scene = (m: ModelState) => buildSheetSceneFor(m, LOAD_SCENARIOS_SHEET, { projectName: "Showcase" });
const print = (m: ModelState) => sceneToSvg(scene(m)).replace(/\u00a0/g, " ");
const words = (m: ModelState) => scene(m).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
const va = (v: number) => Math.round(v).toLocaleString("en-US");
const actor = { id: "e170-test", name: "Load scenario test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `e170-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase E-170: declared panel load scenarios", () => {
  it("is one sheet holding one live block for LP-1 that stores scenarios, never totals", () => {
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "E-170")).toHaveLength(1);
    const block = model.elements[LOAD_SCENARIOS_BLOCK];
    const stored = JSON.stringify(block);
    expect(stored).toContain("electrical.load_scenarios");
    expect(stored).toContain(`"subjectId":"${LOAD_SCENARIOS_PANEL}"`);
    // Live: no total is written into the model at seed time.
    const totals = scenarios(model).rows.map((r) => r.simultaneousVa);
    for (const t of totals) expect(stored).not.toContain(String(t));
  });

  it("totals both scenarios from the saved circuits, the same as the read", () => {
    const s = scenarios(model);
    expect(s.rows.map((r) => r.unresolved)).toEqual([[], []]);
    expect(s.largest).toBe("Receptacles with EF-1 starting");
    const w = words(model).join(" ");
    for (const r of s.rows) expect(w).toContain(va(r.simultaneousVa!));
    expect(w).toContain("Receptacles with EF-1 starting");
    expect(w).toContain("PER-PHASE CIRCUIT TOTALS");
    for (const r of s.rows) {
      expect(r.perPhase?.length).toBeGreaterThan(0);
      for (const p of r.perPhase ?? []) expect(w).toContain(`${va(p.simultaneousVa)} VA (${p.simultaneousA.toFixed(1)} A)`);
    }
    expect(w).not.toContain("UNRESOLVED");
    const proof = sheetProof(model, LOAD_SCENARIOS_SHEET, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => ["title_block_overflow", "viewport_overhang", "viewport_overlap"].includes(f.kind))).toEqual([]);
  });

  it("draws from the model each time: an edit changes the print and undo restores it exactly", () => {
    const before = print(model);
    const was = scenarios(model).rows[1]!.simultaneousVa!;
    const { model: edited, changeset } = commit(model, { type: "set_parameters", id: "rec-105", scope: "instance", values: { load: 1000 } });
    const now = scenarios(edited).rows[1]!.simultaneousVa!;
    expect(now).not.toBe(was);
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(words(edited).join(" ")).toContain(va(now));
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("prints UNRESOLVED with the reason when a named circuit is taken off the panel", () => {
    const { model: edited } = commit(model, { type: "delete_elements", ids: ["ckt-lp-ef1"] } as Command);
    const w = words(edited).join(" ");
    expect(w).toContain("UNRESOLVED");
    expect(w).toContain("ckt-lp-ef1");
    expect(scenarios(edited).largest).toBeNull();
  });
});
