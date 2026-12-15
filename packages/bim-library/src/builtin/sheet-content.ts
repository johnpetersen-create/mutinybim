import type { SpecSheetItem, StandardLegendItem } from "../items/sheet-items";

/**
 * Built-in starter sheet-content library items shipped with `AEC_LIBRARY`:
 * - `specSheets`: CSI MasterFormat Division 23 (Mechanical), Division 26
 *   (Electrical), and Division 22 (Plumbing) outline specification sheets.
 * - `standardLegends`: discipline-scoped live `LegendTableSpec` presets for
 *   one-click placement on construction sheets.
 *
 * Firms override or extend these in their own library scopes; the open-source
 * built-in scope carries only generic industry-standard engineering content.
 */

export const BUILTIN_SPEC_SHEET_MECHANICAL_ID = "aec:spec_sheet:mechanical_div23";
export const BUILTIN_SPEC_SHEET_ELECTRICAL_ID = "aec:spec_sheet:electrical_div26";
export const BUILTIN_SPEC_SHEET_PLUMBING_ID = "aec:spec_sheet:plumbing_div22";

export const BUILTIN_LEGEND_MECHANICAL_ID = "aec:legend:mechanical";
export const BUILTIN_LEGEND_ELECTRICAL_ID = "aec:legend:electrical";
export const BUILTIN_LEGEND_PLUMBING_ID = "aec:legend:plumbing";

export const BUILTIN_SPEC_SHEETS: readonly SpecSheetItem[] = [
  {
    id: BUILTIN_SPEC_SHEET_MECHANICAL_ID,
    revision: 1,
    key: "aec:spec_sheet:mechanical_div23",
    name: "Division 23 — Mechanical Specifications",
    discipline: "mechanical",
    csiDivision: "23",
    codeBasis: "IMC 2021 / ASHRAE 62.1 / ASHRAE 90.1 / SMACNA",
    description: "CSI Division 23 HVAC outline specifications covering general requirements, sheet metal ductwork, insulation, and TAB.",
    definition: {
      kind: "spec_sheet",
      csiDivision: "23",
      codeBasis: "IMC 2021 / ASHRAE 62.1 / ASHRAE 90.1 / SMACNA",
      sections: [
        {
          csiNumber: "23 05 00",
          heading: "COMMON WORK RESULTS FOR HVAC",
          clauses: [
            "Furnish and install complete, operational HVAC systems in compliance with IMC 2021, ASHRAE 62.1, ASHRAE 90.1, and local AHJ amendments.",
            "Submit equipment submittals, fan performance curves, sound power data, and coordinated ductwork shop drawings prior to fabrication.",
          ],
        },
        {
          csiNumber: "23 31 13",
          heading: "METAL DUCTS",
          clauses: [
            "Fabricate rectangular and round sheet metal ductwork from ASTM A653 G90 galvanized steel per SMACNA HVAC Duct Construction Standards.",
            "Seal all transverse joints and longitudinal seams to SMACNA Seal Class A using UL 181A/B listed mastic or foil tape.",
            "Install manual quadrant volume balancing dampers on all branch takeoffs; limit flexible duct connections to 5 ft maximum length.",
          ],
        },
        {
          csiNumber: "23 07 13",
          heading: "DUCT & PIPING INSULATION",
          clauses: [
            "Insulate concealed supply and outdoor air ducts with minimum R-6 fiberglass wrap with continuous FSK vapor retarder; exterior ducts minimum R-8 with weatherproof jacket.",
            "Insulate hydronic piping per ASHRAE 90.1 Table 6.8.3-1 with high-density inserts and 180° galvanized shields at all clevis hangers.",
          ],
        },
        {
          csiNumber: "23 05 93",
          heading: "TESTING, ADJUSTING, AND BALANCING",
          clauses: [
            "Retain an independent AABC or NEBB certified agency to test and balance all air and hydronic systems within +/-10% of scheduled design values and submit a certified TAB report.",
          ],
        },
      ],
    },
  },
  {
    id: BUILTIN_SPEC_SHEET_ELECTRICAL_ID,
    revision: 1,
    key: "aec:spec_sheet:electrical_div26",
    name: "Division 26 — Electrical Specifications",
    discipline: "electrical",
    csiDivision: "26",
    codeBasis: "NFPA 70 (NEC 2023) / IECC / UL",
    description: "CSI Division 26 electrical outline specifications covering conductors, raceways, grounding, and panelboards.",
    definition: {
      kind: "spec_sheet",
      csiDivision: "26",
      codeBasis: "NFPA 70 (NEC 2023) / IECC / UL",
      sections: [
        {
          csiNumber: "26 05 00",
          heading: "COMMON WORK RESULTS FOR ELECTRICAL",
          clauses: [
            "Furnish and install complete electrical power, lighting, and grounding systems per NFPA 70 (NEC 2023), IECC, and local AHJ amendments.",
            "All equipment and materials shall be new, UL-listed for the intended application, and labeled with available fault current per NEC 110.24.",
          ],
        },
        {
          csiNumber: "26 05 19",
          heading: "LOW-VOLTAGE ELECTRICAL POWER CONDUCTORS",
          clauses: [
            "Conductors shall be 98% conductivity copper, 600V insulated Type THHN/THWN-2, minimum #12 AWG for power and lighting branch circuits.",
            "Size feeders and branch circuits to limit voltage drop to 3% branch / 5% combined maximum at design load.",
          ],
        },
        {
          csiNumber: "26 05 33",
          heading: "RACEWAYS AND BOXES",
          clauses: [
            "Concealed interior branch circuit raceways shall be galvanized EMT with steel set-screw fittings; wet or exterior locations shall use compression raintight fittings or RMC.",
            "Provide dedicated green insulated copper equipment grounding conductor in all raceways per NEC Article 250.",
          ],
        },
        {
          csiNumber: "26 24 16",
          heading: "PANELBOARDS & OVERCURRENT PROTECTION",
          clauses: [
            "Panelboards shall have copper bussing, bolt-on molded-case circuit breakers, full AIC rating exceeding available fault current, and typed circuit directories.",
            "Maintain NEC 110.26 working space clearances in front of all switchboards, panelboards, transformers, and disconnects.",
          ],
        },
      ],
    },
  },
  {
    id: BUILTIN_SPEC_SHEET_PLUMBING_ID,
    revision: 1,
    key: "aec:spec_sheet:plumbing_div22",
    name: "Division 22 — Plumbing Specifications",
    discipline: "plumbing",
    csiDivision: "22",
    codeBasis: "IPC 2021 / IFGC 2021 / IECC / AWWA C651",
    description: "CSI Division 22 plumbing outline specifications covering domestic water, sanitary drainage, insulation, and testing.",
    definition: {
      kind: "spec_sheet",
      csiDivision: "22",
      codeBasis: "IPC 2021 / IFGC 2021 / IECC / AWWA C651",
      sections: [
        {
          csiNumber: "22 05 00",
          heading: "COMMON WORK RESULTS FOR PLUMBING",
          clauses: [
            "Furnish and install complete domestic water, sanitary waste, vent, storm, and fuel gas systems in compliance with IPC 2021, IFGC 2021, and local utility standards.",
            "All potable water piping, valves, and fixtures shall be NSF/ANSI 61 and 372 lead-free certified.",
          ],
        },
        {
          csiNumber: "22 11 16",
          heading: "DOMESTIC WATER PIPING",
          clauses: [
            "Above-grade domestic cold, hot, and hot water recirculation piping shall be Type L hard-drawn copper (ASTM B88) with lead-free solder or press-connect fittings.",
            "Provide full-port ball isolation valves at each branch main, riser base, and equipment connection.",
          ],
        },
        {
          csiNumber: "22 13 16",
          heading: "SANITARY WASTE AND VENT PIPING",
          clauses: [
            "Slope horizontal sanitary drainage piping minimum 1/4 in./ft for 2-1/2 in. and smaller, and 1/8 in./ft for 3 in. and larger.",
            "Provide accessible cleanouts at the base of all stacks, changes of direction greater than 45°, and maximum 100 ft intervals.",
          ],
        },
        {
          csiNumber: "22 07 19",
          heading: "INSULATION, FLUSHING & PRESSURE TESTING",
          clauses: [
            "Insulate domestic hot water and recirculation piping per IECC Table C404.4.1; insulate domestic cold water piping in unconditioned spaces to prevent condensation.",
            "Hydrostatically pressure-test all piping prior to concealment and disinfect potable water lines per AWWA C651.",
          ],
        },
      ],
    },
  },
];

