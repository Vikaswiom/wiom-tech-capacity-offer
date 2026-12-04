# Technician Capacity Offer — CSP page + private backend

PRD: `~/Downloads/Technician_Capacity_Offer_PRD.md` (v0.1, 4 Dec 2026). Pattern from Kamai Kavach.

| File | What |
|---|---|
| `index.html` | the CSP page, opened from the app banner as `index.html?cspId=<id>[&k=<key>]` |
| `flow.html` / `gallery.html` | flow simulator / all 13 states (preview only, never write rows) |
| `backend/Code.gs` | Apps Script on a private Google Sheet: event log, opt-ins, per-CSP data, Ops tabs |
| `sql/progress.sql` | per-CSP Technicians + counted install tasks from Snowflake |
| `refresh.py` | Sheet list → SQL via Metabase → uploads the `Data` tab (secrets from the keychain) |
| `ops/in.wiom.techcap-refresh.plist` | launchd: refresh 6× a day (07:30–21:30 IST) |
| `data.json` | SAMPLE only, used when no backend is configured |

## How data flows
```
banner tap → index.html?cspId=X ──JSONP action=csp──▶ Apps Script ──▶ Sheet: List + Data + OptIns + Payments + Results + Recovery
           every view/tap ──────── beacon ──────────▶ Apps Script ──▶ Sheet: TechCapacity (one row per event)
           opt-in ─────────────── JSONP action=optin ▶ Apps Script: on List? before deadline? first time? → OptIns
refresh.py (launchd) ─ action=list ▶ opted-in CSPs ─▶ Metabase SQL ─▶ POST action=load ▶ Data tab
```
Nothing per-CSP is in this public repo. A CSP not on `List` gets a neutral page with no trace of the offer.

## Who writes what
| Tab | Written by | When |
|---|---|---|
| List | Ops / Growth | before launch: cspId, name, tier (C-14) |
| OptIns | the page (server-checked) | CSP taps opt-in. One row per CSP, deadline enforced server-side |
| Payments | Payments | after crediting ₹10,000: `paid_at` (watch OptIns, 3 working hours) |
| Data | refresh.py | 6× a day |
| Results | Ops | after the 1 Jan check: outcome kept / recover / lowcount + the numbers |
| Recovery | Payments | each wallet credit with a 25% hold-back: date, credit, held |
| TechCapacity | the page | every view, state, tick, opt-in, add-Technician tap, scroll, hide/back, leave |

## Go-live setup (once)
1. New Google Sheet "Technician Capacity Offer — backend" → Extensions → Apps Script → paste `backend/Code.gs` → run `setup()` (authorise). Copy the REFRESH_KEY from the log.
2. Deploy → New deployment → Web app · Execute as **Me** · Who has access **Anyone** → copy the `/exec` URL.
3. Put the URL in `SHEET_URL` at the top of the script in `index.html`, commit, push.
4. Keychain: `security add-generic-password -s wiom-techcap-exec-url -a vikas -w '<exec url>'` and `security add-generic-password -s wiom-techcap-refresh-key -a vikas -w '<REFRESH_KEY>'`.
5. Paste the 37 CSPs into `List`. Optional: set Script property `LINK_SALT` and run `printLinks()`, so links need `&k=`.
6. `python3 -I refresh.py --dry-run`, then `cp ops/in.wiom.techcap-refresh.plist ~/Library/LaunchAgents/ && launchctl load ~/Library/LaunchAgents/in.wiom.techcap-refresh.plist`.
7. Probe: `bash ~/.claude/skills/sheet-event-tracking/scripts/probe.sh <exec url>` (ping, writes nothing).

## Definitions in the SQL (verified on prod, 4 Dec 2026)
- **Counted install task** = `INSTALL_EXECUTION_CANDIDATES` row for the CSP created after opt-in, slot day (confirmed → proposed → slot → created) before 1 Jan 2027 IST.
- **Completed** = `INSTALLATION_COMPLETED_AT` set. **Declined** = `CURRENT_STATE='DECLINED'`. **Timed out** = `CANCELLED_BY_UPSTREAM` with no `ACCEPTED_AT` (reason `TIMEOUT_P41`). **Open** = `TASK_STATUS='OPEN'`. Customer cancellations count as offered (PRD literal) and are reported as `cust_cancelled`.
- **Active Technician** = `DBT_CSP.DIM_EXECUTOR.ROLE='TECHNICIAN'` given an install (`EXECUTOR_ID`) or service (`RESTORE_EXECUTION_CANDIDATES.ASSIGNED_TECHNICIAN_ID`) task. Owner / Manager / Manager-plus never count. November = tasks created 1–30 Nov 2026 IST.
