/** @jest-environment jsdom */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The toy page, running, with nothing to draw on. */
function openToy(): void {
  const page = new DOMParser().parseFromString(readFileSync(join(__dirname, "../examples/sail-toy.html"), "utf8"), "text/html");
  const nodes = Array.from(page.querySelectorAll("script"));
  const scripts = nodes.map((s) => s.textContent ?? "");
  for (const s of nodes) s.remove();
  document.body.innerHTML = page.body.innerHTML;
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  for (const s of scripts) window.eval(s);
}

const text = (id: string) => document.getElementById(id)?.textContent ?? "";
function slide(id: string, value: number): void {
  const input = document.getElementById(id) as HTMLInputElement;
  input.value = String(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const FORCES = ["mag-A1", "mag-A2", "mag-A3", "mag-A4", "vec-A1", "vec-A4", "diagOop", "diagRes", "diagMaxT", "diagGlob"];

it("shows no force from the last sail once it refuses this one", () => {
  openToy();
  for (const id of FORCES) expect(text(id)).toMatch(/\d/);
  const before = FORCES.map(text);

  // No pull in any cable: there is no shape to find.
  const slack = document.getElementById("qInt") as HTMLInputElement;
  slack.min = "0";
  slide("qInt", 0);
  expect(text("statusText")).toMatch(/^REFUSED/);
  for (const id of FORCES) expect([id, text(id)]).toEqual([id, "–"]);
  for (const id of ["bar-A1", "bar-A4"]) expect(document.getElementById(id)?.style.width).toBe("0%");
  expect(text("meshStats")).toBe("–");

  slide("qInt", 2);
  expect(FORCES.map(text)).toEqual(before);
});
