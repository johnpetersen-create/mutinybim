// SPDX-License-Identifier: Apache-2.0
/**
 * Shared identifier and version constants for `electrical.cable_tray_nec392`
 * (NFPA 70 / NEC 2023 Article 392 Cable Tray Fill, §392.80 Ampacity Adjustment,
 * §392.20 Voltage Separation, and NEMA VE 1 / VE 2 Structural Load Class).
 * Kept leaf-only to avoid circular imports between the calc, references, and sheet block.
 */
export const CABLE_TRAY_NEC392_CALC_ID = "electrical.cable_tray_nec392" as const;
export const CABLE_TRAY_NEC392_CALC_VERSION = "1.0.0" as const;
export const CABLE_TRAY_NEC392_SHEET_ID = CABLE_TRAY_NEC392_CALC_ID;
