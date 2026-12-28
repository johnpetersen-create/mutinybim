/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { runInNewContext } from "node:vm";
import { convert, qty } from "@permitzip/bim-units";
import { proveMomentBalance, readMomentBalanceWitness, type MomentBalanceInput } from "../src";

type Band = readonly [number, number];
const angles = (lo: number, hi: number): Band => [qty("angle", lo, "deg"), qty("angle", hi, "deg")];
const base: MomentBalanceInput = {
  deckAngleRad: [0.04, 0.14] as Band, lipAngleRad: [0.82, 0.95] as Band, lipDirection: "up",
  deckLengthM: 1.2, deckComM: 0.55, lipComM: 0.23, payloadOffsetM: 0.72,
  deckWeightN: [1000, 1002], lipWeightN: [420, 422], payloadN: [180, 182],
  preloadNm: [1265, 1268], stiffnessNmPerRad: [100, 130], resistanceNm: [0, 2], limitNm: 0, maxDepth: 5,
};
function verdict(i: MomentBalanceInput) {
  const answer = proveMomentBalance(i);
  if (answer.status !== "checked") throw new Error(answer.reason);
  expect(readMomentBalanceWitness(JSON.parse(JSON.stringify(answer.witness)), i).status).toBe("ok");
  return answer.summary.verdict;
}
// Independent host-math bounding oracle for tests only. All cosines here are positive;
// demand/available are monotone in each uncertain force or spring parameter.
// Subdivide the angles, not the forces. Padding avoids claiming exact boundaries.
function oracle(i: MomentBalanceInput): "clear" | "blocked" | "not_proven" {
  const [q0, q1] = i.deckAngleRad, [l0, l1] = i.lipAngleRad;
  const s = i.lipDirection === "up" ? 1 : -1;
  const exact = (q: number, l: number, k: 0 | 1) => {
    const w = (1-k) as 0 | 1;
    return i.preloadNm[k] - i.stiffnessNmPerRad[w]*q
      - (i.deckComM*i.deckWeightN[w] + i.deckLengthM*i.lipWeightN[w] + i.payloadOffsetM*i.payloadN[w])*Math.cos(q)
      - i.lipComM*i.lipWeightN[w]*Math.cos(q+s*l) - i.resistanceNm[w];
  };
  const cosMax = (a: number,b: number) => a <= 0 && b >= 0 ? 1 : Math.max(Math.cos(a),Math.cos(b));
  function visit(a: number,b: number,c: number,d: number,depth: number): "clear" | "blocked" | "not_proven" {
    const lowLip = s===1 ? a+c : a-d, highLip = s===1 ? b+d : b-c;
    const [hiW, hiL, hiP] = [i.deckWeightN[1], i.lipWeightN[1], i.payloadN[1]];
    const lower = i.preloadNm[0] - i.stiffnessNmPerRad[1]*b
      -(i.deckComM*hiW+i.deckLengthM*hiL+i.payloadOffsetM*hiP)*Math.cos(a)
      -i.lipComM*hiL*cosMax(lowLip,highLip)-i.resistanceNm[1];
    if (lower > i.limitNm + 1e-7) return "clear";
    for (const q of [a,(a+b)/2,b]) for (const l of [c,(c+d)/2,d])
      if (exact(q,l,0) < i.limitNm - 1e-7) return "blocked";
    if (!depth) return "not_proven";
    const m=(a+b)/2,n=(c+d)/2;
    const results = b-a >= d-c ? [visit(a,m,c,d,depth-1),visit(m,b,c,d,depth-1)] : [visit(a,b,c,n,depth-1),visit(a,b,n,d,depth-1)];
    return results.includes("blocked") ? "blocked" : results.every(v=>v==="clear") ? "clear" : "not_proven";
  }
  return visit(q0,q1,l0,l1,12);
}
it("203 donor declarations, both explicit lip directions, independent numeric enclosure", () => {
  let seed = 7;
  const rnd = (a: number,b: number) => { seed = (seed*48271)%2147483647; return a+(b-a)*seed/2147483647; };
  // The original audit consumed eight PRNG draws for each of 60 scissor cases first.
  for (let n=0;n<480;n++) rnd(0,1);
  const cases = [base, {...base,lipAngleRad:[0,0.1] as Band}, {...base,lipAngleRad:[0.55,0.60] as Band,maxDepth:0}];
  for (let n=0;n<200;n++) {
    const w=rnd(1150,1330);
    cases.push({...base,preloadNm:[w,w+3],lipAngleRad:[rnd(0.05,0.5),rnd(0.55,1)] as Band,maxDepth:7});
  }
  const counts: Record<string,number> = {};
  for (const f of cases) for (const lipDirection of ["up","down"] as const) {
    const i={...f,lipDirection};
    const g=verdict(i), o=oracle(i), k=lipDirection+":"+g+" / "+o;
    counts[k]=(counts[k]??0)+1;
    if(g!=="not_proven") expect(g).toBe(o);
  }
  console.log(JSON.stringify(counts));
});
it("downward lip increases the opposed moment at the same positive deck angle", () => {
  const f: MomentBalanceInput={...base,deckAngleRad:angles(30,30),lipAngleRad:angles(30,30),deckLengthM:1,deckComM:0,lipComM:1,payloadOffsetM:0,deckWeightN:[0,0],lipWeightN:[100,100],payloadN:[0,0],preloadNm:[160,160],stiffnessNmPerRad:[0,0],resistanceNm:[0,0]};
  expect(verdict(f)).toBe("clear");
  expect(verdict({...f,lipDirection:"down"})).toBe("blocked");
});
it("stiffness uses radians, weights are forces and limit is N*m", () => {
  const f: MomentBalanceInput={...base,deckAngleRad:angles(60,60),lipAngleRad:angles(0,0),deckWeightN:[0,0],lipWeightN:[0,0],payloadN:[0,0],preloadNm:[110,110],stiffnessNmPerRad:[100,100],resistanceNm:[0,0],limitNm:5};
  expect(verdict(f)).toBe("clear");
  expect(verdict({...f,limitNm:6})).toBe("blocked");
});
it("invalid declarations never become a clear", () => {
  for(const x of [null,{...base,lipDirection:"auto"},{...base,lipAngleRad:angles(10,9)},{...base,deckAngleRad:angles(0,100)},{...base,deckAngleRad:angles(0,40),lipAngleRad:angles(0,40)},{...base,deckWeightN:[-1,2]},{...base,payloadOffsetM:2},{...base,preloadNm:[0,Infinity]},{...base,maxDepth:100},{...base,capacity:100}]) {
    expect(proveMomentBalance(x as MomentBalanceInput).status).toBe("not_proven");
  }
});
it("a valid receipt cannot be replayed against different loads, angle direction, or margin", () => {
  const a=proveMomentBalance(base);
  if(a.status!=="checked") throw new Error(a.reason);
  for(const f of [{...base,lipDirection:"down" as const},{...base,deckWeightN:[1005,1010] as Band},{...base,limitNm:10}]) expect(readMomentBalanceWitness(a.witness,f).status).toBe("rejected");
  const forged=JSON.parse(JSON.stringify(a.witness));
  forged.summary.verdict="blocked";
  expect(readMomentBalanceWitness(forged,base).status).toBe("rejected");
});

