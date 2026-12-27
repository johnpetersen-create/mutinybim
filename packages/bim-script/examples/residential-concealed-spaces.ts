// SPDX-License-Identifier: Apache-2.0
/**
 * Concealed spaces the model doesn't draw, by IRC 2021 R302.11
 * (structural.fireBlocking with spaces): a soffit, a stair's stringers, a
 * chimney, a chase, and the line between two dwelling units. Also the closet
 * under the stair (R302.7), and a listed assembly supplied for a rated chase.
 *
 * 1. The IRC Code of Record. A model with none gets a SAMPLE IRC 2021 record.
 * 2. A 24 ft x 16 ft two-family house: two framed walls, a framed floor with a
 *    28 in. opening and another 24 in. one, a stair and a framed roof.
 * 3. The spaces stated, with no decision yet: what the set asks.
 * 4. Decisions: blocks behind the soffit, material over the chase, a note at
 *    each cornice. The stringer blocks join the cut list. The chimney takes
 *    sheet steel, never lumber.
 * 5. The chimney drawn 26 in. square, not 24: the framing is then 1 in. away
 *    where R1003.18 asks for 2. It is reported, and nothing is moved.
 *
 * 6. The closet under the stair: its door is in the model, so the set asks what
 *    lines it. 1/2 in. gypsum board on the wrong side doesn't answer; on the
 *    enclosed side of its walls and the stair's underside it does.
 * 7. The chase stated as a 1 hour shaft. A note never settles it. A listed
 *    assembly does, once its design, hours and limits fit what is drawn. The
 *    SAMPLE listing here is made up and names no real design. Its construction
 *    is one of its limits: a listing silent on it, or edited since it was
 *    compared, settles nothing.
 * 8. What closes the closet in: read from its walls, with each gap over 1/2 in.
 *    Outlined 2 ft past the wall at its low end, the open sides are named with
 *    their lengths and nothing passes. A lining with a grille cut
 *    in it, stopping 4 ft up, or with screws further apart than its stated
 *    specification, says what is bare or wrong.
 * 9. A masonry fireplace beside the framing: 4 in. at its back, 2 in. elsewhere.
 *
 * Fireblocking, draftstopping, a chimney's noncombustible closure, the lining
 * under a stair and a rated shaft are five different things here. No rating is
 * worked out: hours come only from a listing that is supplied.
 *
 * Run it: `npm run example -- residential-concealed-spaces`.
 */
