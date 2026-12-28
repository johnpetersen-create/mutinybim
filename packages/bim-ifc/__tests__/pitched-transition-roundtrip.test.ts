/** @jest-environment node */
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { asRevision, DEFAULT_SETTINGS, landImport, planIfcImport, portInfo, withUpgradePolicy, type ImportPort, type ModelState } from "@permitzip/bim-kernel";
import { exportIfc, readIfcSource } from "../src";

const freshShowcase = withShowcaseFixture();

it("lands a straight reducer pitched into a level connector only when its angles are evidenced", () => {
  const model = freshShowcase("pitched-transition");
  const original = model.elements["san-main-f1"];
  if (original?.kind !== "run_fitting" || original.fittingType !== "transition") throw new Error("Missing Showcase reducer");
  const source = exportIfc({
    model, project: { id: "a0b74323-066e-49f7-b317-cfaaa3b7dcf3", name: "Synthetic Showcase" }, timeStamp: "2026-12-06T00:00:00",
  });
  const sourceId = source.report.globalIds[original.id];
  const file = readIfcSource(source.text, { sourceId: "source", label: "Round trip", disciplines: ["plumbing", "civil"] });
  const placed = file.products.find((p) => p.sourceId === sourceId);
  if (!placed || !sourceId) throw new Error("Missing IFC reducer");
  const target: ModelState = { modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const input = { model: target, referenceId: "ref", sourceKey: "rt" };
  const result = planIfcImport(file, input);
  const landed = withUpgradePolicy(() => true, () => landImport(target, result.records));
  const revived = landed.model.elements[result.converted.get(sourceId) ?? ""];
  if (revived?.kind !== "run_fitting") throw new Error("Reducer did not land");
  expect(revived.fittingType).toBe(original.fittingType);
  expect(revived.family).toBe(original.family);
  expect(revived.params).toEqual(original.params);
  expect(revived.ports).toHaveLength(2);
  for (const [i, port] of revived.ports.entries()) {
    const expected = original.ports[i];
    if (!expected || !port.link) throw new Error("Unjoined reducer port");
    expect(port.position).toEqual(expected.position);
    expect(port.direction.z).toBeCloseTo(expected.direction.z, 5);
    expect(port.direction.x).toBeCloseTo(expected.direction.x, 5);
    expect(portInfo(landed.model.elements, port.link)?.link).toEqual({ elementId: revived.id, port: port.id });
  }
  expect(landed.dropped.some((entry) => entry.id === revived.id)).toBe(false);

  const changed = (i: number, patch: (p: ImportPort) => ImportPort) => ({
    ...file,
    products: file.products.map((p) => p.sourceId === sourceId ? {
      ...p, ports: p.ports.map((port, j) => i === j ? patch(port) : port),
    } : p),
  });
  const contradicting = [
    changed(0, (p) => ({ ...p, direction: null })),
    changed(1, (p) => ({ ...p, direction: { x: 0, y: 1, z: 0 } })),
    changed(0, (p) => ({ ...p, position: p.position && { ...p.position, y: p.position.y + 20 } })),
  ];
  for (const caseFile of contradicting) {
    const refused = planIfcImport(caseFile, input);
    expect(refused.converted.has(sourceId)).toBe(false);
    expect(refused.report.classes.flatMap((c) => c.linked.map((r) => r.reason))).toContain("it is written as a transition, but the runs it joins turn there");
  }
}, 120_000);
