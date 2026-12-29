# Reconciling a feeder total without double-counting a child panel

In a panelboard hierarchy, a child panel's loads appear in two places: on the
child panel's own schedule, and again as a feeder entry on the parent panel
that supplies it. To reconcile the total connected load at the parent panel,
walk from the child to the parent **once** — never add the child panel's total
on top of a parent total that already includes its feeder.

This worked example sits beside
[`packages/bim-script/examples/electrical-room.ts`](../../packages/bim-script/examples/electrical-room.ts),
which shows a single panel (`LP-1`) and notes the difference between connected
load (`connectedVa`) and NEC demand load (`demand.demandVa`). Here we extend
that reading to a synthetic two-panel hierarchy (**connected load only**, not a
demand, breaker, or conductor sizing result).

## Child-to-parent rollup schematic

Power flows **down** from MDP-1 to LP-1. When adding connected loads, read the schedules **up** from LP-1 to MDP-1.

![MDP-1 feeds LP-1 via F-LP1. The parent counts 1,000 VA locally and 1,500 VA from LP-1 for a total of 2,500 VA.](images/feeder-total-reconciliation.svg)

```text
  Parent Panel MDP-1
  ├── Local branch circuits on MDP-1:    1,000 VA
  └── Feeder F-LP1 (feeds Child LP-1):   1,500 VA  ◄── carried up from LP-1 once
      └── Child Panel LP-1 branch loads: 1,500 VA
  ────────────────────────────────────────────────
  Reconciled total at MDP-1:             2,500 VA  (connected load)
```

## Worked reconciliation table

Walk from the leaf panel (`LP-1`) up to the parent panel (`MDP-1`) once:

| Step | Where you read it | Load source | Connected load (VA) | Included in `MDP-1` total? |
| --- | --- | --- | --- | --- |
| 1 | Child panel `LP-1` | Local branch circuits on `LP-1` | **`1,500 VA`** | Carried upward via Feeder `F-LP1` |
| 2 | Feeder `F-LP1` (`MDP-1 → LP-1`) | Same `LP-1` branch loads carried on feeder | **`1,500 VA`** | **Yes (counted once via feeder)** |
| 3 | Parent panel `MDP-1` | Local branch circuits directly on `MDP-1` | **`1,000 VA`** | **Yes (counted once)** |
| **4** | **Parent panel `MDP-1` total** | **Local (`1,000 VA`) + Feeder `F-LP1` (`1,500 VA`)** | **`2,500 VA`** | **Reconciled parent total** |

## Step-by-step arithmetic

1. **Sum the child panel (`LP-1`) first:**
   $$\text{LP-1 connected load} = 1{,}500\text{ VA}$$
2. **Carry that connected load onto its feeder (`F-LP1`) once:**
   $$\text{Feeder F-LP1 connected load} = 1{,}500\text{ VA}$$
3. **Add the parent panel's own direct loads (`1,000 VA`) to the feeder (`1,500 VA`):**
   $$\text{MDP-1 total connected load} = 1{,}000\text{ VA} + 1{,}500\text{ VA} = \mathbf{2{,}500\text{ VA}}$$

## Why adding child loads again double-counts them

If you pull both panel schedules and blindly sum their bottom lines:

$$\underbrace{2{,}500\text{ VA}}_{\text{MDP-1 total (already includes F-LP1)}} + \underbrace{1{,}500\text{ VA}}_{\text{LP-1 total}} = 4{,}000\text{ VA}\quad(\text{wrong — LP-1 counted twice!})$$

The `1,500 VA` of branch loads on `LP-1` is the **exact same physical load**
as the `1,500 VA` carried on Feeder `F-LP1`. Counting both inflates the parent
connected load by `1,500 VA` (`+60%` in this example).

To cross-check any parent panel total cleanly:

- **Method A (top-down at the parent):** add the parent's direct branch loads
  (`1,000 VA`) plus each outgoing feeder's carried load (`1,500 VA`) = `2,500 VA`.
- **Method B (bottom-up across leaf loads only):** add every direct branch load
  at the leaves (`1,000 VA` on `MDP-1` + `1,500 VA` on `LP-1`) = `2,500 VA`,
  leaving out intermediate feeder totals.
- Both methods agree on **`2,500 VA`**; mixing them is what causes double-counting.

> **Scope note:** This is **connected load (`VA`)** on a made-up synthetic
> two-panel example. It is not a demand calculation, overcurrent device rating,
> or conductor/feeder sizing result, and makes no changes to NEC demand,
> breaker, or sizing rules.