import { building, defineScript, structural, units, type FireBlockingSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const SAMPLE = "SAMPLE: stated by the engineer for this example";
const [X0, Y0] = [1560, -420];
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(Y0 + y) });
const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
/** A square of this many inches about a point. */
const square = (x: number, y: number, sideIn: number) => box(x - sideIn / 24, y - sideIn / 24, x + sideIn / 24, y + sideIn / 24);

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "ceiling", "architecture.roof", "architecture.stair", "component", "part", "determination"] },
  parameters: {},
  notes: { publicNote: "Close the concealed spaces a small wood house's model doesn't draw, by IRC 2021 R302.11: a soffit, stair stringers, a chimney, a chase and two cornices, on SAMPLE statements." },
  run(ctx) {
    const isIrc = (d: unknown) => typeof d === "object" && d !== null && "determination" in d && (d.determination as { readonly key?: unknown }).key === "code_of_record.structural.irc";
    if (!ctx.model.ofKind("determination").some(isIrc)) {
      ctx.edit({
        type: "record_determination", determinationId: "det-code-structural-irc-sample", subject: { kind: "model" }, key: "code_of_record.structural.irc",
        title: "Structural Code of Record: IRC 2021 (SAMPLE)", value: "IRC 2021",
        inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "SAMPLE record for the concealed space example; replace with the project's adoption record" }],
        reasoning: "SAMPLE record so the example runs on a model with no IRC Code of Record. Not an adoption finding.",
        decidedBy: "Example script", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "low",
      });
    }
    const l1 = building.level(ctx, { name: "CS Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "CS Level 2", elevation: ft(9) });
    const wall = (y: number) => building.wall(ctx, { level: l1, from: at(0, y), to: at(24, y), thickness: inch(5.5), height: inch(98) });
    const [south, north] = [wall(0), wall(16)];
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: box(0, 0, 24, 16), holes: [square(16, 8, 28), square(20.5, 8, 24)] });
    const floor = structural.frameFloor(ctx, { floor: deck, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [south, north], headerPlies: 2, trimmerPlies: 2 });
    const studs = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;
    const walls = [south, north].map((w) => structural.frameWall(ctx, { wall: w, ...studs }));
    const stair = building.stair(ctx, { level: l1, from: at(2, 11), to: at(12, 11), width: ft(3) });
    // Under the stair's high end: a wall along each side, one across each end, and a door in.
    const closetWall = (from: [number, number], to: [number, number], heightFt = 8) => building.wall(ctx, { level: l1, from: at(...from), to: at(...to), thickness: inch(4.5), height: ft(heightFt) });
    const side = closetWall([7, 9.3125], [12, 9.3125]);
    closetWall([12.1875, 9.5], [12.1875, 12.5]);
    closetWall([7, 12.6875], [12, 12.6875]);
    // Its low end's wall reaches the stair, 26 1/2 in. up there.
    closetWall([6.8125, 9.5], [6.8125, 12.5], 26.5 / 12);
    building.door(ctx, { wall: side, along: ft(3.5), width: ft(2), height: ft(4), mark: "CS1" });
    const top = building.roof(ctx, { level: l2, points: [at(0, -1), at(24, -1), at(24, 17), at(0, 17)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(12) });
    const roof = structural.frameRoof(ctx, { roof: top, rafterSize: "2x8", spacing: inch(16), supports: [south, north], ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), inch(285)], postSize: "6x6", postBase: ft(9) } });

    const spaces = (chimneyIn: number): NonNullable<FireBlockingSpec["spaces"]> => [
      { kind: "soffit", id: "K1", level: l1, what: "soffit", outline: box(2, 0.23, 10, 2.23), underside: ft(7), source: SAMPLE },
      { kind: "stringers", stair, count: 3, size: "2x12", underside: "closed", source: SAMPLE },
      {
        kind: "chimney", id: "CH1", level: l1, build: "masonry", stands: "interior", outline: square(16, 8, chimneyIn), top: ft(9.1), source: SAMPLE,
        closure: { material: "26 gauge sheet steel", noncombustible: true, fastened: true, support: "metal_strips", source: SAMPLE },
      },
      { kind: "chase", id: "V1", level: l1, outline: square(20.5, 8, 24), top: ft(9.1), source: SAMPLE },
      { kind: "unit_separation", from: at(12, -3), to: at(12, 19), source: SAMPLE },
    ];
    // Lined on the side stated, or with nothing stated yet.
    type Lining = NonNullable<Extract<NonNullable<FireBlockingSpec["spaces"]>[number], { kind: "under_stair" }>["linings"]>[number];
    const underStair = (sideLined?: "enclosed" | "outer", lining: Partial<Lining> = {}, closetFrom = 7): NonNullable<FireBlockingSpec["spaces"]>[number] => ({
      kind: "under_stair", stair, space: "accessed", outline: box(closetFrom, 9.5, 12, 12.5), source: SAMPLE,
      linings: sideLined ? [{ covers: ["walls", "underside"], material: "gypsum_board", thicknessIn: 0.5, side: sideLined, source: SAMPLE, ...lining }] : [],
    });
    const base = { framing: [...walls, floor, roof], dwelling: { kind: "two_family", source: SAMPLE }, material: { kind: "lumber_2x", source: SAMPLE }, amendments: { text: "none", source: SAMPLE } } satisfies FireBlockingSpec;
    const id = structural.fireBlocking(ctx, { ...base, spaces: [...spaces(24), underStair()] });
    const asked = structural.fireBlockingOf(ctx, id);
    const openPlaces = asked.places.filter((p) => p.status === "input" && p.kind !== "under_stair" && p.kind !== "under_stair_enclosure");
    ctx.report("3. What the set asks", openPlaces.map((p) => ({ at: p.at, section: p.section, closedBy: p.closure, text: p.text })));

    const decisions = openPlaces.map((p) => p.kind === "cornice"
      ? { at: p.at, do: "noted" as const, note: "2x blocking in the cornice on the units' line", source: SAMPLE }
      : { at: p.at, do: "block" as const, source: SAMPLE });
    const state = (chimneyIn: number, more: { readonly lined?: "enclosed" | "outer"; readonly hour?: boolean; readonly lining?: Partial<Lining>; readonly closetFrom?: number; readonly more?: FireBlockingSpec["spaces"]; readonly assemblies?: FireBlockingSpec["assemblies"] } = {}) => {
      const stated = spaces(chimneyIn).map((s) => (s.kind === "chase" && more.hour ? { ...s, rating: { text: "1 hour", source: SAMPLE } } : s));
      structural.fireBlocking(ctx, { ...base, spaces: [...stated, underStair(more.lined ?? "enclosed", more.lining, more.closetFrom), ...(more.more ?? [])], decisions, ...(more.assemblies ? { assemblies: more.assemblies } : {}), id });
      return structural.fireBlockingOf(ctx, id);
    };
    const inches = (m: { readonly value: number }) => `${Math.round((m.value / 0.0254) * 100) / 100} in`;
    const done = state(24);
    ctx.report("4. Decided", {
      complete: done.complete, places: done.places.map((p) => `${p.section} ${p.closure} ${p.status}: ${p.text}`),
      cutList: done.cutList.map((c) => `${c.count} ${c.size} at ${inches(c.length)}`),
      chimney: done.chimneyRings.map((c) => ({ squareInches: Math.round(c.area.value / 0.0254 ** 2), material: c.material })),
    });
    ctx.report("5. A 26 in. chimney in the same opening", state(26).findings.filter((f) => f.severity !== "info").map((f) => f.message));
    const under = (s: ReturnType<typeof state>) => s.places.filter((p) => p.kind === "under_stair").map((p) => `${p.section} ${p.status}: ${p.text}`);
    const lined = state(24);
    ctx.report("6. The closet under the stair", { asked: under(asked), outerSide: under(state(24, { lined: "outer" })), enclosedSide: under(lined), faces: lined.underStairs });
    const chase = done.places.find((p) => p.kind === "chase");
    if (!chase) throw new Error("The set reads no chase.");
    const listing = (hours: number, built?: string): NonNullable<FireBlockingSpec["assemblies"]> => [{
      id: "SAMPLE-SHAFT", kind: "shaft", covers: [chase.at], design: "SAMPLE DESIGN 000", document: "SAMPLE listing, not a real one", standard: "UL 263", hours,
      permits: { host: "wall_or_floor", ...(built ? { constructions: [built] } : {}) }, ...(built ? { built: { construction: built } } : {}), limits: "SAMPLE limits", // Each listing is compared for itself. One comparison kept for a changed listing reads as out of date.
      matched: { text: `SAMPLE comparison with this shaft, ${hours} h, ${built ?? "no construction"}`, source: SAMPLE }, source: SAMPLE,
    }];
    const rated = (assemblies?: FireBlockingSpec["assemblies"]) => {
      const r = state(24, { hour: true, ...(assemblies ? { assemblies } : {}) });
      return [...r.places.filter((p) => p.kind === "chase").map((p) => p.status), ...r.findings.filter((f) => f.code === "input-chase").map((f) => f.message)];
    };
    ctx.report("7. The chase as a 1 hour shaft", { noted: rated(), shortListing: rated(listing(0.5, "2x4 studs")), silentOnConstruction: rated(listing(1)), listingThatFits: rated(listing(1, "2x4 studs")), editedSince: rated(listing(1, "2x4 studs").map((a) => ({ ...a, limits: "SAMPLE limits, edited" }))) });
    const enclosure = (r: ReturnType<typeof state>) => ({ enclosed: r.underStairs[0]?.enclosed, gaps: r.underStairs[0]?.gaps.map((g) => ({ kind: g.kind, side: g.side, short: inches(g.missing), length: inches(g.length) })) });
    const problems = (lining: Partial<Lining>) => state(24, { lining }).underStairs[0]?.surfaces.flatMap((c) => (c.problem ? [`${c.surface}: ${c.problem}`] : []));
    ctx.report("8. What closes the closet in, and what is wrong with a lining", {
      asDrawn: enclosure(state(24)), outlinedPastItsWalls: enclosure(state(24, { closetFrom: 5 })),
      grille: problems({ holes: [{ at: "walls", what: "return grille", width: inch(14), height: inch(20) }] }),
      stopsAt4ft: problems({ top: ft(4) }),
      screws: problems({ attachment: { fastener: "screw", spacingIn: 16, source: SAMPLE }, specification: { text: "SAMPLE specification", fastener: "screw", maxSpacingIn: 12, source: SAMPLE } }),
    });
    const hearth = (backIn: number) => state(24, { more: [{ kind: "fireplace", id: "F1", level: l1, build: "masonry", outline: box(20.5 - 10 / 12, 8 - 10 / 12, 20.5 + 10 / 12, 9 - backIn / 12), back: at(20.5, 9 - backIn / 12), top: ft(9.1), source: SAMPLE }] }).places.filter((p) => p.kind === "fireplace").map((p) => `${p.section} ${p.status}: ${p.text}`);
    ctx.report("9. A masonry fireplace", { back4in: hearth(4), back3in: hearth(3) });
    state(24);
    ctx.label("Concealed spaces by IRC 2021 R302.11. SAMPLE statements, not for construction.");
  },
});
