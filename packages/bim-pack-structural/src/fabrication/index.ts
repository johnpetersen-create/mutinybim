// SPDX-License-Identifier: Apache-2.0
import { utf8Bytes } from "@permitzip/bim-kernel";
import { ExportTargetError, type ExportTargetDef } from "@permitzip/bim-kernel/formats";
import { storedZip } from "@permitzip/bim-kernel/stored-zip";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { FABRICATION_LABEL, shearPlatePackage } from "./shear-plate";

export const SHEAR_PLATE_FABRICATION_ID = "struct.shear_plate_fabrication";
const said = (problems: readonly string[]): string => problems.map((p) => (p.endsWith(".") ? p : `${p}.`)).join(" ");

/** The report a script reads before it asks for the files. It makes and checks every file, then leaves them out. */
export const SHEAR_PLATE_FABRICATION_READ: PackReadDef = {
  id: SHEAR_PLATE_FABRICATION_ID,
  label: "Structural: checks an experimental fabrication package, not for fabrication, for a beam with a single plate at each end",
  run(model, input, scope) {
    if (!scope) return { refused: "The host must confirm which kinds of element the script holds before this can look for other members on the beam." };
    const made = shearPlatePackage(model, input, { scope });
    return "problems" in made ? { refused: said(made.problems) } : { ...made.report, files: made.files.map((f) => f.name) };
  },
};

/** The same package as one ZIP. Any problem is an error, so there is never a ZIP with a part missing or unchecked. */
export const SHEAR_PLATE_FABRICATION_EXPORT_TARGET: ExportTargetDef = {
  id: SHEAR_PLATE_FABRICATION_ID,
  label: "Shear plate fabrication files, experimental (ZIP)",
  extension: ".zip",
  mediaType: "application/zip",
  scopes: ["elements"],
  write({ model, scope, options, fileName, timeStamp }) {
    const input = options ?? {}, ids: readonly unknown[] = scope.kind === "elements" ? scope.ids : [];
    if (ids.length !== 3 || ![input.beam, input.startColumn, input.endColumn].every((id) => ids.includes(id))) throw new ExportTargetError("Choose the beam and its two columns. Nothing was written.");
    const made = shearPlatePackage(model, input, { timeStamp });
    if ("problems" in made) throw new ExportTargetError(`${said(made.problems)} Nothing was written.`);
    const { report, files } = made;
    const stem = (fileName ?? `${report.members.beam.name}-shear-plates`).replace(/\.zip$/i, "").replace(/^NOT[-_ ]FOR[-_ ]FABRICATION/i, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[._-]+|[.-]+$/g, "") || "shear-plates";
    return {
      bytes: storedZip(files.map(({ name, data }) => ({ name, data: typeof data === "string" ? utf8Bytes(data) : data }))),
      fileName: `NOT-FOR-FABRICATION_${stem}.zip`,
      summary: `${FABRICATION_LABEL}: 1 beam, 2 plates and ${report.bolts.count} bolts, 2 drawings and 2 NC1 files`,
      warnings: [`${FABRICATION_LABEL}. ${report.note}`, ...report.warnings],
      counts: { drawings: 2, nc1: 2, bolts: report.bolts.count },
    };
  },
};
