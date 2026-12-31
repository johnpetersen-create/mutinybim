// Refresh the offline example with the same controls and tokens as the editor.
// Run from the repository root with npx tsx packages/bim-pack-fabric/examples/render-toy.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, Input, themeStyleSheet } from "@permitzip/bim-ui";

const path = join(process.cwd(), "packages/bim-pack-fabric/examples/sail-toy.html");
const controls: Record<string, string> = { theme: "<style>" + themeStyleSheet() + "</style>" };
function button(group: "mode" | "axis" | "preset", value: string, label: string, className = "") {
  controls[value] = renderToStaticMarkup(createElement(Button, {
    type: "button", variant: "outline", size: "sm", className,
    ["data-" + group]: value,
    ...(group === "preset" ? {} : { "aria-pressed": className === "active" }),
  }, label));
}
button("axis", "z", "Drag Z", "active");
button("axis", "xy", "Drag XY");
button("mode", "grid", "6×6 Hypar Net", "active");
button("mode", "spokes", "4-Spoke Surrogate");
button("preset", "saddle", "Saddle (±1 m)", "btn");
button("preset", "high", "Deep Hypar (±2 m)", "btn");
button("preset", "flat_level", "Flatten (Level)", "btn warn");
button("preset", "flat_tilted", "Flatten (Tilted)", "btn warn");
button("preset", "uneven", "Uneven q (A4 ×3)", "btn");
button("preset", "raised", "Raised +7 m", "btn");
controls.snapPlane = renderToStaticMarkup(createElement(Input, { type: "checkbox", id: "snapPlane", defaultChecked: true }));
function range(id: string, label: string, min: number, max: number, step: number, defaultValue: number) {
  controls[id] = renderToStaticMarkup(createElement(Input, { type: "range", id, "aria-label": label, min, max, step, defaultValue }));
}
range("qInt", "Interior force density in kN/m", 0.5, 8, 0.1, 2);
range("qEdge", "Edge force density in kN/m", 1, 16, 0.2, 6);
range("loadZ", "Center load in kN", -8, 8, 0.2, 0);

let html = readFileSync(path, "utf8");
for (const [name, markup] of Object.entries(controls)) {
  const start = "<!-- ui:" + name + " -->", end = "<!-- /ui -->";
  const from = html.indexOf(start), to = html.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error("Missing UI marker for " + name);
  html = html.slice(0, from + start.length) + markup + html.slice(to);
}
writeFileSync(path, html);
