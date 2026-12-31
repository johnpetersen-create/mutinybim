// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installedFirstPartyPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import type { Beam, BimElement, ModelState, Slab, Vec2 } from "@permitzip/bim-kernel/types";
import { to } from "@permitzip/bim-units";
import { structuralLoadPath } from "../src";
import { deckOverhangs, deckSpans } from "../src/deck-check";
import { tributaryStrips } from "../src/tributary";
import { FT, twoBayFrame } from "./two-bay-frame";

/** The two-bay roof (beams at 0, 25 and 50 ft, the deck spanning between them), with some beams taken out or changed. */
function roof(without: readonly string[], change: (elements: Record<string, BimElement>) => void = () => {}): ModelState {
  const model = twoBayFrame();
  const elements: Record<string, BimElement> = { ...model.elements };
  for (const id of [...without, "RTU-1"]) delete elements[id];
  change(elements);
  return { ...model, elements };
}
/** What the load path says of deck edges, and each beam's live load, plf. */
function read(model: ModelState) {
  const path = withPackSet(PackSet.create(installedFirstPartyPacks()), () => structuralLoadPath(model));
  return {
    said: path.problems.filter((p) => p.includes("no beam under")),
    live: Object.fromEntries(path.beams.map((b) => [b.id, Math.round(to(b.uniformLive, "plf"))])),
  };
}
const beamTo = (elements: Record<string, BimElement>, id: string, start: Vec2, end: Vec2) => {
  const beam = elements[id] as Beam;
  if (beam.placement?.kind !== "line") throw new Error("expected a placed beam");
  elements[id] = { ...beam, start, end, placement: { ...beam.placement, start, end } };
};
const at = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });

it("says nothing when a beam holds each edge", () => {
  expect(read(roof([])).said).toEqual([]);
});

it("names the edge nothing in the load path holds, where the last beam takes that whole bay", () => {
  const between = read(roof(["B3"], (els) => {
    const deck = els["DECK-1"] as Slab, outline = [at(0, 0), at(30, 0), at(30, 25), at(0, 25)];
    if (deck.placement?.kind !== "area") throw new Error("expected a placed deck");
    els["DECK-1"] = { ...deck, outline, placement: { ...deck.placement, outline } };
  }));
  expect(between.said).toEqual([]);
  const past = read(roof(["B3"]));
  expect(past.said).toEqual([
    "DECK-1 runs 25'-0\" past B2 with no beam under that edge, so B2 is given all of that part's load. If a wall or another support holds the edge, B2's real load is less.",
  ]);
  // Half its own bay, then the whole of the next one.
  expect(past.live.B2).toBe((between.live.B2 ?? 0) * 3);
});

it("names both edges of a deck on one beam", () => {
  expect(read(roof(["B1", "B3"])).said).toEqual([expect.stringContaining("runs 25'-0\" past B2"), expect.stringContaining("runs 25'-0\" past B2")]);
});

it("leaves a cantilever up to half the next bay alone, and names a longer one", () => {
  const moved = (y: number) => read(roof([], (els) => beamTo(els, "B3", at(0, y), at(30, y)))).said;
  expect(moved(42)).toEqual([]);
  expect(moved(40)).toEqual([expect.stringContaining("runs 10'-0\" past B3")]);
  // One beam has no next bay to balance it.
  const one = (y: number) => read(roof(["B2", "B3"], (els) => beamTo(els, "B1", at(0, y), at(30, y)))).said.map((s) => s.split(" past")[0]);
  expect(one(49.5)).toEqual(["DECK-1 runs 49'-6\""]);
});

it("names an edge only part of which has a beam", () => {
  expect(read(roof([], (els) => beamTo(els, "B3", at(0, 50), at(15, 50)))).said).toEqual([expect.stringContaining("runs 25'-0\" past B2")]);
  // A beam that stops a little short of the deck's side still holds its edge.
  expect(read(roof([], (els) => beamTo(els, "B3", at(0.5, 50), at(29.5, 50)))).said).toEqual([]);
});

