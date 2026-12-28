/** @jest-environment node */
import { edgeTies } from "../src/masonry/masonry-veneer-edges";
import type { FramingFinding } from "../src/wood-framing/wall-framing-members";

function gap(second: number, blocked = false) {
  const findings: FramingFinding[] = [];
  const beds = [12, 36, 60, 84].map((z, k) => ({ z, k, inner: 0 }));
  const ties = edgeTies({
    rule: { withinIn: 12, apartIn: 24, source: "project detail" },
    rows: beds, beds, grid: beds.flatMap(({ k }) => [{ u: 48, k }, { u: second, k }]),
    runsAt: () => [[0, 128]], ends: [0, 128], topIn: 96, joints: [],
    openings: [{ id: "W", mark: "W", span: [40, 88], z: [24, 72] }],
    avoid: blocked ? [[55, 73]] : [], say: String, findings,
  });
  return { ties: ties.filter(({ u }) => u >= 40 && u <= 88), findings };
}

it("bridges a 32 inch gap at the head and sill, even with a grid tie in both zones", () => {
  const { ties, findings } = gap(80);
  expect(ties.map(({ u, bed }) => [u, bed.z])).toEqual([[64, 84], [64, 12]]);
  expect(findings).toEqual([]);
});

it("leaves an exactly 24 inch spacing alone", () => {
  expect(gap(72)).toEqual({ ties: [], findings: [] });
});

it("reports both gaps if backing cannot take another tie", () => {
  const { ties, findings } = gap(80, true);
  expect(ties).toEqual([]);
  expect(findings.map((f) => f.subject)).toEqual(["opening W, over its head", "opening W, under its sill"]);
  expect(findings.every((f) => f.incomplete)).toBe(true);
});
