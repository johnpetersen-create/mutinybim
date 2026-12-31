// SPDX-License-Identifier: Apache-2.0
// Read-only residential takeoff summary on a model that pins the Residential add-on.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const manifest = ctx.read<{
      format: string;
      rows: { scopeKind: string; trade: string; assemblyKey: string; netQty: number; orderQty: number; unit: string }[];
    }>("residential.master_takeoff", {});
    const trades = [...new Set(manifest.rows.map((r) => r.trade))].sort();
    ctx.report("Residential master takeoff summary", {
      format: manifest.format,
      rowCount: manifest.rows.length,
      trades,
    });
  },
});
