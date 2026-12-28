// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { bodiesNear } from "../src";

const build = (commands: readonly Command[]): ModelState =>
  commands.reduce<ModelState>((model, command) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, { modelId: "near", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const column = (id: string, x: number): Command => ({ type: "create_element", elementId: id, kind: "column", levelId: "L1", placement: { kind: "point", position: { x, y: 0 } }, size: { widthMm: 400, depthMm: 400, heightMm: 3000 } }) as Command;
const model = build([{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, column("near", 1000), column("far", 9000)]);
const box = { min: { x: 0, y: -500, z: 0 }, max: { x: 2000, y: 500, z: 3000 } };

describe("bodiesNear", () => {
  it("gives the bodies in the box, with outlines to measure, and leaves out the rest", () => {
    const { bodies, unread } = bodiesNear(model, box);
    expect(bodies.map((b) => b.id)).toEqual(["near"]);
    expect(bodies[0]?.pieces.length).toBeGreaterThan(0);
    expect(unread).toEqual([]);
    expect(bodiesNear(model, { min: { ...box.min, z: 3500 }, max: { ...box.max, z: 4000 } }).bodies).toEqual([]);
  });

  it("names what it can't read instead of leaving it out", () => {
    const lost = { ...model.elements["near"], id: "lost", kind: "part", typeId: "gone", levelId: "L1", offsetMm: 0, position: { x: 1000, y: 0 }, rotationDeg: 0, values: {} } as unknown as BimElement;
    const { bodies, unread } = bodiesNear({ ...model, elements: { ...model.elements, lost } }, box);
    expect(bodies.map((b) => b.id)).toEqual(["near"]);
    expect(unread).toMatchObject([{ id: "lost" }]);
  });
});
