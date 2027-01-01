// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// The operator verifies occupied sample locations in the trusted case before either solver runs.
// Model HVAC uses the active space as a case label unless a design day is selected.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    spaceId: { type: "text", label: "Space ID", default: "sp-217" },
    withTurbulence: { type: "boolean", label: "Review detailed turbulent flow", default: false },
    withHumidity: { type: "boolean", label: "Review zone moisture and dew point", default: false },
    withSolar: { type: "boolean", label: "Review solar effects and closed glazing", default: false },
    withRadiation: { type: "boolean", label: "Review radiant and operative temperatures", default: false },
    withOutdoorAir: { type: "boolean", label: "Review outdoor air mixed into the live supply", default: false },
    withOpenings: { type: "boolean", label: "Review doors and windows together, including angled walls with modeled air loops", default: false },
    playbackFrames: { type: "number", label: "CFD playback frames per interval (0 disables)", default: 0 },
    withLiveJets: { type: "boolean", label: "Request variable-flow jets with terminals", default: false },
    withAirLoops: { type: "boolean", label: "Request modeled air loops including outdoor air and VAV reheat", default: false },
    withModelHVAC: { type: "boolean", label: "Derive HVAC and the energy case from the saved model", default: false },
    withModelTerminals: { type: "boolean", label: "Map terminals from the model", default: false },
    withTerminals: { type: "boolean", label: "Use the approved case's air terminals", default: false },
    caseId: { type: "text", label: "Host thermal case ID", default: "example-only" },
    maxCellM: { type: "number", label: "Maximum cell width (m)", default: 0.5 },
    start: { type: "number", label: "First zone interval (zero based)", default: 0 },
    intervals: { type: "number", label: "Intervals", default: 2 },
    timeControl: {
      type: "choice", label: "Air time steps", default: "default",
      choices: [
        { value: "default", label: "Adaptive for BIM HVAC" },
        { value: "adaptive", label: "Allow bounded refinement" },
        { value: "fixed", label: "Fixed step count" },
      ],
    },
    substeps: { type: "number", label: "Air steps per interval", default: 600 },
  },
  run(ctx, { withTurbulence, withHumidity, withSolar, spaceId, caseId, maxCellM, start, intervals, substeps, timeControl, withOutdoorAir, withOpenings, playbackFrames, withLiveJets, withRadiation, withAirLoops, withModelHVAC, withModelTerminals, withTerminals }) {
    if (!ctx.model.find(spaceId)) {
      ctx.report("Input", "Select a space with vertical walls in the active model to review its thermal case.");
      return;
    }
    ctx.report("Review the exchange before running", thermal.planRoomExchange(ctx, {
      withTurbulence, withHumidity, withSolar, spaceId, caseId: (withModelHVAC || withAirLoops) && caseId === "example-only" ? spaceId : caseId, maxCellM, start, intervals, substeps, withOpenings,
      ...(timeControl !== "default" && { adaptiveTimeStep: timeControl === "adaptive" }),
      ...(playbackFrames !== 0 && { playbackFrames }), withLiveJets, withRadiation,
      ...(withModelHVAC || withAirLoops ? { withModelHVAC: true, ...(withAirLoops && { withAirLoops }), ...(withOutdoorAir && { withOutdoorAir }) } : { withOutdoorAir, withModelTerminals, withTerminals }),
    }));
  },
});
