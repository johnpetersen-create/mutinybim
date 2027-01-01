/**
 * @jest-environment jsdom
 *
 * #384: the inspector says what a run prints and where that comes from, sets a code of its own, and resets it.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, RUN_LINE_CODE_KEY, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { RunLineCode } from "../src/editor/RunLineCode";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function drained(): ModelState {
  let m: ModelState = { modelId: "lc", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const c of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "route_run", levelId: "L1", idPrefix: "leg", domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "copper" }, system: { id: "cw", kind: "domestic_cold_water", name: "Cold water" }, elevationMm: 2400, points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }] },
  ]) m = apply(m, commandSchema.parse(c));
  return m;
}
function apply(m: ModelState, c: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

it("sets a code on the whole run, says it is only a label, and resets it", () => {
  let model = drained();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const draw = () => act(() => {
    const el = model.elements["leg-s1"];
    if (el?.kind !== "run_segment") throw new Error("no leg");
    root.render(<RunLineCode key={String(el.version)} element={el} model={model} canEdit onCommand={(c) => { model = apply(model, c); return null; }} />);
  });
  const find = <T extends HTMLElement>(id: string) => { const n = box.querySelector<T>(`[data-testid="${id}"]`); if (!n) throw new Error(id); return n; };
  const own = () => Object.values(model.elements).flatMap((e) => (e.kind === "run_segment" ? [e.values?.[RUN_LINE_CODE_KEY]] : []));
  draw();
  const before = find("run-line-code-state").textContent;
  expect(before).toContain("from Cold water");
  expect(find<HTMLButtonElement>("run-line-code-reset").disabled).toBe(true);
  const input = find<HTMLInputElement>("run-line-code-input");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "TEST");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => find("run-line-code-apply").click());
  expect(own()).toEqual(["TEST", "TEST"]);
  draw();
  expect(find("run-line-code-state").textContent).toMatch(/Prints TEST instead of .* still on Cold water; only the label is changed/);
  act(() => find("run-line-code-none").click());
  expect(own()).toEqual(["", ""]);
  draw();
  expect(find("run-line-code-state").textContent).toMatch(/Prints no code instead of/);
  expect([find<HTMLButtonElement>("run-line-code-none").disabled, find<HTMLButtonElement>("run-line-code-reset").disabled]).toEqual([true, false]);
  act(() => find("run-line-code-reset").click());
  expect(own()).toEqual([undefined, undefined]);
  draw();
  expect(find("run-line-code-state").textContent).toBe(before);
  act(() => root.unmount());
});
