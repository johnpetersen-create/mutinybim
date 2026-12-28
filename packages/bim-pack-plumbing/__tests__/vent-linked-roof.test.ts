/**
 * @jest-environment node
 *
 * A vent outlet is read against a linked model's roof like one of ours. Where the roof's faces were read, its height at
 * the outlet decides. Where only its bounds were, the highest point of the whole roof says nothing about the eave, so
 * the vent is a warning to check by hand, never an error. With no roof found, the message says what wasn't read.
 *
 * Fails on the old code: the roof check read only this model's roofs, so a vent under a linked roof drew
 * "No roof is modeled", and one that ended below it was never an error.
 */
import { type Command, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, findingId, linkedIndexesFromSources, type Finding, type LinkedGap, type LintConfig } from "@permitzip/bim-lint";
import { analyzeVentLayout, plumbingRules } from "../src";
import { FT, IN, PVC, VENT, VentBuilding, aavType } from "./issue-1128-fixtures";
import { ROOF_THICKNESS, lavWithVent, roof, trunk } from "./vent-roof-scene";

const RULE = "vent-roof-terminal";
const REVIEW = "vent-roof-review";
type Point = readonly [number, number, number];

/** A linked roof made of a flat or sloped quad, its corners in order. `faces: false`: the host sent only its bounds. */
function linkedRoof(corners: readonly [Point, Point, Point, Point], opts: { readonly faces?: boolean; readonly id?: string; readonly name?: string; readonly kind?: string } = {}): LinkedSurfaceElement {
  const [a, b, c, d] = corners;
  const range = (i: 0 | 1 | 2) => corners.map((p) => p[i]);
  return {
    globalId: opts.id ?? "roof-guid", name: opts.name ?? "Main roof", kind: opts.kind ?? "roof", ifcClass: "IFCROOF",
    box: [Math.min(...range(0)), Math.min(...range(1)), Math.min(...range(2)), Math.max(...range(0)), Math.max(...range(1)), Math.max(...range(2))],
    ...(opts.faces === false ? {} : { trianglesMm: [...a, ...b, ...c, ...a, ...c, ...d] }),
  };
}
/** Over both vents (x 5 ft and 15 ft, y -6 ft), its top at `west` on the west side and `east` on the east. */
const over = (west: number, east = west, opts?: Parameters<typeof linkedRoof>[1]) =>
  linkedRoof([[0, -9 * FT, west], [20 * FT, -9 * FT, east], [20 * FT, -3 * FT, east], [0, -3 * FT, west]], opts);
const link = (elements: readonly LinkedSurfaceElement[], extra: Partial<LinkedSurfaceSource> = {}): LinkedSurfaceSource => ({ modelId: "arch-v1", linkId: "arch", label: "Architect", elements, ...extra });

/** One lavatory (or two, 10 ft apart) vented through a declared outlet 9 ft up. */
function vents(count: 1 | 2 = 1, end: "vtr" | "open" = "vtr"): VentBuilding {
  const b = new VentBuilding();
  trunk(b);
  lavWithVent(b, "lav-1", 5 * FT, end);
  if (count === 2) lavWithVent(b, "lav-2", 15 * FT, end);
  return b;
}

function lint(m: ModelState, linked: readonly LinkedSurfaceSource[], opts: { readonly config?: Partial<LintConfig>; readonly linkedGap?: LinkedGap; readonly linkedUnread?: readonly string[] } = {}): Finding[] {
  const e = new LintEngine(plumbingRules);
  e.build(m, linkedIndexesFromSources(linked));
  return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue", ...opts.config }, linkedGap: opts.linkedGap, linkedUnread: opts.linkedUnread }).filter((f) => f.rule === RULE || f.rule === REVIEW);
}
const brief = (hits: readonly Finding[]) => hits.map((f) => [f.rule, f.severity, f.subject, f.elementIds]);

