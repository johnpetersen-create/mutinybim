/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, FREE_LEADER_END_FEATURE, asRevision, executeCommand, paperMapping, tagElbowLeader, tagLeaderTarget, validateModel, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, searchReference, sliceModel, units } from "../src";
import example from "../examples/free-leader-end";

installFirstPartyAddOns();
const features = Object.values(PROTOCOL_FEATURES);

it("creates, releases, moves and reattaches a hosted tag without changing its pipe", async () => {
  let model: ModelState = { modelId: "tip", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const out = await runScript(example, { slice: sliceModel(model, example.manifest.reads, [], features), values: {}, scriptHash: "free-end" });
  if (out.kind !== "edits") throw new Error(out.kind);
  for (const batch of out.batches) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, batch));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const tags = Object.values(model.elements).filter(e => e.kind === "drawing_item");
  expect(tags).toHaveLength(1);
  const item = tags[0];
  if (!item?.tag) throw new Error("No tag");
  const view = model.elements[item.ownerId], pipe = model.elements[item.tag.elementId];
  if (view?.kind !== "view" || pipe?.kind !== "run_segment") throw new Error("No view or host");
  const tip = { x: 2000, y: 1027 };
  expect(item.tag.freeEnd).toEqual(tip);
  const path = tagElbowLeader(model, view, item);
  const paper = paperMapping(view).toPaper(tip);
  expect(path?.elbow?.x).toBeCloseTo(paper.x, 1);
  expect(path?.points.at(-1)?.y).toBeCloseTo(paper.y, 1);
  expect(validateModel(model)).toEqual([]);

  const denied = withUpgradePolicy(f => f !== FREE_LEADER_END_FEATURE, () => executeCommand(model, {
    type: "update_drawing_item", itemId: item.id, tag: { ...item.tag!, freeEnd: { x: 1, y: 2 } },
  }));
  expect(denied.ok ? null : denied.error.message).toMatch(/free leader end/);
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      documents.moveTag(ctx, item.id, { x: units.ft(12), y: units.ft(6) });
      const moved = ctx.model.get(item.id);
      expect(moved.kind === "drawing_item" && moved.tag?.freeEnd).toEqual(tip);
      documents.updateTag(ctx, item.id, { freeEnd: null });
      const reset = ctx.model.get(item.id);
      if (reset.kind !== "drawing_item" || !reset.tag) throw new Error("Tag lost its element");
      expect(reset.tag.freeEnd).toBeUndefined();
      expect(tagLeaderTarget(model, view, reset.tag)).toEqual({ x: 1500, y: 1000 });
      expect(ctx.model.get(pipe.id)).toEqual(pipe);

      const riser = documents.diagram(ctx, { name: "Drainage", kind: "plumbing_riser" });
      const key = pipe.id + "#pipe#0";
      const offset = () => {
        const el = ctx.model.get(riser);
        if (el.kind !== "view") throw new Error("Missing riser");
        return el.props?.diagram?.hints?.textOffsets?.[key];
      };
      const saved = { dx: 15, dy: -6, anchor: { x: 20, y: 24 } };
      documents.setDiagramLabel(ctx, riser, key, saved);
      documents.setDiagramLabel(ctx, riser, key, { freeEnd: { x: units.in(1), y: 31 } });
      expect(offset()).toEqual({ ...saved, freeEnd: { x: 25.4, y: 31 } });
      documents.setDiagramLabel(ctx, riser, key, { freeEnd: null });
      expect(offset()).toEqual(saved);
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "reset-end" });
  expect(result.kind).toBe("edits");
});

it.each(["free end leaders", "leader endpoint", "move leader tip", "reattach leader"])("finds the edit for %s", query => {
  expect(searchReference(query, 3).map(hit => hit.name)).toContain("documents.updateTag");
});
