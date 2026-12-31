/** @jest-environment node */
import { renderFieldBlock, type ElementId } from "@permitzip/bim-kernel";
import { COPPER, CW, K15Model } from "../../bim-kernel/__tests__/k15-fixtures";
import { WATER_PRESSURE_LOSS_TEMPLATE_ID, pipeSystemReportOf, type WaterReport } from "../src";

/** Past a demand curve's last point the flow is held, so it is only the least the system can draw: never enough for a pass. Synthetic runs only. */

type Pipe = Record<string, unknown>;
const PAST = /past the last point/;

function run(m: K15Model, idPrefix: string, y: number, inches: number): void {
  m.ok({ type: "route_run", domain: "pipe", idPrefix, levelId: "lvl-1", size: COPPER(inches), system: CW, elevationMm: 0, points: [{ x: 0, y }, { x: 60_000, y }] } as never);
}
function load(m: K15Model, hostId: string, wsfu: number, mark: string): void {
  m.ok({ type: "create_load_point", points: [{ hostId, port: "end", values: { wsfu_cold: wsfu }, mark }] } as never);
}
function design(m: K15Model, pipe: Pipe): K15Model {
  m.ok({ type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 60, minFixturePressurePsi: 35, ...pipe } } } as never);
  return m;
}
/** 60 m of 3 in. copper to one lumped load, so no fixture ceiling hides the curve. */
function main(wsfu: number, pipe: Pipe): K15Model {
  const m = new K15Model();
  run(m, "main", 0, 3);
  load(m, "main-s1", wsfu, "LOAD");
  return design(m, pipe);
}
function report(m: K15Model): WaterReport {
  const r = pipeSystemReportOf(m.head.elements, "sys-cw");
  if (r?.kind !== "water") throw new Error(`expected a water report, got ${r?.kind}`);
  return r;
}
const warned = (r: WaterReport) => r.warnings.filter((w) => PAST.test(w.message)).map((w) => w.message);
function sheet(m: K15Model, options: Record<string, unknown> = {}) {
  const text = renderFieldBlock(m.head, { template: "x", subjectId: "sys-cw" as ElementId, calc: { template: WATER_PRESSURE_LOSS_TEMPLATE_ID, options } } as never).text;
  return { text, passes: text.split("\n").find((l) => l.startsWith("Pressure adequate"))?.split(" | ")[1] };
}

const OWN_TABLE = { demandMethod: "table", demandTable: [{ fu: 300, gpm: 95 }, { fu: 10, gpm: 14 }] };

describe("a load past the demand curve's last point", () => {
  test.each([["ashrae_a", 250], ["ashrae_b", 400], ["ashrae_c", 400], ["ashrae_d", 400], ["ipc_e_valve", 500], ["ipc_e_tank", 500]])("on %s passes up to %d WSFU, and has no verdict beyond it", (demandCurve, last) => {
    const at = report(main(last, { demandCurve }));
    expect(at.pass).toBe(true);
    expect(warned(at)).toEqual([]);
    const beyond = report(main(last + 1, { demandCurve }));
    expect(beyond.peakGpm).toBe(at.peakGpm);
    expect(beyond.pass).toBeNull();
    expect(warned(beyond)).toHaveLength(1);
    expect(beyond.unverified).toEqual(warned(beyond));
  });

  test("the sheet leaves the verdict empty and says what to do", () => {
    const s = sheet(main(1000, { demandCurve: "ipc_e_tank" }));
    expect(s.passes).toBe("—");
    expect(s.text).toMatch(/Needs: Pressure adequate.*carries 1000 WSFU, past the last point \(500 WSFU\) of IPC Table E103\.3 \(Flush tank\).*held at 128 gpm.*Use a demand curve or table that covers the load/);
  });

  test("a curve picked on the sheet is held to the same end", () => {
    expect(sheet(main(1000, {})).passes).toBe("1");
    expect(sheet(main(1000, {}), { hunterCurve: "ipc_e_tank" }).passes).toBe("—");
    expect(sheet(main(1000, { demandCurve: "ipc_e_tank" }), { hunterCurve: "legacy_fit" }).passes).toBe("1");
  });

  test("the system's own table ends at its largest row, in whatever order it was typed", () => {
    expect(report(main(300, OWN_TABLE)).pass).toBe(true);
    const beyond = report(main(301, OWN_TABLE));
    expect(beyond.pass).toBeNull();
    expect(warned(beyond)[0]).toContain("(300 WSFU) of its own demand table");
  });

  test("a system that fails on the held flow still fails, and still warns", () => {
    const m = main(1000, { demandCurve: "ipc_e_tank", minFixturePressurePsi: 58 });
    expect(report(m).pass).toBe(false);
    expect(warned(report(m))).toHaveLength(1);
    expect(sheet(m).passes).toBe("0");
  });

  test("one unconnected run past the end withholds the whole system's pass", () => {
    const m = new K15Model();
    run(m, "a", 0, 3);
    load(m, "a-s1", 20, "A");
    run(m, "b", 9000, 3);
    load(m, "b-s1", 600, "B");
    const r = report(design(m, { demandCurve: "ipc_e_tank" }));
    expect(r.pass).toBeNull();
    expect(r.unverified?.filter((reason) => PAST.test(reason))).toEqual([expect.stringContaining("carries 600 WSFU")]);
  });
});

describe("controls", () => {
  test("the power fit and loads already in gpm have no end", () => {
    for (const pipe of [{}, { demandCurve: "legacy_fit" }]) {
      const r = report(main(1000, pipe));
      expect(r.pass).toBe(true);
      expect(warned(r)).toEqual([]);
    }
    const direct = report(main(120, { demandMethod: "flow_is_gpm", demandTable: [{ fu: 10, gpm: 14 }] }));
    expect(direct.pass).toBe(true);
    expect(direct.peakGpm).toBe(120);
  });

  test("fixtures that can't draw the held flow even all at once are known, so the pass stands", () => {
    // One 8 WSFU fixture draws at most 1.47 × 8^0.735 = 6.8 gpm, under the 40 gpm the short table is held at.
    const r = report(main(8, { demandMethod: "table", demandTable: [{ fu: 0, gpm: 0 }, { fu: 5, gpm: 40 }] }));
    expect(r.peakGpm).toBeCloseTo(1.47 * 8 ** 0.735, 2);
    expect(r.pass).toBe(true);
    expect(warned(r)).toEqual([]);
  });
});
