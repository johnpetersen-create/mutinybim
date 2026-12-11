/**
 * @jest-environment node
 *
 * #781: `schedule.analyzeGantt` must not read the system clock. With no
 * `dataDate` given and no stage scheduled, the kernel used to report today's
 * date, so the same script on the same model gave a different report on a
 * different day. Now the data date is the option, else 35% through the
 * planned span, else null (`dataDateSource: "none"`), whatever the clock says.
 */
import { DEFAULT_SETTINGS, GLOBAL_PARTITION, asElementId, asRevision, type ConstructionStageElement, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, runScript, schedule, sliceModel } from "../src";

function stage(id: string, name: string, order: number, extra: Partial<ConstructionStageElement["stage"]> = {}): ConstructionStageElement {
  return { id: asElementId(id), kind: "construction_stage", version: 1, authoredRev: {}, partition: GLOBAL_PARTITION, stage: { name, order, ...extra } };
}

function model(stages: readonly ConstructionStageElement[]): ModelState {
  return { modelId: "schedule-data-date", revision: asRevision(0), elements: Object.fromEntries(stages.map((s) => [s.id, s])), connections: [], settings: DEFAULT_SETTINGS };
}

const EMPTY = model([]);
const UNDATED = model([stage("st-a", "Foundations", 0), stage("st-b", "Framing", 1, { dependencies: [{ predecessorId: "st-a", type: "FS" }] })]);
const DATED = model([
  stage("st-a", "Foundations", 0, { plannedStart: "2026-04-01", plannedFinish: "2026-06-30" }),
  stage("st-b", "Framing", 1, { plannedStart: "2026-07-01", plannedFinish: "2026-09-30", dependencies: [{ predecessorId: "st-a", type: "FS" }] }),
]);

function scriptFor(dataDate?: string) {
  return defineScript({
    kind: "layout",
    reads: { kinds: ["construction_stage", "organization", "part"] },
    parameters: {},
    run(ctx) {
      const a = schedule.analyzeGantt(ctx, dataDate ? { dataDate } : {});
      ctx.report("CPM", { dataDate: a.dataDate, dataDateSource: a.dataDateSource, projectStart: a.projectStart, unscheduled: a.unscheduledStageIds.length });
    },
  });
}

async function reportOn(day: string, m: ModelState, dataDate?: string): Promise<unknown> {
  const script = scriptFor(dataDate);
  const slice = sliceModel(m, script.manifest.reads, [], [...SERVER_FEATURES, "*"]);
  jest.useFakeTimers({ now: new Date(`${day}T12:00:00Z`), doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
  try {
    const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:schedule-data-date" });
    return ((out as { report?: ReadonlyArray<{ label: string; value: unknown }> }).report ?? []).find((r) => r.label === "CPM")?.value;
  } finally {
    jest.useRealTimers();
  }
}

describe("#781 schedule.analyzeGantt never reads the clock", () => {
  it("reports no data date on an empty model, the same on any day", async () => {
    const a = await reportOn("2026-01-10", EMPTY);
    const b = await reportOn("2027-03-02", EMPTY);
    expect(a).toEqual({ dataDate: null, dataDateSource: "none", projectStart: null, unscheduled: 0 });
    expect(b).toEqual(a);
  });

  it("reports no data date when the stages have no planned dates, the same on any day", async () => {
    const a = await reportOn("2026-01-10", UNDATED);
    const b = await reportOn("2027-03-02", UNDATED);
    expect(a).toEqual({ dataDate: null, dataDateSource: "none", projectStart: null, unscheduled: 2 });
    expect(b).toEqual(a);
  });

  it("takes 35% through the planned span for a dated schedule, the same on any day", async () => {
    const a = await reportOn("2026-01-10", DATED);
    const b = await reportOn("2027-03-02", DATED);
    expect(a).toEqual({ dataDate: "2026-06-04", dataDateSource: "planned_span", projectStart: "2026-04-01", unscheduled: 0 });
    expect(b).toEqual(a);
  });

  it("reports the data date it is given", async () => {
    expect(await reportOn("2026-01-10", EMPTY, "2026-08-15")).toEqual({ dataDate: "2026-08-15", dataDateSource: "supplied", projectStart: null, unscheduled: 0 });
    expect(await reportOn("2027-03-02", DATED, "2026-08-15")).toEqual({ dataDate: "2026-08-15", dataDateSource: "supplied", projectStart: "2026-04-01", unscheduled: 0 });
  });
});
