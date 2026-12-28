# Decisions: portal frames and narrow braced panels

The choices behind how methods ABW, PFH, PFG, CS-G and CS-PF of IRC 2021 R602.10 are read. The rules are in `packages/bim-pack-structural/src/wall-bracing`; the tests are `bracing-details.test.ts` and `bracing-construction.test.ts` in that package, and `showcase-portal-frames-s622.test.ts`. "Proposed" means the coding agent chose it and the owner has not approved it.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| PF-1, 2026-12-26 | Type the hold-down and strap forces with their source | The tables belong to their publisher, and a wrong copied number would be trusted. Rejected: including them | More typing | Proposed | A license to include them |
| PF-2, 2026-12-26 | A force states the wall, opening and pony wall it was read for, and stops holding past them | Rejected: keeping the number after the door changes | The pier drops to zero until it is read again | Proposed | - |
| PF-3, 2026-12-26 | How the frame is built is stated, not checked | The code gives it in figures that could not be read here. Rejected: guessing sizes and nailing | A warning until it is stated | Superseded by PF-6 | - |
| PF-4, 2026-12-26 | Nothing picks a method for the engineer | Methods cost and build differently. Rejected: choosing the one that counts most | The engineer compares, as the example does | Proposed | A ranked comparison is wanted |
| PF-5, 2026-12-26 | Extend Phase 8's record, not a new one | One line can mix methods, and two records could count a pier twice | This branch depends on Phase 8 | Proposed | - |
| PF-6, 2026-12-26 | Check how each panel is built; one missing item means it doesn't count | PF-3's condition was met once the figures were read. Rejected: a warning beside a panel that still counts | More to state | Proposed | - |
| PF-7, 2026-12-26 | A wall counts as bracing or as a designed shear wall, not both | Counting both would double its strength. Exception: each is said to carry the whole load alone | The engineer chooses per line | Proposed | - |
| PF-8, 2026-12-26 | Cripple walls in Seismic Design Category D2 are read with a 1.15 factor | The wording allows two readings; this is the longer length | Slightly more bracing | Proposed | The owner reads it otherwise |
| PF-9, 2026-12-26 | Every item of a figure is stated or drawn, or the panel counts for nothing | The credit belongs to the whole assembly. Rejected: a warning beside a panel that still counts | A portal record saved before this stops counting until it is completed | Proposed | The owner wants a transition period |
| PF-10, 2026-12-26 | A hold-down anchor with no calculation is unresolved and stops the count | The device's capacity says nothing about the concrete. Rejected: assuming the anchor equals the device | A calculation or a connector set is named | Proposed | An anchor calculation for hold-downs is in the same model |
| PF-11, 2026-12-26 | The model outranks what is stated, and a contradiction fails | Two answers can't both be built. Rejected: using the model's quietly | One or the other is corrected | Proposed | - |
| PF-12, 2026-12-26 | A frame with one leg is asked for more than a pair: a far post hold-down and its anchor (PFH), or a panel across the opening (PFG, CS-PF) | The figures' notes, as reprinted. Rejected: the same items for both | When one leg fails, the other is read as single | Proposed | The 2021 figures themselves are read |
| PF-13, 2026-12-26 | Header, stud and strap readings state the span, wind, exposure and studs they were read for | The tables are not included. Rejected: trusting the number alone | A reading stops holding when the house passes it | Proposed | A license to include the tables |
| PF-14, 2026-12-26 | A cantilever, a setback or a wall of a lower story under the panel is refused; only CS-PF stands on a raised floor | The figures show nothing else. Rejected: stretching the prescriptive rule | The line goes to a shear wall design | Proposed | Panel support checks (R602.10.9) are in the same model |
| PF-15, 2026-12-26 | Cripple walls in SDC D2 take the 1.15 on every path | R602.10.10.2 can be read either way; this is the longer length. It corrects the code to match PF-8 | More bracing in D2 | Proposed | An official interpretation is found |
| PF-16, 2026-12-26 | End posts drawn thinner than stated are a warning, not a failure | Wall framing can't draw a doubled stud at a free end. Rejected: failing every framed wall | The post count there stays a statement | Proposed | Wall framing draws them |
| PF-17, 2026-12-26 | A narrow panel that fails stays on the plan, and open rows print in every block of the sheet | A split sheet must not hide a failure. Rejected: leaving them out | An open row can print twice | Proposed | - |
| PF-18, 2026-12-26 | What stands across each opening is read again until no more legs fall | Read once, a leg counted beside another that fell in the same reading. Rejected: one pass | A chain of frames falls together | Proposed | - |

## Sources

IRC 2021 R602.7.5, R602.9, R602.10.1 to R602.10.10.3 with their tables, R602.11 and R403.1, as published by the ICC and as adopted by Seattle and Virginia, read 2026-12-26. The notes of Figures R602.10.6.1 to R602.10.6.4 were read only as reprinted by a city, a county, a connector maker and a panel association, some from the 2018 edition. **The 2021 figures themselves were not read.** No force, span or stud table is included.

## What was compared

Limits, bolt spacing, end distances and credited lengths were compared with hand arithmetic written in the tests. No published worked example was found and no second program was used.

Engineering review status: none recorded.
