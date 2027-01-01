/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, buildViewScene, modelSetupOf } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { addOnPack, GEOTECH_MANIFEST, SYNTHETIC_LOGS } from "../src";

it("adds two borings and their section to the Showcase, and nothing when it isn't opted in", () => {
  const model = createShowcaseDemoModel("geotech-showcase", { optIn: [addOnPack] });
  expect(modelSetupOf(model).pins).toEqual(expect.arrayContaining([{ id: GEOTECH_MANIFEST.id, version: GEOTECH_MANIFEST.version }]));
  const { scene } = withPackSet(PackSet.create([addOnPack]), () => buildViewScene(model, "geotech-section"));
  const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
  expect(texts).toEqual(expect.arrayContaining([...SYNTHETIC_LOGS.map((l) => l.name), "NOT LOGGED", "OFFSET 2.00 m FROM SECTION LINE", "OFFSET 3.50 m FROM SECTION LINE"]));
  expect(createShowcaseDemoModel("plain", {}).elements[asElementId("geotech-b1")]).toBeUndefined();
}, 120_000);
