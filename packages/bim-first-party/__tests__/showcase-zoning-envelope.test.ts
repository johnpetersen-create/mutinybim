// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet C-117: Parcel B-1's buildable footprint derived from a
 * setback per edge. The block derives it live each time the sheet draws or
 * prints: it prints each edge's role, setback and source, the unverified rear
 * setback as a not-checked result, and the drawn setback zone's fit; raising the
 * stored rear setback makes that drawn zone stale on the printed page, and an undo
 * puts it back.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, planCommit, renderCalcBlock, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { evaluateZoningCheck, evaluateZoningEnvelope, type ZoningEnvelopeResult } from "@permitzip/bim-pack-civil";
import { SHOWCASE_ZONING_ENVELOPE_INPUT, ZONING_ENVELOPE_BLOCK, ZONING_ENVELOPE_SHEET } from "../src/seed/showcase-zoning-envelope";

installFirstPartyAddOns();

const FT = 304.8;
const sf = (mm2: number | null) => Math.round((mm2 ?? Number.NaN) / (FT * FT)).toLocaleString("en-US");

function read(m: ModelState): ZoningEnvelopeResult {
  const env = evaluateZoningEnvelope(m, SHOWCASE_ZONING_ENVELOPE_INPUT, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in env) throw new Error(env.refused);
  return env;
}

function block(m: ModelState): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[ZONING_ENVELOPE_BLOCK];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("C-117 has no zoning envelope block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, ZONING_ENVELOPE_SHEET, { projectName: "Showcase" }));

describe("Showcase C-117: buildable footprint from setbacks", () => {
  const model = createShowcaseDemoModel();

  it("prints each edge's setback and source, the footprint, and the drawn zone's fit", () => {
    const env = read(model);
    expect(env).toMatchObject({ state: "not_checked", geometry: "exact", unverified: ["rear setback"], drawn: { zoneId: "civil-setback-1", fit: "matches" } });
    expect(sf(env.footprintAreaMm2)).toBe("31,640");
    expect(model.elements[ZONING_ENVELOPE_SHEET]).toMatchObject({ kind: "sheet", number: "C-117" });
    const text = block(model);
    expect(text).toContain("| 31,640 | sf |");
    expect(text).toContain("Result | NOT CHECKED (UNVERIFIED)");
    expect(text).toContain("Stored on the parcel as civil.rear_setback_ft");
    expect(text).toContain("| UNVERIFIED");
    expect(text).toContain("matches the derived footprint");
    const svg = page(model);
    expect(svg).toContain("BUILDABLE FOOTPRINT (LIVE FROM THE PARCEL)");
    expect(svg).toContain(">31,640<");
    expect(svg).toContain("DERIVED BUILDABLE ENVELOPE");
    expect(text).toContain("Zoning controls & massing check");
    expect(text).toContain("Max 3D envelope volume");
    expect(text).toContain("Building height");
    expect(text).toContain("35 ft (grade)");
    expect(text).toContain("Lot coverage");
    expect(text).toContain("PASS");

    const check = evaluateZoningCheck(model, SHOWCASE_ZONING_ENVELOPE_INPUT, WHOLE_MODEL_READ_SCOPE);
    if ("refused" in check) throw new Error(check.refused);
    expect(check.overall).toBe("not_checked");
    expect(check.controls.find((c) => c.control === "setbacks")?.result).toBe("not_checked");
    expect(check.controls.find((c) => c.control === "height")?.result).toBe("pass");
    expect(check.controls.find((c) => c.control === "coverage")?.result).toBe("pass");
    expect(check.controls.find((c) => c.control === "far")?.result).toBe("pass");

    // Tighter 20 ft height cap fails against Showcase Building A's 2-storey height.
    const lowCap = evaluateZoningCheck(model, {
      ...SHOWCASE_ZONING_ENVELOPE_INPUT,
      heightCap: { valueMm: 20 * FT, basis: "grade", source: "Test tighter cap", verified: true },
    }, WHOLE_MODEL_READ_SCOPE);
    if ("refused" in lowCap) throw new Error(lowCap.refused);
    expect(lowCap.overall).toBe("fail");
    expect(lowCap.controls.find((c) => c.control === "height")?.result).toBe("fail");
  });

  it("catches the drawn setback zone going stale when the stored rear setback changes, and follows the undo", () => {
    const actor = { id: "c117-test", name: "C-117 test", kind: "human" } as const;
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "c117-test-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-28T12:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    // The rear setback stored on the parcel goes from 12 to 18 ft: the drawn zone, still 12 ft from the north line, is now 6 ft too close.
    const { model: edited, changeset } = commit(model, { type: "set_element_values", elementIds: ["civil-parcel-1"], values: { "civil.rear_setback_ft": 18 } } as Command);
    const env = read(edited);
    expect(env.drawn).toMatchObject({ fit: "outside", breaches: [{ edge: 2, role: "rear" }] });
    const text = block(edited);
    expect(text).toContain("reaches past the rear setback on edge 2 by 6 ft");
    expect(page(edited)).toContain(`>${sf(env.footprintAreaMm2)}<`);

    const { model: undone } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(block(undone)).toBe(block(model));
  });

  it("prints without collisions, overhangs or overlaps", () => {
    const proof = sheetProof(model, ZONING_ENVELOPE_SHEET, { projectName: "Showcase" });
    expect(proof.counts.collision).toBe(0);
    expect(proof.counts.tight).toBe(0);
    expect(proof.counts.viewport_overhang).toBe(0);
    expect(proof.counts.viewport_overlap).toBe(0);
    expect(proof.counts.title_block_overflow).toBe(0);
    expect(proof.counts.note_overhang).toBe(0);
  });
});
