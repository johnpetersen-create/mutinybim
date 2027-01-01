# Decisions: wood member checks

The choices behind the NDS member calculations that go past reading a clause as printed. The code is in `packages/bim-pack-structural/src/wood-member` and `src/wood-engineering`; each row names its tests. "Proposed" means the coding agent chose it and the owner has not approved it.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| WM-1, 2026-12-31 | In bending with net tension, the tension edge takes every factor on Fb but CL, and the compression edge every factor but CV | 3.9.1 defines Fb* and Fb** that way. Before, a glulam's CV under 1.0 was left off the tension edge, which passed members up to 1/CV over. Rejected: the lesser of CL and CV on both edges, which 3.9.1 doesn't ask for | A deep glulam tie shows more in use, and its compression edge a little less | Proposed | The 2024 text is found to differ |
| WM-2, 2026-12-31 | A second axis of bending adds its share to both equations, magnified on the compression edge by 1 - (fb1/FbE)² | The NDS prints 3.9.1 for one axis. The magnifier is Eq. 3.9-3's with no axial load. Rejected: refusing the case, and the earlier reading, which left out a pull's weak-axis eccentricity | This is an extension, not a clause, and a pull off the weak axis now counts | Proposed | A published biaxial tension method is supplied |
| WM-3, 2026-12-31 | Heat lowers Ft as it lowers E | Table 2.3.3 puts Ft and E in one row. Before, Ft took the larger reduction of Fb, Fv and Fc | Hot members in tension show less in use | Proposed | - |
| WM-4, 2026-12-31 | Wet service with a stated Ft needs a stated CM on Ft | Ft is typed beside the value set, so nothing else says whether it is already reduced. Rejected: assuming 1.0 | A wet tension member that ran before now asks for `cm_ft` | Proposed | Ft moves into the value set |
| WM-5, 2026-12-31 | Every reduced section gets the local Fc* check. Buckling and combined compression use the net area unless the designer states `net_section_location: "outside_critical"` | §3.6.3 distinguishes cuts within and outside the portion most susceptible to buckling | A cut of unknown location can increase compression utilization. Section moduli still describe the full rectangle. Check local bending at cuts separately. | Proposed | Cut geometry provides the actual reduced section moduli |
| WM-6, 2026-12-31 | The shear at an end notch is read beside the support, on its span side | A support drawn at its bearing's center left only the stub past it, so the check read zero and passed. Rejected: refusing a support set in from the end, which is how a bearing is drawn | A notched member with its supports set in can now fail | Proposed | - |
| WM-7, 2026-12-31 | A stated share of the live load creeps with the dead load, in every combination | 3.5.2 puts the creep factor on long-term load, and storage is long-term. Rejected: assuming a share. A storage load asks for one, and any other live load is taken as short-term and says so | A storage design without `sustained_live_fraction` is incomplete | Proposed | - |
| WM-8, 2026-12-31 | A top notch over a support beside an overhang takes the tension-face equation | The top is in tension there. A bottom notch at an end stays on the tension-face equation too, the lower of the two | A notched cantilever seat shows more in use | Proposed | - |

## Sources

Checked [AWC NDS 2018](https://awc.org/resources/2018-nds/) Table 2.3.3, §3.6.3 and §3.9.1 against the published chapters. The biaxial extension is an engineering assumption. Verify §5.3.6 and the applicable edition, including 2024, against the project standard. No design value table is included.

Checked end notches under NDS 2018 §3.4.3.2 and [NDS 2024](https://awc.org/resources/2024-nds/) §3.4.3.1, and long-term deflection under §3.5.2 in both editions. The designer supplies the share of live load that stays. For a single span carrying 100 plf dead and 200 plf live, 50% sustained live and a creep factor of 1.5 give 1.5 × (100 + 100) + 100 = 400 plf for long-term deflection.

## What was compared

| Check | Test | Expected from | Tolerance | Not covered |
| --- | --- | --- | --- | --- |
| Eq. 3.9-1 and 3.9-2, glulam 5.125 x 18, 24 ft, 0.6D + 0.6W | `wood-beam-column`, "bending with net tension" | Hand arithmetic from the section, CV and CL | 1e-9 | LRFD, and a net area with bending |
| Weak-axis eccentricity under a pull | Same | Hand arithmetic | 1e-9 | Magnification with both axes loaded |
| Wet and hot Ft | Same | Hand arithmetic | 1e-9 | - |
| Compression on the net section | `wood-beam-column`, "a section cut by holes" | P / Anet / (Fc x CF x CD) | 1e-9 | - |
| Notch shear with the support set in | `wood-member`, "an end notch" | w x half the length between supports | 1e-3 | Supports that sink |
| Sustained live load | `wood-member`, "creep from live load that stays" | Ratio of factored loads | 1e-9 | - |
| Top notch beside an overhang | `wood-cut-section` | Statics by hand | 1e-3 | Several spans |

An independent arithmetic check of the glulam tie gave 312.20 psi in tension and 1,311.22 psi in bending. With CV 0.94753 and CL 0.65284, the two utilization ratios are 0.53776 and 0.39851. This uses sample material data. No published worked example was used.

Engineering review status: none recorded.
