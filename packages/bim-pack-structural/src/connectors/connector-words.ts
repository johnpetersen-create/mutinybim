// SPDX-License-Identifier: Apache-2.0
import type { ConnectorFastener, ConnectorProduct } from "./connector-settings";

/** A product's values as the schedules print them. */
export const fastenerWords = (fs: readonly ConnectorFastener[]): string => fs.map((f) => `${f.count} ${f.type} into ${f.into}`).join("; ") || "NOT STATED";

export const capacityWords = (p: Pick<ConnectorProduct, "basis" | "capacities">): string =>
  `${p.capacities.map((c) => `${c.direction} ${c.lb} lb${c.duration ?? c.timeEffect ? ` at ${c.duration ?? c.timeEffect}` : ""}${c.sg === undefined ? "" : `, SG ${c.sg}`}`).join("; ") || "NONE STATED"} (${p.basis.toUpperCase()})`;

export const rangeWords = (fits: ConnectorProduct["fits"]): string =>
  [["width", fits?.width], ["depth", fits?.depth], ["onto", fits?.onto]].flatMap(([k, r]) => (Array.isArray(r) ? [`${String(k)} ${r[0]} to ${r[1]}`] : [])).join(", ") || "not stated";
