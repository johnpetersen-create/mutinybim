// SPDX-License-Identifier: Apache-2.0
import type { Schedule } from "./booking-contract";

export const MINUTE = 60000;
export const DAY = 1440 * MINUTE;
export interface Busy {
  start: number;
  end: number;
  own?: boolean;
  before?: number;
  after?: number;
}

/** Use the host's civil clock for working hours and days off. Walk UTC minutes
 * so gaps and repeats in a daylight-saving transition are real instants. */
export function available(rule: Schedule, now: number, from: number, to: number, busy: Busy[]) {
  const clock = new Intl.DateTimeFormat("sv-SE", {
    timeZone: rule.zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  function local(t: number) {
    const text = clock.format(t);
    const date = text.slice(0, 10);
    const m = Number(text.slice(-5, -3)) * 60 + Number(text.slice(-2));
    return { date, m, day: new Date(date).getUTCDay() };
  }
  const counts = new Map<string, number>();
  for (const b of busy)
    if (b.own) {
      const { date } = local(b.start);
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }
  // Sort and merge once, including both sides of each existing reservation.
  const ranges = busy
    .map((b) => ({
      start: b.start - ((b.before ?? 0) + rule.after) * MINUTE,
      end: b.end + ((b.after ?? 0) + rule.before) * MINUTE,
    }))
    .sort((a, b) => a.start - b.start);
  const result: number[] = [];
  let index = 0;
  const first = Math.ceil(Math.max(now + rule.notice * MINUTE, from) / MINUTE) * MINUTE;
  for (let t = first; t < Math.min(to, now + rule.days * DAY); t += MINUTE) {
    const end = t + rule.minutes * MINUTE;
    while ((ranges[index]?.end ?? Infinity) <= t) index++;
    if ((ranges[index]?.start ?? Infinity) < end) continue;
    const l = local(t);
    if (rule.off.includes(l.date) || (counts.get(l.date) ?? 0) >= rule.limit) continue;
    if (
      !rule.hours.some(
        (h) => h.day === l.day && l.m >= h.from && l.m + rule.minutes <= h.to && (l.m - h.from) % rule.interval === 0,
      )
    )
      continue;
    const last = local(end - MINUTE);
    if (last.date === l.date && last.m === l.m + rule.minutes - 1) result.push(t);
  }
  return result;
}
