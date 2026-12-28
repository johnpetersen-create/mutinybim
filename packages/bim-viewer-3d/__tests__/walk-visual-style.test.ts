/**
 * @jest-environment jsdom
 *
 * A walk through a view whose style nobody chose is drawn Realistic, and the
 * view has its own style again afterwards.
 */
import { ModelViewer3D, type ViewerVisualStyle } from "../src/viewer";

interface Styled {
  visualStyle: ViewerVisualStyle;
  styleBeforeWalk: ViewerVisualStyle | null;
  setWalkVisualStyle(style: ViewerVisualStyle | null): void;
  styleForWalk(): void;
}

function viewer(own: ViewerVisualStyle, { realPictures = true, renderQuality = "standard" }: { realPictures?: boolean; renderQuality?: string } = {}): Styled {
  return Object.assign(Object.create(ModelViewer3D.prototype) as Styled, {
    visualStyle: own, styleBeforeWalk: null, walkVisualStyle: null, renderQuality, deviceBudgets: { realPictures },
    setVisualStyle(this: Styled, style: ViewerVisualStyle) { this.styleBeforeWalk = null; this.visualStyle = style; },
  });
}

const walked = (v: Styled) => { v.styleForWalk(); return [v.visualStyle, v.styleBeforeWalk]; };

it("draws the walk in the style asked for and remembers the view's own", () => {
  const v = viewer("shaded_edges");
  v.setWalkVisualStyle("realistic");
  expect(walked(v)).toEqual(["realistic", "shaded_edges"]);
});

it("leaves a style somebody chose alone", () => {
  const v = viewer("hidden_line");
  v.setWalkVisualStyle(null);
  expect(walked(v)).toEqual(["hidden_line", null]);
});

it("keeps the view's own on a device without the graphics for it, and in draft", () => {
  for (const v of [viewer("shaded_edges", { realPictures: false }), viewer("shaded_edges", { renderQuality: "draft" })]) {
    v.setWalkVisualStyle("realistic");
    expect(walked(v)).toEqual(["shaded_edges", null]);
  }
});
