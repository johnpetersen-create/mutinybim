// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { ROOM_EXCHANGE_CELL_LIMIT } from "../../packages/bim-pack-thermal/src/airflow/room-exchange-grid.ts";

const id = z.string().min(1).max(256).refine(s => s === s.trim());
const triple = z.array(z.number().finite()).length(3);
export const roomRequest = z.strictObject({
  modelId:id.optional(), status:z.literal("review"), revision:z.int().nonnegative(), originM:triple, dimensionsM:triple,
  counts:triple, cells:z.int().positive().max(ROOM_EXCHANGE_CELL_LIMIT), review:z.array(z.string().max(512)).max(12),
  spec:z.strictObject({withTurbulence:z.boolean().optional(),withHumidity:z.boolean().optional(),withSolar:z.boolean().optional(),
    adaptiveTimeStep:z.boolean().optional(),playbackFrames:z.int().min(1).max(32).optional(),
    withAirLoops:z.boolean().optional(),withModelHVAC:z.boolean().optional(),withOpenings:z.boolean().optional(),withTerminals:z.boolean().optional(),withModelTerminals:z.boolean().optional(),withRadiation:z.boolean().optional(),withLiveJets:z.boolean().optional(),
    withOutdoorAir:z.boolean().optional(),spaceId:id,caseId:id,maxCellM:z.number().positive().finite(),start:z.int().min(0).max(1439),
    intervals:z.int().min(1).max(48),substeps:z.int().min(1).max(1000)}),
});

export const roomModel = z.looseObject({
  modelId:id, revision:z.int().nonnegative(), elements:z.record(z.string(),z.unknown()),
  connections:z.array(z.unknown()), settings:z.record(z.string(),z.unknown()),
});
