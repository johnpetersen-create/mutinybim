import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { asRevision, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { MutinyThemeProvider } from "@permitzip/bim-ui";
import { DrawingCanvas } from "../../packages/bim-editor/src/editor/views-sheets/DrawingCanvas";
import { TooltipProvider } from "../../packages/bim-editor/src/ui/tooltip";

const theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
const lengths: number[] = [];
const submit = (command: Command) => {
  if (command.type === "add_drawing_item" && command.shape === "line") {
    const [a, b] = command.points;
    if (a && b) lengths.push(Math.hypot(b.x - a.x, b.y - a.y));
  }
  return null;
};

async function check() {
  const empty: ModelState = { modelId: "length-entry", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const created = executeCommand(empty, { type: "create_view", viewId: "detail", viewType: "detail", name: "Length check", props: { scale: 1 } });
  if (!created.ok) throw new Error(created.error.message);
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(
    <MutinyThemeProvider colorScheme={theme}><TooltipProvider>
      <div className="flex h-screen">
        <DrawingCanvas model={created.model} target={{ kind: "detail", viewId: "detail" }}
          sheetTitle={{ projectName: "Test", projectNumber: "1", firmName: "Test" }} canEdit
          blockedReason="" tool="line" submit={submit} onOpenView={() => undefined} />
      </div>
    </TooltipProvider></MutinyThemeProvider>
  ));
  const settle = () => new Promise(resolve => setTimeout(resolve, 220));
  await settle();
  const paper = document.querySelector<HTMLElement>("[data-testid=drawing-paper]")!;
  const svg = paper.querySelector<SVGSVGElement>(":scope > svg")!;
  // Synthetic pointer events do not allocate a browser pointer ID.
  svg.setPointerCapture = () => {};
  const key = async (key: string) => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 16));
  };
  const expected = [150, 204, 241];
  const zooms: string[] = [];
  for (const mm of expected) {
    await key("+");
    await settle();
    const zoom = paper.dataset.zoom!;
    if (Number(zoom) <= 1) throw new Error("Zoom-in control failed");
    const box = svg.getBoundingClientRect();
    for (const type of ["pointerdown", "pointerup"]) flushSync(() => {
      svg.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1,
        clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }));
    });
    for (const char of mm + "mm") await key(char);
    await key("Enter");
    zooms.push(zoom === paper.dataset.zoom ? "kept" : "changed");
    await key("0");
    if (Number(paper.dataset.zoom) !== 1) throw new Error("Fit failed after length entry");
  }
  if (lengths.length !== expected.length || expected.some((n, i) => Math.abs(lengths[i]! - n) > 0.001) || zooms.includes("changed")) {
    throw new Error("Committed lengths " + lengths.join(", ") + ", zoom " + zooms.join(", "));
  }
}

try {
  await check();
  document.documentElement.dataset.lengthProof = "pass-" + theme;
} catch (error) {
  document.documentElement.dataset.lengthProof = String(error);
}
