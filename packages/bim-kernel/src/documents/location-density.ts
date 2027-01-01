// SPDX-License-Identifier: Apache-2.0

interface LocationCount {
  readonly key: string;
  readonly levelName: string;
  readonly roomName?: string;
  readonly total: number;
  readonly density: Readonly<Record<string, number>> | null;
}

/** Compare locations before limiting a report or selecting rows for a sheet.
 * Keep findings without a measured area visible after measurable locations,
 * ahead of changes-only locations. Never substitute zero for missing area. */
export function compareLocationDensity(a: LocationCount, b: LocationCount): number {
  const av = a.density?.total;
  const bv = b.density?.total;
  const ad = typeof av === "number" && Number.isFinite(av) ? av : -1;
  const bd = typeof bv === "number" && Number.isFinite(bv) ? bv : -1;
  return Number(b.total > 0) - Number(a.total > 0) || bd - ad || b.total - a.total ||
    a.levelName.localeCompare(b.levelName) || (a.roomName ?? "").localeCompare(b.roomName ?? "") ||
    a.key.localeCompare(b.key);
}