it("names a strip that no beam crosses, whose load goes to none", () => {
  const cut = (to: number) => read(roof([], (els) => { for (const [id, y] of [["B1", 0], ["B2", 25], ["B3", 50]] as const) beamTo(els, id, at(0, y), at(to, y)); })).said;
  expect(cut(15)).toEqual(["DECK-1 has no beam under a strip of it 15'-0\" wide, and none in line with it, so no beam is given that load. Check what holds it."]);
  // An edge detail isn't a strip, and a deck with no beams at all may stand on walls.
  expect(cut(29.5)).toEqual([]);
  expect(read(roof(["B1", "B2", "B3"])).said).toEqual([]);
});

it("reads a beam cut short of the deck's side the same whichever way the deck spans", () => {
  const spans = (turn: (p: Vec2) => Vec2, spanDirectionDeg: number) => deckSpans(
    { outline: [at(0, 0), at(30, 0), at(30, 50), at(0, 50)].map(turn), spanDirectionDeg },
    [0, 25, 50].map((y) => ({ start: turn(at(y === 50 ? 0.5 : 0, y)), end: turn(at(y === 50 ? 29.5 : 30, y)) })),
  );
  for (const read of [spans((p) => p, 90), spans(({ x, y }) => ({ x: y, y: x }), 0)]) {
    expect(read.unsupported).toBe(false);
    expect(read.overhangMm).toBeCloseTo(0, 6);
    expect(read.spanMm).toBeCloseTo(25 * FT, 6);
  }
});

/** The two-bay deck redrawn, with its beams changed. */
const redrawn = (outline: Vec2[], change: (elements: Record<string, BimElement>) => void = () => {}, without: readonly string[] = []) => read(roof(without, (els) => {
  const deck = els["DECK-1"] as Slab;
  if (deck.placement?.kind !== "area") throw new Error("expected a placed deck");
  els["DECK-1"] = { ...deck, outline, placement: { ...deck.placement, outline } };
  change(els);
})).said;
/** The right half stops at B2; the left half goes on to B3. */
const STEPPED = [at(0, 0), at(30, 0), at(30, 25), at(15, 25), at(15, 50), at(0, 50)];

it("reads a stepped deck's edge where it is drawn", () => {
  const half = (to: number) => (els: Record<string, BimElement>) => beamTo(els, "B3", at(0, 50), at(to, 50));
  expect(redrawn(STEPPED, half(15))).toEqual([]);
  // A beam cut a little short of the step's side holds its edge, as at the deck's own side.
  expect(redrawn(STEPPED, half(14.5))).toEqual([]);
  // The part that does go on past B2 is still named.
  expect(redrawn(STEPPED, half(7))).toEqual([expect.stringContaining("runs 25'-0\" past B2 with no beam under")]);
  expect(redrawn(STEPPED, undefined, ["B3"])).toEqual([expect.stringContaining("runs 25'-0\" past B2 with no beam under")]);
});

it("finds a notch in the near edge too", () => {
  // The right half starts at B2, so only the left half reaches back to B1.
  const notched = [at(0, 0), at(15, 0), at(15, 25), at(30, 25), at(30, 50), at(0, 50)];
  expect(redrawn(notched, (els) => beamTo(els, "B1", at(0, 0), at(15, 0)))).toEqual([]);
  expect(redrawn(notched, undefined, ["B1"])).toEqual([expect.stringContaining("runs 25'-0\" past B2")]);
});

it("doesn't claim an edge at an angle has no beam, because it can't read one there", () => {
  const model = roof(["B3"], (els) => {
    const deck = els["DECK-1"] as Slab, outline = [at(0, 0), at(30, 0), at(30, 25), at(0, 50)];
    if (deck.placement?.kind !== "area") throw new Error("expected a placed deck");
    els["DECK-1"] = { ...deck, outline, placement: { ...deck.placement, outline } };
  });
  expect(read(model).said).toEqual([]);
  const path = withPackSet(PackSet.create(installedFirstPartyPacks()), () => structuralLoadPath(model));
  expect(path.problems.filter((p) => p.includes("square to its span"))).toEqual([
    "DECK-1 runs 25'-0\" past B2 to an edge that isn't square to its span. A beam along that edge isn't read, so B2 is given all of that part's load. Check what holds it.",
  ]);
});

