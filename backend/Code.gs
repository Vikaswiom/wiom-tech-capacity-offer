/**
 * Technician Capacity Offer — private backend (one Google Sheet + this Apps Script).
 * Built from the WIOM sheet-tracker pattern (~/.claude/skills/sheet-event-tracking).
 *
 * TABS (created by setup()):
 *   List          cspId | name | tier                      ← Ops pastes the offer list (C-14). Only these CSPs see anything.
 *   OptIns        cspId | optin_at | date | time | oid     ← written ONLY by ?action=optin (one row per CSP, ever)
 *   Payments      cspId | paid_at | amount | note           ← Payments types the credit time (ISO or sheet date-time, IST)
 *   Results       cspId | outcome | sent_at | nov_techs | active_techs | offered | completed   ← Ops after the 1 Jan check
 *                 outcome = kept | recover | lowcount
 *   Recovery      cspId | date | credit | held              ← one row per wallet credit with a hold-back
 *   Data          cspId | json | updated_at                 ← written by refresh.py (Metabase), never by hand
 *   TechCapacity  the page event log (one row per view / tap)
 *
 * ENDPOINTS (GET, JSONP with &callback=):
 *   ?action=ping                         health check, writes nothing
 *   ?action=csp&cspId=X[&k=]             one CSP's record for the page (nothing for a CSP not on List)
 *   ?action=optin&cspId=X&oid=[&k=]      records the opt-in: on List, before DEADLINE, once per CSP (G2)
 *   ?action=stats                        counts only, no ids
 *   ?page=techcapacity&event=...         event beacon (sheet-tracker.js)
 *   ?action=list&key=REFRESH_KEY         for refresh.py: listed CSPs + opt-in times
 * POST ?action=load&key=REFRESH_KEY      body = {updated_at, data:{cspId:{...}}} from refresh.py
 *
 * SCRIPT PROPERTIES (Project settings → Script properties):
 *   REFRESH_KEY   long random string, also stored in the Mac keychain for refresh.py
 *   LINK_SALT     optional. When set, csp/optin need k = linkKey(cspId) in the URL, so a CSP
 *                 cannot open another CSP's page by editing the id. Run printLinks() for the links.
 *
 * SETUP: new Sheet → Extensions → Apps Script → paste this → run setup() (grants access, makes tabs)
 *   → Deploy → New deployment → Web app · Execute as Me · Who has access: Anyone → copy /exec URL.
 * REDEPLOY after an edit: Manage deployments → ✏️ → Version: New version (same URL).
 * Never name a parameter `sid` (script.google.com answers 400 before doGet).
 */
var DEADLINE = '2026-12-15T23:59:59+05:30';   /* C-06 — keep in step with CFG.DEADLINE in index.html */
var PAGES = {
  techcapacity: { tab: 'TechCapacity', events: {
    view: 1, screen: 1, state: 1, scroll_end: 1, terms_tick: 1, cta_optin: 1, optin_ok: 1, optin_fail: 1,
    addtech_tap: 1, data_fail: 1, page_hidden: 1, page_back: 1, left_without_action: 1 } }
};
var HEADER = ['date', 'time (IST)', 'uid', 'app', 'event', 'page', 'screen', 'lang', 'open_id', 't', 'extra', 'text'];
var TABS = {
  List: ['cspId', 'name', 'tier'],
  OptIns: ['cspId', 'optin_at', 'date', 'time (IST)', 'open_id'],
  Payments: ['cspId', 'paid_at', 'amount', 'note'],
  Results: ['cspId', 'outcome', 'sent_at', 'nov_techs', 'active_techs', 'offered', 'completed'],
  Recovery: ['cspId', 'date', 'credit', 'held'],
  Data: ['cspId', 'json', 'updated_at']
};
var TEST_UIDS = { a0a0b1: 1, unknown: 1 };

