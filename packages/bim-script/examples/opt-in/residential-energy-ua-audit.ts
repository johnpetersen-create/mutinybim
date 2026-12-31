// SPDX-License-Identifier: Apache-2.0
// Demonstrates the residential Total UA tradeoff determination lifecycle and
// `residential.energy_ua_audit` read on a model that pins `residential`
// (`MUTINYBIM_OPT_IN_ADDONS=bim-pack-residential`):
// 1. Adds the synthetic RES-101 cottage if not already present, with RES-W2 slightly
//    above the prescriptive window U-factor target (1.8 W/m²·K) offset by a high-R
//    attic roof (0.1 W/m²·K).
// 2. Evaluates `residential.energy_ua_tradeoff` directly from the model envelope and
//    records a SHA-384 fingerprinted `record_determination` (`res-ua-tradeoff`).
// 3. Audits the envelope and recorded determination via `residential.energy_ua_audit`.
// 4. When `worsen_south_wall_without_refresh` is true, worsens `res-wall-s` U-factor
//    without refreshing `res-ua-tradeoff` so `residential.envelope_thermal_check`
//    and `residential.energy_ua_audit` flag both the deficient wall and the stale UA study.
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    worsen_south_wall_without_refresh: {
      type: "boolean",
      label: "Worsen south wall U without refreshing determination",
      default: false,
    },
  },
  run(ctx, params) {
    const level = ctx.model.levels()[0];
    if (!level) throw new Error("This example needs a level.");
    ctx.note({ publicNote: "Evaluate, record, and audit a fingerprinted residential Total UA tradeoff study on RES-101." });

    if (!ctx.model.ofKind("wall").some((w) => w.id === "res-wall-s")) {
      const { commands } = ctx.read<{ commands: Parameters<typeof ctx.edit>[0][] }>("residential.showcase_commands", {
        levelId: level.id,
      });
      for (const cmd of commands) ctx.edit(cmd);
    }

    ctx.edit({
      type: "set_element_values",
      elementIds: ["res-win-2"],
      values: { "architecture.thermal_transmittance": 1.8 },
    });
    ctx.edit({
      type: "set_element_values",
      elementIds: ["res-roof-1"],
      values: { "architecture.thermal_transmittance": 0.1 },
    });

    const hasRecorded = ctx.model.ofKind("determination").some((d) => d.id === "res-ua-tradeoff");
    if (!hasRecorded) {
      const ua = ctx.calc({ calc: "residential.energy_ua_tradeoff", inputs: { climate_zone: "4C" } });
      if (!ua.ok) throw new Error(ua.reason);
      const detail = ua.run.detail as {
        readonly passes: boolean;
        readonly determinationInputs:
          | readonly { readonly key: string; readonly value?: string | number | boolean; readonly unit?: string }[]
          | null;
      };
      if (!detail.passes || !detail.determinationInputs) {
        throw new Error("Expected cottage envelope Total UA study to pass with fingerprinted determination inputs.");
      }
      ctx.edit({
        type: "record_determination",
        determinationId: "res-ua-tradeoff",
        subject: { kind: "model" },
        key: "residential.energy_ua_tradeoff",
        value: "pass",
        inputs: detail.determinationInputs.map((i) => ({
          key: i.key,
          ...(i.value !== undefined ? { value: i.value } : {}),
          ...(i.unit !== undefined ? { unit: i.unit } : {}),
        })),
        reasoning: "High-R attic offsets RES-W2 window U-factor under IECC R402.1.5 Total UA screening.",
        decidedBy: "Residential Example",
        confidence: "high",
      });
    }

    if (params.worsen_south_wall_without_refresh) {
      ctx.edit({
        type: "set_element_values",
        elementIds: ["res-wall-s"],
        values: { "architecture.thermal_transmittance": 0.65 },
      });
    }

    const audit = ctx.read<{
      readonly uaPassed: boolean;
      readonly envelopePassesUa: boolean;
      readonly envelopeFingerprint: string | null;
      readonly provisionSetId: string;
    }>("residential.energy_ua_audit", {});

    const thermalFindings = checks
      .clashes(ctx, { ruleset: "issue", maxFindings: 50 })
      .filter((f) => f.rule === "residential.envelope_thermal_check")
      .map((f) => ({ elementIds: f.elementIds, message: f.message }));

    ctx.report("Residential Total UA tradeoff lifecycle", {
      uaStatus: audit.envelopePassesUa ? "pass" : "fail",
      uaPassed: audit.uaPassed,
      provisionSetId: audit.provisionSetId,
      envelopeFingerprint: audit.envelopeFingerprint,
      thermalFindingCount: thermalFindings.length,
      thermalFindings,
    });
  },
});