it("reads each arm of a C-shaped deck on its own", () => {
  const arms = (depth: number) => [at(0, 0), at(30, 0), at(30, depth), at(10, depth), at(10, 50 - depth), at(30, 50 - depth), at(30, 50), at(0, 50)];
  expect(redrawn(arms(15))).toEqual([expect.stringContaining("runs 15'-0\" past B3"), expect.stringContaining("runs 15'-0\" past B1")]);
  // The opening is still there, but each arm ends within an edge detail of its beam.
  expect(redrawn(arms(1))).toEqual([]);
  // No beam at all under the far arm. The one across the opening doesn't hold it.
  expect(redrawn(arms(15), undefined, ["B3"])).toEqual(expect.arrayContaining([expect.stringMatching(/^Part of DECK-1 has no beam under it, so its load is given to beams beyond it, such as B2\./)]));
});

it("doesn't count a beam past an angled edge as under the deck", () => {
  const outline = [at(0, 0), at(50, 0), at(0, 30)];
  const beam = (id: string, x: number, from: number, to: number) => ({ id, start: at(x, from), end: at(x, to) });
  const found = deckOverhangs({ outline, spanDirectionDeg: 0 }, [beam("real", 0, 0, 20), beam("outside1", 17, 20, 30), beam("outside2", 50, 20, 30)]);
  expect(found.filter((r) => r.bare)).toHaveLength(1);
  // Under the deck as far as its angled edge, and no further.
  const crossing = deckOverhangs({ outline, spanDirectionDeg: 0 }, [beam("edge", 0, 0, 30), beam("runs out", 25, 0, 30)]);
  expect(crossing.some((r) => r.bare)).toBe(false);
  expect(crossing.find((r) => r.beamIds.includes("edge"))).toMatchObject({ square: false, pastMm: expect.closeTo(25 * 304.8, -1) });
});

it("keeps the 200 mm internal gap at a redundant vertex and a step elsewhere", () => {
  const mm = (x: number, y: number) => ({ x, y });
  const supports = [0, 10000].flatMap((x) => [
    { id: "a" + x, start: mm(x, 0), end: mm(x, 4800) },
    { id: "b" + x, start: mm(x, 5000), end: mm(x, 10000) },
  ]);
  for (const step of [0, 1000]) {
    const outline = [mm(0, 0), mm(10000, 0), mm(10000, 5000), ...(step ? [mm(10000 - step, 5000)] : []), mm(10000 - step, 10000), mm(0, 10000)];
    for (const ring of [outline, [...outline].reverse()]) {
      const deck = { outline: ring, spanDirectionDeg: 0 };
      expect(deckSpans(deck, supports).unsupported).toBe(true);
      expect(deckOverhangs(deck, supports)).toContainEqual({ beamIds: [], pastMm: 200, square: true, bare: true });
    }
  }
});

it("reports the beam grid split past the local edge of a stepped deck", () => {
  const outline = [at(0, 0), at(30, 0), { x: 30 * FT, y: 4000 }, { x: 15 * FT, y: 4000 }, { x: 15 * FT, y: 6000 }, { x: 0, y: 6000 }];
  const start = { x: 0, y: 6000 }, end = { x: 30 * FT, y: 6000 };
  const zones = tributaryStrips({ id: "DECK-1", spanDirectionDeg: 90, outline }, [
    { id: "B1", start: at(0, 0), end: at(30, 0) }, { id: "B2", start, end },
  ]);
  for (const id of ["B1", "B2"]) {
    const strip = zones.get(id);
    if (!strip) throw new Error("expected a tributary strip");
    expect(to(strip.width, "mm")).toBeCloseTo(3000, 6);
  }
  const said = redrawn(outline, (els) => beamTo(els, "B2", start, end), ["B3"]);
  expect(said).toEqual([expect.stringContaining("past B1 with no beam under that edge. The tributary strips follow the full beam grid")]);
  expect(said.join(" ")).not.toContain("given all");
});
