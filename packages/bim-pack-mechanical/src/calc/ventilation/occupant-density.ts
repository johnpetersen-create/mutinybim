import type { OccupantDensityRow, OccupantDensitySource } from "@permitzip/bim-kernel";
import { useRowCite, type VentilationUseSource } from "./space";
import { VENTILATION_STANDARDS, ventilationCite } from "./standards";

/**
 * The occupant densities outdoor air is sized with, as the kernel's
 * `occupancyOf` reads them: the space-use library's people per 1,000 ft² with
 * the table row each cites, the clause that makes the table's count a
 * minimum, and the exception that lets approved statistical data stand in for
 * it. Clause numbers are not checked against a code library record yet.
 */
export function occupantDensitySource(uses: VentilationUseSource): OccupantDensitySource {
  const { code, edition } = VENTILATION_STANDARDS.imc;
  return {
    id: `mechanical.${uses.libraryId.replace(/[^a-z0-9]+/gi, "_")}`,
    libraryId: uses.libraryId,
    row(useId): OccupantDensityRow | null {
      const row = uses.get(useId);
      if (!row) return null;
      const density = row.occupantsPer1000Ft2;
      const cite = density ? useRowCite(density.cite) : null;
      return { name: row.name, revision: row.revision, per1000Ft2: density?.value ?? null, cite: cite ? { text: cite.text, verified: cite.verified } : null };
    },
    minimum: ventilationCite(code, edition, "403.3.1.1", false),
    exception: ventilationCite(code, edition, "403.3.1.1, Exception", false),
  };
}
