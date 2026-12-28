/**
 * @jest-environment node
 *
 * Twist with compression and with bending both ways (S100-16 A1.2(c), beyond H4). The demands are compared with a
 * separate solution of Vlasov's coupled beam equations, written here from the equations and sharing none of the
 * formulas under test.
 */
import { checkCfsMember, cfsGross, cfsMemberSchema, parseCfsDesignation, type CfsCheck, type CfsMemberInput } from "../src";
import { bimomentStrength, twistDemand } from "../src/cfs/cfs-twist-combined";

const [E, G] = [29_500, 11_300];
const S = "Synthetic, for this test";
const shape = (d: string) => { const r = parseCfsDesignation(d); if (!r.ok) throw new Error(r.reason); return r.shape; };

/** Gaussian elimination with pivoting. */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    [m[c], m[p]] = [m[p]!, m[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      if (f) for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/**
 * A simply supported member, its ends free to warp and held from twisting, by Galerkin's method on sine terms:
 *   EIy u'''' + P u'' + (Mx f)''                        = qx
 *   EIx v'''' + P v'' - P xo f''                        = qy
 *   ECw f'''' - (GJ - P ro^2) f'' + Mx u'' - P xo v'' - qy h f = qy e
 * `xo` takes either sign, for a load that lands on either side.
 */
function vlasov(d: string, c: { P: number; q: number; e: number; qx: number; L: number; side: 1 | -1; h: number }) {
  const g = cfsGross(shape(d));
  const N = 13;
  const [L, P, steps] = [c.L, c.P, 400];
  const xo = Math.abs(g.xoIn) * c.side;
  const k = (n: number) => (n * Math.PI) / L;
  const mx = (z: number) => (c.q * z * (L - z)) / 2;
  const integral = (f: (z: number) => number) => { let sum = 0; for (let i = 0; i < steps; i++) sum += f(((i + 0.5) * L) / steps); return (sum * L) / steps; };
  const [A, b] = [Array.from({ length: 3 * N }, () => new Array<number>(3 * N).fill(0)), new Array<number>(3 * N).fill(0)];
  for (let i = 0; i < N; i++) {
    const n = i + 1;
    const w = k(n);
    const [u, v, f] = [i, N + i, 2 * N + i];
    A[u]![u]! += (E * g.iyIn4 * w ** 4 - P * w ** 2) * (L / 2);
    A[v]![v]! += (E * g.ixIn4 * w ** 4 - P * w ** 2) * (L / 2);
    A[v]![f]! += P * xo * w ** 2 * (L / 2);
    A[f]![f]! += (E * g.cwIn6 * w ** 4 + (G * g.jIn4 - P * g.roIn ** 2) * w ** 2 - c.q * c.h) * (L / 2);
    A[f]![v]! += P * xo * w ** 2 * (L / 2);
    const one = integral((z) => Math.sin(w * z));
    b[u]! += c.qx * one; b[v]! += c.q * one; b[f]! += c.q * c.e * one;
    for (let j = 0; j < N; j++) {
      const x = k(j + 1);
      const both = integral((z) => mx(z) * Math.sin(w * z) * Math.sin(x * z));
      // (Mx f)'' against sin(wz), by parts twice; Mx u'' against it, directly.
      A[u]![2 * N + j]! -= w ** 2 * both;
      A[f]![j]! -= x ** 2 * both;
    }
  }
  const a = solve(A, b);
  const curve = (from: number, stiff: number) => { let most = 0; for (let i = 0; i <= 100; i++) { const z = (i * L) / 100; let y = 0; for (let j = 0; j < N; j++) y += a[from + j]! * k(j + 1) ** 2 * Math.sin(k(j + 1) * z); most = Math.max(most, Math.abs(y * stiff)); } return most; };
  let twist = 0;
  for (let i = 0; i <= 100; i++) { let y = 0; for (let j = 0; j < N; j++) y += a[2 * N + j]! * Math.sin((k(j + 1) * i * L) / 100); twist = Math.max(twist, Math.abs(y)); }
  return { weak: curve(0, E * g.iyIn4), strong: curve(N, E * g.ixIn4), bimoment: curve(2 * N, E * g.cwIn6), twist };
}

describe("second-order demands", () => {
  it("agree with the coupled equations where only the load's offset twists the member", () => {
    // Loads too small to grow anything: the two are then the same first-order problem.
    const s = shape("800S162-54");
    const q = 1e-6;
    const [L, e] = [72, 1.2];
    const ours = twistDemand(s, { alpha: 1, axial: 0, moment: (q * L ** 2) / 8, perIn: q, offsetIn: e - cfsGross(s).mIn, weakMoment: 0, weakSpanIn: L, lxIn: L, lyIn: L, ltIn: L })!;
    const theirs = vlasov("800S162-54", { P: 0, q, e, qx: 0, L, side: 1, h: 0 });
    expect(ours.bimoment / theirs.bimoment).toBeCloseTo(1, 2);
    expect(ours.twistRad / theirs.twist).toBeCloseTo(1, 3);
  });

  it("are never less than the coupled equations give, over sections, lengths, loads and both sides", () => {
    let [cases, tightest] = [0, Infinity];
    for (const d of ["350S162-33", "362S162-54", "600S162-43", "800S200-68", "1000S250-97"]) {
      const s = shape(d);
      const g = cfsGross(s);
      for (const L of [36, 72, 120]) for (const p of [0, 0.15, 0.4]) for (const b of [0.1, 0.4]) for (const y of [0, 0.3]) for (const e of [0.3, 1.5]) for (const side of [1, -1] as const) for (const lat of [1, -1]) {
        // Loads as shares of what buckles or yields the member, so every section is worked hard.
        const P = p * Math.min((Math.PI ** 2 * E * g.iyIn4) / L ** 2, (G * g.jIn4 + (Math.PI ** 2 * E * g.cwIn6) / L ** 2) / g.roIn ** 2, 50 * g.areaIn2);
        const q = (b * 50 * g.sxIn3 * 8) / L ** 2;
        const qx = (lat * y * 50 * (g.iyIn4 / (s.flangeIn - g.centroidIn)) * 8) / L ** 2;
        const ours = twistDemand(s, { alpha: 1, axial: P, moment: (q * L ** 2) / 8, perIn: q, offsetIn: e - g.mIn, weakMoment: (Math.abs(qx) * L ** 2) / 8, weakSpanIn: L, lxIn: L, lyIn: L, ltIn: L });
        if (!ours) continue; // Past buckling by the check's own bound: refused, so there is nothing to compare.
        const theirs = vlasov(d, { P, q, e, qx, L, side, h: s.depthIn / 2 });
        cases++;
        for (const [mine, exact] of [[ours.bimoment, theirs.bimoment], [ours.weak, theirs.weak], [ours.strong, theirs.strong], [ours.twistRad, theirs.twist]] as const) {
          tightest = Math.min(tightest, mine / exact);
          if (mine < exact * 0.995) throw new Error(`${d} L ${L} P ${p} b ${b} y ${y} e ${e} side ${side} lat ${lat}: ${JSON.stringify({ ours, theirs })}`);
        }
      }
    }
    expect(cases).toBeGreaterThan(300);
    expect(tightest).toBeLessThan(1.1);
  });
});

const stud = (more: Partial<CfsMemberInput> = {}) => {
  const r = checkCfsMember(cfsMemberSchema.parse({
    designation: "600S162-54", fyKsi: 50, fuKsi: 65, materialSource: S, method: "ASD", lengthFt: 9, lyIn: 48, ltIn: 48, bracingSource: S,
    axialLb: 1500, uniformPlf: 20, combination: "D + 0.6W", loadSource: S, twist: { offsetIn: 0.8, source: S }, ...more,
  }));
  if ("refused" in r) throw new Error(r.refused);
  return r;
};
const at = (r: ReturnType<typeof stud>, key: string): CfsCheck => { const c = r.checks.find((x) => x.key === key); if (!c) throw new Error(key); return c; };
const combined = { offsetIn: 0.8, source: S, combined: { source: S } };

describe("the member check", () => {
  it("still refuses twist with other loads until the engineer asks for the analysis", () => {
    expect(at(stud(), "twist")).toMatchObject({ status: "unsupported", clause: "H4" });
  });

  it("adds the four shares, and says the analysis is not in the standard", () => {
    const c = at(stud({ twist: combined }), "twist");
    expect(c).toMatchObject({ status: "ok", clause: "A1.2(c)", capacity: 1 });
    expect(c.how).toMatch(/not a provision of S100/);
    // More than the same loads without twist, as the interaction of Section H1.2 has them.
    expect(c.ratio!).toBeGreaterThan(at(stud({ twist: combined }), "axial_bending").ratio!);
    // A stocky section loses almost nothing to buckling plates.
    const thick = shape("350S162-97");
    const b = bimomentStrength(thick, { fyKsi: 33, fuKsi: 45 });
    if (!b.ok) throw new Error(b.reason);
    expect(b.kept).toBeGreaterThan(0.9);
  });

  it("covers bending both ways, grows with every load, and says when the member is past buckling", () => {
    const both = { uniformPlf: 4, spanIn: 48, compresses: "web" as const, source: S };
    const ratio = (more: Partial<CfsMemberInput>) => at(stud({ twist: combined, ...more }), "twist").ratio!;
    const base = ratio({ weakAxis: both });
    expect(base).toBeGreaterThan(ratio({}));
    expect(ratio({ weakAxis: both, axialLb: 2500 })).toBeGreaterThan(base);
    expect(ratio({ weakAxis: both, uniformPlf: 30 })).toBeGreaterThan(base);
    expect(ratio({ weakAxis: both, ltIn: 60 })).toBeGreaterThan(base);
    expect(at(stud({ twist: combined, axialLb: 0, weakAxis: both }), "twist").status).toBe("ok");
    expect(at(stud({ twist: combined, axialLb: 40_000 }), "twist")).toMatchObject({ status: "over" });
  });

  it("does not cover twist with tension", () => {
    expect(at(stud({ twist: combined, axialLb: -500, netAreaIn2: 0.4 }), "twist")).toMatchObject({ status: "unsupported" });
  });
});
