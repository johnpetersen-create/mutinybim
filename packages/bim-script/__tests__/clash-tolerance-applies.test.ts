/**
 * @jest-environment node
 *
 * What `tolerance` changes in `checks.clashes` and `checks.clashReport`, as the
 * reference states it: how deep something may stand in the building before that
 * is a hard clash. Between services and equipment an overlap is a hard clash
 * whatever the tolerance (#842), and so is a riser on its opening's edge.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, equipment, parts, routes, runScript, searchReference, sliceModel, units, type ClashReport, type ScriptContext } from "../src";

installFirstPartyAddOns();

const { ft, in: inch } = units;
const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
const model: ModelState = { modelId: "clash-tolerance-applies", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };

/** Seven pairs, 30 ft apart, each 0.3 in. into each other. */
function draw(ctx: ScriptContext): void {
  const box = (typeId: string) => {
    const part = parts.part(typeId, { type: "24 in. cube", category: "generic", hosting: "free" });
    part.box({ length: inch(24), width: inch(24), height: inch(24) });
    return { typeId, definition: part.build() };
  };
  ctx.edit({ type: "save_part_types", label: "Boxes", types: [box("test.box"), box("test.frame")] });
  const place = (id: string, type: string, xIn: number) => equipment.place(ctx, { level: "L1", id, type, at: { x: inch(xIn), y: ft(0) } });
  const run = (id: string, domain: "duct" | "pipe", kind: "supply_air" | "return_air" | "domestic_cold_water", xIn: number) => routes.along(ctx, {
    id, level: "L1", domain, size: domain === "pipe" ? routes.pipe(inch(2), "copper") : routes.rect(inch(12), inch(12)), height: ft(1),
    system: { id: `sys-${id}`, kind, name: id }, points: [{ x: inch(xIn), y: ft(-5) }, { x: inch(xIn), y: ft(5) }],
  });
  const column = (id: string, xIn: number) => building.column(ctx, { level: "L1", at: { x: inch(xIn), y: ft(0) }, width: inch(12), depth: inch(12), height: ft(10), mark: id });
  // Against the building: the tolerance applies.
  run("duct-at-column", "duct", "supply_air", 0); column("column-a", 11.7);
  place("part-at-column", "test.box", 360); column("column-b", 377.7);
  run("duct-at-frame", "duct", "supply_air", 720); equipment.setClass(ctx, { parts: [place("frame", "test.frame", 737.7).id], classId: "struct.framing_part" });
  // Two services, or two pieces of equipment: it doesn't.
  run("duct-a", "duct", "supply_air", 1080); run("duct-b", "duct", "return_air", 1091.7);
  place("part-a", "test.box", 1440); place("part-b", "test.box", 1463.7);
  // A riser that catches the edge of its floor opening: it doesn't either.
  const rect = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: inch(x!), y: inch(y!) }));
  building.floor(ctx, { level: "L1", points: rect(2130, -60, 2190, 60), holes: [rect(2154.3, -10, 2174.3, 10)], thickness: inch(6), baseOffset: ft(4), mark: "deck" });
  routes.along(ctx, { id: "riser", level: "L1", domain: "duct", size: routes.rect(inch(12), inch(12)), system: { id: "sys-riser", kind: "supply_air", name: "riser" }, height: ft(1),
    points: [{ x: inch(2160), y: ft(0), height: ft(1) }, { x: inch(2160), y: ft(0), height: ft(8) }] });
  run("duct-at-part", "duct", "supply_air", 1800); place("part-c", "test.box", 1817.7);
}

async function clashesAt(tolerance?: number): Promise<ClashReport> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx) => {
    draw(ctx);
    ctx.report("clashes", checks.clashReport(ctx, { types: ["hard", "self", "soft"], detail: "full", maxFindings: 100, ...(tolerance === undefined ? {} : { tolerance: inch(tolerance) }) }));
  } });
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:clash-tolerance" }));
  return output.report?.find((r) => r.label === "clashes")?.value as ClashReport;
}

/** Each pair's rule, by the first name drawn in it. */
const rulesOf = (report: ClashReport): Record<string, string> => Object.fromEntries((report.findings ?? []).map((finding) => {
  const name = ["duct-at-column", "part-at-column", "duct-at-frame", "duct-a", "part-a", "duct-at-part", "riser"].find((n) => finding.elementIds.some((id) => id === n || id === `${n}-s1`));
  return [name ?? finding.elementIds.join(" "), finding.rule];
}));
/** Hard at every tolerance. */
const SERVICES = { "duct-a": "clash-hard", "part-a": "clash-hard", "duct-at-part": "clash-hard", riser: "clash-hard" };

it("lets something stand in the building as deep as the tolerance, and never lets two services overlap", async () => {
  const building = (rule: string) => ({ "duct-at-column": rule, "part-at-column": rule, "duct-at-frame": rule });
  expect(rulesOf(await clashesAt())).toEqual({ ...building("clash-soft"), ...SERVICES });
  expect(rulesOf(await clashesAt(0.25))).toEqual({ ...building("clash-hard"), ...SERVICES });
  expect(rulesOf(await clashesAt(11.9))).toEqual({ ...building("clash-soft"), ...SERVICES });
});

it("says so where a script's author looks for it", () => {
  for (const words of ["clash tolerance", "tolerance_in"]) expect(searchReference(words, 5).map((hit) => hit.name)).toContain("checks.clashes");
  const [hit] = searchReference("checks.clashes", 1);
  expect(hit?.kind === "function" ? hit.summary : undefined).toContain("It doesn't apply between services and equipment (two pipes, two parts, a duct and a part)");
});
