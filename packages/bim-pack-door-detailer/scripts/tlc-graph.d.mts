/** Types for tlc-graph.mjs, the plain-JavaScript twin of src/canonical-graph.ts. */
import type { CanonicalGraph, Canonicalized } from "../src/canonical-graph";
import type { State, Value } from "../src/explore";

export declare const GRAPH_FORMAT: "door-detailer-graph-v1";
export declare const GRAPH_FILE_LIMIT_BYTES: number;
export declare function parseTlcValue(text: string): Value;
export declare function parseTlcState(label: string): State;
export declare function canonicalize(records: ReadonlyMap<string, State>, transitions: readonly (readonly [string, string, string])[], initial: readonly string[]): Canonicalized;
export declare function canonicalFromDot(dot: string): Canonicalized;
export declare function serializeGraph(g: CanonicalGraph): string;
export interface TlcStep {
  readonly action: string | null;
  readonly state: State;
}
export declare function parseTlcTrace(log: string): TlcStep[];
export interface TlcConfig {
  readonly specification: string | null;
  readonly constants: Readonly<Record<string, boolean | number>>;
  readonly invariants: readonly string[];
  readonly properties: readonly string[];
}
export declare function parseConfig(text: string): TlcConfig;