it("keeps the spring-only 60 degree refusal through a cross-realm SI round trip", () => {
  const angle = qty("angle", 60, "deg");
  const spring = qty("angular_stiffness", 100, "N.m/rad");
  const input: MomentBalanceInput = {
    ...base, deckAngleRad: [angle, angle], lipAngleRad: [0, 0],
    deckWeightN: [0, 0], lipWeightN: [0, 0], payloadN: [0, 0], preloadNm: [110, 110],
    stiffnessNmPerRad: [spring, spring], resistanceNm: [0, 0], limitNm: 6,
  };
  const foreign = <T>(value: T): T => runInNewContext("JSON.parse(source)", { source: JSON.stringify(value) });
  const answer = proveMomentBalance(foreign(input));
  if (answer.status !== "checked") throw new Error(answer.reason);
  expect(answer.summary.verdict).toBe("blocked");
  const radians = qty("angle", Math.PI / 3, "rad");
  expect(readMomentBalanceWitness(foreign(answer.witness), { ...input, deckAngleRad: [radians, radians] }).status).toBe("ok");
  expect(() => convert(100, "N.m/rad", "N.m")).toThrow();
  // @ts-expect-error Torque and rotational stiffness are different quantities.
  const incorrect: MomentBalanceInput["limitNm"] = spring;
  expect(incorrect).toBe(100);
});

it("does not substitute caller iterator values for the validated angle endpoints", () => {
  const sixty = angles(60, 60);
  const input: MomentBalanceInput = {
    ...base, deckAngleRad: sixty, lipAngleRad: [0, 0], deckWeightN: [0, 0], lipWeightN: [0, 0], payloadN: [0, 0],
    preloadNm: [110, 110], stiffnessNmPerRad: [100, 100], resistanceNm: [0, 0], limitNm: 6,
  };
  const answer = proveMomentBalance(input);
  if (answer.status !== "checked") throw new Error(answer.reason);
  expect(answer.summary.verdict).toBe("blocked");
  const read = jest.fn(() => [0, 0][Symbol.iterator]());
  Object.defineProperty(sixty, Symbol.iterator, { value: read });
  expect(proveMomentBalance(input).status).toBe("not_proven");
  expect(readMomentBalanceWitness(answer.witness, input).status).toBe("rejected");
  expect(read).not.toHaveBeenCalled();
});
