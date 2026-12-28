/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { inspectRoutedTension, readRoutedTension, solveRoutedTension } from "../src";
import { tensionTwoRailFixture } from "../src/geometry/routed-tension";

it("exports a receiving-bound declared routed member proof in the optional Moves package", () => {
  const fixture = tensionTwoRailFixture();
  const receipt = solveRoutedTension(fixture);
  expect(readRoutedTension(receipt)).toMatchObject({ status: "unbound" });
  expect(readRoutedTension(receipt, fixture)).toMatchObject({ status: "ok", summary: { verdict: "clear" } });
  expect(readRoutedTension(receipt, tensionTwoRailFixture(100))).toMatchObject({ status: "rejected" });
  expect(() => inspectRoutedTension(receipt, undefined as never)).toThrow(/no expected request/);
  expect(inspectRoutedTension(receipt, fixture).bands?.length).toBeGreaterThan(0);
});

it("checks and inspects the same own data, without invoking witness accessors", () => {
  const blocked = tensionTwoRailFixture(1);
  const receipt = solveRoutedTension(blocked);
  const clear = solveRoutedTension(tensionTwoRailFixture());
  let reads = 0;
  const unstable = { ...receipt, get witness() { return ++reads <= 3 ? receipt.witness : clear.witness; } };
  expect(readRoutedTension(unstable, blocked).status).toBe("rejected");
  expect(() => inspectRoutedTension(unstable, blocked)).toThrow();
  expect(reads).toBe(0);
});

it("replays the receiving fixture and receipt across script realms", async () => {
  const { runInNewContext } = await import("node:vm");
  const fixture = tensionTwoRailFixture();
  const foreign = <T>(input: T): T => runInNewContext("JSON.parse(source)", { source: JSON.stringify(input) });
  const receipt = foreign(solveRoutedTension(foreign(fixture)));
  expect(readRoutedTension(receipt, foreign(fixture))).toMatchObject({ status: "ok", summary: { verdict: "clear" } });
  expect(inspectRoutedTension(receipt, foreign(fixture)).bands?.length).toBeGreaterThan(0);
});

it("resolves authored references before adding any material bands", () => {
  const f = tensionTwoRailFixture();
  const hooks = { inflate: [], require: [{ id: "Positive", value: { lash: 0 }, relation: ">" as const, limit: 0 }] };
  const missing = { ...f, graph: { ...f.graph, hooks } };
  expect(() => solveRoutedTension(missing)).toThrow();
  const valid = { ...f, graph: { ...f.graph, hooks, lash: [[1, 2] as const] } };
  const receipt = solveRoutedTension(valid);
  expect(receipt.witness.request.graph.lash?.slice(0, 2)).toEqual([[1, 2], f.members[0]?.freeM]);
  expect(readRoutedTension(receipt, valid).status).toBe("ok");
  expect(() => solveRoutedTension({ ...f, graph: { ...f.graph, hooks: { ...hooks, require: [], extra: true } } } as typeof f)).toThrow(/hooks/);
});

it("distinguishes length, force and stiffness at the typed boundary", () => {
  type Member = import("../src").RoutedTensionMember;
  const force = 1 as import("@permitzip/bim-units").Quantity<"force">;
  const mm = 1 as import("@permitzip/bim-units").InUnit<"mm">;
  const cap: Member["capN"] = force;
  // @ts-expect-error lengths in millimetres need conversion to metres
  const length: Member["freeM"] = [mm, 2];
  // @ts-expect-error force is not stiffness
  const stiffness: Member["stiffnessNPerM"] = [force, 2];
  expect([cap, ...length, ...stiffness]).toEqual([1, 1, 2, 1, 2]);
});
