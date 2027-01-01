/** @jest-environment node */
import { renderFieldBlock, type ElementId } from "@permitzip/bim-kernel";
import { COPPER, CW, IN, K15Model } from "../../bim-kernel/__tests__/k15-fixtures";
import { WATER_PRESSURE_LOSS_TEMPLATE_ID, pipeSystemReportOf } from "../src";

/** The water pressure loss sheet's velocity and friction limits never pass on numbers known to be too low. Synthetic runs only. */

type Pipe = Record<string, unknown>;

function run(m: K15Model, idPrefix: string, y: number, inches: number, lengthMm = 60_000): void {
  m.ok({ type: "route_run", domain: "pipe", idPrefix, levelId: "lvl-1", size: COPPER(inches), system: CW, elevationMm: 0, points: [{ x: 0, y }, { x: lengthMm, y }] } as never);
}
function load(m: K15Model, hostId: string, values: object, mark: string): void {
  m.ok({ type: "create_load_point", points: [{ hostId, port: "end", values, mark }] } as never);
}
function design(m: K15Model, pipe: Pipe): K15Model {
  m.ok({ type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 60, minFixturePressurePsi: 35, ...pipe } } } as never);
  return m;
}
/** 60 m of copper to one lumped load on the IPC flush tank curve, which ends at 500 WSFU and 128 gpm. */
function main(wsfu: number, pipe: Pipe = {}, inches = 3): K15Model {
  const m = new K15Model();
  run(m, "main", 0, inches);
  load(m, "main-s1", { wsfu_cold: wsfu }, "LOAD");
  return design(m, { demandCurve: "ipc_e_tank", ...pipe });
}
function sheet(m: K15Model, options: Record<string, unknown> = {}) {
  const text = renderFieldBlock(m.head, { template: "x", subjectId: "sys-cw" as ElementId, calc: { template: WATER_PRESSURE_LOSS_TEMPLATE_ID, options } } as never).text;
  const lines = text.split("\n");
  const status = (words: RegExp) => lines.find((l) => /^(PASS|FAIL|CAN'T CHECK):/.test(l) && words.test(l))?.split(":")[0];
  return { velocity: status(/velocity/i), friction: status(/friction|pressure loss/i), adequate: lines.find((l) => l.startsWith("Pressure adequate"))?.split(" | ")[1], needs: lines.filter((l) => l.startsWith("Needs:")) };
}

describe("a load past the demand curve's last point", () => {
  test("neither limit passes, and the reason is listed once", () => {
    expect(sheet(main(500))).toMatchObject({ velocity: "PASS", friction: "PASS", adequate: "1", needs: [] });
    const s = sheet(main(1000));
    expect(s).toMatchObject({ velocity: "CAN'T CHECK", friction: "CAN'T CHECK", adequate: "—" });
    expect(s.needs).toHaveLength(1);
  });

  test("a limit typed on the sheet is held to the same rule", () => {
    expect(sheet(main(1000), { maxVelocityFps: 7, maxFrictionPsi: 5 })).toMatchObject({ velocity: "CAN'T CHECK", friction: "CAN'T CHECK" });
    expect(sheet(main(1000), { maxVelocityFps: 6, maxFrictionPsi: 3 })).toMatchObject({ velocity: "FAIL", friction: "FAIL" });
  });

  test("a system that fails its pressure still can't pass its velocity, and says why", () => {
    const s = sheet(main(1000, { minFixturePressurePsi: 58 }));
    expect(s).toMatchObject({ velocity: "CAN'T CHECK", friction: "CAN'T CHECK", adequate: "0" });
    expect(s.needs).toHaveLength(1);
    expect(s.needs[0]).toMatch(/^Needs: Velocity: .*past the last point/);
  });

  test("a velocity over the limit on the held flow still fails", () => {
    expect(sheet(main(1000, {}, 2.5)).velocity).toBe("FAIL");
  });
});

describe("other numbers known to be too low", () => {
  test("a fixture with no fixture units leaves both limits open", () => {
    const m = new K15Model();
    run(m, "main", 0, 2, 6000);
    load(m, "main-s1", {}, "SINK");
    const s = sheet(design(m, { demandCurve: "ipc_e_tank" }));
    expect(s).toMatchObject({ velocity: "CAN'T CHECK", friction: "CAN'T CHECK", adequate: "—" });
    expect(s.needs.join()).toMatch(/SINK has no .*fixture units/);
  });

  test("unconnected runs with no source leave both limits open", () => {
    const m = new K15Model();
    for (const [prefix, y] of [["a", 0], ["b", 9000]] as const) {
      run(m, prefix, y, 2, 6000);
      load(m, `${prefix}-s1`, { wsfu_cold: 20 }, prefix.toUpperCase());
    }
    expect(sheet(design(m, { demandCurve: "ipc_e_tank" }))).toMatchObject({ velocity: "CAN'T CHECK", friction: "CAN'T CHECK", adequate: "—" });
  });

  test("a bend with no loss coefficient leaves friction open; its flow, and so its velocity, is known", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", domain: "pipe", idPrefix: "cw", levelId: "lvl-1", size: { shape: "pipe", material: "pex", nominalMm: IN / 2 }, system: CW, elevationMm: 0, points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }], fittings: { pipe_elbow_90: { family: "pipe.water.pex_bend_90", params: { r_over_d: 8 } } } } as never);
    load(m, "cw-s2", { wsfu_cold: 1.5 }, "F1");
    design(m, { demandCurve: "ashrae_d" });
    const r = pipeSystemReportOf(m.head.elements, "sys-cw");
    expect(r?.kind === "water" ? r.tooLow : null).toEqual({ velocity: [], friction: [expect.stringContaining("loss is omitted")] });
    expect(sheet(m)).toMatchObject({ velocity: "PASS", friction: "CAN'T CHECK", adequate: "—" });
  });
});

test("control: the power fit has no end, so its limits still give a verdict", () => {
  // 1.47 × 400^0.735 = 120.2 gpm in 3 in. Type L copper: 5.7 ft/s.
  expect(sheet(main(400, { demandCurve: "legacy_fit" }))).toMatchObject({ velocity: "PASS", friction: "PASS", needs: [] });
  // 1.47 × 1000^0.735 = 235.7 gpm: 11.1 ft/s, which the held flow hid.
  expect(sheet(main(1000, { demandCurve: "legacy_fit" })).velocity).toBe("FAIL");
});
