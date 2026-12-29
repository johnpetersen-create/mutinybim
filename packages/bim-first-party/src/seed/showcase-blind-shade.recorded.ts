// SPDX-License-Identifier: Apache-2.0
// Recorded from check-blind-shade by blind-shade.test.ts. Do not edit by hand.
export const SHOWCASE_BLIND_SHADE = [
  [
    "Space meets",
    {
      "verdict": "met",
      "stop": "certified"
    }
  ],
  [
    "40 mm interior",
    {
      "verdict": "short",
      "stop": "height-violation"
    }
  ],
  [
    "40 mm end only",
    {
      "verdict": "met",
      "stop": "certified"
    }
  ],
  [
    "Outer envelope only",
    {
      "verdict": "not_proven",
      "stop": "outer-overlap"
    }
  ],
  [
    "Pleated shade meets",
    {
      "verdict": "met",
      "stop": "certified"
    }
  ],
  [
    "Crossed rails",
    {
      "verdict": "short",
      "stop": "rail-order"
    }
  ]
] as const;
