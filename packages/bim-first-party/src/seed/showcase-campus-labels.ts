// SPDX-License-Identifier: Apache-2.0
// At campus scale the room names and device IDs print over the buildings.
// Keep the geometry, explicit utility leaders and phase or cost annotations.
export const CAMPUS_KEY_PLAN = {
  showClearanceLabels: false,
  showLineCodes: false,
  categoryOverrides: {
    part_marks: { visible: false },
    run_labels: { visible: false },
    space_labels: { visible: false },
    opening_tags: { visible: false },
    "struct.footing": { visible: false },
    lighting_fixtures: { visible: false },
    electrical_devices: { visible: false },
  },
} as const;
