#!/usr/bin/env python3
"""Technician Capacity Offer — refresh the private Data tab from Snowflake (via Metabase).

  python3 refresh.py                       listed CSPs + opt-in times from the Sheet → SQL → upload
  python3 refresh.py --dry-run             same, print instead of uploading
  python3 refresh.py --test a0b9a9,a0c0e6 --start 2026-11-20T00:00   no Sheet needed, prints only

Secrets come from the macOS keychain, never from this repo (it is public):
  security add-generic-password -s wiom-metabase-api-key  -a vikas -w <metabase key>      (exists)
  security add-generic-password -s wiom-techcap-refresh-key -a vikas -w <REFRESH_KEY from setup()>
  security add-generic-password -s wiom-techcap-exec-url    -a vikas -w <Apps Script /exec URL>

Every listed CSP gets nov_techs (the page copy says "1" or "1 और" from it). Only opted-in CSPs get
counts, from the opt-in time (C-08).
"""
import argparse, datetime as dt, json, os, subprocess, sys, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
MB = "https://metabase.wiom.in/api/dataset"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
NEVER = "2099-01-01T00:00:00+05:30"   # window start for CSPs not opted in: no counts, November only


def secret(name):
    return subprocess.run(["security", "find-generic-password", "-s", name, "-w"],
                          capture_output=True, text=True, check=True).stdout.strip()


def http(url, data=None, ctype="application/json", timeout=120):
    req = urllib.request.Request(url, data=data, headers={"Content-Type": ctype} if data else {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def sql_rows(sql):
    body = json.dumps({"database": 113, "type": "native", "native": {"query": sql}}).encode()
    req = urllib.request.Request(MB, data=body, headers={"Content-Type": "application/json",
                                                       "x-api-key": secret("wiom-metabase-api-key")})
    with urllib.request.urlopen(req, timeout=300) as r:
        j = json.loads(r.read().decode())
    if j.get("status") != "completed":
        sys.exit("metabase: %s" % (j.get("error") or j.get("status")))
    cols = [c["name"].lower() for c in j["data"]["cols"]]
    return [dict(zip(cols, row)) for row in j["data"]["rows"]]


def esc(s):
    return str(s).replace("'", "''")


def build(csps):
    """csps = [(csp_id, window_start_iso)] → {csp_id: record}"""
    if not csps:
        return {}
    vals = ",".join("('%s','%s')" % (esc(c), esc(s)) for c, s in csps)
    sql = open(os.path.join(HERE, "sql", "progress.sql")).read().replace("{{CSPS}}", "(VALUES %s)" % vals)
    out = {}
    for r in sql_rows(sql):
        techs = json.loads(r["techs"] or "[]")
        out[r["csp_id"].lower()] = {
            "nov_techs": int(r["nov_techs"]), "techs": [{"name": t["name"], "tasks": int(t["tasks"])} for t in techs],
            "offered": int(r["offered"]), "completed": int(r["completed"]), "open": int(r["open"]),
            "declined": int(r["declined"]), "timed_out": int(r["timed_out"]), "cust_cancelled": int(r["cust_cancelled"]),
        }
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--test", help="comma-separated csp ids; skips the Sheet, prints only")
    ap.add_argument("--start", default="2026-12-08T10:00", help="window start for --test (IST)")
    a = ap.parse_args()
    now = dt.datetime.now(IST).isoformat(timespec="seconds")

    if a.test:
        start = a.start + (":00" if len(a.start) == 16 else "") + "+05:30"
        print(json.dumps(build([(c.strip().lower(), start) for c in a.test.split(",")]), ensure_ascii=False, indent=1))
        return

    url, key = secret("wiom-techcap-exec-url"), secret("wiom-techcap-refresh-key")
    lst = http(url + "?" + urllib.parse.urlencode({"action": "list", "key": key}))
    if not lst.get("ok"):
        sys.exit("sheet list refused: %s" % lst)
    # every listed CSP gets its November Technician count (the offer copy needs it before opt-in);
    # only opted-in CSPs get counts, from their opt-in time (C-08)
    csps = [(c["cspId"], c["optin_at"] or NEVER) for c in lst["csps"]]
    data = build(csps)
    for c in lst["csps"]:
        if not c.get("optin_at") and c["cspId"] in data:
            data[c["cspId"]] = {"nov_techs": data[c["cspId"]]["nov_techs"]}
    print("%s · listed %d · opted in %d · rows %d" % (now, len(lst["csps"]), sum(1 for c in lst["csps"] if c.get("optin_at")), len(data)))
    if a.dry_run:
        print(json.dumps(data, ensure_ascii=False, indent=1))
        return
    res = http(url + "?" + urllib.parse.urlencode({"action": "load", "key": key}),
               data=json.dumps({"updated_at": now, "data": data}).encode())
    print("upload:", res)
    if not res.get("ok"):
        sys.exit(1)


if __name__ == "__main__":
    main()
