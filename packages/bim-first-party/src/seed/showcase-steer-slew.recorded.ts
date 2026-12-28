// SPDX-License-Identifier: Apache-2.0
// Recorded from the check-steer-slew example by packages/bim-script/__tests__/steer-slew-check.test.ts with RECORD_STEER_SLEW=1. Don't edit it by hand.
type Rect = readonly [number, number, number, number];
interface RecordedSlew {
  readonly label: string;
  readonly input: {
    readonly axleSpanMm: number; readonly frontBody: Rect; readonly rearBody: Rect; readonly hingeLimitRad: number;
    readonly legs: readonly { readonly toRad: number; readonly durationS: number }[]; readonly obstacles: readonly { readonly id: string; readonly rect: Rect }[];
  };
  readonly verdict: "clear" | "blocked" | "not proven";
  readonly checkedRange: { readonly leg: number; readonly toRad: number } | null;
  readonly cells: number;
  readonly contact: { readonly leg: number; readonly atRad: number; readonly body: "front" | "rear"; readonly obstacle: string; readonly pointMm: readonly [number, number] } | null;
}

export const RECORDED_SLEWS: readonly RecordedSlew[] = [
  {
    "label": "Open yard",
    "input": {
      "axleSpanMm": 500,
      "frontBody": [
        0,
        1600,
        -50,
        50
      ],
      "rearBody": [
        -850,
        0,
        -50,
        50
      ],
      "hingeLimitRad": 0.61,
      "legs": [
        {
          "toRad": 0.5235987755982988,
          "durationS": 2
        },
        {
          "toRad": 0,
          "durationS": 2
        }
      ],
      "obstacles": []
    },
    "verdict": "clear",
    "checkedRange": {
      "leg": 1,
      "toRad": 0
    },
    "cells": 2,
    "contact": null
  },
  {
    "label": "Post in the turn",
    "input": {
      "axleSpanMm": 500,
      "frontBody": [
        0,
        1600,
        -50,
        50
      ],
      "rearBody": [
        -850,
        0,
        -50,
        50
      ],
      "hingeLimitRad": 0.61,
      "legs": [
        {
          "toRad": 0.5235987755982988,
          "durationS": 2
        },
        {
          "toRad": 0,
          "durationS": 2
        }
      ],
      "obstacles": [
        {
          "id": "post",
          "rect": [
            954.316,
            974.316,
            254.754,
            274.754
          ]
        }
      ]
    },
    "verdict": "blocked",
    "checkedRange": {
      "leg": 0,
      "toRad": 0.3717426670808906
    },
    "cells": 15,
    "contact": {
      "leg": 0,
      "atRad": 0.4417864669110646,
      "body": "front",
      "obstacle": "post",
      "pointMm": [
        964.316,
        264.754
      ]
    }
  },
  {
    "label": "Block against the side",
    "input": {
      "axleSpanMm": 500,
      "frontBody": [
        0,
        1600,
        -50,
        50
      ],
      "rearBody": [
        -850,
        0,
        -50,
        50
      ],
      "hingeLimitRad": 0.61,
      "legs": [
        {
          "toRad": 0,
          "durationS": 2
        }
      ],
      "obstacles": [
        {
          "id": "block",
          "rect": [
            980,
            1010,
            50,
            70
          ]
        }
      ]
    },
    "verdict": "not proven",
    "checkedRange": null,
    "cells": 0,
    "contact": null
  },
  {
    "label": "Plate past the bumper",
    "input": {
      "axleSpanMm": 500,
      "frontBody": [
        0,
        1000,
        -50,
        50
      ],
      "rearBody": [
        -500,
        0,
        -10,
        10
      ],
      "hingeLimitRad": 0.2,
      "legs": [
        {
          "toRad": 0.1,
          "durationS": 1
        }
      ],
      "obstacles": [
        {
          "id": "plate",
          "rect": [
            503.12695378575745,
            504,
            -100,
            100
          ]
        }
      ]
    },
    "verdict": "clear",
    "checkedRange": {
      "leg": 0,
      "toRad": 0.1
    },
    "cells": 2,
    "contact": null
  }
];
