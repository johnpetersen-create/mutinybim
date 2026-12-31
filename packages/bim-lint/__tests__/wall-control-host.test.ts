/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { mergeProposalChecks } from "../src";
import { config, engineFor, Model } from "./fixtures";

const rule = "wall-control-host";
const stock = (name: string) => builtinPartType("builtin:" + name + "@1")!.definition;

function place(partType: PartTypeDefinition, values: Record<string, string> = {}) {
  const m = new Model();
  withUpgradePolicy(() => true, () => {
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "lvl-1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { thicknessMm: 100, heightMm: 3000 } });
    // Flush coordinates alone do not make this device follow the wall.
    m.ok({ type: "place_part", partId: "control", typeId: "station", partType, mark: "SW-A", values,
      levelId: "lvl-1", position: { x: 1000, y: 50 }, offsetMm: 1200 });
  });
  return m;
}

const hits = (m: Model) => engineFor(m.head).check({ config: config() }).filter(f => f.rule === rule);

it.each(["switch-single-pole", "switch-dimmer", "switch-three-way", "switch-four-way"])("checks %s even with a switch leg and a plan symbol", name => {
  const m = place(stock(name), { switch_leg: "a" });
  const expected = { rule, severity: "warning", elementIds: ["control"], message: expect.stringContaining("SW-A") };
  expect(hits(m)).toMatchObject([expected]);
  for (const id of ["station", "control"]) {
    expect(mergeProposalChecks(m.head, [id]).top).toContainEqual(expect.objectContaining(expected));
  }
  withUpgradePolicy(() => true, () => {
    m.ok({ type: "set_part_host", ids: ["control"], host: { kind: "wall_face", elementId: "wall", stationMm: 1000, side: 1 }, seat: true });
    expect(hits(m)).toEqual([]);
    m.ok({ type: "set_part_host", ids: ["control"], host: null });
    expect(hits(m)).toMatchObject([expected]);
  });
});

it("checks unassigned dimmers without claiming other mounting types or wall outlets", () => {
  const dimmer = stock("switch-dimmer");
  expect(hits(place(dimmer))).toHaveLength(1);
  for (const type of [stock("occupancy-sensor-ceiling"), stock("duplex-receptacle"), { ...dimmer, hosting: "free" as const }]) {
    expect(hits(place(type))).toEqual([]);
  }
});
