/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, routes, runScript, sliceModel, units } from "../src";

async function place(anchorPoints?: { supportIds?: string[] }, state: "linked" | "unlinked" | "planned" = "linked") {
  const rev = { version: 1, authoredRev: {} };
  const props = { level: "Level 1", ...(anchorPoints && { anchorPoints }) };
  const model: ModelState = {
    modelId: "anchor-selection", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [],
    elements: {
      sheet: { ...rev, id: asElementId("sheet"), kind: "sheet", number: "M-1", title: "Supports", viewIds: [] },
      plan: { ...rev, id: asElementId("plan"), kind: "view", viewType: "ceiling_plan", name: "Supports", props, cropMin: { x: 0, y: 0 }, cropMax: { x: 5000, y: 5000 } },
      h1: {
        ...rev, id: asElementId("h1"), kind: "part", mark: "H1", typeId: asElementId("hanger"), values: {},
        levelId: asElementId("L1"), position: { x: 500, y: 500 }, offsetMm: 2800, rotationDeg: 0,
        ...(state === "linked" && { supportedRunId: asElementId("run") }),
        ...(state === "planned" && { planned: {} }),
      },
    },
  };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      routes.placeAnchorPoints(ctx, { support: "h1", sheet: "sheet", view: "plan", at: { x: units.mm(40), y: units.mm(40) } });
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:anchor-selection" });
  if (out.kind !== "edits") throw new Error("Expected anchor edits");
  return out.batches.flatMap((b) => b.commands);
}

describe("routes.placeAnchorPoints", () => {
  it("adds only the block when the plan already follows all visible run supports", async () => {
    expect(await place({})).toMatchObject([{ type: "add_field_block", block: { subjectId: "h1" } }]);
  });

  it("refuses to narrow an all-support plan to ring an unlinked part", async () => {
    await expect(place({}, "unlinked")).rejects.toThrow(/routes.setSupport.*omit view/);
  });

  it("refuses planned parts before adding an empty block", async () => {
    await expect(place(undefined, "planned")).rejects.toThrow(/h1 is not a placed part/);
  });

  it("starts an explicit selection when off and merges existing IDs once in order", async () => {
    expect((await place(undefined, "unlinked"))[1]).toMatchObject({ type: "set_view_properties", props: { anchorPoints: { supportIds: ["h1"] } } });
    expect((await place({ supportIds: ["h2", "h2"] }))[1]).toMatchObject({ type: "set_view_properties", props: { anchorPoints: { supportIds: ["h1", "h2"] } } });
  });
});
