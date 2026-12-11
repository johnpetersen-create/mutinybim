/**
 * Host-neutral external climate/weather dataset reference & resolver contract.
 * Large weather payloads (e.g. ~1.5 MB `.epw` files) stay outside `ModelState`
 * and CRDT sync frames; models pin a `WeatherAssetRef` (mapped directly onto
 * `SiteElement.climate.weatherAssetRef`) and host/worker environments resolve
 * the file content on demand.
 */

export interface WeatherAssetRef {
  /** Stable asset reference, station id, or climate-zone starter key (e.g. `"tmyx:4A:new_york"`). */
  readonly ref: string;
  readonly stationId?: string;
  readonly climateZone?: string;
  readonly label?: string;
  readonly digest?: string;
  readonly source?: string;
}

export interface WeatherAssetData {
  readonly ref: string;
  /** Raw weather file text (e.g. EPW format). */
  readonly epwText: string;
  /** Content digest (`sha256:...`) for cache fingerprinting. */
  readonly digest: string;
  readonly stationMeta?: {
    readonly city?: string;
    readonly region?: string;
    readonly country?: string;
    readonly wmoStation?: string;
    readonly climateZone?: string;
    readonly latitudeDeg?: number;
    readonly longitudeDeg?: number;
    readonly elevationM?: number;
    readonly timeZoneOffsetHours?: number;
  };
}

export interface WeatherAssetResolver {
  /** Resolves a `weatherAssetRef` or starter station id to raw EPW content, or `null` when unavailable. */
  resolve(ref: string): Promise<WeatherAssetData | null>;
  /** Optional list of built-in/cached weather stations available offline on this host or worker. */
  listAvailable?(): Promise<readonly WeatherAssetRef[]>;
}