describe("a linked roof whose faces were read", () => {
  it("above the outlet: an error that names the linked roof and points at it", () => {
    const hits = lint(vents().head, [link([over(10 * FT)])]);
    expect(brief(hits)).toEqual([[RULE, "error", "vent_terminal_below_roof", ["lav-1-out"]]]);
    expect(hits[0]?.message).toMatch(/^The vent outlet .+ is 1'-0" below the top of the linked roof over it \(Main roof\), so the vent does not clear the roof$/);
    expect(hits[0]?.linked).toEqual([{ modelId: "arch-v1", globalId: "roof-guid", name: "Main roof", ifcClass: "IFCROOF" }]);
  });

  it("below the outlet: no finding, and no complaint that no roof is modeled", () => {
    expect(lint(vents().head, [link([over(8 * FT)])])).toEqual([]);
  });

  it("sloped: read at each outlet's own point, not at the roof's highest", () => {
    const hits = lint(vents(2).head, [link([over(7 * FT, 11 * FT)])]);
    // 8 ft at the west vent and 10 ft at the east one.
    expect(brief(hits)).toEqual([[RULE, "error", "vent_terminal_below_roof", ["lav-2-out"]]]);
    expect(hits[0]?.message).toContain(`1'-0" below`);
  });

  it("an open vent pipe under it is a warning, as under our own roof", () => {
    const hits = lint(vents(1, "open").head, [link([over(13 * FT)])]);
    expect(hits).toMatchObject([{ rule: REVIEW, subject: "vent_pipe_open_below_roof", severity: "warning" }]);
    expect(hits[0]?.message).toMatch(/ends open 4'-0" below the top of the linked roof over it \(Main roof\)/);
  });

  it("proves an outdoor path for an air admittance valve on the same vent", () => {
    const b = vents();
    b.place("aav-1", "pt-aav", aavType(), { x: 6 * FT, y: -3 * FT }, 7 * FT + 4 * IN);
    b.ok({
      type: "route_run", idPrefix: "aav", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 7 * FT, system: VENT,
      from: { kind: "run_branch", segmentId: "lav-1-v-s2" }, to: { kind: "part", partId: "aav-1", connectorId: "vent_in" }, points: [{ x: 5 * FT, y: -3 * FT }, { x: 6 * FT, y: -3 * FT }],
    } as Command);
    const codes = (linked: readonly LinkedSurfaceSource[]) => analyzeVentLayout(b.head, undefined, linked).findings.map((f) => f.code).filter((c) => c.startsWith("aav_open") || c.startsWith("aav_no"));
    expect(codes([])).toEqual(["aav_open_air_unverified"]);
    expect(codes([link([over(8 * FT)])])).toEqual([]);
    expect(codes([link([over(8 * FT, 10 * FT, { faces: false })])])).toEqual(["aav_open_air_unverified"]);
  });
});

describe("a linked roof known only by its bounds", () => {
  it("is a warning to check by hand, once for all the vents under it, even where the roof is really lower", () => {
    // The west vent clears the eave by a foot, but only the 11 ft high side is known.
    const hits = lint(vents(2).head, [link([over(7 * FT, 11 * FT, { faces: false })])]);
    expect(brief(hits)).toEqual([[REVIEW, "warning", "vent_terminal_linked_roof_by_hand", ["lav-1-out", "lav-2-out"]]]);
    expect(hits[0]?.message).toMatch(/^Check vent outlets .+ and 1 more by hand: only the highest point of the linked roof over them was read, 2'-0" above the lowest \(Main roof\)$/);
    expect(hits[0]?.fix?.hint).toContain("the vent may already clear it");
  });

  it("is cleared by an outlet above its highest point", () => {
    expect(lint(vents().head, [link([over(7 * FT, 8 * FT, { faces: false })])])).toEqual([]);
  });

  it("a long roof name never cuts the height off the message", () => {
    const [hit] = lint(vents(2).head, [link([over(7 * FT, 11 * FT, { faces: false, name: "Structural insulated panel roof assembly type 4B, north wing" })])]);
    expect(hit?.message).toContain(`2'-0" above the lowest (Structural`);
  });
});

describe("our roofs and linked ones together: the highest at the outlet decides", () => {
  const own = (topFt: number) => {
    const b = vents();
    roof(b, "own", 4 * FT, 6 * FT, topFt * FT - ROOF_THICKNESS);
    return b.head;
  };
  it.each([
    ["ours is higher and above the outlet", 10, over(8 * FT), "roof modeled over it"],
    ["the linked one is higher and above the outlet", 8, over(10 * FT), "linked roof over it"],
    ["both are above the outlet, the linked one higher", 10, over(11 * FT), `2'-0" below the top of the linked roof`],
  ])("%s", (_what, topFt, element, words) => {
    const hits = lint(own(topFt), [link([element])]);
    expect(brief(hits)).toEqual([[RULE, "error", "vent_terminal_below_roof", ["lav-1-out"]]]);
    expect(hits[0]?.message).toContain(words);
  });

  it("a bounds-only linked roof above our roof that the vent clears is a warning, not an error", () => {
    expect(lint(own(8), [])).toEqual([]);
    expect(brief(lint(own(8), [link([over(7 * FT, 11 * FT, { faces: false })])]))).toEqual([[REVIEW, "warning", "vent_terminal_linked_roof_by_hand", ["lav-1-out"]]]);
  });

  it("our roof above the outlet stays the error with a bounds-only linked roof higher still", () => {
    const hits = lint(own(10), [link([over(12 * FT, 12 * FT, { faces: false })])]);
    expect(brief(hits)).toEqual([[RULE, "error", "vent_terminal_below_roof", ["lav-1-out"]]]);
    expect(hits[0]?.message).toContain("roof modeled over it");
  });
});

describe("with no roof over the outlet, the message says only what was read", () => {
  const elsewhere = linkedRoof([[40 * FT, 0, 3000], [50 * FT, 0, 3000], [50 * FT, 9 * FT, 3000], [40 * FT, 9 * FT, 3000]]);
  const message = (m: ModelState, linked: readonly LinkedSurfaceSource[], opts?: Parameters<typeof lint>[2]) => {
    const hits = lint(m, linked, opts);
    expect(brief(hits)).toEqual([[REVIEW, "warning", "vent_terminal_roof_unverified", ["lav-1-out"]]]);
    return hits[0]?.message ?? "";
  };
  const PLAIN = /^No roof is modeled over the vent outlet .+, so whether it clears the roof is not checked$/;

  it("no linked model, or one read whole: nothing about links", () => {
    expect(message(vents().head, [])).toMatch(PLAIN);
    expect(message(vents().head, [link([elsewhere])])).toMatch(PLAIN);
    // Nothing is linked, so leaving linked models out says nothing either.
    expect(message(vents().head, [], { config: { include_linked: false } })).toMatch(PLAIN);
  });

  it("a link that is missing, still loading or partly read is said instead", () => {
    const words = /^The roof over vent outlet .+ was not checked: this model has none there, and linked models were not fully read$/;
    expect(message(vents().head, [], { linkedGap: "not_read" })).toMatch(words);
    expect(message(vents().head, [link([elsewhere])], { linkedGap: "not_read" })).toMatch(words);
    // Named where the host says which, beside the ones that were read.
    expect(message(vents().head, [link([elsewhere], { partlyRead: true })])).toMatch(/none there, and linked model "Architect" was not fully read$/);
    expect(message(vents().head, [link([elsewhere])], { linkedUnread: ["Structure"] })).toMatch(/none there, and linked model "Structure" was not fully read$/);
    expect(message(vents().head, [], { linkedGap: "not_read", linkedUnread: ["Structural frame, north and south wings", "Ductwork"] }))
      .toMatch(/none there, and linked model "Structural frame, north and s…" and 1 more were not fully read$/);
  });

  it("linked models left out by the check's settings are said to be left out", () => {
    expect(message(vents().head, [link([over(10 * FT)])], { config: { include_linked: false } })).toMatch(/this model has none there, and linked models are left out of this check$/);
  });

  it("a level that names a linked model nobody read says that, not that the link failed", () => {
    const b = vents();
    const level = b.head.elements["lvl-1"];
    if (level?.kind !== "level") throw new Error("no level");
    const named: ModelState = { ...b.head, elements: { ...b.head.elements, [level.id]: { ...level, linkedStoreys: { arch: "Level 1" } } } };
    expect(message(named, [])).toMatch(/this model has none there, and the linked model its levels name was not read$/);
    expect(message(named, [link([elsewhere])])).toMatch(PLAIN);
  });
});

it("an acceptance of an outlet with no roof read survives the new wording, and one of a linked roof names that roof", () => {
  const [none] = lint(vents().head, []);
  expect(none?.id).toBe(findingId(REVIEW, ["lav-1-out"], [], "vent_terminal_roof_unverified"));
  const [byHand] = lint(vents().head, [link([over(10 * FT, 10 * FT, { faces: false })])]);
  expect(byHand?.id).toContain("linked:roof-guid");
});

it("reads a 50,000-element linked model once, however many vents there are", () => {
  let reads = 0;
  const filler = Array.from({ length: 49_999 }, (_, i): LinkedSurfaceElement => {
    const x = (i % 250) * 1000, y = Math.floor(i / 250) * 1000 - 100_000;
    return {
      globalId: `el-${i}`, name: "Wall", ifcClass: "IFCWALL", box: [x, y, 0, x + 900, y + 200, 3000],
      get kind() { reads += 1; return "wall"; },
    };
  });
  const source = link([over(10 * FT), ...filler]);
  const count = (vented: number) => {
    const b = new VentBuilding();
    trunk(b);
    for (let i = 0; i < vented; i++) lavWithVent(b, `lav-${i + 1}`, (5 + i * 2) * FT, "vtr");
    reads = 0;
    const { findings } = analyzeVentLayout(b.head, undefined, [{ ...source }]);
    expect(findings.filter((f) => f.code === "vent_terminal_below_roof")).toHaveLength(vented);
    return reads;
  };
  expect(count(1)).toBe(49_999);
  expect(count(6)).toBe(49_999);
});
