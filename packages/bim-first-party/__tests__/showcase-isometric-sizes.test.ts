/**
 * @jest-environment node
 *
 * Every plumbing isometric in the Showcase, turned to each of its four corners.
 * P-102's "2" / 2 DFU" stood beside the foot of a 3" stack, nearer the stack
 * than its own pipe, so it read as the stack's size.
 */
import { ISOMETRIC_AZIMUTHS, ONE_LINE_TEXT_MM, evaluateDiagram, layoutNote, layoutRowFor, oneLineTextHeight, oneLineTextWidth, pointSegmentDistanceMm, segmentOutlineDistance, type DiagramNode, type OneLineItem, type Vec2 } from "@permitzip/bim-kernel";
import { isPackRefusal } from "@permitzip/bim-pack";
import { createShowcaseDemoModel } from "../src/seed";

type Line = Extract<OneLineItem, { shape: "line" }>;
type Text = Extract<OneLineItem, { shape: "text" }>;

const model = createShowcaseDemoModel("showcase-isometric-sizes");
const views = Object.values(model.elements).flatMap((el) => (el.kind === "view" && el.props?.diagram?.kind === "plumbing_isometric" ? [el] : []));

/** A label's corners: its words', or its backing's, which is at least as wide. */
const corners = (t: Text, width: number): Vec2[] => {
  const top = t.at.y - oneLineTextHeight(t.lines, t.widthMm, ONE_LINE_TEXT_MM);
  return [{ x: t.at.x, y: top }, { x: t.at.x + width, y: top }, { x: t.at.x + width, y: t.at.y }, t.at];
};
const backingWidth = (t: Text): number => Math.max(...layoutNote(t.lines.map((l) => ({ runs: [l] })), { width: t.widthMm, height: null, size: ONE_LINE_TEXT_MM }).lines.map((l) => l.right));

/** What the isometric's add-on lays out for a view turned to a corner, and which pipes each size names. */
function laidOut(view: (typeof views)[number], azimuth: (typeof ISOMETRIC_AZIMUTHS)[number]) {
  const row = layoutRowFor("plumbing_isometric");
  if (isPackRefusal(row) || !row.layoutGraph) throw new Error("No isometric layout");
  const spy = jest.spyOn(row, "layoutGraph");
  try {
    const diagram = view.props?.diagram;
    if (!diagram) throw new Error("Not a diagram");
    evaluateDiagram(model.elements, { id: view.id, props: { ...view.props, diagram: { ...diagram, hints: { ...diagram.hints, azimuth } } } }, "imperial");
    const [input] = spy.mock.calls[0] ?? [];
    const result = spy.mock.results[0]?.value;
    if (!input || !result || isPackRefusal(result)) throw new Error("The isometric was not laid out");
    const runs = new Map<string, ReadonlySet<string>>();
    const walk = (n: DiagramNode): void => {
      // A cleanout's run and the drain's share pieces, so a piece reads with every run it is in.
      const ids = (n.feed?.elementIds ?? []).map((id) => `pipe:${id}`);
      for (const id of ids) runs.set(id, new Set([...(runs.get(id) ?? []), ...ids]));
      n.children.forEach(walk);
    };
    input.roots.forEach(walk);
    return { items: result.items as readonly OneLineItem[], runs };
  } finally {
    spy.mockRestore();
  }
}

it("has isometrics to look at", () => {
  expect(views.map((v) => v.id)).toEqual(expect.arrayContaining(["view-plumb-iso", "view-p104-iso-sw", "view-p104-iso-se"]));
});

it.each(ISOMETRIC_AZIMUTHS)("every size reads as its own pipe's and covers none, seen from the %s", (azimuth) => {
  const wrong: string[] = [];
  let sizes = 0;
  for (const view of views) {
    const { items, runs } = laidOut(view, azimuth);
    const pipes = items.filter((i): i is Line => i.shape === "line" && i.nodeId.startsWith("pipe:") && i.weight !== "thin");
    items.forEach((t, i) => {
      if (t.shape !== "text") return;
      const name = `${view.id}: ${t.lines.map((l) => l.text).join(" / ")}`;
      const backing = corners(t, backingWidth(t));
      if (pipes.some((p) => segmentOutlineDistance(p.points[0], p.points[1], backing) === 0)) wrong.push(`${name} is on a pipe`);
      const run = runs.get(t.nodeId);
      if (!run) return;
      sizes++;
      const next = items[i + 1];
      const tip = next?.shape === "polyline" && next.endDot && next.nodeId === t.nodeId ? next.points[1] : undefined;
      const words = corners(t, oneLineTextWidth(t.lines, t.widthMm, ONE_LINE_TEXT_MM));
      const away = (own: boolean) => Math.min(...pipes.filter((p) => run.has(p.nodeId) === own).map(({ points: [a, b] }) => (tip ? pointSegmentDistanceMm(tip, a, b) : segmentOutlineDistance(a, b, words))));
      const [own, other] = [away(true), away(false)];
      // On a leader, it starts on its own pipe and off every other. Beside its pipe, it is clearly nearer that one.
      if (tip ? own > 0.2 || other < 1 : own > 2.5 || other < own + 0.45) wrong.push(`${name}${tip ? ", on a leader," : ""} is ${own.toFixed(2)} mm from its own pipe and ${other.toFixed(2)} mm from another`);
    });
  }
  expect(sizes).toBeGreaterThan(30);
  expect(wrong).toEqual([]);
});
