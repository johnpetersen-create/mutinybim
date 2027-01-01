import { logMm, logStretches, type BoringCollar, type BoringLog, type BoringSample, type LogStretch, type LogUnit, type WaterReading } from "./log";

/** Where a hole's collar sits in the model, or why it can't be said. */
export type CollarPlace =
  | {
      readonly status: "placed";
      /** What the elevations below are measured in: the site's datum, or `project`. */
      readonly elevationsIn: string;
      readonly collarElevationMm: number;
      readonly collarModelZMm: number;
    }
  | { readonly status: "blocked"; readonly reason: string };

/** Proposed ground at the hole, as a model height, or why there is none to read. */
export type GradeAtHole =
  | { readonly status: "read"; readonly modelZMm: number; readonly surfaceId: string }
  | { readonly status: "not_read"; readonly reason: string };

interface Height {
  /** In the datum the log was written in. */
  readonly loggedElevationMm: number;
  /** In `overlay.elevationsIn`. Null while the overlay is blocked. */
  readonly elevationMm: number | null;
  readonly modelZMm: number | null;
}

export type StretchReadout = LogStretch & {
  readonly topElevationMm: number | null;
  readonly bottomElevationMm: number | null;
  readonly topModelZMm: number | null;
  readonly bottomModelZMm: number | null;
  /** Proposed ground down to the top of a layer. Negative: the ground is cut below it. Null: not known. */
  readonly coverMm: number | null;
};

/** Where one logged layer meets the next. A layer that meets a gap has no contact there. */
export interface ContactReadout extends Height {
  readonly depth: number;
  readonly above: string;
  readonly below: string;
  readonly coverMm: number | null;
}

export type WaterReadout = WaterReading & {
  readonly loggedElevationMm: number | null;
  readonly elevationMm: number | null;
  readonly modelZMm: number | null;
};

export interface LogReadout {
  readonly name: string;
  /** The collar as logged. */
  readonly collar: BoringCollar;
  readonly depthUnit: LogUnit;
  readonly totalDepth: number;
  readonly overlay: Extract<CollarPlace, { status: "blocked" }> | Omit<Extract<CollarPlace, { status: "placed" }>, "collarModelZMm">;
  readonly grade: { readonly status: "read"; readonly elevationMm: number; readonly surfaceId: string } | { readonly status: "not_read"; readonly reason: string };
  readonly intervals: readonly StretchReadout[];
  readonly contacts: readonly ContactReadout[];
  readonly samples: readonly BoringSample[];
  /** Every reading as logged. No reading here is the water level. */
  readonly water: readonly WaterReadout[];
  readonly stopped: BoringLog["stopped"];
  readonly source: BoringLog["source"];
}

/**
 * A log read against the ground: depths into elevations, and the cover the
 * proposed ground leaves over each contact. The ground never moves a contact.
 */
export function readLog(log: BoringLog, place: CollarPlace, grade: GradeAtHole): LogReadout {
  const placed = place.status === "placed" ? place : null;
  const loggedCollar = logMm(log.collar.elevation, log.collar.unit);
  const down = (depth: number) => logMm(depth, log.depthUnit);
  const height = (depth: number): Height => ({
    loggedElevationMm: loggedCollar - down(depth),
    elevationMm: placed ? placed.collarElevationMm - down(depth) : null,
    modelZMm: placed ? placed.collarModelZMm - down(depth) : null,
  });
  const coverAt = (depth: number): number | null => (placed && grade.status === "read" ? grade.modelZMm - (placed.collarModelZMm - down(depth)) : null);

  const stretches = logStretches(log);
  const contacts: ContactReadout[] = [];
  stretches.forEach((below, i) => {
    const above = stretches[i - 1];
    if (above?.kind !== "layer" || below.kind !== "layer") return;
    contacts.push({ depth: below.top, above: above.description, below: below.description, ...height(below.top), coverMm: coverAt(below.top) });
  });

  return {
    name: log.name,
    collar: log.collar,
    depthUnit: log.depthUnit,
    totalDepth: log.totalDepth,
    overlay: placed ? { status: "placed", elevationsIn: placed.elevationsIn, collarElevationMm: placed.collarElevationMm } : (place as Extract<CollarPlace, { status: "blocked" }>),
    grade: grade.status === "not_read" ? grade
      : placed ? { status: "read", elevationMm: grade.modelZMm + (placed.collarElevationMm - placed.collarModelZMm), surfaceId: grade.surfaceId }
      : { status: "not_read", reason: "The boring isn't placed, so the ground over it can't be compared." },
    intervals: stretches.map((s) => {
      const top = height(s.top);
      const bottom = height(s.bottom);
      return { ...s, topElevationMm: top.elevationMm, bottomElevationMm: bottom.elevationMm, topModelZMm: top.modelZMm, bottomModelZMm: bottom.modelZMm, coverMm: s.kind === "layer" ? coverAt(s.top) : null };
    }),
    contacts,
    samples: log.samples,
    water: log.water.map((w) => ({ ...w, ...(w.depth === null ? { loggedElevationMm: null, elevationMm: null, modelZMm: null } : height(w.depth)) })),
    stopped: log.stopped,
    source: log.source,
  };
}
