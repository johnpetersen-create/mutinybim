// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./line-lengths.bimscript.js", import.meta.url), "utf8");
const shim = source.replace('import { defineScript, routes } from "@permitzip/bim-script";',
  'const defineScript = x => x, routes = { reviewSelection: (ctx, spec) => ctx.review(spec) };');
const script = (await import("data:text/javascript," + encodeURIComponent(shim))).default;
const ref = (elementId, port) => ({ elementId, port });

const xyz = (x, y, z = 0) => ({ x, y, z });

function route() {
  const segment = (id, length, start, end) => ({
    id, kind: "run_segment", systemId: "sys", domain: "pipe", links: { start, end }, branches: [], axisLength: { value: length, unit: "m" },
  });
  const turn = (id, angle, a, b) => ({
    id, kind: "run_fitting", systemId: "sys", fittingType: "elbow", turnDegrees: angle,
    ports: [{ id: "a", link: a }, { id: "b", link: b }],
  });
  const placed = (segment, start, end) => ({ ...segment, levelId: "ground", start, end });
  const diagonal = 4060 / Math.SQRT2;
  return {
    ground: { kind: "level", elevationMm: 0 },
    sys: { id: "sys", kind: "mep_system", systemKind: "refrigerant" },
    pump: { kind: "part", links: { source: ref("z", "start") } },
    coil: { kind: "part", links: { load: ref("x", "end") } },
    z: placed(segment("z", 4, ref("pump", "source"), ref("b", "a")), xyz(-4000, 0), xyz(0, 0)),
    b: turn("b", 90, ref("z", "end"), ref("a", "end")),
    a: placed(segment("a", 4, ref("c", "a"), ref("b", "b")), xyz(0, 4000), xyz(0, 0)),
    c: turn("c", 45, ref("a", "start"), ref("x", "start")),
    x: placed(segment("x", 4.06, ref("c", "b"), ref("coil", "load")), xyz(0, 4000), xyz(diagonal, 4000 + diagonal)),
  };
}

function check(elements, values = {}, changes = {}) {
  const reports = [];
  const before = JSON.stringify(elements);
  script.run({
    model: { find: id => elements[id] }, report: (_, value) => reports.push(value),
    review: ({ members, expectedOpen }) => ({
      revision: 12, components: [members], members: members.slice().sort().map(id => elements[id]),
      issues: [], excluded: [], unexpectedOpen: [], expectedOpenNotFound: [], outside: Array(2 - expectedOpen.length), ...changes,
    }),
  }, { first: "z", radiusMm: 100, limitM: 12, fieldBends: true, openStudy: false, uncertaintyMm: 0, ...values });
  assert.equal(reports.length, 1);
  assert.equal(JSON.stringify(elements), before);
  return reports[0];
}

test("follows reciprocal links in either direction and accounts for each turn exactly once", () => {
  const m = route();
  for (const first of ["x", "z"]) {
    const r = check(m, { first });
    assert.equal(r.legs, 3);
    assert.equal(r.bends.length, 2);
    assert.ok(Math.abs(r.developedM - 12.01277673654) < 1e-9);
    assert.equal(r.comparison, "above");
  }
  assert.equal(check(m, { uncertaintyMm: 13 }).comparison, "at or within uncertainty of limit");
  assert.equal(check(m, { limitM: 12.013 }).comparison, "below");
  assert.equal(check(m, { limitM: 0 }).comparison, "no limit supplied");
});

test("measures suction, liquid and discharge lines the same way, and nothing else", () => {
  for (const kind of ["suction", "liquid", "discharge"]) {
    const m = route();
    m.sys.systemKind = "mechanical.refrigerant_" + kind;
    assert.equal(check(m).status, "design estimate");
  }
  for (const kind of ["mechanical.steam_supply", "mechanical.refrigerant_other"]) {
    const m = route();
    m.sys.systemKind = kind;
    assert.equal(check(m).reason, "Select a refrigerant line.");
  }
});

test("a short shared leg cannot absorb the setbacks of both turns", () => {
  const m = route();
  m.a.axisLength.value = 0.130;
  assert.match(check(m).reason, /overlap/);
  m.a.axisLength.value = 0.142;
  assert.equal(check(m).status, "design estimate");
});

test("withholds the total on ambiguous geometry, an unknown radius or an incomplete path", () => {
  for (const change of [
    m => { delete m.b; }, m => { m.z.links.end.port = "b"; }, m => { delete m.coil.links.load; },
    m => { m.a.branches.push("spur"); }, m => { m.a.flex = true; }, m => { m.c.turnDegrees = null; },
    m => { m.x.systemId = "other"; }, m => { m.b.fittingType = "tee"; }, m => { m.sys.systemKind = "domestic_hot_water"; },
  ]) {
    const m = route();
    change(m);
    assert.equal(check(m).status, "unverified");
  }
  assert.equal(check(route(), { first: "a" }).status, "unverified");
  assert.equal(check(route(), { radiusMm: 0 }).status, "unverified");
  assert.equal(check(route(), { fieldBends: false }).status, "unverified");
  assert.equal(check(route(), {}, { issues: ["mismatch"] }).status, "unverified");
  assert.equal(check(route(), {}, { components: [[], []] }).status, "unverified");
});

test("only an explicit study can leave an end open", () => {
  const m = route();
  delete m.z.links.start;
  assert.equal(check(m).status, "unverified");
  assert.equal(check(m, { openStudy: true }).ends[0].open, true);
});

test("uses the turn between the traversed axes when a nominal 90 degree elbow is slightly skew", () => {
  const m = route();
  delete m.c;
  delete m.x;
  m.a.links.start = ref("coil", "load");
  m.coil.links.load = ref("a", "start");
  m.a.start = xyz(60, 4000);
  m.a.axisLength.value = Math.hypot(0.06, 4);
  // For this right triangle tan(theta/2) = opposite / (hypotenuse + adjacent).
  const theta = Math.acos(0.06 / m.a.axisLength.value);
  const setback = 0.1 * 4 / (m.a.axisLength.value + 0.06);
  const expected = 4 + m.a.axisLength.value - 2 * setback + 0.1 * theta;
  for (const first of ["z", "a"]) {
    const r = check(m, { first, limitM: 7.958 });
    assert.equal(r.comparison, "above");
    assert.ok(Math.abs(r.developedM - expected) < 1e-9);
    assert.equal(r.bends[0].nominalDegrees, 90);
    assert.ok(Math.abs(r.bends[0].angle - theta * 180 / Math.PI) < 1e-9);
  }
});

test("accounts for a rise in 3D and only deducts at a common corner across levels", () => {
  const m = route();
  delete m.c;
  delete m.x;
  m.a.links.start = ref("coil", "load");
  m.coil.links.load = ref("a", "start");
  m.z.start.z = -100;
  m.z.axisLength.value = Math.hypot(4, 0.1);
  m.upper = { kind: "level", elevationMm: 3000 };
  m.a.levelId = "upper";
  m.a.end = xyz(0, 0, -3000);
  m.a.start = xyz(0, 0, 1000);
  const angle = 90 - Math.atan(1 / 40) * 180 / Math.PI;
  for (const first of ["a", "z"]) assert.ok(Math.abs(check(m, { first }).bends[0].angle - angle) < 1e-9);
  m.upper.elevationMm += 1;
  assert.equal(check(m).status, "unverified");
});
