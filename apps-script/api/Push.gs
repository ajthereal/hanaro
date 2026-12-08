/**
 * Hanaro push notifications, API side (Apps Script project B).
 * Keeps the list of devices (tab PushSubs), sends the test push, and lists what was sent (tab Notifs).
 * The alerts themselves are sent by the capture project. Both projects write to the same two tabs.
 * Script Properties needed in this project for the test push: PUSH_URL and PUSH_SECRET (same values as the capture project).
 * Both tabs are made the first time they are needed. Notifs is never edited, only added to.
 */
var PUSHSUBS_HEADERS_ = ['endpoint', 'keys', 'device', 'added', 'last_ok'];
var NOTIFS_HEADERS_ = ['id', 'time', 'kind', 'title', 'body', 'txn_id', 'url', 'status', 'detail'];
var NOTIF_LIST_MAX_ = 100;

/** Devices that have notifications on, with their keys read back from the Sheet. */
function pushSubsList_(book) {
  var sh = book.getSheetByName('PushSubs');
  if (!sh) return [];
  return rows_(book, 'PushSubs').map(function (r) {
    var k = null; try { k = JSON.parse(r.keys); } catch (e) {}
    return { endpoint: String(r.endpoint || ''), keys: k, device: r.device, row: r._row };
  }).filter(function (s) { return /^https:\/\//.test(s.endpoint) && s.keys && s.keys.p256dh && s.keys.auth; });
}

/** Save or remove this device. Owner only. */
function pushSub_(book, who, req) {
  if (ROLES[who] !== 'owner') throw userError_('Only AJ can turn notifications on or off.');
  var op = String(req.op || 'add'), sub = req.sub || {}, ep = String(sub.endpoint || '');
  if (!/^https:\/\//.test(ep) || ep.length > 700) throw userError_('This device did not give a valid notification address. Turn notifications on again.');
  var sh = ensureTab_(book, 'PushSubs', PUSHSUBS_HEADERS_);
  var existing = rows_(book, 'PushSubs').filter(function (r) { return r.endpoint === ep; });
  if (op === 'remove') {
    // The device list is settings, not history: a removed device's row is deleted. The Audit tab keeps the record.
    existing.sort(function (a, b) { return b._row - a._row; }).forEach(function (r) { sh.deleteRow(r._row); });
    audit_(book, NAMES[who], 'push_off', 'PushSubs', ep.slice(-24), 'device', String(req.device || ''), '');
    return { saved: true, removed: existing.length };
  }
  if (op !== 'add') throw userError_('The app asked for something this version does not know. Please refresh the app.');
  var k = sub.keys || {};
  if (!k.p256dh || !k.auth) throw userError_('This device did not give its notification keys. Turn notifications on again.');
  if (existing.length) return { saved: true, existing: true };
  append_(book, 'PushSubs', [{ endpoint: ep, keys: JSON.stringify({ p256dh: String(k.p256dh), auth: String(k.auth) }), device: String(req.device || '').slice(0, 60), added: nowIso_(), last_ok: '' }]);
  audit_(book, NAMES[who], 'push_on', 'PushSubs', ep.slice(-24), 'device', '', String(req.device || '').slice(0, 60));
  return { saved: true };
}

/** One request to the push server. Returns { sent, gone, errors } or { error } with a plain reason. */
function pushCall_(subs, title, body, url, tag) {
  var p = PropertiesService.getScriptProperties(), pu = p.getProperty('PUSH_URL'), ps = p.getProperty('PUSH_SECRET');
  if (!pu) return { error: 'PUSH_URL is not set in this Apps Script project (Project Settings, Script Properties).' };
  if (!ps) return { error: 'PUSH_SECRET is not set in this Apps Script project (Project Settings, Script Properties).' };
  var res;
  try {
    res = UrlFetchApp.fetch(pu, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ secret: ps, subs: subs.map(function (s) { return { endpoint: s.endpoint, keys: s.keys }; }), title: title, body: body, url: url, tag: tag }) });
  } catch (e) { return { error: 'The push server could not be reached: ' + String(e.message || e).slice(0, 100) }; }
  var code = res.getResponseCode(), j = null;
  try { j = JSON.parse(res.getContentText()); } catch (e2) {}
  if (code === 401) return { error: 'The push server did not accept PUSH_SECRET. Check it was copied in full.' };
  if (code !== 200 || !j) return { error: 'The push server answered with an error (' + code + ')' + (j && j.error ? ': ' + String(j.error).slice(0, 100) : '.') };
  return { sent: Number(j.sent) || 0, gone: j.gone || [], errors: j.errors || [] };
}

