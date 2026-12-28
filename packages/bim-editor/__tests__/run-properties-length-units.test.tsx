/**
 * @jest-environment jsdom
 *
 * A selected routed duct showed its Length in feet and inches even when the
 * saved model uses metric units (issue #666, starter slice of #659). The
 * Length row now follows `settings.unitSystem` through the shared
 * `quantityText` formatter; the imperial default is unchanged, and the run's
 * coordinates are untouched either way.
 *
 * Fails on the code before the change: the metric copy still printed 3'-0".
 */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { renderToStaticMarkup } from "react-dom/server";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { RunProperties } from "../src/editor/RunProperties";
import { EditorHostProvider } from "../src/host";
import { createLocalEditorHost } from "../src/host/local";
import { TooltipProvider } from "../src/ui/tooltip";

function fixture() {
  const m = new Log({ modelId: "run-units", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({
    type: "create_level",
    levelId: "L1",
    name: "Level 1",
    elevationMm: 0,
  });
  m.ok({
    type: "route_run",
    levelId: "L1",
    idPrefix: "duct",
    domain: "duct",
    size: { shape: "round", diameter: 254 },
    system: { id: "supply", kind: "supply_air", name: "Supply air" },
    elevationMm: 1500,
    points: [
      { x: 0, y: 0 },
      { x: 914.4, y: 0 },
    ],
  });
  const element = m.head.elements["duct-s1"];
  if (!element || element.kind !== "run_segment") throw new Error("expected a routed duct");
  return { model: m.head, element };
}

it("shows a duct's Length in saved model units without changing the run", () => {
  const { model, element } = fixture();
  const length = (m: ModelState) => {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(
      <TooltipProvider>
        <RunProperties element={element} model={m} canEdit={false} onResize={() => null} onDelete={() => undefined} onCommand={() => null} actorName="Test" />
      </TooltipProvider>,
    );
    const label = [...root.querySelectorAll('[data-slot="item-description"]')].find((n) => n.textContent === "Length");
    return label?.nextElementSibling?.textContent;
  };
  expect(element.end.x - element.start.x).toBeCloseTo(914.4);
  expect(length(model)).toBe("3'-0\"");
  expect(length({ ...model, settings: { ...model.settings, unitSystem: "metric" } })).toBe("914 mm");
  expect(element.end.x - element.start.x).toBeCloseTo(914.4);
});

it("shows a curved flex segment's full centreline Length in both unit systems", () => {
  const { model, element } = fixture();
  // Two 500 mm legs in 3D (3-4-5 triangles) give 1,000 mm along the curve vs 800 mm between ends.
  const flex = {
    ...element,
    end: { ...element.start, x: 800 },
    flex: { path: [{ ...element.start, x: 400, z: element.start.z - 300 }] },
  };
  const withFlex: ModelState = { ...model, elements: { ...model.elements, [flex.id]: flex } };
  const host = createLocalEditorHost({ authorityUrl: "ws://127.0.0.1:3095/sync" });
  const length = (m: ModelState) => {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <RunProperties element={flex} model={m} canEdit={false} onResize={() => null} onDelete={() => undefined} onCommand={() => null} actorName="Test" />
        </TooltipProvider>
      </EditorHostProvider>,
    );
    const label = [...root.querySelectorAll('[data-slot="item-description"]')].find((n) => n.textContent === "Length");
    return label?.nextElementSibling?.textContent;
  };
  expect(length(withFlex)).toBe("3'-3.25\"");
  expect(length({ ...withFlex, settings: { ...withFlex.settings, unitSystem: "metric" } })).toBe("1 000 mm");
});
