// SPDX-License-Identifier: Apache-2.0
// Recorded by packages/bim-script/__tests__/declared-motion.test.ts with RECORD_MOTION=1.
export const LIFT_REPORT = [
  {
    "label": "200 mm minimum",
    "value": "clear"
  },
  {
    "label": "400 mm minimum",
    "value": "blocked"
  },
  {
    "label": "Beam over deck",
    "value": "blocked"
  }
] as const;
export const MOMENT_REPORT = [
  {
    "label": "Margin of 5 N.m",
    "value": "clear"
  },
  {
    "label": "Margin of 6 N.m",
    "value": "blocked"
  }
] as const;
