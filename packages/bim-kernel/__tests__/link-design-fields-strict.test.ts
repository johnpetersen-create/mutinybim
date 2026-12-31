/**
 * @jest-environment node
 *
 * A served-from link's design fields refuse a key they don't take, by name,
 * with the fields that can be set (issue #276). On the old code the nested
 * object dropped it: `edit_service_link` with `electrical: { shunt_trip: true }`
 * previewed and saved as one edit that changed nothing.
 */
import { commandIssueMessage, commandSchema } from "@permitzip/bim-kernel";

const FIELDS = "ratingA, frameA, loadClass, conductors, lengthFt, feederType";

function refusal(raw: Record<string, unknown>): string {
  const parsed = commandSchema.safeParse(raw);
  if (parsed.success) throw new Error(`${String(raw.type)} was accepted: ${JSON.stringify(parsed.data)}`);
  return commandIssueMessage(parsed.error, raw);
}

describe("a link's design fields are checked, not dropped", () => {
  it("an edit with a field the link doesn't have is refused by name, with the fields it does have", () => {
    const message = refusal({ type: "edit_service_link", linkId: "c1", electrical: { shunt_trip: true } });
    expect(message).toBe(`edit_service_link doesn't take shunt_trip (at electrical), so nothing was sent rather than dropping it. electrical takes: ${FIELDS}.`);
  });

  it("the same inside a one-step batch, as a script's ctx.edit sends it", () => {
    const message = refusal({ type: "batch_edits", commands: [{ type: "edit_service_link", linkId: "c1", electrical: { ratingA: 20, shunt_trip: true } }] });
    expect(message).toBe(`edit_service_link doesn't take shunt_trip (at commands.0.electrical), so nothing was sent rather than dropping it. electrical takes: ${FIELDS}.`);
  });

  it("creating a link with one is refused too, and a misspelt conductor field names the conductor fields", () => {
    expect(refusal({ type: "create_service_link", linkId: "c1", sourceId: "p1", members: [], electrical: { ratingA: 20, poles: 2 } })).toMatch(/^create_service_link doesn't take poles \(at electrical\), .* electrical takes: ratingA, /);
    expect(refusal({ type: "create_service_link", linkId: "c1", sourceId: "p1", members: [], electrical: { conductors: { sets: 1, phaseSize: "12", material: "cu", groundsize: "12" } } })).toMatch(
      /^create_service_link doesn't take groundsize \(at electrical\.conductors\), .* electrical\.conductors takes: sets, phaseSize, neutralSize, groundSize, groundRole, material\.$/,
    );
  });

  it("requires a ground size for either bonding role on creation and edit", () => {
    const conductors = { sets: 1, phaseSize: "4/0", material: "cu" };
    for (const link of [
      { type: "create_service_link", linkId: "c1", sourceId: "p1", members: [] },
      { type: "edit_service_link", linkId: "c1" },
    ]) {
      for (const groundRole of ["ssbj", "egc"]) {
        const withRole = { ...conductors, groundRole };
        expect(commandSchema.safeParse({ ...link, electrical: { conductors: withRole } }).success).toBe(false);
        const electrical = { conductors: { ...withRole, groundSize: "2" } };
        expect(commandSchema.parse({ ...link, electrical })).toMatchObject({ electrical });
      }
    }
  });

  it("the fields it has still parse, and null still clears one", () => {
    expect(commandSchema.safeParse({ type: "edit_service_link", linkId: "c1", electrical: { ratingA: 30, frameA: null, conductors: { sets: 1, phaseSize: "10", material: "cu" } } }).success).toBe(true);
    expect(commandSchema.safeParse({ type: "create_service_link", linkId: "c1", sourceId: "p1", members: [], electrical: { ratingA: 20, lengthFt: 40, feederType: "F20" } }).success).toBe(true);
  });
});
