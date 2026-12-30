/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** A-1175 (#232), and the review of every mount in the Showcase. */
import { buildSheetSceneFor, reviewHosts, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { HOST_REVIEW_PARTS, HOST_REVIEW_SHEET } from "../src/seed/showcase-host-review";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();

it("A-1175 names each mount an edit left behind", () => {
  const model = showcase();
  expect(Object.fromEntries(reviewHosts(model, HOST_REVIEW_PARTS).map((r) => [r.mark, r.reason]))).toEqual({ "E-1": null, "E-2": "in_wall_opening", "E-3": "past_wall_end", "C-1": "off_slab" });
  const svg = sceneToSvg(buildSheetSceneFor(model, HOST_REVIEW_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toLowerCase();
  for (const words of ["a door was cut where it hangs", "short of where it was mounted", "the pad was cut back from under it"]) expect(text).toContain(words);
  expect(sheetProof(model, HOST_REVIEW_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});

it("finds these mounts, and no others, detached across the Showcase", () => {
  const model = showcase();
  // P-147's two roof outlets are intentionally mounted in their own wall openings.
  expect(reviewHosts(model, ["p147-nozzle", "p147-scupper"]).map((r) => r.status)).toEqual(["sound", "sound"]);
  const rows = reviewHosts(model).filter((r) => r.status === "detached");
  expect(Object.fromEntries(rows.map((r) => [r.partId, r.openingId ?? r.reason]))).toEqual({
    "a1175-c1": "off_slab", "a1175-e2": "a1175-door", "a1175-e3": "past_wall_end",
    // M-214 stands this fan over a shaft on purpose. This switch was placed inside door D102. SD-2(D) was too, but it is demolished before the door is built.
    "m214-ef-2": "over_opening", "sd-1e": "d-102",
  });
});

it("still reports the outlet when its wall gets a door instead of the intended hole", () => {
  const model = showcase();
  const id = "p147-scupper-opening";
  const opening = model.elements[id];
  if (opening?.kind !== "opening") throw new Error("Missing P-147 opening");
  const changed = { ...model, elements: { ...model.elements, [id]: { ...opening, openingType: "door" as const } } };
  expect(reviewHosts(changed, ["p147-scupper"])).toMatchObject([{ reason: "in_wall_opening", openingId: id }]);
});
