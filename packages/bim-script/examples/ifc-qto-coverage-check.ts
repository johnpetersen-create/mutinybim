// SPDX-License-Identifier: Apache-2.0
/**
 * Check that every modeled wall, slab, beam and column would leave an IFC
 * export with a base quantity set of its own.
 *
 * `ifc.exportReport` runs the same IFC writer as
 * `documents.exportModel(ctx, { format: "ifc" })` without writing a file and
 * returns per-class `coverage` (`elements`, `withPropertySet`,
 * `withQuantitySet`). This script checks `IfcWall`, `IfcSlab`, `IfcBeam` and
 * `IfcColumn` and fails in plain words naming every class and count that would
 * leave without a quantity set.
 *
 * Pass `strict: true` to stop the script with an error when any of those four
 * classes has missing quantity sets. On an empty model with no walls, slabs,
 * beams or columns it reports cleanly with zero edits. On Showcase, sheet
 * G-932 shows the per-class coverage table alongside this check.
 *
 * Run it: `npm run example -- ifc-qto-coverage-check --showcase`. Writes no
 * file and makes no edit.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

const REQUIRED_QTO_CLASSES = ["IfcWall", "IfcSlab", "IfcBeam", "IfcColumn"] as const;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    strict: {
      type: "boolean",
      label: "Stop with an error when quantity sets are missing",
      default: false,
    },
  },
  run(ctx, { strict }) {
    // Walks the whole model once, like an IFC export, without writing a file.
    const report = ifc.exportReport(ctx);
    const classes = REQUIRED_QTO_CLASSES.map((ifcClass) => {
      const row = report.coverage[ifcClass];
      const elements = row?.elements ?? 0;
      const withQuantitySet = row?.withQuantitySet ?? 0;
      const missingQuantitySet = Math.max(0, elements - withQuantitySet);
      return {
        ifcClass,
        elements,
        withPropertySet: row?.withPropertySet ?? 0,
        withQuantitySet,
        missingQuantitySet,
        status: elements === 0 ? "empty" : missingQuantitySet === 0 ? "pass" : "fail",
      };
    });

    const modeled = classes.filter((row) => row.elements > 0);
    if (modeled.length === 0) {
      ctx.report("IFC quantity-set check", {
        status: "empty",
        schema: report.schema,
        message: "No walls, slabs, beams or columns in the model yet; draw a building element or run with --showcase.",
        classes,
        missing: [],
      });
      ctx.label("Check IFC base quantity sets (no building elements yet)");
      return;
    }

    const missing = modeled.filter((row) => row.missingQuantitySet > 0);
    if (missing.length > 0) {
      const details = missing.map(
        (row) => `${row.ifcClass}: ${row.missingQuantitySet} of ${row.elements} without a base quantity set`,
      );
      const message = `FAIL: IFC export would leave building elements without base quantity sets — ${details.join("; ")}.`;
      ctx.report("IFC quantity-set check", {
        status: "fail",
        schema: report.schema,
        message,
        classes,
        missing: details,
      });
      ctx.label(`IFC quantity-set check failed (${missing.map((row) => row.ifcClass).join(", ")})`);
      if (strict) throw new Error(message);
      return;
    }

    const summary = modeled.map((row) => `${row.ifcClass} (${row.withQuantitySet}/${row.elements})`).join(", ");
    ctx.report("IFC quantity-set check", {
      status: "pass",
      schema: report.schema,
      message: `PASS: every modeled wall, slab, beam and column carries a base quantity set (${summary}).`,
      classes,
      missing: [],
    });
    ctx.label("IFC quantity-set check passed");
  },
});
