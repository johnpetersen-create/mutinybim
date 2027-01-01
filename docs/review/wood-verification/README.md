# Wood calculations worked out another way

`outside_checks.py` works out answers without MutinyBIM's code, and
`packages/bim-pack-structural/__tests__/wood-verification.test.ts` compares
them. The answers are saved in `outside-checks.json`, so the test needs no Python.

| What | How it was worked out | Cases | Agrees within | What it can't show |
| --- | --- | --- | --- | --- |
| Truss and rafter forces (`plane-frame.ts`) | [Pynite](https://github.com/JWock82/Pynite) 3.4.0, MIT: another author's program | A fink truss with uneven load and a push at its peak; a rafter pair with a raised tie | 1 part in 100,000 for forces and movements, or 0.01 lb and 0.1 lb·in near zero | Whether joints in a real truss are pins. Anything about plates |
| Dowel yield, NDS 12.3 | Limit analysis: the most load that balances with the wood at its bearing strength and the dowel at its plastic moment. It knows no yield modes and uses no NDS equation | 17: single and double shear, wood and steel sides, every mode governing at least once | 0.5%, from cutting the dowel into slices | The reduction terms Rd, bearing strengths and spacing rules, which are the standard's own choices |
| Group action factor, NDS 11.3 | A row of springs between two elastic bars, solved as equations | 7 rows of 2 to 10 bolts, wood and steel sides | 1 part in a million | The stiffness of one bolt, which the standard gives |

Every size and strength is synthetic. `timber_nds` 0.1.2 (MIT) was looked at and
left out: it takes the stability factors as inputs and works none out.

To run it again: `pip install PyNiteFEA==3.4.0`, then
`python3 outside_checks.py > outside-checks.json`.

The script was written by the same coding agent as part of the wood stack. Only
Pynite is someone else's work. The other two are different methods, not a second
opinion.
