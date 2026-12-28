/** Structural edition identities, not a claim that design provisions are implemented.
 * Code of Record stores these values independently; a calculation must explicitly
 * declare verified support for the exact family + edition + rule it uses.
 */
export const STRUCTURAL_CODE_EDITIONS = {
  ibc: ["2018", "2021", "2024"],
  asce7: ["2016", "2022"],
  aisc360: ["2016", "2022"],
  aci318: ["2014", "2019", "2025"],
  /** ANSI/AWC NDS, National Design Specification for Wood Construction. */
  nds: ["2018", "2024"],
  /** ANSI/AWC SDPWS, Special Design Provisions for Wind and Seismic. */
  sdpws: ["2015", "2021"],
  /** The International Residential Code for One- and Two-Family Dwellings. */
  irc: ["2018", "2021", "2024"],
  /** AISI S100, the design of cold-formed steel members. 2016 includes its 2020 reaffirmation and Supplement 2. */
  aisi_s100: ["2012", "2016", "2024"],
  /** AISI S240, cold-formed steel structural framing. */
  aisi_s240: ["2015", "2020"],
  /** AISI S400, seismic design of cold-formed steel structural systems. */
  aisi_s400: ["2015", "2020"],
  /** TMS 402, Building Code Requirements for Masonry Structures (with TMS 602, its specification). */
  tms402: ["2013", "2016", "2022"],
} as const;

export type StructuralCodeFamily = keyof typeof STRUCTURAL_CODE_EDITIONS;

export const STRUCTURAL_CODE_IDENTITIES: Readonly<Record<StructuralCodeFamily, { readonly instrument: string; readonly discipline: string; readonly label: string }>> = {
  ibc: { instrument: "IBC", discipline: "structural", label: "IBC" },
  asce7: { instrument: "ASCE 7", discipline: "structural.asce7", label: "ASCE/SEI 7" },
  aisc360: { instrument: "AISC 360", discipline: "structural.aisc360", label: "AISC 360" },
  aci318: { instrument: "ACI 318", discipline: "structural.aci318", label: "ACI 318" },
  nds: { instrument: "NDS", discipline: "structural.nds", label: "NDS" },
  sdpws: { instrument: "SDPWS", discipline: "structural.sdpws", label: "SDPWS" },
  irc: { instrument: "IRC", discipline: "structural.irc", label: "IRC" },
  aisi_s100: { instrument: "AISI S100", discipline: "structural.aisi_s100", label: "AISI S100" },
  aisi_s240: { instrument: "AISI S240", discipline: "structural.aisi_s240", label: "AISI S240" },
  aisi_s400: { instrument: "AISI S400", discipline: "structural.aisi_s400", label: "AISI S400" },
  tms402: { instrument: "TMS 402", discipline: "structural.tms402", label: "TMS 402" },
};

export type StructuralEditionResolution =
  | { readonly ok: true; readonly family: StructuralCodeFamily; readonly edition: string; readonly instrument: string; readonly source: string }
  | { readonly ok: false; readonly reason: string };

/** A confirmed project record is required. No IBC-to-ASCE/AISC/ACI inference. */
export function resolveStructuralEdition(
  family: StructuralCodeFamily,
  record: { readonly instrument: string; readonly edition: string; readonly confirmed: boolean; readonly sourceReference?: string } | null,
): StructuralEditionResolution {
  const identity = STRUCTURAL_CODE_IDENTITIES[family];
  if (!record || !record.confirmed) return { ok: false, reason: `${identity.label} has no confirmed Code of Record. Confirm its edition and source before applying edition-specific rules.` };
  if (record.instrument !== identity.instrument) return { ok: false, reason: `Expected ${identity.instrument}, received ${record.instrument}. Review the project's Code of Record.` };
  const supported: readonly string[] = STRUCTURAL_CODE_EDITIONS[family];
  if (!supported.includes(record.edition)) return { ok: false, reason: `${identity.label} ${record.edition} is not in this release's edition catalogue (${supported.join(", ")}). No fallback edition was applied.` };
  if (!record.sourceReference?.trim()) return { ok: false, reason: `${identity.label} ${record.edition} has no source reference. Record its adoption basis first.` };
  return { ok: true, family, edition: record.edition, instrument: identity.instrument, source: record.sourceReference.trim() };
}

/** Rule availability is independent of whether an edition can be recorded.
 * Until a provision has a separately reviewed implementation, fail closed.
 */
export function requireStructuralRule(
  resolved: StructuralEditionResolution,
  rule: string,
  implemented: readonly { readonly family: StructuralCodeFamily; readonly edition: string; readonly rule: string }[] = [],
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!resolved.ok) return resolved;
  if (implemented.some((item) => item.family === resolved.family && item.edition === resolved.edition && item.rule === rule)) return { ok: true };
  return { ok: false, reason: `${STRUCTURAL_CODE_IDENTITIES[resolved.family].label} ${resolved.edition}: ${rule} has no verified calculation implementation. The selected edition is recorded, not automatically calculated.` };
}
