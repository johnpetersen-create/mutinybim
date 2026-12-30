// SPDX-License-Identifier: Apache-2.0
import { createSiteContextHandler, type SiteContextHandlerOptions } from "@permitzip/bim-site-context";

/**
 * The shared `POST /api/site-context` handler. `BIM_DEM_SOURCE=copernicus-glo30`
 * switches live terrain from Open-Elevation to Copernicus GLO-30 (DEM.md) in
 * every host mounting `@permitzip/bim-site-context`.
 */
export function createLocalSiteContextHandler(options: SiteContextHandlerOptions = {}) {
  return createSiteContextHandler(options);
}
