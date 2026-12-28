/**
 * @jest-environment node
 *
 * Phase 5B-2 cross-trade guard. Followed leaders are opt-in: a model whose notes name no reference reads, draws,
 * checks and analyses exactly as before in every trade, and a followed leader in one trade's view changes nothing in
 * another trade's view.
 */
import { analyzeAnnotationConflicts, buildViewScene, checkDetailView, sceneToSvg, type ModelState, type Vec2 } from "../src";
import { Log, twoLevels } from "./a13a-fixtures";

const P = (x: number, y = 0): Vec2 => ({ x, y });
const TRADES = ["structure", "architecture", "mechanical", "civil", "electrical", "plumbing"] as const;

function build(withRefIn?: string): ModelState {
  const log = twoLevels("cross-trade");
  for (const t of TRADES) {
    const v = `v-${t}`;
    log.ok({ type: "create_view", viewId: v, name: t, viewType: "detail", props: { scale: 16, discipline: t }, crop: { min: P(-500, -500), max: P(4000, 2500) } });
    log.ok({ type: "add_drawing_item", itemId: `l-${t}`, ownerId: v, shape: "line", points: [P(0), P(1000)] });
    const follows = withRefIn === t;
    log.ok({
      type: "create_text_note", itemId: `n-${t}`, ownerId: v, at: P(2000, 1200), width: 40, paragraphs: [{ runs: [{ text: t.toUpperCase() }] }],
      leaders: [{ to: P(1000), ...(follows ? { ref: { elementId: `l-${t}`, anchor: "end" } } : {}) }],
    });
  }
  return log.head;
}

/** What is drawn, without the model revision the scene was read at. */
const drawn = (m: ModelState, t: string) => {
  const { scene } = buildViewScene(m, `v-${t}`);
  return { ...scene, revision: 0 };
};
const draw = (m: ModelState, t: string) => JSON.stringify(drawn(m, t));
const svg = (m: ModelState, t: string) => sceneToSvg(drawn(m, t));

describe("followed note leaders across trades", () => {
  const plain = build();

  it.each(TRADES)("a %s view with no references draws, checks and analyses with none of the new fields", (t) => {
    const check = checkDetailView(plain, `v-${t}`);
    expect(check).not.toHaveProperty("unresolvedNoteLeaders");
    expect(check.clean).toBe(true);
    expect(draw(plain, t)).not.toContain("#d32f2f");
    const found = analyzeAnnotationConflicts(plain, `v-${t}`, { extended: true, includePermitted: true });
    expect(found.analyzed).not.toHaveProperty("anchoredLeaders");
    expect(found.excluded).not.toHaveProperty("anchoredTerminations");
    expect(JSON.stringify(found.conflicts)).not.toContain("targetRef");
  });

  it("a resolved followed leader draws the same as the same leader without the reference", () => {
    for (const t of TRADES) expect(svg(build(t), t)).toBe(svg(plain, t));
  });

  it("a followed leader in one trade changes no other trade's drawing", () => {
    const some = build("structure");
    for (const t of TRADES.filter((x) => x !== "structure")) {
      expect(draw(some, t)).toBe(draw(plain, t));
      expect(JSON.stringify(analyzeAnnotationConflicts(some, `v-${t}`, { extended: true }))).toBe(JSON.stringify(analyzeAnnotationConflicts(plain, `v-${t}`, { extended: true })));
    }
  });

  it("a deleted target marks only the view that follows it", () => {
    const some = new Log(build("mechanical"));
    some.ok({ type: "delete_drawing_item", itemId: "l-mechanical" });
    expect(draw(some.head, "mechanical")).toContain("#d32f2f");
    expect(checkDetailView(some.head, "v-mechanical").unresolvedNoteLeaders).toEqual(["n-mechanical"]);
    for (const t of TRADES.filter((x) => x !== "mechanical")) expect(draw(some.head, t)).toBe(draw(plain, t));
  });
});
