// SPDX-License-Identifier: Apache-2.0
/**
 * Policy-driven structural beam serviceability evaluation.
 *
 * Reads the host's shared firm/project policy context (`struct.deflection_limits`
 * lookup table, `design_limit` records, `code_of_record.structural`, and
 * explicit member criteria) via `structural.serviceability(ctx)`.
 *
 * When no policy library or `struct.deflection_limits` table is configured,
 * every beam is explicitly reported as unevaluated (`unavailable_library`,
 * `missing_table`, or `invalid_table`) rather than silently passing.
 */
import { defineScript, structural } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["beam", "column", "slab", "component", "part", "part_type", "element_type", "organization", "determination"],
  },
  parameters: {
    beamId: { type: "text", label: "Optional beam element ID", default: "" },
  },
  run(ctx, params) {
    const beamId = typeof params.beamId === "string" && params.beamId.trim() ? params.beamId.trim() : undefined;
    const report = structural.serviceability(ctx, beamId ? { beamId } : {});
    ctx.report("Structural serviceability", {
      policyScopeKey: report.policyScopeKey,
      policyRevision: report.policyRevision,
      policyAvailability: report.policyAvailability,
      tableStatus: report.tableStatus,
      tableName: report.tableName,
      tableLayer: report.tableLayer,
      tableCitation: report.tableCitation,
      tableReason: report.tableReason,
      codeOfRecord: report.codeOfRecord,
      beamCount: report.beams.length,
      beams: report.beams.slice(0, 20).map((b) => ({
        beamId: b.beamId,
        mark: b.mark,
        memberApplication: b.memberApplication,
        status: b.status,
        missingDataState: b.missingDataState,
        statusLabel: b.statusLabel,
        reason: b.reason,
        governing: b.governing,
      })),
    });
  },
});
