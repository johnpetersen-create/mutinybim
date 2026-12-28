// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { pipeRoutesTo } from "../src/routing/pipe/sizing-core";

it("keeps a shared route to a terminal and visits dead branches without counting them", () => {
  const edges = new Map([
    ["a", ["common", "stub"]], ["b", ["common"]], ["common", ["outlet"]],
    ["stub", ["blind"]], ["blind", ["stub"]], ["open", []], ["outlet", ["beyond"]],
  ]);
  const { visited, toward } = pipeRoutesTo(["a", "b", "open"], (n) => edges.get(n) ?? [], (n) => n === "outlet");
  expect([...visited].sort()).toEqual(["a", "b", "blind", "common", "open", "outlet", "stub"]);
  expect(Object.fromEntries(toward)).toEqual({ a: "common", b: "common", common: "outlet" });
});

it("follows the nearer terminal through a cycle without revisiting a junction", () => {
  const edges = new Map([["in", ["bend", "near"]], ["bend", ["in", "next"]], ["next", ["far"]]]);
  const { toward } = pipeRoutesTo(["in"], (n) => edges.get(n) ?? [], (n) => n === "near" || n === "far");
  expect(toward.get("in")).toBe("near");
  expect(toward.has("near")).toBe(false);
});
