/**
 * @jest-environment node
 *
 * The authority's evaluator opens a schedule view saved as v2 (the grid's
 * builder and bim_schedule_define write `props.scheduleV2`). Before, it read
 * only `props.schedule`, so a builder-saved schedule reopened as "This view
 * has no schedule yet".
 */
import { asRevision, builtinRegistryBuilder, commandSchema, executeCommand, planCommit, withUpgradePolicy, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { scheduleV1ToV2 } from "@permitzip/bim-kernel/schedules";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { kernelScheduleEvaluator } from "../src/schedules/kernel-evaluator";

function run(model: ModelState, command: unknown): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

const TERMINALS = { category: "air_terminal" as const, columns: [{ field: "mark" }, { field: "cfm" }] };

describe("kernelScheduleEvaluator on a v2 schedule view", () => {
  it("restores rows and numeric parameter units when only the missing type arrives", () => {
    const start = run(createDemoModel(), { type: "create_level", levelId: "lights", name: "Lights", elevationMm: 90_000 });
    const placed = planCommit(start, [], {
      idempotencyKey: "lamp", baseRevision: start.revision, actor: { id: "a", name: "A", kind: "agent" },
      command: commandSchema.parse({
        type: "place_part", partId: "lamp", typeId: "troffer", levelId: "lights", position: { x: 0, y: 0 }, offsetMm: 2500,
        partType: {
          familyName: "Troffer", typeName: "LED", category: "lighting_fixture", typeValues: {}, instanceParams: [],
          typeParams: [{ name: "lamp_width", label: "Width", kind: "length", default: 600 }],
          geometry: [{ kind: "box", center: [0, 0, 0], size: [600, 600, 100] }], connectors: [], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }], tagFields: [],
          source: { kind: "builtin", libraryVersion: "1.0.0" },
        },
      }),
    }, () => "2026-12-09T00:00:00.000Z");
    if (!placed.ok) throw new Error(placed.error.message);
    const { troffer, ...elements } = placed.model.elements;
    if (troffer?.kind !== "part_type") throw new Error("Missing lamp type");
    const softDeleted = { ...troffer, deleted: true };
    const modes = [
      { mode: "hard", elements, removedIds: [troffer.id], changed: [troffer] },
      { mode: "soft", elements: { ...elements, [troffer.id]: softDeleted }, removedIds: [] as typeof troffer.id[], changed: [troffer] },
    ] as const;
    for (const { elements: startElements, changed } of modes) {
      const partial = { ...placed.model, elements: startElements };
      const revision = asRevision(partial.revision + 1);
      const restored = { ...placed.model, revision };
      const change = { ...placed.changeset, revision, baseRevision: partial.revision, elements: [...changed] };
      for (const field of ["mark", "lamp_width"]) {
        const definition = scheduleV1ToV2({ category: "lighting_fixture", columns: [{ field }] });
        const opened = kernelScheduleEvaluator().open(partial, { definition: { ...definition } });
        if (!opened.ok) throw new Error(opened.message);
        const { instance } = opened;
        expect(instance.rows().rowKeys).toEqual([]);
        const result = instance.apply(restored, [change]);
        expect(instance.rows().rowKeys).toEqual(["lamp"]);
        if (field === "mark") {
          expect(result.kind).toBe("patch");
        } else {
          expect(result.kind).toBe("reset");
          expect(instance.rows().values.get(field)?.values[0]).toBeCloseTo(0.6);
        }
      }
    }
  });

  it("opens props.scheduleV2 with the v2 definition's own columns", () => {
    const v2: ScheduleDefinitionV2 = { ...scheduleV1ToV2(TERMINALS), name: "Terminals by type", columns: [{ id: "type", kind: "field", path: "type" }, { id: "cfm", kind: "field", path: "cfm" }] };
    const m = run(createDemoModel(), { type: "create_view", viewId: "sched-v2", name: "Terminals (v2)", viewType: "schedule", props: { scheduleV2: v2 } });
    const opened = kernelScheduleEvaluator().open(m, { viewId: "sched-v2" });
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.instance.rows().columns.map((c) => c.id)).toEqual(["type", "cfm"]);
    expect(opened.instance.rows().rowCount).toBeGreaterThan(0);
  });

  it("refreshes open saved and ad hoc tables when only the model units change", () => {
    const definition: ScheduleDefinitionV2 = {
      ...scheduleV1ToV2(TERMINALS), name: "Clearance",
      source: {
        kind: "static", columns: [{ key: "rise", label: "Rise" }],
        rows: [{ rise: { kind: "length", prefix: "Rise ", mm: 304.8, suffix: "", units: "imperial" } }],
      },
      filters: [], groups: [], sort: [], itemize: true,
      columns: [{ id: "rise", kind: "field", path: "rise" }],
    };
    const m = run(createDemoModel(), { type: "create_view", viewId: "rise", name: "Rise", viewType: "schedule", props: { scheduleV2: definition } });
    const metric = run(m, { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
    for (const target of [{ viewId: "rise" }, { definition: { ...definition } }]) {
      const opened = kernelScheduleEvaluator().open(m, target);
      if (!opened.ok) throw new Error(opened.message);
      const { instance } = opened;
      const cells = () => instance.rows().values.get("rise")?.values;
      expect(cells()).toEqual(["Rise 1'-0\""]);
      expect(instance.apply(metric, [])).toEqual({ kind: "reset" });
      expect(cells()).toEqual(["Rise 305 mm"]);
      expect(instance.apply(metric, [])).toEqual({ kind: "unchanged" });
      expect(instance.apply(m, [])).toEqual({ kind: "reset" });
      expect(cells()).toEqual(["Rise 1'-0\""]);
    }
  });

  it("opens a table again when a stored value changes what kind of column it is, and closes it in words when a formula can't follow", () => {
    const beams: ScheduleDefinitionV2 = {
      ...scheduleV1ToV2(TERMINALS), name: "Beams", source: { kind: "classes", classes: ["struct.beam"], includeSubclasses: true },
      filters: [], sort: [], groups: [], itemize: true, display: { textSizeMm: 2.5, emptyText: "NONE" },
      columns: [{ id: "crew", kind: "field", path: "demo.crew" }],
    };
    const doubled: ScheduleDefinitionV2 = { ...beams, columns: [{ id: "crew", kind: "formula", expression: "{demo.crew} * 2" }] };
    let m = run(createDemoModel(), { type: "create_level", levelId: "stored-level", name: "Stored values", elevationMm: 90_000 });
    m = run(m, { type: "create_element", elementId: "stored-beam", kind: "beam", levelId: "stored-level", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, values: { "demo.crew": 4 } });
    m = run(m, { type: "create_view", viewId: "crew", name: "Crew", viewType: "schedule", props: { scheduleV2: beams } });
    m = run(m, { type: "create_view", viewId: "crew-2", name: "Crew twice", viewType: "schedule", props: { scheduleV2: doubled } });
    const next = (from: ModelState, value: number | string) => {
      const planned = withUpgradePolicy(() => true, () => planCommit(from, [], { idempotencyKey: `crew-${value}-stored`, baseRevision: from.revision, actor: { id: "a", name: "A", kind: "agent" }, command: commandSchema.parse({ type: "set_element_values", elementIds: ["stored-beam"], values: { "demo.crew": value } }) }, () => "2026-12-09T00:00:00.000Z"));
      if (!planned.ok) throw new Error(planned.error.message);
      return planned;
    };
    const five = next(m, 5);
    const text = next(five.model, "night shift");
    for (const [target, formula] of [[{ viewId: "crew" }, false], [{ definition: { ...beams } }, false], [{ viewId: "crew-2" }, true], [{ definition: { ...doubled } }, true]] as const) {
      const opened = kernelScheduleEvaluator().open(m, target);
      if (!opened.ok) throw new Error(opened.message);
      const { instance } = opened;
      expect(instance.apply(five.model, [five.changeset])).toMatchObject({ kind: "patch" });
      const after = instance.apply(text.model, [text.changeset]);
      if (formula) expect(after).toMatchObject({ kind: "closed", message: expect.stringContaining("This schedule can't be shown") });
      else {
        expect(after).toEqual({ kind: "reset" });
        expect(instance.rows().values.get("crew")?.values).toEqual(["night shift"]);
      }
    }
  });

  it("refreshes computed terminal labels when only connector tolerance changes", () => {
    const registry = builtinRegistryBuilder().addProvider({
      id: "test-terminal-label",
      fields: [{
        path: "mark", label: "Connection", classes: ["mep.air_terminal"], valueType: "text",
        writer: { kind: "none", reason: "Checked against the project tolerance" },
        read: (_, ctx) => (ctx.connectorToleranceMm ?? 0) >= 20 ? "Within tolerance" : "Outside tolerance",
      }],
    }).build();
    const definition: ScheduleDefinitionV2 = {
      ...scheduleV1ToV2(TERMINALS), name: "Connection",
      source: { kind: "classes", classes: ["mep.air_terminal"], includeSubclasses: true },
      filters: [], sort: [], groups: [], itemize: true, display: { textSizeMm: 2.5, emptyText: "NONE" },
      columns: [{ id: "connection", kind: "field", path: "mark" }],
    };
    const m = run(createDemoModel(), { type: "create_view", viewId: "connection", name: "Connection", viewType: "schedule", props: { scheduleV2: definition } });
    const loose = { ...m, settings: { ...m.settings, connectorToleranceMm: 25 } };
    const tight = { ...m, settings: { ...m.settings, connectorToleranceMm: 10 } };
    for (const target of [{ viewId: "connection" }, { definition: { ...definition } }]) {
      const opened = kernelScheduleEvaluator({ registry }).open(loose, target);
      if (!opened.ok) throw new Error(opened.message);
      const { instance } = opened;
      const first = () => instance.rows().values.get("connection")?.values[0];
      expect(first()).toBe("Within tolerance");
      expect(instance.apply(tight, [])).toEqual({ kind: "reset" });
      expect(first()).toBe("Outside tolerance");
      expect(instance.apply(tight, [])).toEqual({ kind: "unchanged" });
      expect(instance.apply(loose, [])).toEqual({ kind: "reset" });
      expect(first()).toBe("Within tolerance");
    }
  });

  it("opens a v1 view converted in place by set_view_properties", () => {
    let m = run(createDemoModel(), { type: "create_view", viewId: "sched", name: "Terminals", viewType: "schedule", props: { schedule: TERMINALS } });
    const before = kernelScheduleEvaluator().open(m, { viewId: "sched" });
    m = run(m, { type: "set_view_properties", viewId: "sched", props: { scheduleV2: scheduleV1ToV2(TERMINALS) } });
    const after = kernelScheduleEvaluator().open(m, { viewId: "sched" });
    if (!before.ok || !after.ok) throw new Error("schedule did not open");
    expect(after.instance.rows().elementIds).toEqual(before.instance.rows().elementIds);
  });
});
