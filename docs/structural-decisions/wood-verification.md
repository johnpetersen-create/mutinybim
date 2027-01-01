# Decisions: checking the wood calculations

The choices behind [the verification table](../WOOD-VERIFICATION.md). Issue: vibhanshu-mishra/mutinybim#176.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| WV-1, 2026-12-31 | Each row says what kind of evidence it has | A hand check by the author of the code can't find a misread clause. Rejected: one "verified" tick | The weak rows are easy to see | Proposed | - |
| WV-2, 2026-12-31 | Save the outside answers, and compare with those | Rejected: running Python in CI | New cases need the script run again | Proposed | A program's method changes |
| WV-3, 2026-12-31 | Check dowel yield by limit analysis | It tests every mode at once without using the equations. Rejected: writing the equations again in Python, which repeats a misreading | It says nothing about the reduction terms | Proposed | - |
| WV-4, 2026-12-31 | Don't get round awc.org's refusal of automated readers | The publisher's choice. Rejected: copies on other sites, whose rights are unknown | Comparisons with the AWC's examples wait for a person with a copy | Proposed | The owner supplies one |
| WV-5, 2026-12-31 | Leave out `timber_nds` | It takes the stability factors as inputs, so it would check only a multiplication | - | Proposed | It works them out |

Engineering review status: none recorded.