function out_(obj, cb) {
  var body = JSON.stringify(obj);
  if (cb) return ContentService.createTextOutput(cb + '(' + body + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}
function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function tab_(name, header) {
  var sh = ss_().getSheetByName(name);
  if (!sh) {
    sh = ss_().insertSheet(name);
    sh.appendRow(header);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, header.length).setFontWeight('bold');
  }
  return sh;
}
function rows_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
}
function id_(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function iso_(v) {
  if (v && typeof v.getTime === 'function') return Utilities.formatDate(v, 'Asia/Kolkata', "yyyy-MM-dd'T'HH:mm:ss") + '+05:30';
  var s = String(v || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) return s + (s.length === 16 ? ':00' : '') + '+05:30';
  return s;
}
function day_(v) {
  if (v && typeof v.getTime === 'function') return Utilities.formatDate(v, 'Asia/Kolkata', 'yyyy-MM-dd');
  return String(v || '').trim().substring(0, 10);
}
function listed_(cspId) {
  var r = rows_('List');
  for (var i = 0; i < r.length; i++) if (id_(r[i][0]) === cspId) return true;
  return false;
}
function linkKey(cspId) {
  var salt = prop_('LINK_SALT');
  if (!salt) return '';
  var b = Utilities.computeHmacSha256Signature(id_(cspId), salt), h = '';
  for (var i = 0; i < 6; i++) h += ('0' + (b[i] & 255).toString(16)).slice(-2);
  return h;
}
function keyOk_(cspId, k) { var want = linkKey(cspId); return !want || want === String(k || ''); }

/* one CSP's record: refresh data + opt-in + payment + result + recovery */
function record_(cspId) {
  var rec = {}, i, r;
  r = rows_('Data');
  for (i = 0; i < r.length; i++) if (id_(r[i][0]) === cspId) { try { rec = JSON.parse(r[i][1]); } catch (e) {} rec._updated = iso_(r[i][2]); }
  r = rows_('OptIns');
  for (i = 0; i < r.length; i++) if (id_(r[i][0]) === cspId) { rec.optin_at = iso_(r[i][1]); break; }
  r = rows_('Payments');
  for (i = 0; i < r.length; i++) if (id_(r[i][0]) === cspId && r[i][1]) { rec.paid_at = iso_(r[i][1]); break; }
  r = rows_('Results');
  for (i = 0; i < r.length; i++) if (id_(r[i][0]) === cspId && r[i][1]) {
    rec.result = { outcome: String(r[i][1]).trim().toLowerCase(), sent_at: iso_(r[i][2]),
      nov_techs: +r[i][3] || 0, active_techs: +r[i][4] || 0, offered: +r[i][5] || 0, completed: +r[i][6] || 0 };
  }
  r = rows_('Recovery'); var rv = [];
  for (i = 0; i < r.length; i++) if (id_(r[i][0]) === cspId) rv.push({ date: day_(r[i][1]), credit: +r[i][2] || 0, held: +r[i][3] || 0 });
  if (rv.length) rec.recovery = rv;
  return rec;
}

function doGet(e) {
 try {
  var p = (e && e.parameter) || {};
  var action = String(p.action || '');
  var cb = p.callback ? String(p.callback).replace(/[^\w.$]/g, '') : '';
  var cspId = id_(p.cspId || p.cspid || p.csp_id || p.uid);

  if (action === 'ping') {
    var o = { ok: true, tabs: [] }, all = ss_().getSheets();
    for (var z = 0; z < all.length; z++) o.tabs.push(all[z].getName());
    try { o.runs_as = Session.getEffectiveUser().getEmail(); } catch (e1) {}
    o.listed = rows_('List').length; o.optins = rows_('OptIns').length; o.link_keys = !!prop_('LINK_SALT');
    return out_(o, cb);
  }

  if (action === 'csp') {
    if (!cspId || !listed_(cspId) || !keyOk_(cspId, p.k)) return out_({ listed: false }, cb);
    return out_({ listed: true, now: iso_(new Date()), rec: record_(cspId) }, cb);
  }

  if (action === 'optin') {
    if (!cspId || !listed_(cspId) || !keyOk_(cspId, p.k)) return out_({ ok: false, reason: 'not_listed' }, cb);
    var lock = LockService.getScriptLock();
    try { lock.waitLock(8000); } catch (eL) { return out_({ ok: false, reason: 'busy' }, cb); }
    try {
      var r = rows_('OptIns');
      for (var i = 0; i < r.length; i++) if (id_(r[i][0]) === cspId) return out_({ ok: true, dup: true, optin_at: iso_(r[i][1]) }, cb);
      var now = new Date();
      if (now.getTime() > Date.parse(DEADLINE)) return out_({ ok: false, reason: 'closed' }, cb);
      var at = iso_(now);
      tab_('OptIns', TABS.OptIns).appendRow([cspId, at, Utilities.formatDate(now, 'Asia/Kolkata', 'yyyy-MM-dd'),
        Utilities.formatDate(now, 'Asia/Kolkata', 'HH:mm:ss'), String(p.oid || '').substring(0, 40)]);
      return out_({ ok: true, dup: false, optin_at: at }, cb);
    } finally { try { lock.releaseLock(); } catch (eR) {} }
  }

  if (action === 'list') {
    if (!prop_('REFRESH_KEY') || p.key !== prop_('REFRESH_KEY')) return out_({ ok: false, reason: 'key' }, cb);
    var L = rows_('List'), res = [];
    for (var j = 0; j < L.length; j++) {
      var c = id_(L[j][0]); if (!c) continue;
      var rec = record_(c);
      res.push({ cspId: c, optin_at: rec.optin_at || '', paid_at: rec.paid_at || '' });
    }
    return out_({ ok: true, csps: res }, cb);
  }

  if (action === 'stats') {
    var ev = rows_('TechCapacity'), s = { updated: iso_(new Date()), events: {}, users_by_event: {}, users: 0,
      listed: rows_('List').length, optins: rows_('OptIns').length, paid: 0 }, seenU = {}, seenE = {};
    var pay = rows_('Payments'); for (var q = 0; q < pay.length; q++) if (pay[q][1]) s.paid++;
    for (var k = 0; k < ev.length; k++) {
      var u = String(ev[k][2] || ''), n = String(ev[k][4] || ''); if (!n) continue;
      s.events[n] = (s.events[n] || 0) + 1;
      if (!u || TEST_UIDS[u]) continue;
      if (!seenU[u]) { seenU[u] = 1; s.users++; }
      if (!seenE[n + '|' + u]) { seenE[n + '|' + u] = 1; s.users_by_event[n] = (s.users_by_event[n] || 0) + 1; }
    }
    return out_(s, cb);
  }

  /* event beacon from sheet-tracker.js */
  var page = String(p.page || '').trim().toLowerCase();
  if (!PAGES.hasOwnProperty(page)) return ContentService.createTextOutput('bad-page');
  var event = String(p.event || '').trim().toLowerCase();
  if (!PAGES[page].events.hasOwnProperty(event)) return ContentService.createTextOutput('bad-event');
  var uid = String(p.uid || '').trim().substring(0, 80) || 'unknown';
  var app = String(p.app || 'CSP').trim().toUpperCase(); if (app !== 'CSP' && app !== 'TECH') app = 'CSP';
  var oid = String(p.oid || '').trim().substring(0, 40), stamp = String(p.t || '').trim().substring(0, 20);
  var extra = String(p.x || '').trim().substring(0, 300), text = String(p.txt || '').substring(0, 500);
  if (/^[=+@-]/.test(text)) text = "'" + text;
  if (/^[=+@-]/.test(extra)) extra = "'" + extra;
  var lk = LockService.getScriptLock();
  try { lk.waitLock(5000); } catch (eL2) {}
  try {
    var sh = tab_(PAGES[page].tab, HEADER);
    if (oid && stamp && sh.getLastRow() > 1) {
      var m = Math.min(sh.getLastRow() - 1, 300), tail = sh.getRange(sh.getLastRow() - m + 1, 5, m, 6).getValues();
      for (var t = tail.length - 1; t >= 0; t--) if (String(tail[t][4]) === oid && String(tail[t][0]) === event && String(tail[t][5]) === stamp) return ContentService.createTextOutput('ok-replay');
    }
    var d = new Date();
    sh.appendRow([Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd'), Utilities.formatDate(d, 'Asia/Kolkata', 'HH:mm:ss'),
      uid, app, event, page, String(p.screen || '').substring(0, 40), String(p.lang || '').substring(0, 8), oid, stamp, extra, text]);
  } finally { try { lk.releaseLock(); } catch (eR2) {} }
  return ContentService.createTextOutput('ok');
 } catch (err) {
  return ContentService.createTextOutput('err: ' + String((err && err.message) || err));
 }
}

/* refresh.py → replaces the Data tab in one write */
function doPost(e) {
 try {
  var p = (e && e.parameter) || {};
  if (p.action !== 'load' || !prop_('REFRESH_KEY') || p.key !== prop_('REFRESH_KEY')) return out_({ ok: false, reason: 'key' });
  var body = JSON.parse(e.postData.contents), data = body.data || {}, rows = [], k;
  for (k in data) if (data.hasOwnProperty(k)) rows.push([id_(k), JSON.stringify(data[k]), body.updated_at || iso_(new Date())]);
  var sh = tab_('Data', TABS.Data);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 3).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, 3).setValues(rows);
  return out_({ ok: true, rows: rows.length });
 } catch (err) { return out_({ ok: false, reason: String((err && err.message) || err) }); }
}

