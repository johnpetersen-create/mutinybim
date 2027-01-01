// SPDX-License-Identifier: Apache-2.0

/** Canonical calc plugin id for IEEE Std 399 / NEC 430.7(B) motor starting voltage dip. */
export const MOTOR_STARTING_VD_CALC_ID = "electrical.motor_starting_vd" as const;

/** Calc plugin semver; reference cases are pinned to this exact version. */
export const MOTOR_STARTING_VD_CALC_VERSION = "1.0.0" as const;

/** Live calc sheet block template id registered on `CALC_SHEET_POINT`. */
export const MOTOR_STARTING_VD_SHEET_ID = "electrical.motor_starting_vd" as const;
