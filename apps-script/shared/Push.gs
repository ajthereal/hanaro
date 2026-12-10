/**
 * Hanaro push alerts and notification history, one file for the whole project.
 * Sends Web Push straight to the Hanaro app on the owner's devices through the push server.
 * Script Properties needed: PUSH_URL and PUSH_SECRET (never committed). Devices are saved by the app in the tab PushSubs.
 * Every attempt, sent or not, is added to the tab Notifs (never edited). A failure is also written to the Log tab with a plain reason.
 * Both tabs are made the first time they are needed.
 */
var PUSHSUBS_HEADERS_ = ['endpoint', 'keys', 'device', 'added', 'last_ok'];
var NOTIFS_HEADERS_ = ['id', 'time', 'kind', 'title', 'body', 'txn_id', 'url', 'status', 'detail'];
var PUSH_BATCH_AT_ = 4;    // this many new charges in one run become one "N new charges" push
var PUSH_IDS_MAX_ = 40;
var NOTIF_LIST_MAX_ = 100;

/** What to send for one run: one push per charge, or one summary when there are many, plus one if emails could not be read. Pure. */
function planPushes_(pings, failed) {
  var out = [];
  if (pings.length >= PUSH_BATCH_AT_) {
    var ids = pings.map(function (p) { return p.id; }).slice(0, PUSH_IDS_MAX_), total = pings.reduce(function (a, p) { return a + Number(p.amount || 0); }, 0), pay = pings.filter(function (p) { return p.payNow; }).length;
    var byWho = {}, whoOrder = [];
    pings.forEach(function (p) { var w = p.who || 'Shared'; if (!byWho[w]) { byWho[w] = 0; whoOrder.push(w); } byWho[w]++; });
    var split = whoOrder.length > 1 || (whoOrder[0] && whoOrder[0] !== 'Shared') ? ' (' + whoOrder.map(function (w) { return w + ' ' + byWho[w]; }).join(', ') + ')' : '';
    out.push({ kind: 'batch', title: pings.length + ' new charges' + split, body: rpText_(total) + ' in total' + (pay ? ' · ' + pay + ' to pay today' : '') + ' · tap to review', url: './?review=1&ids=' + ids.join(','), tag: 'batch-' + ids[0], txnId: '' });
  } else {
    pings.forEach(function (p) {
      var amt = p.orig ? p.orig + ' (about ' + rpText_(p.amount) + ')' : rpText_(p.amount);
      out.push({ kind: 'charge', title: (p.who ? p.who + ': ' : '') + amt + ' on ' + p.account, body: p.unknown ? 'Card not in Accounts yet, so whose it is is unknown · tap to categorize' : (p.payNow ? 'Pay today · ' : '') + 'tap to categorize', url: './?txn=' + p.id, tag: p.id, txnId: p.id });
    });
  }
  if (failed) out.push({ kind: 'alert', title: 'Could not read ' + failed + ' email' + (failed === 1 ? '' : 's'), body: 'Tap to check ' + (failed === 1 ? 'it' : 'them') + ' in Review.', url: './?review=1', tag: 'unread', txnId: '' });
  return out;
}

/** Devices that have notifications on, with their keys read back from the Sheet: [{ endpoint, keys, device, row }]. */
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
  if (!pu) return { error: 'PUSH_URL is not set (Project Settings, Script Properties).' };
  if (!ps) return { error: 'PUSH_SECRET is not set (Project Settings, Script Properties).' };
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

/** Removes devices the push server says are gone. The device list is settings, so the row is deleted. */
function pushForget_(book, gone) {
  if (!gone || !gone.length) return;
  var sh = book.getSheetByName('PushSubs');
  pushSubsList_(book).filter(function (s) { return gone.indexOf(s.endpoint) !== -1; }).sort(function (a, b) { return b.row - a.row; }).forEach(function (s) { sh.deleteRow(s.row); });
}

/** Marks the time a device was last reached. Rows are looked up again because forgetting a device moves the rows below it. */
function pushTouch_(book, subs, gone) {
  var sh = book.getSheetByName('PushSubs'), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], c = h.indexOf('last_ok') + 1;
  if (!c) return;
  var rowOf = {}; pushSubsList_(book).forEach(function (s) { rowOf[s.endpoint] = s.row; });
  subs.forEach(function (s) { if ((gone || []).indexOf(s.endpoint) === -1 && rowOf[s.endpoint]) sh.getRange(rowOf[s.endpoint], c).setValue(nowIso_()); });
}