/* run once from the editor */
function setup() {
  for (var t in TABS) if (TABS.hasOwnProperty(t)) tab_(t, TABS[t]);
  tab_('TechCapacity', HEADER);
  if (!prop_('REFRESH_KEY')) PropertiesService.getScriptProperties().setProperty('REFRESH_KEY', Utilities.getUuid() + Utilities.getUuid());
  Logger.log('tabs ok · REFRESH_KEY = %s  (put it in the Mac keychain, see README)', prop_('REFRESH_KEY'));
}
/* run from the editor after LINK_SALT is set: one banner link per listed CSP */
function printLinks() {
  var base = 'https://vikaswiom.github.io/wiom-tech-capacity-offer/index.html', L = rows_('List');
  for (var i = 0; i < L.length; i++) { var c = id_(L[i][0]); if (c) Logger.log('%s  %s?cspId=%s%s', c, base, c, linkKey(c) ? '&k=' + linkKey(c) : ''); }
}
/* delete test rows: deleteRows_('TechCapacity', 'a0a0b1') */
function deleteRows_(tabName, uid) {
  var sh = ss_().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return;
  var col = tabName === 'TechCapacity' ? 3 : 1, v = sh.getRange(2, col, sh.getLastRow() - 1, 1).getValues();
  for (var i = v.length - 1; i >= 0; i--) if (id_(v[i][0]) === id_(uid)) sh.deleteRow(i + 2);
}
