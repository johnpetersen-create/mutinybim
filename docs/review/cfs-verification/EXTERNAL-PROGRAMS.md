# External project register and file mapping

Read on 2026-12-29. Nothing was copied into the program, and nothing here is a
dependency of it. Commits and license files are at the end.

| Project | License | Decision | Ran it? | What it gave |
| --- | --- | --- | --- | --- |
| thinwalled/cufsm-git `8f105f4e` | MIT | Benchmark source | Its stored output was read; MATLAB not available | Checks the finite strip program at 198 points. Its examples include AISI's design guide, which can't be copied. Its `analysis/cutwp_prop2.m` was run unchanged in GNU Octave for the section shapes and the paired studs |
| robbievanleeuwen/section-properties `b68d556e` | MIT | Verification tool | Yes, release 3.10.2 | A, I, J, Cw, shear center with true corners; ten other shapes in `section_shapes.py` |
| JWock82/Pynite `b4d606f6` | MIT | Verification tool | Yes, release 3.4.0 | Continuous beams and a frame |
| runtosolve/AISIS100.cs `dd6d888e` | MIT | Verification tool, in part | Yes; its own 174 tests pass | Buckling, web crippling, screw shear. **Not** shear, pull-out or pull-over |
| brookshsmith/pyCUFSM `7e5a25ae` | LGPL-3.0 | Verification tool, curves only | Yes | Same curves as CUFSM. Modal split unusable. Its section properties can't be used: Cw is always 0, and Ixy is wrong for sloped pieces. Its README names ClearCalcs as home; owner not confirmed |
| berkeboranozdemir/Sectalix `5e4eb812` | MIT | Not needed | No | Same job as sectionproperties, which is better established |
| connorferster/handcalcs `1af5a708` | Apache-2.0 | Architectural reference | No | Report layout: equation, values, result on one line |
| skyciv/skyciv-ai-skills `3fb2d020` | MIT | Architectural reference | No | Input shapes. The solver is hosted, so nothing can be checked offline |
| IfcOpenShell `2c3c7dd9` | LGPL-3.0, GPL parts | Reference for IFC read-back | No | Mutiny has its own IFC witness tests. Useful in a later export phase |
| tovarog23/AISI_CFS_Design_Functions `899c922e` | **None** | Rejected | No | No permission to copy; no tests |
| Beicker29/StructureLab_CFS `7bf6d68c` | **None** | Rejected as a source | No | No permission to copy; says it is unvalidated |

## From external file to Mutiny file

| External | Mutiny (`packages/bim-pack-structural/src/cfs/`) | Use | Status |
| --- | --- | --- | --- |
| CUFSM `examples/2006_dsm_design_guide/files_and_scripts/cwlip_P.mat`, `cwlip_Mx.mat` | Checks `docs/review/cfs-verification/independent.py`, which checks `cfs-strength.ts` | Benchmark | Done |
| sectionproperties `cee_section`, warping analysis | `cfs-section.ts` | Properties | Done |
| Pynite `FEModel3D` | `plane-frame.ts` (used by `cfs-spans.ts`, `cfs-strap-wall.ts`) | Statics | Done |
| AISIS100.cs `Appendix2Buckling`, `ChapterECompression`, `ChapterFFlexure` | `cfs-strength.ts` `globalColumnStress`, `axialCompression` | Equations | Done |
| AISIS100.cs `ChapterGShearWebCripplingTorsion` | `cfs-strength.ts` `webCrippling`; not `webShear` | Equations | Done |
| AISIS100.cs `ChapterJConnections` | `cfs-strength.ts` `screwShear`; not `screwTension` | Equations | Done |
| pyCUFSM constrained modes | `cfs-strength.ts` `distortionalStress` | Modal split | **Blocked** |
| pyCUFSM signature curves | `cfs-buckling-catalog.generated.ts`, `buckling_catalog.py` | Offline check of the stored buckling stresses | Done |
| AISIS100.cs `ChapterECompression`, `ChapterFFlexure` local and distortional curves | `cfs-direct-strength.ts` `directLocal`, `cfs-strength.ts` `columnDistortional`, `beamDistortional` | Equations | Done |
| handcalcs rendering | Calculation reports | Layout idea | Later |
| None found | `cfs-built-up.ts`, `cfs-shear-wall.ts`, `cfs-prescriptive.ts`, `cfs-track.ts` | - | Gap |

## Commits and license files

| Project | Commit | Commit date | License file | SHA-256 |
| --- | --- | --- | --- | --- |
| Beicker29/StructureLab_CFS | 7bf6d68c8b8007e3340a903358bc3898d1dc9876 | 2026-11-06 | none | - |
| IfcOpenShell/IfcOpenShell | 2c3c7dd9dbe6d30d534c5a4671620e3cb26bc346 | 2026-12-28 | COPYING | 1b3782ccad7b8614100cda30d3faf42fc39f2e97932908c543005053b654ca68 |
| IfcOpenShell/IfcOpenShell | 2c3c7dd9dbe6d30d534c5a4671620e3cb26bc346 | 2026-12-28 | COPYING.LESSER | e3a994d82e644b03a792a930f574002658412f62407f5fee083f2555c5f23118 |
| JWock82/Pynite | b4d606f6a645b3eee159e7fbb23d11bd7dffa215 | 2026-12-24 | LICENSE | 6be544baf65f5ad39fda556ebae05331bfcf7ba2996cf228bdae5a1ecb9576e7 |
| berkeboranozdemir/Sectalix | 5e4eb81299bb000b0c3962829ae27459bb9d89fb | 2026-09-09 | LICENSE | 9e713e8260fad6fc92c97c778233d6442024dac0884305ba500c63ca4cb69236 |
| brookshsmith/pyCUFSM | 7e5a25aedff60ea23d76cd64f3d82bede43131fe | 2026-10-31 | LICENSE | c972628a8d4cb260564d0bb31d6ced8b46266f73fee59f53236a1dfc50c8a5b5 |
| connorferster/handcalcs | 1af5a708f141a22b8ae5a8eb55d602616440c9e4 | 2026-12-23 | LICENSE | a1587287ff0445e156b0ee0545d4420fccc3e0803a79719e48f23a6334e3b5a2 |
| robbievanleeuwen/section-properties | b68d556e2a2328305a166ae81f84bde9008604b0 | 2026-12-28 | LICENSE | b9a45f9a197adba20ebd838a68118785a326d242d335f32d7ed3ff5baed9432b |
| runtosolve/AISIS100.cs | dd6d888e549d5cfcba2ac76badf36f70731479f0 | 2026-12-23 | LICENSE | 26a00ee5296b8d6b0b3aba7a7e47f02632bb579dcbcb291b9b04c1a49e39e89a |
| skyciv/skyciv-ai-skills | 3fb2d020401be4c36aee8fb1f1f78508160e7ece | 2026-12-23 | LICENSE | 02b3ea4cdd39ee8cfc96ca06f009558fd6304ddc6ca05a04f1a55f1232a0094a |
| thinwalled/cufsm-git | 8f105f4e8f94109065a9fdc5d01592c5992fca34 | 2026-12-23 | LICENSE | ce2a70068583bb09ea2d9817c2bd372ebf18ed868d1613d21771bdd0996258ce |
| tovarog23/AISI_CFS_Design_Functions | 899c922edd976e90031d4007a6d5fd4350637f3f | 2026-07-03 | none | - |