/** Sends one push to every saved device and adds one row to Notifs. Returns { status: 'sent' | 'failed', detail, sent }. Throws only on a Sheet error. */
function pushSend_(book, kind, title, body, url, tag, txnId) {
  var status = 'failed', detail = '', sent = 0;
  var subs = pushSubsList_(book);
  if (!subs.length) detail = 'No device has notifications on yet. Open Hanaro, tap the bell, then Turn on.';
  else {
    var r = pushCall_(subs, String(title).slice(0, 120), String(body).slice(0, 400), url, tag);
    if (r.error) detail = r.error;
    else {
      sent = r.sent;
      status = r.sent ? 'sent' : 'failed';
      detail = (r.sent ? r.sent + ' device' + (r.sent === 1 ? '' : 's') : 'The push server reached no device') + (r.errors.length ? '. ' + r.errors.join('; ') : '') + (r.gone.length ? '. ' + r.gone.length + ' old device removed' : '');
      pushForget_(book, r.gone);
      if (r.sent) pushTouch_(book, subs, r.gone);
    }
  }
  ensureTab_(book, 'Notifs', NOTIFS_HEADERS_);
  append_(book, 'Notifs', [{ id: 'n_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12), time: nowIso_(), kind: kind, title: title, body: body, txn_id: txnId || '', url: url, status: status, detail: detail }]);
  return { status: status, detail: detail, sent: sent };
}

/**
 * Sends one alert to every saved device and records it. Returns true if at least one device got it.
 * Never throws: a push problem must not stop the email capture or the evening summary.
 */
function push_(kind, title, body, url, tag, txnId) {
  var book = null;
  try {
    book = book_();
    var r = pushSend_(book, kind, title, body, url, tag, txnId);
    if (r.status !== 'sent') log_(book, 'warn', 'Push not delivered: ' + title, r.detail, 'capture');
    return r.status === 'sent';
  } catch (e) {
    try { if (book) log_(book, 'error', 'Push failed: ' + e.message, title, 'capture'); } catch (e2) {}
    return false;
  }
}

/** The test push from the app: to every saved device, recorded in Notifs. Owner only. */
function pushTest_(book, who, req) {
  if (ROLES[who] !== 'owner') throw userError_('Only AJ can send a test notification.');
  var r = pushSend_(book, 'test', 'Hanaro test', 'Notifications work on this device.', './', 'test-' + Date.now(), '');
  if (r.status !== 'sent') throw userError_(r.detail);
  return { sent: r.sent, detail: r.detail };
}

/** Run once from the editor after adding PUSH_URL and PUSH_SECRET. Checks both, asks the push server if it accepts the secret (Google asks to allow connecting out), and sends a test if a device is saved. */
function pushCheck() {
  var p = PropertiesService.getScriptProperties(), pu = p.getProperty('PUSH_URL'), ps = p.getProperty('PUSH_SECRET');
  if (!pu) throw new Error('Add the script property PUSH_URL first (Project Settings, Script Properties). It is HQP_URL from the HQ notify file.');
  if (!/^https:\/\//.test(pu)) throw new Error('PUSH_URL should start with https://. Check it was copied in full.');
  if (!ps) throw new Error('Add the script property PUSH_SECRET first (Project Settings, Script Properties). It is HQP_SECRET from the HQ notify file.');
  var book = book_();
  ensureTab_(book, 'PushSubs', PUSHSUBS_HEADERS_); ensureTab_(book, 'Notifs', NOTIFS_HEADERS_);
  var check = pushCall_([], 'check', '', './', 'check');
  if (check.error) throw new Error(check.error);
  var subs = pushSubsList_(book);
  if (!subs.length) { Logger.log('Push server accepted the secret. No device has notifications on yet. Open Hanaro, tap the bell, then Turn on. Then use Send test there.'); return; }
  if (!push_('test', 'Hanaro test', 'Push alerts work.', './', 'test-' + Date.now(), '')) throw new Error('The test push was not delivered. See the Notifs and Log tabs in the Sheet for the reason.');
  Logger.log('Test push sent to ' + subs.length + ' device' + (subs.length === 1 ? '' : 's') + '.');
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
