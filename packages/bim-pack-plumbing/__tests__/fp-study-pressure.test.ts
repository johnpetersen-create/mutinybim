/** @jest-environment node */
import { asElementId, asRevision, type DiagramNode, commandSchema, DEFAULT_SETTINGS, executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { sampleMarket, sampleMarketLoadPointCommand, SAMPLE_MARKET_CW } from "../../bim-kernel/__tests__/fixtures/sample-market";
import { getPlumbingNodeMeta, layoutWaterRiser, plumbingDiagramGraph, pipeSystemAnalysisOf, pipeSystemReport, pipeSystemReportOf } from "../src";

function apply(model: ModelState, command: unknown): ModelState {
  const cmd = commandSchema.parse(command);
  const result = executeCommand(model, cmd);
  if (!result.ok) throw Error(cmd.type + ": " + result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
}

function market(): ModelState {
  let model: ModelState = { modelId: "study-valve", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const build = sampleMarket();
  for (const command of build.setup) model = apply(model, command);
  model = apply(model, sampleMarketLoadPointCommand(build.points));
  model = apply(model, { type: "set_system_design", systemId: SAMPLE_MARKET_CW.id,
    design: { pipe: { supplyPressurePsi: 60, minFixturePressurePsi: 15 } } });
  model = apply(model, { type: "create_group", groupId: "service", name: "Water service" });
  return apply(model, { type: "assign_elements_to_group", ids: ["cw-s1"], groupId: "service" });
}

function place(model: ModelState, family: string, segmentId = "cw-s1") {
  return apply(model, { type: "place_run_accessory", accessoryId: "valve", segmentId, atMm: 500, family });
}

describe("generic pressure reports on inline water study valves", () => {
  const baseline = market();
  const system = SAMPLE_MARKET_CW.id;
  const plain = pipeSystemReport(baseline, system);
  const demand = pipeSystemAnalysisOf(baseline.elements, system)!;

  it("calculates the original loaded system and retains ordinary valve families", () => {
    expect(plain?.kind).toBe("water");
    if (plain?.kind !== "water") throw Error("Expected original water report");
    expect(plain.peakGpm).toBeGreaterThan(0);
    expect(plain.supplyPsi).toBe(60);
    expect(Number.isFinite(plain.critical?.pressure)).toBe(true);
    expect(demand.own?.size).toBeGreaterThan(0);
    expect(demand.groupIds).toContain("service");
    expect(demand.alsoRead).toContain("service");
    for (const family of ["pipe.valve.ball", "pipe.valve.gate"]) {
      const model = place(baseline, family);
      const report = pipeSystemReport(model, system);
      expect(report?.kind).toBe("water");
      expect(report?.memberIds).toContain("valve");
      const rated = apply(model, { type: "set_fitting_coefficient", fittingId: "valve", role: "body", c: 2, by: "QA", at: "2026-01-01T00:00:00Z" });
      expect(pipeSystemReport(rated, system)?.kind).toBe("water");
    }
  });

  it("keeps an inline balancing valve on the riser and needs its own verified loss", () => {
    expect(() => place(baseline, "pipe.valve.balancing", "san-s1")).toThrow(/Balancing valve can't go on/);
    const model = place(baseline, "pipe.valve.balancing");
    const graph = plumbingDiagramGraph(model.elements, { systemKinds: ["domestic_cold_water"] });
    const pending = [...graph.roots];
    const valves = [];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.elementId === "valve") valves.push(getPlumbingNodeMeta(node)?.deviceKind);
      pending.push(...node.children);
    }
    expect(valves).toContain("balancing_valve");
    const unrated = pipeSystemReport(model, system);
    expect(unrated).toMatchObject({ kind: "water", pass: null });
    if (unrated?.kind !== "water") throw Error("Expected a water report");
    expect(unrated.warnings).toContainEqual({ elementId: "valve", message: expect.stringMatching(/loss is omitted/) });
    const rated = apply(model, { type: "set_fitting_coefficient", fittingId: "valve", role: "body", c: 2, by: "QA", at: "2026-01-01T00:00:00Z" });
    const result = pipeSystemReport(rated, system);
    if (result?.kind !== "water") throw Error("Expected a water report with K");
    expect(result.fittings.find(f => f.elementId === "valve")?.paths[0]?.k).toBe(2);
    expect(result.warnings.some(w => w.elementId === "valve")).toBe(false);
  });

  for (const family of ["pipe.valve.study_ball", "pipe.valve.study_gate"]) {
    for (const state of ["unknown", "open", "closed"]) {
      it.each([false, true])(`${family} ${state}, authored K=%s`, override => {
        let model = place(baseline, family);
        if (state !== "unknown") model = apply(model, { type: "swap_fitting", fittingId: "valve", family, params: { valve_state: state } });
        if (override) model = apply(model, { type: "set_fitting_coefficient", fittingId: "valve", role: "body", c: 2, by: "QA", at: "2026-01-01T00:00:00Z" });
        model = JSON.parse(JSON.stringify(model));
        const valve = model.elements.valve;
        if (valve?.kind !== "run_fitting") throw Error("Missing accessory");
        expect(valve.host?.segmentId).toBe("cw-s1");
        expect(valve.ports).toEqual([]);
        expect(valve.params?.valve_state).toBe(state);
        expect(valve.coefficientOverride?.c).toBe(override ? 2 : undefined);
        const report = pipeSystemReport(model, system);
        expect(report).toMatchObject({ kind: "not_calculated", reason: expect.stringMatching(/generic water pressure reports do not model study valve position/i) });
        expect(report?.memberIds).toContain("valve");
        expect(report).not.toHaveProperty("critical");
        expect(report).not.toHaveProperty("segments");
        expect(report).not.toHaveProperty("pass");
        expect(pipeSystemReportOf(model.elements, system)).toEqual(report);
        const analysis = pipeSystemAnalysisOf(model.elements, system)!;
        expect(analysis.own).toEqual(demand.own);
        expect(analysis.groupIds).toEqual(demand.groupIds);
        expect(analysis.alsoRead).toEqual(demand.alsoRead);
        const restored = apply(model, { type: "delete_elements", ids: ["valve"], policy: "disconnect" });
        expect(pipeSystemReport(restored, system)).toEqual(plain);
      });
    }
  }

  it("keeps authored demand on the riser and omits a refused pressure path", () => {
    const root: DiagramNode = {
      id: system, elementId: asElementId(system), kind: "equipment", labelKind: "equipment", name: "Service",
      lines: [{ text: "Service" }], levelId: "lvl-1", service: "domestic_cold_water", role: "source",
      children: [{
        id: "lav", elementId: asElementId("lav"), kind: "equipment", labelKind: "equipment", name: "L-1",
        lines: [{ text: "L-1" }], levelId: "lvl-1", service: "domestic_cold_water", role: "terminal", children: [],
        feed: { linkId: asElementId("cw-s1"), device: "none", label: '2"', load: "100 WSFU" },
      }],
    };
    const words = (m: ModelState, source = root) => layoutWaterRiser([source], [{ id: asElementId("lvl-1"), name: "Level 1", elevationMm: 0 }], {
      elements: m.elements, showCapacity: true, highlightCriticalPath: true,
    }).items.flatMap((i) => i.shape === "text" ? i.lines.map((l) => l.text) : []).join(" ");
    const withCurve = apply(baseline, { type: "set_system_design", systemId: system, design: { pipe: { demandCurve: "ashrae_d", supplyPressurePsi: 60 } } });
    expect(words(place(withCurve, "pipe.valve.ball"))).toContain("100 WSFU (16.6 gpm)");
    const refused = words(place(withCurve, "pipe.valve.study_gate"));
    expect(refused).toContain("100 WSFU (16.6 gpm)");
    expect(refused).not.toContain("CRITICAL PATH");
    const withTable = apply(baseline, { type: "set_system_design", systemId: system, design: { pipe: {
      demandMethod: "table", demandTable: [{ fu: 0, gpm: 0 }, { fu: 200, gpm: 54 }],
    } } });
    expect(words(place(withTable, "pipe.valve.study_ball"))).toContain("100 WSFU (27 gpm)");
    const isolated = apply(withTable, { type: "route_run", idPrefix: "remote", system: SAMPLE_MARKET_CW,
      levelId: "lvl-1", domain: "pipe", elevationMm: 2200, size: { shape: "pipe", material: "copper", nominalMm: 25.4 },
      points: [{ x: 0, y: -30000 }, { x: 3000, y: -30000 }] });
    const mixed = place(isolated, "pipe.valve.study_gate", "remote-s1");
    const terminal = root.children[0];
    const live = pipeSystemReport(mixed, system, { hint: "cw-s1" });
    if (!terminal?.feed || live?.kind !== "water" || !live.critical) throw Error("Expected ordinary fixture and report");
    const unlinked = { ...root, children: [{ ...terminal, feed: { ...terminal.feed, linkId: null } }] };
    expect(words(mixed, unlinked)).toContain("100 WSFU (27 gpm)");
    expect(words(mixed, unlinked)).not.toContain("CRITICAL PATH");
    expect(words(mixed, { ...unlinked, elementId: asElementId("unrelated") })).not.toContain("gpm");
    const sameName = { ...terminal, name: live.critical.label };
    expect(words(mixed, { ...root, children: [sameName] })).not.toContain("CRITICAL PATH");
    expect(words(mixed, { ...root, children: [{ ...sameName, elementId: live.critical.elementId }] })).toContain("CRITICAL PATH");
    const direct = apply(baseline, { type: "set_system_design", systemId: system, design: { pipe: { demandMethod: "flow_is_gpm" } } });
    expect(words(place(direct, "pipe.valve.study_gate"))).toContain("100 gpm");
    expect(words(place(direct, "pipe.valve.study_gate"))).not.toMatch(/W(S)?FU/);
  });

  it("retains explicit gpm from native graph through the riser even when pressure is refused", () => {
    const cold = { ...SAMPLE_MARKET_CW, id: "sys-flow", name: "Direct flow" };
    let model = apply(baseline, { type: "route_run", idPrefix: "direct", system: cold, levelId: "lvl-1", domain: "pipe",
      elevationMm: 2200, size: { shape: "pipe", material: "copper", nominalMm: 50.8 }, points: [{ x: 0, y: -30000 }, { x: 3000, y: -30000 }] });
    model = apply(model, { type: "create_load_point", points: [{ hostId: "direct-s1", port: "end", mark: "Direct", connectionType: "", values: { wsfu_cold: 43.25, wsfu_total: 43.25 } }] });
    model = apply(model, { type: "set_system_design", systemId: cold.id, design: { pipe: { demandMethod: "flow_is_gpm", supplyPressurePsi: 60 } } });
    for (const m of [model, place(model, "pipe.valve.study_ball", "direct-s1")]) {
      const graph = plumbingDiagramGraph(m.elements, { systemKinds: ["domestic_cold_water"] });
      const root = graph.roots.find((r) => r.elementId === "direct-s1");
      if (!root) throw Error("Expected direct flow root");
      expect(JSON.stringify(root)).toContain("43.25 gpm");
      expect(JSON.stringify(root)).not.toMatch(/W(S)?FU/);
      for (const showCapacity of [true, false]) {
        const riser = layoutWaterRiser([root], [{ id: asElementId("lvl-1"), name: "Level 1", elevationMm: 0 }], {
          elements: m.elements, labels: ["load"], showCapacity,
        });
        const text = riser.items.flatMap((i) => i.shape === "text" ? i.lines.map((l) => l.text) : []).join(" ");
        expect(text).toContain("43.25 gpm");
        expect(text).not.toMatch(/W(S)?FU/);
      }
    }
  });

  it("limits the refusal to the connected component and preserves unrelated systems", () => {
    const isolated = apply(baseline, { type: "route_run", idPrefix: "remote", system: SAMPLE_MARKET_CW,
      levelId: "lvl-1", domain: "pipe", elevationMm: 2200, size: { shape: "pipe", material: "copper", nominalMm: 25.4 },
      points: [{ x: 0, y: -30000 }, { x: 3000, y: -30000 }] });
    const model = place(isolated, "pipe.valve.study_ball", "remote-s1");
    expect(pipeSystemReport(model, system, { hint: "remote-s1" })?.kind).toBe("not_calculated");
    expect(pipeSystemReport(model, system, { hint: "cw-s1" })).toEqual(plain);
    for (const other of ["sys-hw", "sys-san"]) {
      const original = pipeSystemReport(baseline, other);
      expect(original?.kind).toBe(other === "sys-san" ? "drainage" : "water");
      expect(pipeSystemReport(model, other)).toEqual(original);
    }
  });
});
