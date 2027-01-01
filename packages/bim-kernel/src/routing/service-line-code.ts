import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import { activeServiceRegistry, serviceById } from "../services/registry";
import type { BimElement } from "../types";
import type { RunSegment } from "./types";

/**
 * Default repeating inline code printed inside single-line runs for a service
 * (e.g. `"CW"`, `"SAN"`, `"G"`). Add-ons contribute rows to
 * `SERVICE_LINE_CODE_POINT` without changing a frozen `ServiceRow`'s meaning.
 */
export interface ServiceLineCodeDef {
  /** Unique contribution id (e.g. `"pack.service_id"`). */
  readonly id: string;
  /** Service id this inline code applies to. */
  readonly serviceId: string;
  /** Short repeating inline code printed along single-line runs. */
  readonly lineCode: string;
}

export const SERVICE_LINE_CODE_POINT = defineExtensionPoint<ServiceLineCodeDef>({
  id: "kernel.service_line_code",
  version: 1,
  label: "Service inline codes",
  idOf: (r) => r.id,
});

/**
 * The inline schematic code a system prints inside single-line runs (e.g. "CW",
 * "SAN", "G"): its own override if set ("" explicitly suppresses it), else its
 * service row's default `lineCode`, else undefined.
 */
export function systemLineCode(elements: Readonly<Record<string, BimElement>>, systemId: string): string | undefined {
  const s = elements[systemId];
  if (s?.kind !== "mep_system") return undefined;
  const own = s.graphics?.lineCode;
  if (typeof own === "string" && !lineCodeTextIssue(own)) return own.length > 0 ? own : undefined;
  for (const row of activePackSet().items(SERVICE_LINE_CODE_POINT)) {
    if (row.serviceId === s.systemKind && row.lineCode.length > 0) return row.lineCode;
  }
  const fallback = serviceById(s.systemKind, activeServiceRegistry())?.lineCode;
  return fallback && fallback.length > 0 ? fallback : undefined;
}

/** The value on a straight piece holding a printed code of its own. It changes what drawings print, never the system. */
export const RUN_LINE_CODE_KEY = "kernel.line_code";
export const RUN_LINE_CODE_MAX = 12;

/** System and piece codes use the same single-line text on screen and on paper. */
export function lineCodeTextIssue(value: string): string | null {
  if (value !== value.trim()) return "Leave out the spaces before and after the line code";
  if (value.length > RUN_LINE_CODE_MAX) return `Line code "${value}" is too long (at most ${RUN_LINE_CODE_MAX} characters)`;
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return "A line code is one line of text";
  return null;
}

/** A piece's own printed code: undefined when it has none, "" when it prints no code. */
export function ownLineCode(el: Pick<RunSegment, "values">): string | undefined {
  const own = el.values?.[RUN_LINE_CODE_KEY];
  return typeof own === "string" && !lineCodeTextIssue(own) ? own : undefined;
}

/** The code drawings print on a straight piece: its own when it has one, else its system's. */
export function runLineCode(elements: Readonly<Record<string, BimElement>>, el: Pick<RunSegment, "systemId" | "values">): string | undefined {
  const own = ownLineCode(el);
  if (own !== undefined) return own.length > 0 ? own : undefined;
  return systemLineCode(elements, el.systemId);
}
