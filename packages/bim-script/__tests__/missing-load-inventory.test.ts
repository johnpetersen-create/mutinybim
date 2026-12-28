/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { referenceBuilding } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { defineScript, runScript, sliceModel } from "../src";

it("reads missing load evidence through the inventory while sizing still refuses", async () => {
  installFirstPartyAddOns();
  const b = referenceBuilding();
  b.place("u", "receptacle", { voltage: 120 }, "U-1");
  b.ok({ type: "create_service_link", linkId: "c-u", sourceId: "l1", positions: [31], members: [{ elementId: "u" }] });
  function preview(sizing: boolean) {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["part", "part_type", "service_link", "service_catalog"] },
      parameters: {},
      run(ctx) {
        if (sizing) ctx.report("sizing", ctx.read("electrical.loads", { panel: "L1", nec_edition: "2023" }));
        else {
          ctx.report("local", ctx.read("electrical.load_inventory", { panel: "L1" }));
          ctx.report("sibling", ctx.read("electrical.load_inventory", { panel: "H1" }));
        }
      },
    });
    return runScript(script, { slice: sliceModel(b.head, script.manifest.reads), values: {}, scriptHash: "sha256:load-inventory" });
  }
  const out = await preview(false);
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  const missing = [{ linkId: "c-u", elementIds: ["u"], message: expect.stringContaining("U-1") }];
  expect(out.report?.find((row) => row.label === "local")?.value).toMatchObject({ complete: false, recordedVa: expect.any(Number), missing });
  expect(out.report?.find((row) => row.label === "sibling")?.value).toMatchObject({ complete: true, missing });
  await expect(preview(true)).rejects.toThrow(/incomplete|missing load/i);
});
