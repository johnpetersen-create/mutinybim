/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalJson } from "@permitzip/bim-kernel";
import { checkTierWitness, sealTier, tierProblem, type TierFixture, type TierWitness } from "../src/geometry/tier-pave-witness";
import { paveTier, tierPoseAt } from "../src/geometry/tier-pave";
import { TIER_MACHINES, tierFixture, towerCrane } from "../src/geometry/tier-pave-templates";

function checked(f: TierFixture) {
  const a = paveTier(f);
  expect(checkTierWitness(JSON.parse(JSON.stringify(a.witness)), f)).toEqual({ status: "ok", summary: a.witness.obstacles.summary });
  return a;
}
function at(f: TierFixture, q: number[]) {
  return { ...f, drivers: f.drivers.map((d, i) => ({ ...d, range: [q[i]!, q[i]!] as const })) };
}
const rad = Math.PI / 180;
describe("Independent spatial drivers and requirements", () => {
  it.each(TIER_MACHINES)("covers the entire declared %s box", id => {
    const a = checked(tierFixture(id));
    expect(a.verdict).toBe("clear");
    expect(a.prefix).toBe(a.leaves);
    expect(a.rows.every(r => r.status === "met")).toBe(true);
  });
  it("M100 compensated two-part fall and rolling trolley, including independent extremes", () => {
    // chain-sheave-clash.test.ts, heel and tip runs cancel. r = Rθ, z = 8 - payout/2.
    for (const q of [[-60, 1800, 2], [60, 720, 6], [24, 950, 5]]) {
      const a = checked(at(towerCrane(), q)), proof = a.witness.obstacles.proof;
      if ("split" in proof) throw Error("point split");
      const r = q[1]! * rad / 4, th = q[0]! * rad / 2;
      [r * Math.cos(th), r * Math.sin(th), 8 - q[2]! / 2].forEach((x, i) => {
        const [lo, hi] = proof.centres[2]![i]!;
        expect(lo).toBeLessThanOrEqual(x);
        expect(hi).toBeGreaterThanOrEqual(x);
        expect(hi - lo).toBeLessThan(1e-10);
      });
    }
  });
  it("a collision off the shared driver diagonal escapes a scripted sweep", () => {
    const f = towerCrane();
    // At slew motor -60°, wheel 1800° and payout 6 m the centre is (6.802, -3.927, 5).
    // Along the diagonal x cannot reach 6 until slew is positive, hence y >= 0.
    const box = { ...f, maxDepth: 6, obstacles: [{ id: "post", min: [5.4, -5, 4], max: [8, -1.5, 5.8] } as const] };
    const a = checked(box);
    expect(a.contact).toMatchObject({ body: "load", obstacle: "post" });
    expect(a.rows[0]!.status).toBe("met");
    expect(a.verdict).toBe("blocked");
  });
  it("M246 noncommuting six-axis wrist agrees with reverse point transport", () => {
    // Lynch & Park, Modern Robotics, §4.1, product of exponentials.
    const f = tierFixture("M246"), q = [-28, 12, -9, 30, 21, -16];
    let point = [0.15, 0.04, 0];
    for (let i = 5; i >= 0; i--) {
      const t = q[i]! * rad / 2, c = Math.cos(t), s = Math.sin(t);
      const [x, y, z] = point as [number, number, number];
      const rotated = i === 0 ? [x * c - y * s, x * s + y * c, z] :
        i === 3 || i === 5 ? [x, y * c - z * s, y * s + z * c] : [x * c + z * s, y, z * c - x * s];
      point = rotated.map((x, k) => x + f.joints[i]!.at[k]!);
    }
    const a = checked(at(f, q)), leaf = a.witness.obstacles.proof;
    if ("split" in leaf) throw Error("point split");
    point.forEach((x, k) => {
      const [lo, hi] = leaf.centres[5]![k]!;
      expect(lo).toBeLessThanOrEqual(x);
      expect(hi).toBeGreaterThanOrEqual(x);
      expect(tierPoseAt(f, q)!.centres[5]![k]).toBeCloseTo(x, 11);
    });
  });
  it("M255 screw lead and tilt about x give the nominal tip-to-datum span", () => {
    const f = at(tierFixture("M255"), [0, 0, 1800, 0, 0]);
    const a = checked(f), leaf = a.witness.obstacles.proof;
    if ("split" in leaf) throw Error("point split");
    // One turn travels one lead. The x slide moves 5 * .01 m.
    const d2 = (0.1 - 0.05) ** 2 + (0.9 - 0.7) ** 2;
    expect(leaf.values[0]![0]).toBeLessThanOrEqual(d2);
    expect(leaf.values[0]![1]).toBeGreaterThanOrEqual(d2);
  });
  it("M350 equal side gears obey Willis' relation L+R=2C, at independent inputs", () => {
    const f = tierFixture("M350");
    for (const [c, d] of [[-45, 20], [30, -10], [0, 20]] as const) {
      const [, l, r] = tierPoseAt(f, [c, d])!.centres;
      expect(l![2]).toBeCloseTo(1 + 0.1 * Math.sin((c + d) * rad), 11);
      expect(r![2]).toBeCloseTo(1 + 0.1 * Math.sin((c - d) * rad), 11);
    }
  });
  it("M209 circular port separation and a witnessed open port", () => {
    const f = tierFixture("M209"), g = at(f, [15, 0]);
    const shift = { ...g, requirements: g.requirements.map(r => r.id === "cold shut" && r.measure.kind === "distance2"
      ? { ...r, measure: { ...r.measure, target: [0.004, 0.002, 0.2] as const } } : r) };
    expect(checked(shift).rows.map(r => r.status)).toEqual(["met", "short"]);
  });
  it("distinguishes penetration, a proved prefix, EMPTY and exhausted budgets", () => {
    const a = checked(towerCrane({ roof: 6.4 }));
    expect(a).toMatchObject({ verdict: "blocked", stop: "contact", rows: [{ status: "short" }] });
    expect(a.rows[0]!.at).not.toBeNull();
    const b = checked(towerCrane({ roof: 4.7 }));
    expect(b).toMatchObject({ verdict: "not_proven", stop: "depth-limit", rows: [{ status: "not_proven", at: null }] });
    expect(b.prefix).toBeGreaterThan(0);
    expect(checked(towerCrane({ roof: 4.7, depth: 0 })).prefix).toBe(0);
    expect(checked({ ...towerCrane({ roof: 4.7 }), maxLeaves: 2 })).toMatchObject({ leaves: 2, stop: "leaf-budget" });
    expect(checked(at(towerCrane({ roof: 4.7 }), [0, 720, 6])).stop).toBe("precision");
  });
  it("relating a measurement to a limit is independent of obstacle clearance", () => {
    const f = towerCrane(), row = f.requirements[0]!;
    const a = checked({ ...f, requirements: [{ ...row, relation: "<=", limit: 4 }] });
    expect(a).toMatchObject({ verdict: "blocked", contact: null, stop: "limit", rows: [{ status: "short" }] });
    expect(checked({ ...f, requirements: [{ ...row, relation: "<=", limit: 7 }] }).rows[0]!.status).toBe("met");
  });
  it("a full turn encloses the interior quadrant peaks, not just its end poses", () => {
    const f = tierFixture("M225"), a = checked(f), leaf = a.witness.obstacles.proof;
    if ("split" in leaf) throw Error("no split expected");
    for (const k of [0, 1]) {
      expect(leaf.centres[1]![k]![0]).toBeLessThanOrEqual(-0.4);
      expect(leaf.centres[1]![k]![1]).toBeGreaterThanOrEqual(0.4);
    }
  });
  it("refuses out-of-range previews and unsupported laws", () => {
    const f = towerCrane();
    expect(tierPoseAt(f, [0, 0, 0])).toBeNull();
    expect(tierProblem({ ...f, joints: [{ ...f.joints[0]!, kind: "flex" as never }] })).toBe("frame");
  });
});

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Wire = Mutable<TierWitness>;
const receipt = paveTier(towerCrane()).witness;
const failed = paveTier(towerCrane({ roof: 6.4 })).witness;
const copy = (w = receipt): Wire => JSON.parse(JSON.stringify(w));
function first(w: Wire) {
  let n = w.obstacles.proof;
  while ("split" in n) n = n.left;
  return n;
}
const changes: [string, (w: Wire) => void][] = [
  ["centre", w => { first(w).centres[2]![2] = [8, 9]; }],
  ["swept extent", w => { first(w).swept[1]![1] = [0, 0]; }],
  ["angle unit", w => { w.travel.drivers[0]!.unit = "m"; }],
  ["teeth", w => { w.travel.joints[0]!.terms[0] = { kind: "gear", driver: 0, sign: 1, teethIn: 30, teethOut: 0 }; }],
  ["rope", w => { w.travel.joints[2]!.terms[0] = { kind: "rope", driver: 2, parts: 1 }; }],
  ["cycle", w => { w.travel.joints[1]!.parent = 2; }],
  ["name clash", w => { w.travel.drivers[0]!.id = "wheel"; }],
  ["missing body", w => { w.obstacles.bodies.pop(); }],
  ["invalid wall", w => { w.obstacles.obstacles[0]!.max[0] = 1; }],
  ["false separator", w => { first(w).axes[2] = 1; }],
  ["separator type", w => { first(w).axes[2] = "-3" as never; }],
  ["omitted pair", w => { first(w).axes.pop(); }],
  ["narrow reading", w => { first(w).values[0] = [5, 6]; }],
  ["requirement", w => { w.obstacles.requirements[0]!.limit = 9; }],
  ["row", w => { w.obstacles.summary.rows[0]!.status = "short"; }],
  ["fabricated location", w => { w.obstacles.summary.rows[0]!.at = [[2, 3]]; }],
  ["false blocked", w => { w.obstacles.summary.verdict = "blocked"; }],
  ["stop", w => { w.obstacles.summary.stop = "precision"; }],
  ["prefix", w => { w.obstacles.summary.prefix = 2; }],
  ["count", w => { w.obstacles.summary.leaves = 99; }],
  ["unresolved", w => { w.obstacles.summary.unresolved = 9; }],
];
const partition: typeof changes = [
  ["missing half", w => { const n = w.obstacles.proof; if ("split" in n) w.obstacles.proof = n.right; }],
  ["split index", w => { const n = w.obstacles.proof; if ("split" in n) n.split = 8; }],
  ["duplicated child", w => { const n = w.obstacles.proof; if ("split" in n) n.right = n.left; }],
  ["cell budget", w => { w.travel.maxLeaves = 1; }],
  ["subdivision depth", w => { w.travel.maxDepth = 0; }],
  ["false clear", w => { w.obstacles.summary.verdict = "clear"; }],
  ["pair", w => { w.obstacles.summary.contact!.body = "jib"; }],
  ["contact location", w => { w.obstacles.summary.contact!.at = []; }],
  ["failure box", w => { w.obstacles.summary.rows[0]!.at = null; }],
];
describe("A new seal cannot make bad evidence true", () => {
  for (const [base, edits] of [[receipt, changes], [failed, partition]] as const) {
    it.each(edits)("rejects resealed %s", (_, mutate) => {
      const w = copy(base);
      mutate(w);
      expect(checkTierWitness(sealTier(w.travel, w.obstacles)).status).toBe("rejected");
    });
  }
  it.each(["digest", "storedDigest", "travelDigest", "obstacleDigest"] as const)("verifies %s", key => {
    expect(checkTierWitness({ ...receipt, [key]: "edited" }).status).toBe("rejected");
  });
  it("hashes answers separately from evidence and detects a stale fixture", () => {
    const alternative = copy();
    first(alternative).swept[0]![1] = [-25, 25];
    const w = sealTier(alternative.travel, alternative.obstacles);
    expect(checkTierWitness(w).status).toBe("ok");
    expect(w.digest).toBe(receipt.digest);
    expect(w.storedDigest).not.toBe(receipt.storedDigest);
    const { digest, storedDigest, ...record } = w;
    const { travel, obstacles, ...header } = record;
    const hash = (value: unknown) => "sha384:" + createHash("sha384").update(canonicalJson(value)).digest("hex");
    expect([digest, storedDigest, w.travelDigest]).toEqual([hash(header), hash(record), hash(travel)]);
    expect(failed.travelDigest).toBe(receipt.travelDigest);
    expect(failed.obstacleDigest).not.toBe(receipt.obstacleDigest);
    expect(checkTierWitness(w, towerCrane({ roof: 6.4 }))).toEqual({ status: "rejected", reason: "stale" });
  });
});

it("refuses a sparse declared body list or missing preview control without a fabricated proof", () => {
  const f = towerCrane();
  const sparseBodies = [...f.bodies];
  delete sparseBodies[1];
  expect(tierProblem({ ...f, bodies: sparseBodies })).toBe("body");
  expect(() => paveTier({ ...f, bodies: sparseBodies })).toThrow(/body/);
  const controls = [0, 720, 4];
  delete controls[1];
  expect(tierPoseAt(f, controls)).toBeNull();
});