/** Run once from the editor after adding PUSH_URL and PUSH_SECRET. Asks Google's permission to connect out, and checks the push server accepts the secret. */
function pushCheck() {
  var r = pushCall_([], 'check', '', './', 'check');
  if (r.error) throw new Error(r.error);
  Logger.log('The push server accepted the secret. Now deploy a new version.');
}

/** Sends the test push to every saved device and records it in Notifs. Owner only. */
function pushTest_(book, who, req) {
  if (ROLES[who] !== 'owner') throw userError_('Only AJ can send a test notification.');
  var subs = pushSubsList_(book), title = 'Hanaro test', body = 'Notifications work on this device.', url = './', status = 'failed', detail = '', r = null;
  if (!subs.length) detail = 'No device has notifications on yet. Open Hanaro, tap the bell, then Turn on.';
  else {
    r = pushCall_(subs, title, body, url, 'test-' + Date.now());
    if (r.error) detail = r.error;
    else {
      status = r.sent ? 'sent' : 'failed';
      detail = (r.sent ? r.sent + ' device' + (r.sent === 1 ? '' : 's') : 'reached no device') + (r.errors.length ? '. ' + r.errors.join('; ') : '') + (r.gone.length ? '. ' + r.gone.length + ' old device removed' : '');
      pushForget_(book, r.gone);
      if (r.sent) pushTouch_(book, subs, r.gone);
    }
  }
  ensureTab_(book, 'Notifs', NOTIFS_HEADERS_);
  append_(book, 'Notifs', [{ id: 'n_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12), time: nowIso_(), kind: 'test', title: title, body: body, txn_id: '', url: url, status: status, detail: detail }]);
  if (status !== 'sent') throw userError_(detail);
  return { sent: r.sent, detail: detail };
}

function pushForget_(book, gone) {
  if (!gone || !gone.length) return;
  var sh = book.getSheetByName('PushSubs');
  rows_(book, 'PushSubs').filter(function (r) { return gone.indexOf(r.endpoint) !== -1; }).sort(function (a, b) { return b._row - a._row; }).forEach(function (r) { sh.deleteRow(r._row); });
}
function pushTouch_(book, subs, gone) {
  var sh = book.getSheetByName('PushSubs'), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], c = h.indexOf('last_ok') + 1;
  if (!c) return;
  var live = {}; rows_(book, 'PushSubs').forEach(function (r) { live[r.endpoint] = r._row; });
  subs.forEach(function (s) { if ((gone || []).indexOf(s.endpoint) === -1 && live[s.endpoint]) sh.getRange(live[s.endpoint], c).setValue(nowIso_()); });
}

/** The transaction ids a notification is about: its own txn_id, or the ids in a "?review=1&ids=a,b" link. */
function notifIds_(n) {
  var ids = [];
  if (n.txn_id) ids.push(String(n.txn_id));
  var m = /[?&]ids=([^&#]+)/.exec(String(n.url || ''));
  if (m) decodeURIComponent(m[1]).split(',').forEach(function (x) { if (x && ids.indexOf(x) === -1) ids.push(x); });
  return ids;
}

/** 'needs_review' if any charge it is about still needs you, 'done' if all are sorted, '' if it is not about a charge or the charge is gone. */
function notifState_(n, reviewIds, knownIds) {
  var ids = notifIds_(n).filter(function (i) { return knownIds[i]; });
  if (!ids.length) return '';
  return ids.some(function (i) { return reviewIds[i]; }) ? 'needs_review' : 'done';
}

/** The last 100 notifications, newest first, each with whether its charge is now sorted. Owner only. */
function notifsList_(book, who, req) {
  if (ROLES[who] !== 'owner') throw userError_('Only AJ can see the notification history.');
  if (!book.getSheetByName('Notifs')) return { items: [], devices: pushSubsList_(book).length };
  var rows = rowsTail_(book, 'Notifs', NOTIF_LIST_MAX_ * 2).filter(function (r) { return r.id; }).slice(-NOTIF_LIST_MAX_).reverse();
  var txns = rowsTail_(book, 'Transactions', TX_WINDOW), known = {}, review = {};
  txns.forEach(function (t) { known[t.id] = true; });
  reviewItems(txns).forEach(function (i) { review[i.t.id] = true; });
  return {
    devices: pushSubsList_(book).length,
    items: rows.map(function (r) {
      return { id: r.id, time: r.time, kind: r.kind, title: r.title, body: r.body, txn_id: r.txn_id, url: r.url, status: r.status, detail: r.detail, state: notifState_(r, review, known) };
    })
  };
}