export const BUILTIN_STANDARD_LEGENDS: readonly StandardLegendItem[] = [
  {
    id: BUILTIN_LEGEND_MECHANICAL_ID,
    revision: 1,
    key: "aec:legend:mechanical",
    name: "Mechanical Symbols & Ductwork Legend",
    discipline: "mechanical",
    title: "MECHANICAL LEGEND",
    description: "Live model-driven mechanical legend showing active air/hydronic systems, double-line duct rise/drop symbols, and placed HVAC parts.",
    definition: {
      kind: "legend",
      discipline: "mechanical",
      includeSystems: true,
      includeRiseDrop: true,
      riseDropDetail: "double_line",
      includeParts: true,
      groupBy: "section",
      sortBy: "name",
      showDescriptions: true,
      lineSeparator: "hairline",
      columns: 2,
    },
  },
  {
    id: BUILTIN_LEGEND_ELECTRICAL_ID,
    revision: 1,
    key: "aec:legend:electrical",
    name: "Electrical Symbols & Systems Legend",
    discipline: "electrical",
    title: "ELECTRICAL LEGEND",
    description: "Live model-driven electrical legend showing active power/lighting systems and placed electrical devices, panels, and fixtures.",
    definition: {
      kind: "legend",
      discipline: "electrical",
      includeSystems: true,
      includeRiseDrop: false,
      includeParts: true,
      groupBy: "section",
      sortBy: "name",
      showDescriptions: true,
      lineSeparator: "hairline",
      columns: 2,
    },
  },
  {
    id: BUILTIN_LEGEND_PLUMBING_ID,
    revision: 1,
    key: "aec:legend:plumbing",
    name: "Plumbing Symbols & Piping Legend",
    discipline: "plumbing",
    title: "PLUMBING LEGEND",
    description: "Live model-driven plumbing legend showing active water/sanitary/vent/gas piping systems, single-line rise/drop symbols, and placed fixtures.",
    definition: {
      kind: "legend",
      discipline: "plumbing",
      includeSystems: true,
      includeRiseDrop: true,
      riseDropDetail: "single_line",
      includeParts: true,
      groupBy: "section",
      sortBy: "name",
      showDescriptions: true,
      lineSeparator: "hairline",
      columns: 2,
    },
  },
];

/** Starter CSI specification sheets as built-in library items. */
export function builtinSpecSheetItems(): SpecSheetItem[] {
  return [...BUILTIN_SPEC_SHEETS];
}

/** Starter discipline live legends as built-in library items. */
export function builtinStandardLegendItems(): StandardLegendItem[] {
  return [...BUILTIN_STANDARD_LEGENDS];
}
