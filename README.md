# Technician Capacity Offer — CSP page

One per-CSP page for the whole offer lifecycle in `~/Downloads/Technician_Capacity_Offer_PRD.md` (v0.1, 4 Dec 2026).
Pattern taken from Kamai Kavach (`Vikaswiom/wiom-mbg-kamai-kavach`).

- `index.html?cspId=<id>` reads `data.json`. If the CSP is not in `data.json`, the page shows a neutral "not available" message with no mention of the offer (B1).
- `index.html?case=<state>` previews a state with sample numbers taken from the PRD's acceptance criteria. Add `&now=2026-12-22T10:00` to pretend it is that IST time.
- States: offered · optedin · delayed · tracking (+ `tracking2`, `ontrack` previews) · checking · kept · recover · recovered · lowcount · lapsed · notlisted.

## data.json, one record per listed CSP (raw inputs only, the page computes everything)
| field | meaning | source (to build) |
|---|---|---|
| `optin_at` | opt-in time, ISO with +05:30 | CT `CSP_TechCapacity_OptIn` / opt-in store |
| `paid_at` | wallet credit time | wallet ledger |
| `nov_techs` | active Technicians in Nov 2026 | TAS install + service tasks, executor ≠ owner/admin |
| `techs[]` | `{name, tasks}`: Technicians in the counting window, including ones added with 0 tasks | same |
| `offered`, `completed`, `open`, `declined`, `timed_out` | counted install tasks since opt-in, slot ended < 1 Jan 2027 IST; `open` = accepted, not yet done | INSTALL_EXECUTION_CANDIDATES |
| `result` | **Ops publishes this after the manual check**: `{outcome: kept\|recover\|lowcount, sent_at, nov_techs, active_techs, offered, completed}` | Ops sheet |
| `recovery[]` | `{date, credit, held}` for each wallet credit that had a hold-back | wallet ledger |

## Rules kept from Kamai Kavach
- All dates are IST, set explicitly. A UTC cutoff once cost 5.5 h of installs.
- Thresholds are compared as integers (`done*100 >= offered*25`). Rounding is half-up, so 3/16 shows as 19%.
- The page never judges the result itself. Recovery appears only once `result` is published (G3).
- Placeholders marked CLARIFY in the PRD are in `CFG` at the top of the script, and in `OPTIN_URL` / `ADD_TECH_LINK`.
