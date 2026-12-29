/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, withUpgradePolicy, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { mergeProposalChecks } from "../src";
import { config, engineFor, Model } from "./fixtures";

const rule = "wall-receptacle-host";
const stock = (name: string) => builtinPartType("builtin:" + name + "@1")!.definition;
const hits = (m: Model) => engineFor(m.head).check({ config: config() }).filter(f => f.rule === rule);
function place(partType: PartTypeDefinition) {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({
    type: "place_part", partId: "device", typeId: "custom", partType, mark: "R-1",
    levelId: "lvl-1", position: { x: 1000, y: 2000 }, offsetMm: 450,
  }));
  return m;
}

it.each(["duplex-receptacle", "countertop-receptacle", "gfci-receptacle"])("warns about an unattached %s, clears on hosting and catches a later detach", name => {
  const m = place(stock(name));
  const expected = { rule, severity: "warning", elementIds: ["device"], message: expect.stringContaining("R-1") };
  expect(hits(m)).toMatchObject([expected]);
  expect(mergeProposalChecks(m.head, ["custom"]).top).toContainEqual(expect.objectContaining(expected));
  withUpgradePolicy(() => true, () => {
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "lvl-1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { thicknessMm: 100, heightMm: 3000 } });
    m.ok({ type: "set_part_host", ids: ["device"], host: { kind: "wall_face", elementId: "wall", stationMm: 1000, side: 1 }, seat: true });
    expect(hits(m)).toEqual([]);
    m.ok({ type: "set_part_host", ids: ["device"], host: null });
    m.ok({ type: "move_elements", ids: ["device"], delta: { x: 0, y: 1500 } });
    expect(hits(m)).toMatchObject([expected]);
  });
});

it("leaves floor boxes, free devices, ceiling outlets and wall switches alone", () => {
  for (const name of ["floor-receptacle", "ceiling-receptacle", "switch-dimmer"]) expect(hits(place(stock(name)))).toEqual([]);
  expect(hits(place({ ...stock("duplex-receptacle"), hosting: "free" }))).toEqual([]);
});
