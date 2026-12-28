// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, runNodeConnected, type ModelState } from "@permitzip/bim-kernel";
import { supplyReview, traceAirflow } from "../src/automation/airflow";
import { airModel } from "./m14-air-fixtures";

function review({ elements }: ModelState) {
  const unit = elements["rtu"];
  if (unit?.kind !== "part") throw Error("Missing rooftop unit");
  const type = elements[unit.typeId];
  if (type?.kind !== "part_type") throw Error("Missing unit type");
  const trace = traceAirflow(elements, unit, type.definition);
  return supplyReview(elements, unit, type.definition, trace);
}

it("keeps the trunk diffuser but withholds a supply total after a branch elbow is disconnected", () => {
  installFirstPartyAddOns();
  const model = airModel();
  const before = review(model);
  expect(before.outlets.map(o => o.mark)).toEqual(["SD-1", "SD-2"]);
  expect(before.connectedCfm).toBeCloseTo(300);

  const elbow = model.elements["br-f1"];
  if (elbow?.kind !== "run_fitting" || !elbow.ports[1]?.link) throw Error("Missing connected branch elbow");
  expect(runNodeConnected(model.elements, elbow.id)).toBe(true);
  const end = { elementId: elbow.id, port: elbow.ports[1].id };
  const opened = executeCommand(model, { type: "disconnect_run", ...end });
  if (!opened.ok) throw Error(opened.error.message);
  expect(runNodeConnected(opened.model.elements, elbow.id)).toBe(false);
  // Stale one-way topology still has a link at every port on the elbow.
  const stale = { ...opened.model.elements, [elbow.id]: elbow };
  expect(runNodeConnected(stale, elbow.id)).toBe(false);
  expect(review({ ...opened.model, elements: stale }).connectedCfm).toBeNull();
  const after = review(opened.model);
  expect(after.outlets).toEqual([before.outlets[0]]);
  expect(after.connectedCfm).toBeNull();
  expect(after.differenceCfm).toBeNull();
  expect(after.assumed).toEqual([]);

  const restored = executeCommand(opened.model, { type: "connect_runs", a: end, b: elbow.ports[1].link });
  if (!restored.ok) throw Error(restored.error.message);
  expect(review(restored.model)).toEqual(before);
});
