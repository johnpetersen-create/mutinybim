import { defineExtensionPoint } from "../packs/contract";
import type { ServiceAdapterId } from "../services/types";
import type { TreeNetworkFace } from "../tree-network";
import type { NetworkAggregation, TradeAdapter } from "./adapter";
import type { ConnectFace, SourcesForFace, TranslateFace } from "./faces";
import type { NetworkSurfaces } from "../materials/surface";

/**
 * One network adapter on the pack contract: what a service row's `adapter`
 * names. It brings either face or both: `adapter`, the served-from link rules
 * (sources, connectors, positions; its `trade` is the stored link trade its
 * links carry, so it is one of the link trades this release stores), and
 * `aggregation`, a physical or served-from network the kernel walks and
 * totals for any service (a load path, a storm network). A third face,
 * `tree`, speaks for the connected-element tree the kernel indexes: which
 * kinds host taps, where a tap sits, and what the tree totals.
 */
export interface NetworkAdapterItem {
  /** What service rows and links name it by (`ServiceDef.adapter`, `ServiceLink.adapter`). Built-ins are bare; a pack's are `<pack>.<name>`. */
  readonly id: ServiceAdapterId;
  readonly adapter?: TradeAdapter;
  /** Name served-from chains in the asset register using this adapter's service and provenance. */
  readonly assetSupply?: { readonly serviceId: string; readonly basis: string };
  readonly aggregation?: NetworkAggregation;
  /** The connected-element tree's face (tree-network.ts): kinds that host taps, and quantities the tree totals. */
  readonly tree?: TreeNetworkFace;
  /** Contract 1.10.0: an unserved end and the sources that could take it (connections/faces.ts). */
  readonly sourcesFor?: SourcesForFace;
  /** Contract 1.10.0: moving one of this network's elements and what follows it (connections/faces.ts). */
  readonly translate?: TranslateFace;
  /** Contract 1.10.0: connect an unserved end to a source `sourcesFor` offered (connections/faces.ts). */
  readonly connect?: ConnectFace;
  /** Default finishes for this network's parts and runs, shared by print, 3D and export. */
  readonly surfaces?: NetworkSurfaces;
}

/**
 * Network adapters (v1): what walks, sizes and checks a service's links. No
 * built-in rows: the first-party trades' adapters are their packs'
 * contributions (installed under every set), asked in first-party order.
 */
export const NETWORK_ADAPTER_POINT = defineExtensionPoint<NetworkAdapterItem>({
  id: "kernel.network_adapter",
  version: 1,
  label: "Network adapters",
  idOf: (item) => item.id,
});
