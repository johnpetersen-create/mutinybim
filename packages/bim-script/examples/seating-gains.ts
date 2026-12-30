// SPDX-License-Identifier: Apache-2.0
import { defineScript, mechanical, thermal } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    spaceId: { type: "text", label: "Project space ID (default is Showcase room 201)", default: "sp-201" },
    lightingW: { type: "number", label: "Room lighting in watts (sample default)", default: 400 },
  },
  run(ctx, { spaceId, lightingW }) {
    if (ctx.model.find(spaceId)?.kind !== "space") {
      ctx.report("Input", "Pass the project space ID of a room with known occupancy and heat gains.");
      return;
    }
    const row = mechanical.envelopeSchedule(ctx, { spaceIds: [spaceId] }).spaceAssumptions.find(r => r.spaceId === spaceId);
    if (!row || !Number.isSafeInteger(row.occupants)) {
      ctx.report("Input", "Confirm a whole occupied count and the heat gain assumptions before allocating seating.");
      return;
    }
    // Design occupancy at full load. The seating split and lighting watts are illustrative.
    const gains = row.gains.people;
    ctx.report("Review occupancy and schedule", { people: row.occupants, basis: row.occupantSource, hours: gains.hours });
    ctx.report("Room at full occupancy", thermal.allocateSeatingGains({
      spaceId, source: "Room assumptions with an illustrative seating split and supplied lighting", interval: "Full occupancy",
      people: row.occupants, totalWPerPerson: gains.heatW.value, sensibleWPerPerson: gains.sensibleW, lightingW,
      areas: [{ id: "front", people: Math.floor(row.occupants / 2), lightingW: lightingW / 2 }],
    }));
  },
});
