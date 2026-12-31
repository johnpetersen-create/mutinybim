# Reading outdoor air and exhaust separately for one ERV

An energy recovery ventilator (ERV) moves **two separate airstreams** across its
heat-recovery core: an **outdoor air (OA)** stream entering the building and an
**exhaust air (EA)** stream leaving the building. Even though both streams pass
through one piece of equipment, they must be read and accounted for separately —
never collapsed into a single equipment airflow.

This worked note sits alongside the
[calculation reference](../reference/calcs.md) (see `mech.ventilation_outdoor_air`,
`mech.pressurization`, and `mech.psychrometric_erv`) using a synthetic ERV (not a
real project or control sequence).

## Two-stream schematic

![Synthetic ERV schematic showing +1,000 CFM outdoor air entering and 1,200 CFM exhaust air leaving, with a two-stream difference of -200 CFM](images/erv-outdoor-and-exhaust-streams.svg)

```text
  OUTDOORS                       ERV-1                      BUILDING SIDE
  ──────────  +1,000 CFM (OA) ───► ┌──────────┐ ───► +1,000 CFM (Supply OA)
                                   │ Recovery │
  ◄─────────  −1,200 CFM (EA) ◄─── │   Core   │ ◄───  1,200 CFM (Exhaust)
                                   └──────────┘

  Two-stream difference (ERV-1 alone):
    Outdoor air − Exhaust = 1,000 CFM − 1,200 CFM = −200 CFM (−94.4 L/s)
```

## Worked two-stream table

Compare simultaneous flows on the same reference air-density basis.
Assume no bypass, core leakage, carryover or duct leakage for this example.
The air extracted from the rooms goes outdoors. Recirculated return air
stays inside the building and contributes nothing to this difference.

| Stream on `ERV-1` | Direction relative to building | Signed flow (CFM) | SI equivalent (L/s) | What it represents |
| --- | --- | --- | --- | --- |
| Outdoor air (OA) | In (outdoors → building) | **`+1,000 CFM`** | `+471.9 L/s` | Ventilation air introduced by `ERV-1` |
| Exhaust air (EA) | Out (building → outdoors) | **`−1,200 CFM`** | `−566.3 L/s` | Air removed from the building by `ERV-1` |
| **Net (OA − EA) for these two streams** | **Net outflow on `ERV-1` alone** | **`−200 CFM`** | **`−94.4 L/s`** | **Arithmetic stream difference only** |

## Worked calculation

Using the standard sign convention of `mech.pressurization`
(`net = Σ makeup air + Σ outdoor air − Σ exhaust`, positive into the building,
negative out of the building):

$$\text{Net}_{\text{ERV-1}} = \text{Outdoor air} - \text{Exhaust air} = 1{,}000\text{ CFM} - 1{,}200\text{ CFM} = \mathbf{-200\text{ CFM}}$$

Why you must keep the two numbers separate instead of quoting one equipment flow:

- Calling `ERV-1` a `"1,000 CFM unit"` omits `200 CFM` of exhaust leaving the
  building.
- Calling `ERV-1` a `"1,200 CFM unit"` overstates the outdoor ventilation air
  supplied to zones by `200 CFM`.
- Adding them together (`2,200 CFM`) mixes two opposite air paths and is
  neither ventilation air nor exhaust air.
- Note that `mech.psychrometric_erv` in [`docs/reference/calcs.md`](../reference/calcs.md)
  evaluates a **balanced-flow** core (`l_per_s`); when outdoor air and exhaust
  flows are unequal, a single balanced airflow input cannot represent both
  streams at once.

## Follow the air to the coil or the room

The two flow readings alone cannot tell you a cooling load. Trace the
supply path and use the air state **after** each recovery or conditioning step.

| Where the 1,000 CFM goes | Where to account for its effect |
| --- | --- |
| ERV → return-air mixer → cooling coil | Mix the ERV supply with the recirculated return on a dry-air mass basis. Use entering and leaving air states at the coil. Counting untreated outdoor air again in the room would double count it. |
| ERV → room | Compare the delivered air temperature and humidity ratio with the room conditions. It can add heat or moisture, or remove either. |
| ERV → dedicated outdoor air system (DOAS) → room or mixer | Account for the DOAS coil separately. Use its actual discharge state at the room or mixer, including downstream fan heat where applicable. |

Keep the room heat balance, the time-varying room load and each coil's
load separate. If the path or delivered conditions are unknown, the flow
difference still stands. The thermal effect remains undetermined.

## Interpreting the 200 CFM shortfall

The ERV alone moves **200 CFM more out than in**. Another unit supplying
500 CFM of outdoor air in the same operating mode would bring the combined
mechanical flow difference to **+300 CFM** before any other paths are counted.

This is a hand calculation. `mech.pressurization` gives the same result from one
modeled part: enter the unit's outdoor airflow (`outdoor_cfm`) and its exhaust
airflow (`exhaust_cfm`), and the report lists each stream on its own line. If
one of the two is on the part but blank, the report names it and gives no net.
Don't also model the same air on a separate fan, or it counts twice.

For the whole building, reconcile other intakes, makeup air, exhaust and
relief. Account separately for leakage, wind, stack effect and internal
transfer paths when evaluating pressure. The airflow difference alone gives
neither a pressure in pascals nor proof of building balance.

When a unit has both outside and exhaust air connections, you can also give the
flows at those connections. A unit total takes precedence, including an explicit
zero. For each stream the balance uses the ratings on one complete side of the
unit. It counts parallel connections once each and never adds the entering and
leaving ratings of the same stream. It leaves the net blank if a direction or
rating is needed. Supply and return can include recirculated air.
