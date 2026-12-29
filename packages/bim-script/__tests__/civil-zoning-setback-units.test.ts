// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { civil, defineScript, runScript, sliceModel, units } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";

installFirstPartyAddOns();
const fresh = withShowcaseFixture();

it("reads ten feet as 3048 mm and refuses a second unit label on a setback", async () => {
  const model = fresh("zoning-setback-units");
  const read = async (value: ReturnType<typeof units.ft>) => {
    const script = defineScript({
      kind: "layout", reads: { kinds: ["zone"] }, parameters: {},
      run(ctx) {
        const control = { value, source: "Test" };
        const result = civil.zoningEnvelope(ctx, "civil-parcel-1", {
          display: "metric", edges: ["front", "side", "rear", "side"],
          setbacks: { front: control, side: control, rear: control },
        });
        const first = result.edges[0]?.setback;
        ctx.report("setback", { mm: first ? units.in_(first, "mm") : null });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:zoning-setback" });
    return out.report?.[0]?.value;
  };
  const malformed = { kind: "length", value: 10, unit: "ft" } as const;
  await expect(read(malformed)).rejects.toThrow(/extra unit field/);
  for (const value of [units.ft(10), units.mm(3048)]) {
    await expect(read(value)).resolves.toEqual({ mm: expect.closeTo(3048, 6) });
  }
});
