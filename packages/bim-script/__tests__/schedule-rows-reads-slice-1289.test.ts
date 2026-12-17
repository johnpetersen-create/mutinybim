/**
 * @jest-environment node
 *
 * #1289: a script's `documents.scheduleRows` and the sheet print the same value. Both open the
 * schedule through one engine; a script runs on its reads slice, so a slice missing what a field
 * walks (a stack's fixtures, its branch pipes) printed fewer fixture units than the sheet with no
 * sign of it (for example, a stack reading 6 DFU in a script vs 21 on the sheet). Now a slice that doesn't
 * hold every kind the schedule reads is refused, naming the kinds to add.
 */
import type { ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ScriptReads } from "@permitzip/bim-library";
import { defineScript, documents, runScript, scheduleReadIssue, sliceModel } from "../src";
import { STACK_RISER_TOTALS, STACK_SAN, stackRisers } from "../../bim-kernel/__tests__/fixtures/stack-risers";

installFirstPartyAddOns();

const DEF: ScheduleDefinitionV2 = {
  name: "STACK SCHEDULE",
  source: { kind: "classes", classes: ["mep.pipe"], includeSubclasses: true },
  columns: [
    { id: "range", kind: "field", path: "stack.level_range", heading: "LEVELS" },
    { id: "dfu", kind: "field", path: "stack.dfu", heading: "DFU" },
  ],
  filters: [
    { path: "system", op: "equals", value: STACK_SAN.name },
    { path: "stack.level_range", op: "present" },
  ],
  sort: [],
  groups: [],
  grandTotals: false,
  itemize: false,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
};

function model() {
  const b = stackRisers();
  b.ok({ type: "create_view", viewId: "sched-stacks", name: "Stack Schedule", viewType: "schedule", props: { scheduleV2: DEF } });
  return b.head;
}

function stackDfuScript(reads: ScriptReads) {
  return defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      const rows = documents.scheduleRows(ctx, "Stack Schedule", { units: "display" });
      ctx.report("dfu", rows.rows.map((r) => r.cells.dfu));
    },
  });
}

async function readDfu(reads: ScriptReads): Promise<unknown> {
  const script = stackDfuScript(reads);
  const out = await runScript(script, { slice: sliceModel(model(), script.manifest.reads), values: {}, scriptHash: `sched-1289-${JSON.stringify(reads)}` });
  const report = "report" in out ? out.report : undefined;
  if (!report) throw new Error("Stack schedule script returned no report");
  return report.find((r) => r.label === "dfu")?.value;
}

describe("documents.scheduleRows on a reads slice (#1289)", () => {
  it("refuses a slice without the stack's fixtures and branches, naming the kinds to add", async () => {
    await expect(readDfu({ kinds: ["view", "run_segment", "mep_system"] })).rejects.toThrow(
      /Schedule "STACK SCHEDULE" reads every .*missing .*part.*Add .*"part".* to reads\.kinds, or set reads: \{ all: true \}/,
    );
  });

  it("reads the sheet's value on the whole model and on a slice holding every kind it reads", async () => {
    expect(await readDfu({ all: true })).toEqual([STACK_RISER_TOTALS.dfuBase]);
    const kinds = ["view", "level", "load_point", "mep_system", "part", "riser_segment", "run_fitting", "run_segment", "service_catalog", "space"] as const;
    expect(await readDfu({ kinds: [...kinds] })).toEqual([STACK_RISER_TOTALS.dfuBase]);
  });

  it("a subclass with no rule of its own reads what its ancestor recognises, not the whole model", () => {
    const def: ScheduleDefinitionV2 = { ...DEF, name: "PAD FOOTINGS", source: { kind: "classes", classes: ["struct.footing"], includeSubclasses: true }, columns: [{ id: "mark", kind: "field", path: "mark" }], filters: [] };
    const reads = openScheduleWithFallback(model(), def, { viewId: "pads", revision: 0 }).reads?.();
    expect(reads?.whole).toBe(false);
    expect(reads?.kinds).toContain("component");
  });

  it("scheduleReadIssue: a complete slice or reads.all never refuses; a whole-model schedule needs reads.all", () => {
    const reads = { kinds: ["part", "run_segment"], connections: true, whole: false };
    expect(scheduleReadIssue({ complete: true, reads: { kinds: ["view"] } }, "S", reads)).toBeNull();
    expect(scheduleReadIssue({ reads: { all: true } }, "S", reads)).toBeNull();
    expect(scheduleReadIssue({ reads: { kinds: ["view", "part", "run_segment"] } }, "S", reads)).toBeNull();
    expect(scheduleReadIssue({ reads: { kinds: ["view"] } }, "S", { ...reads, whole: true })).toMatch(/reads the whole model.*reads: \{ all: true \}/);
  });
});
