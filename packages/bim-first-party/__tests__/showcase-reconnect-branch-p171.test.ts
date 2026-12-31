/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { validateModel, type RunSegment } from "@permitzip/bim-kernel";

it("P-171 (#379): B's branch is lower on the same takeoff, C's is on the other stack, and A stands as drawn", () => {
  const m = createShowcaseDemoModel();
  const seg = (id: string) => m.elements[id] as RunSegment;
  const FT = 304.8;
  expect([seg("p171-a-top-s1"), seg("p171-b-top-s1")].map((s) => Math.round(s.start.z / FT))).toEqual([10, 7]);
  expect(seg("p171-b-top-s1").links.start).toEqual({ elementId: "p171-b-top-f1", port: "branch" });
  expect(seg("p171-b-low-s1").start.z).toBeCloseTo(seg("p171-a-low-s1").start.z, 3);
  expect(seg("p171-c-st1-s1").branches).toEqual(["p171-c-top-f1"]);
  expect(seg("p171-c-st2-s1").branches).toEqual([seg("p171-c-low-s1").links.start?.elementId]);
  expect(validateModel(m).filter((i) => i.elementIds.some((id) => String(id).startsWith("p171-")))).toEqual([]);
});
