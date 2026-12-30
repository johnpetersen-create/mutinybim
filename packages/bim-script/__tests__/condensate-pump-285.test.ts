// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The generic condensate pump (#285): it places, takes a gravity drain, lifts its discharge to an overhead drain, and
 * states no rating.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, builtinPartType, executeCommand, isPumpedSegment, slopeInPerFt, validateModel, withUpgradePolicy,
  type Command, type ModelState, type PartInstance, type Revision, type RunSegment,
} from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/condensate-pump-lift";

installFirstPartyAddOns();
const TYPE = "builtin:plumbing-condensate-pump@1";
const empty: ModelState = { modelId: "condensate-pump", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const commit = (m: ModelState, c: Command) => withUpgradePolicy(() => true, () => executeCommand(m, c));

describe("the generic condensate pump", () => {
  const def = builtinPartType(TYPE)!.definition;

  it("names no maker or model, and leaves the lift and flow blank", () => {
    expect(JSON.stringify(def)).not.toMatch(/manufacturer|"model"/i);
    expect(def.typeName).toMatch(/not selected/);
    for (const name of ["pump_lift_needed", "pump_flow_needed_gpm", "pump_duty_source"]) {
      const param = def.instanceParams.find((x) => x.name === name);
      expect(param).toBeDefined();
      expect(param?.default).toBeUndefined();
    }
    // Nothing on the type itself reads as a rating.
    expect(Object.keys(def.typeValues).filter((k) => k.startsWith("pump_"))).toEqual([]);
  });

  it("has a gravity inlet and a pumped discharge, both for condensate", () => {
    expect(def.connectors.map((c) => [c.id, c.systemKind, c.flowDirection])).toEqual([["in", "condensate", "in"], ["out", "condensate", "out"]]);
  });

  it("takes a unit's drain by gravity and lifts it to an overhead drain", async () => {
    const slice = sliceModel(empty, example.manifest.reads, [], serverProtocol().features);
    const out = await withUpgradePolicy(() => true, () => runScript(example, { slice, values: {}, scriptHash: "sha256:condensate-pump" }));
    if (out.kind !== "edits") throw new Error("no edits");
    let m = empty;
    for (const c of out.batches.flatMap((b) => b.commands)) {
      const r = commit(m, c);
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    }
    const all = Object.values(m.elements);
    const pump = all.find((e): e is PartInstance => e.kind === "part" && e.typeId === TYPE)!;
    expect(Object.keys(pump.links ?? {}).sort()).toEqual(["in", "out"]);
    const at = (port: string) => all.find((e): e is RunSegment => e.kind === "run_segment" && (["start", "end"] as const).some((s) => e.links[s]?.elementId === pump.id && e.links[s]?.port === port))!;
    // Into the pump: gravity, falling at the slope asked for. Out of it: pumped, and free to rise.
    expect(isPumpedSegment(at("in"))).toBe(false);
    expect(slopeInPerFt(at("in"))).toBeCloseTo(0.25, 2);
    expect(isPumpedSegment(at("out"))).toBe(true);
    const lifted = all.filter((e): e is RunSegment => e.kind === "run_segment" && isPumpedSegment(e));
    expect(Math.max(...lifted.flatMap((s) => [s.start.z, s.end.z])) - at("in").end.z).toBeGreaterThan(2000);
    expect(validateModel(m)).toEqual([]);
  });

  it("won't take a drain that rises into its inlet", () => {
    let m = empty;
    for (const c of [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "place_part", partId: "cp", typeId: TYPE, partType: def, levelId: "L1", position: { x: 3000, y: 0 }, offsetMm: 1000, mark: "CP-1" },
    ] as Command[]) {
      const r = commit(m, c);
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    }
    const uphill = commit(m, {
      type: "route_run", idPrefix: "up", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 19.05, material: "pvc" }, system: { id: "cd", kind: "condensate", name: "CD" },
      slopeInPerFt: 0.25, points: [{ x: 0, y: 0, elevationMm: 500 }], to: { kind: "part", partId: "cp", connectorId: "in" },
    } as Command);
    expect(uphill.ok).toBe(false);
    expect(m.elements.cp?.kind === "part" && m.elements.cp.links).toBeFalsy();
  });
});
