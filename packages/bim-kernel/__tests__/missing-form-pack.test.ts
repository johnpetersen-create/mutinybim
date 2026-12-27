/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
import { builtinFormTemplate } from "../src/schedules/forms/evaluate";

test("missing form diagnostics use the reserved pack namespace or the legacy owner", () => {
  expect(() => builtinFormTemplate("architecture.layout_points")).toThrow("Architecture, which isn't loaded here");
  expect(() => builtinFormTemplate("civil.future_list")).toThrow("Civil, which isn't loaded here");
  expect(() => builtinFormTemplate("panel")).toThrow("Electrical, which isn't loaded here");
  for (const name of ["architecture.", "architecture_tools.list", "outside.list", "list"]) {
    expect(() => builtinFormTemplate(name)).toThrow("No add-on loaded here makes");
  }
});
