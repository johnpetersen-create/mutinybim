/** @jest-environment node */
import { canonicalFromExploration, canonicalize, explore, OPENING_MODELS } from "../src";

test("a transition with an action the search never named is refused, not written down as null", () => {
  const model = OPENING_MODELS["STR-1"];
  const x = explore(model.spec(model.design), { maxStates: model.maxStates });
  const { actions } = canonicalFromExploration(x).graph;
  expect(actions.length).toBeGreaterThan(1);
  expect(actions.every((name) => typeof name === "string" && x.actionNames.includes(name))).toBe(true);
  expect(() => canonicalFromExploration({ ...x, actionNames: x.actionNames.slice(0, 1) })).toThrow(/names an unknown action/);
});

test("a state with a variable that has no value is refused, not written down as null", () => {
  const states = new Map([["1", { open: true }], ["2", { open: false }]]);
  expect(canonicalize(states, [["1", "close", "2"]], ["1"]).graph.states).toEqual([[0], [1]]);
  Object.assign(states.get("2") ?? {}, { open: undefined });
  expect(() => canonicalize(states, [["1", "close", "2"]], ["1"])).toThrow("state 2 has no value for open");
});
