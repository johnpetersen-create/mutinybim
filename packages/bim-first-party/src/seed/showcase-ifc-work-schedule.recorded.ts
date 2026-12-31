// SPDX-License-Identifier: Apache-2.0
// Recorded from an IFC export of the Showcase by packages/bim-ifc/__tests__/ifc-work-schedule-showcase.test.ts. Don't edit it by hand.

export interface RecordedIfcWorkSchedule {
  readonly project: { readonly id: string; readonly name: string };
  readonly modelId: string;
  readonly revision: number;
  readonly totals: {
    readonly workSchedules: number;
    readonly tasks: number;
    readonly milestones: number;
    readonly nestedTasks: number;
    readonly baselineTasks: number;
    readonly sequences: number;
    readonly assignments: number;
  };
  readonly undated: readonly string[];
  readonly rows: readonly {
    readonly stageId: string;
    readonly name: string;
    readonly milestone: boolean;
    readonly start?: string;
    readonly finish?: string;
    readonly duration?: string;
    readonly baselineStart?: string;
    readonly baselineFinish?: string;
    readonly completion?: number;
    readonly segments?: number;
    readonly links: readonly string[];
    readonly products: number;
  }[];
}

export const RECORDED_IFC_WORK_SCHEDULE: RecordedIfcWorkSchedule = {
  "project": {
    "id": "local",
    "name": "showcase-demo"
  },
  "modelId": "showcase-demo",
  "revision": 10611,
  "totals": {
    "workSchedules": 2,
    "tasks": 23,
    "milestones": 2,
    "nestedTasks": 2,
    "baselineTasks": 8,
    "sequences": 8,
    "assignments": 367
  },
  "undated": [
    "stage-campus-phase3-future",
    "stage-main-frame",
    "stage-main-guards",
    "stage-g908-phase-1",
    "stage-g908-phase-2"
  ],
  "rows": [
    {
      "stageId": "esc-stage-1",
      "name": "E&SC Stage 1 — Initial Clearing & Grading",
      "milestone": false,
      "start": "2026-04-01",
      "finish": "2026-06-15",
      "duration": "P75D",
      "baselineStart": "2026-04-01",
      "baselineFinish": "2026-06-15",
      "completion": 1,
      "links": [],
      "products": 3
    },
    {
      "stageId": "esc-stage-2",
      "name": "E&SC Stage 2 — Utility & Final Stabilization",
      "milestone": false,
      "start": "2026-06-20",
      "finish": "2026-09-30",
      "duration": "P102D",
      "baselineStart": "2026-06-20",
      "baselineFinish": "2026-09-30",
      "completion": 0.65,
      "links": [
        "esc-stage-1 FS +5 d"
      ],
      "products": 0
    },
    {
      "stageId": "stage-campus-a-fitout",
      "name": "Building A — Studio Interior Fit-Out & Commissioning (Parallel)",
      "milestone": false,
      "start": "2026-07-05",
      "finish": "2026-10-15",
      "duration": "P102D",
      "baselineStart": "2026-07-05",
      "baselineFinish": "2026-10-20",
      "completion": 0.35,
      "links": [
        "esc-stage-2 SS +15 d"
      ],
      "products": 0
    },
    {
      "stageId": "stage-campus-b-shell",
      "name": "Campus Phase 2A — Building B Data Center Shell, Framing & Yard",
      "milestone": false,
      "start": "2026-10-01",
      "finish": "2026-12-15",
      "duration": "P75D",
      "baselineStart": "2026-10-01",
      "baselineFinish": "2026-12-15",
      "completion": 0.25,
      "links": [
        "esc-stage-2 FS +1 d"
      ],
      "products": 128
    },
    {
      "stageId": "ms-campus-dry-in",
      "name": "Milestone — Building B Weathertight Dry-In & Draw",
      "milestone": true,
      "start": "2026-12-15",
      "finish": "2026-12-15",
      "duration": "P0D",
      "baselineStart": "2026-12-15",
      "baselineFinish": "2026-12-15",
      "links": [
        "stage-campus-b-shell FS"
      ],
      "products": 0
    },
    {
      "stageId": "stage-campus-b-mep",
      "name": "Campus Phase 2B — Building B 2N Electrical, Trays, Busways & Cooling",
      "milestone": false,
      "start": "2026-12-01",
      "finish": "2027-02-15",
      "duration": "P76D",
      "baselineStart": "2026-12-01",
      "baselineFinish": "2027-02-03",
      "completion": 0.1,
      "segments": 2,
      "links": [
        "stage-campus-b-shell FS -14 d"
      ],
      "products": 224
    },
    {
      "stageId": "stage-campus-b-cx",
      "name": "Campus Phase 2C — Tier III L4 Commissioning & IST",
      "milestone": false,
      "start": "2027-01-25",
      "finish": "2027-03-05",
      "duration": "P39D",
      "baselineStart": "2027-01-20",
      "baselineFinish": "2027-02-24",
      "completion": 0,
      "links": [
        "ms-campus-dry-in FS",
        "stage-campus-b-mep FF +18 d"
      ],
      "products": 0
    },
    {
      "stageId": "ms-campus-handover",
      "name": "Milestone — Campus Substantial Completion & Turnover",
      "milestone": true,
      "start": "2027-03-05",
      "finish": "2027-03-05",
      "duration": "P0D",
      "baselineStart": "2027-02-24",
      "baselineFinish": "2027-02-24",
      "links": [
        "stage-campus-b-cx FS"
      ],
      "products": 0
    },
    {
      "stageId": "stage-campus-phase3-future",
      "name": "Phase 3 — Data Hall 02 Build-Out (Unscheduled)",
      "milestone": false,
      "links": [],
      "products": 0
    },
    {
      "stageId": "stage-main-frame",
      "name": "Main building: frame, floors and east roof",
      "milestone": false,
      "links": [],
      "products": 4
    },
    {
      "stageId": "stage-main-guards",
      "name": "Main building: terrace guard",
      "milestone": false,
      "links": [],
      "products": 1
    },
    {
      "stageId": "stage-g908-phase-1",
      "name": "PF-1 Wrap and garage",
      "milestone": false,
      "links": [],
      "products": 4
    },
    {
      "stageId": "stage-g908-phase-2",
      "name": "PF-2 Liner and garage",
      "milestone": false,
      "links": [],
      "products": 3
    }
  ]
};
