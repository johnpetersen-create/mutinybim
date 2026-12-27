/** @jest-environment node */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { asElementId, upstreamPath } from "../src";

const terminal = asElementId("sd-1");

it("distinguishes a loose terminal from one whose connected parent is missing", () => {
  const m = createDemoModel();
  expect(upstreamPath(m, terminal)).toEqual(["seg-run-1", "elbow-1", "seg-riser-1", "tap-1", "seg-trunk", "ahu-1"]);
  const elements = { ...m.elements };
  delete elements["elbow-1"];
  expect(upstreamPath({ ...m, elements }, terminal)).toBeNull();
  const connections = m.connections.filter(c => c.id !== "c-run-1-sd");
  expect(upstreamPath({ ...m, connections }, terminal)).toEqual([]);
  expect(upstreamPath(m, asElementId("absent"))).toBeNull();
});

it("rejects multiple parents on the requested path without hiding a valid neighboring path", () => {
  const m = createDemoModel();
  const incoming = m.connections.find(c => c.id === "c-run-2-sd")!;
  const connections = m.connections.map(c => c === incoming ? { ...c, b: { ...c.b, elementId: terminal } } : c);
  const broken = { ...m, connections };
  expect(upstreamPath(broken, terminal)).toBeNull();
  expect(upstreamPath(broken, asElementId("seg-riser-2"))).toEqual(["tap-2", "seg-trunk", "ahu-1"]);
});
