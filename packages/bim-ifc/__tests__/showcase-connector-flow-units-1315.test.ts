/**
 * @jest-environment node
 *
 * #1315 on the Showcase: the export writes each placed part's pipe connector number in the unit its system counts it
 * in. The gas appliances' gas inputs (MBH) are no 300 gpm ports: they go on the port as `MutinyBIM_Run.GasLoad` in
 * watts, and a fixture's drainage or water supply fixture units as `MutinyBIM_FixtureUnits`. Only a connector on a
 * system that counts gallons per minute gets a `VolumetricFlowRate`.
 */
import { resolveConnectors, type BimElement } from "@permitzip/bim-kernel";
import { fromSI, toSI } from "@permitzip/bim-units";
import type { ReadEntity } from "../src";
import { SHOWCASE_RTU } from "../../bim-first-party/src/seed/showcase-parts";
import { ofType, ref, refs, text } from "./a13a-ifc-support";
import { exportShowcase, type ShowcaseFile } from "./showcase-ports-support";

const GPM_M3_PER_S = 3.785411784e-3 / 60;

describe("Showcase IFC: a part's pipe connector flow in its system's unit (#1315)", () => {
  let sc: ShowcaseFile;
  const setsOf = (port: ReadEntity): Record<string, Record<string, number | null>> => {
    const out: Record<string, Record<string, number | null>> = {};
    for (const rel of ofType(sc.file, "IFCRELDEFINESBYPROPERTIES").filter((r) => refs(r, 4).includes(port.id))) {
      const set = sc.get(ref(rel, 5));
      const props: Record<string, number | null> = {};
      for (const p of refs(set, 4).map(sc.get)) {
        const v = p.type === "IFCPROPERTYSINGLEVALUE" ? p.args[2] : p.type === "IFCPROPERTYBOUNDEDVALUE" ? p.args[5] : undefined;
        props[text(p, 0) ?? "?"] = v?.kind === "typed" && v.value.kind === "number" ? v.value.value : null;
      }
      out[text(set, 2) ?? "?"] = props;
    }
    return out;
  };
  /** Every placed part's pipe connector with a flow, with its port's sets. */
  const connectors = (): Array<{ part: string; label: string; systemKind: string; flow: number; sets: Record<string, Record<string, number | null>> }> => {
    const els = sc.model.elements;
    const out: Array<{ part: string; label: string; systemKind: string; flow: number; sets: Record<string, Record<string, number | null>> }> = [];
    for (const el of Object.values(els) as BimElement[]) {
      if (el.kind !== "part") continue;
      const type = els[el.typeId];
      if (type?.kind !== "part_type") continue;
      let ports: ReadEntity[];
      try {
        ports = sc.portsOf(el.id);
      } catch {
        continue;
      }
      for (const c of resolveConnectors(type.definition, el.values)) {
        if (c.domain !== "pipe" || c.flow === undefined || c.flow <= 0) continue;
        const named = ports.filter((p) => text(p, 2) === c.label);
        if (named.length !== 1) continue;
        out.push({ part: el.id, label: c.label, systemKind: c.systemKind, flow: c.flow, sets: setsOf(named[0]!) });
      }
    }
    return out;
  };

  beforeAll(() => {
    sc = exportShowcase();
  });

  it("writes every gas appliance's input as a gas load in watts, never as a flow rate", () => {
    const gas = connectors().filter((c) => c.systemKind === "natural_gas");
    expect(gas.length).toBeGreaterThan(0);
    for (const c of gas) {
      expect(c.sets.Pset_DistributionPortTypePipe?.VolumetricFlowRate).toBeUndefined();
      expect(c.sets.MutinyBIM_Run?.GasLoad).toBeCloseTo(fromSI(toSI(c.flow, "MBH"), "W"), 6);
    }
  });

  it("writes a fixture's drainage and water supply fixture units, never as a flow rate", () => {
    const all = connectors();
    const dfu = all.filter((c) => c.systemKind === "sanitary");
    const wfu = all.filter((c) => c.systemKind === "domestic_cold_water");
    expect(dfu.length + wfu.length).toBeGreaterThan(0);
    for (const c of dfu) expect(c.sets).toMatchObject({ MutinyBIM_FixtureUnits: { DrainageFixtureUnits: c.flow } });
    for (const c of wfu) expect(c.sets).toMatchObject({ MutinyBIM_FixtureUnits: { SupplyFixtureUnits: c.flow } });
    for (const c of [...dfu, ...wfu]) expect(c.sets.Pset_DistributionPortTypePipe?.VolumetricFlowRate).toBeUndefined();
  });

  it("gives a VolumetricFlowRate only to connectors whose system counts gallons per minute", () => {
    for (const c of connectors()) {
      const rate = c.sets.Pset_DistributionPortTypePipe?.VolumetricFlowRate;
      if (rate === undefined) continue;
      expect(["natural_gas", "sanitary", "domestic_cold_water", "domestic_hot_water"]).not.toContain(c.systemKind);
      expect(rate).toBeCloseTo(c.flow * GPM_M3_PER_S, 12);
    }
  });

  it("reads the RTU's gas connector from its editable gas input, so a new input reaches sizing and the port", () => {
    const gasFlow = (typeValues: Record<string, number>) =>
      resolveConnectors({ ...SHOWCASE_RTU.definition, typeValues: { ...SHOWCASE_RTU.definition.typeValues, ...typeValues } }, {}).find((c) => c.systemKind === "natural_gas")?.flow;
    expect(gasFlow({})).toBe(120);
    expect(gasFlow({ input_mbh: 300 })).toBe(300);
  });
});
