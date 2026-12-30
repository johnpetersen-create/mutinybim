// SPDX-License-Identifier: Apache-2.0
/**
 * The Showcase's G-954 table is recorded from checks.servicesIn on a floor, a floor opening and a ceiling.
 * When the Showcase changes, rerun with
 * RECORD_HIDDEN_SERVICES=1 npx jest packages/bim-script/__tests__/services-in-floor-showcase.test.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  createShowcaseDemoModel, showcaseInUnits, FLOOR_CEILING_SERVICES_CEILING, FLOOR_CEILING_SERVICES_FLOOR, FLOOR_CEILING_SERVICES_OPENING_AT, FLOOR_CEILING_SERVICES_REGION,
  FLOOR_CEILING_SERVICES_SHEET, RECORDED_FLOOR_CEILING_NOT_CHECKED, RECORDED_FLOOR_CEILING_SERVICES, type FloorCeilingServiceRow,
} from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, CEILINGS_FEATURE, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { checks, defineScript, runScript, sliceModel, units, type ServicesInResult } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";

installFirstPartyAddOns();
const { ft } = units;
const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-hidden-services.recorded.ts");
const MARK = "export const RECORDED_FLOOR_CEILING_SERVICES";

function rows(zone: FloorCeilingServiceRow["zone"], found: ServicesInResult): FloorCeilingServiceRow[] {
  return found.items.map((i) => ({
    zone, id: i.id, kind: i.kind.replaceAll("_", " "), what: i.carries ?? i.name, size: i.size ?? "",
    depthMm: i.depthFromFace ? measureIn(i.depthFromFace, "mm") : null,
    circuit: i.circuits.map((c) => c.circuit).join(", "),
  }));
}

it("matches the Showcase G-954 table: the floor, the riser opening and the ceiling read on the finished Showcase", async () => {
  const model = createShowcaseDemoModel("services-in-floor-showcase");
  let table: FloorCeilingServiceRow[] = [];
  let notChecked: { id: string; reason: string }[] = [];
  const zones: Record<string, ServicesInResult["zone"]> = {};
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const r = FLOOR_CEILING_SERVICES_REGION;
      const region = { from: { x: ft(r.from.x), y: ft(r.from.y) }, to: { x: ft(r.to.x), y: ft(r.to.y) } };
      const o = FLOOR_CEILING_SERVICES_OPENING_AT;
      const floor = checks.servicesIn(ctx, { floor: FLOOR_CEILING_SERVICES_FLOOR, face: "top", region });
      const opening = checks.servicesIn(ctx, { floor: FLOOR_CEILING_SERVICES_FLOOR, openingAt: { x: ft(o.x), y: ft(o.y) } });
      const ceiling = checks.servicesIn(ctx, { ceiling: FLOOR_CEILING_SERVICES_CEILING, region });
      Object.assign(zones, { floor: floor.zone, opening: opening.zone, ceiling: ceiling.zone });
      table = [...rows("floor", floor), ...rows("opening", opening), ...rows("ceiling", ceiling)];
      notChecked = [floor, opening, ceiling].flatMap((f) => f.notChecked.map((n) => ({ id: n.id, reason: n.reason })));
      ctx.report("done", true);
      ctx.label("Read the G-954 zones");
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [...SERVER_FEATURES, CEILINGS_FEATURE]), values: {}, scriptHash: "sha256:services-in-floor-showcase" });
  if (process.env.RECORD_HIDDEN_SERVICES === "1") {
    const head = readFileSync(RECORDING, "utf8");
    writeFileSync(RECORDING, [
      head.slice(0, head.indexOf(MARK)).trimEnd(),
      "",
      `${MARK}: readonly FloorCeilingServiceRow[] = ${JSON.stringify(table, null, 2)};`,
      "",
      "/** Services near the floor, the riser opening or the ceiling whose bodies couldn't be read. */",
      `export const RECORDED_FLOOR_CEILING_NOT_CHECKED: readonly { readonly id: string; readonly reason: string }[] = ${JSON.stringify(notChecked, null, 2)};`,
      "",
    ].join("\n"));
  }
  expect(zones.floor).toMatchObject({ kind: "floor", floorId: FLOOR_CEILING_SERVICES_FLOOR, face: "top" });
  expect(zones.opening).toMatchObject({ kind: "floor_opening", floorId: FLOOR_CEILING_SERVICES_FLOOR });
  expect(zones.ceiling).toMatchObject({ kind: "ceiling", ceilingId: FLOOR_CEILING_SERVICES_CEILING, face: "bottom" });
  for (const zone of ["floor", "opening", "ceiling"] as const) expect(table.some((row) => row.zone === zone)).toBe(true);
  // The riser goes up through its opening; the ceiling read stops under the floor, so the WC standing on it isn't in it.
  expect(table.filter((row) => row.zone === "opening").map((row) => row.what)).toEqual(expect.arrayContaining(["Domestic cold water"]));
  expect(table.some((row) => row.zone === "ceiling" && row.kind === "plumbing fixture")).toBe(false);
  expect(RECORDED_FLOOR_CEILING_SERVICES).toEqual(table);
  expect(RECORDED_FLOOR_CEILING_NOT_CHECKED).toEqual(notChecked);
  const page = sceneToSvg(buildSheetSceneFor(showcaseInUnits(model, "metric"), FLOOR_CEILING_SERVICES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  expect(page).toContain("SERVICES IN THE FLOOR AND THE CEILING");
  for (const words of [">CEILING<", "SAN-WC3-F1"]) expect(page).toContain(words);
  // These cells wrap. Both riser rows must print the complete opening name and copper size.
  const labels = Array.from(page.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g), (match) => match[1]).join(" ");
  for (const id of ["DCW-RISER-S2", "DCW-RISER-S3"]) {
    expect(labels).toContain(`RISER OPENING ${id} PIPE DOMESTIC COLD WATER DN25 COPPER 0 mm`);
  }
  expect(page).toContain("HP-1-9");
});

it.each(["imperial", "metric"] as const)("prints G-954 with full service values and separate views in %s", (units) => {
  const model = showcaseInUnits(createShowcaseDemoModel("proof-services-in-floor"), units);
  const options = { projectName: "MutinyBIM Showcase" };
  const scene = buildSheetSceneFor(model, FLOOR_CEILING_SERVICES_SHEET, options);
  expect(scene.titleBlockFits?.find((fit) => fit.field === "sheet_title")).toBeUndefined();
  const proof = sheetProof(model, FLOOR_CEILING_SERVICES_SHEET, options);
  expect(proof.findings.filter((f) => f.kind === "value_mismatch" || f.kind === "viewport_overlap" || f.kind === "viewport_overhang")).toEqual([]);
});
