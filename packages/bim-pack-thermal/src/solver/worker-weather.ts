// SPDX-License-Identifier: Apache-2.0

import type { ThermalSolveRequest } from "./types";

/** Keep the compiler's location, the run period and the worker's weather file together. */
export function resolveWorkerWeather(request: ThermalSolveRequest): ThermalSolveRequest {
  const options = request.compileOptions;
  const annual = options?.annual;
  const epwText = annual?.weather?.epwText ?? annual?.epwText ?? request.epwText;
  const weatherFileRun = annual !== undefined || (options?.runWeatherFilePeriod ?? (epwText !== undefined));
  if (!weatherFileRun) return request;

  // A top-level weather file also needs a RunPeriod in the EnergyPlus document.
  const weather = epwText === undefined ? {} : { epwText };
  return {
    ...request,
    ...weather,
    compileOptions: { ...options, annual: { ...annual, ...weather } },
  };
}
