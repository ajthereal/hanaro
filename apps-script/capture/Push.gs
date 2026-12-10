/**
 * Hanaro push alerts (Apps Script project A). Replaces the old Telegram messages.
 * Sends Web Push straight to the Hanaro app on the owner's devices through the push server.
 * Needs Main.gs and Ops.gs in the same project.
 * Script Properties needed: PUSH_URL and PUSH_SECRET (never committed). Devices are saved by the app in the tab PushSubs.
 * Every attempt, sent or not, is added to the tab Notifs. A failure is also written to the Log tab with a plain reason.
 */
var PUSHSUBS_HEADERS_ = ['endpoint', 'keys', 'device', 'added', 'last_ok'];
var NOTIFS_HEADERS_ = ['id', 'time', 'kind', 'title', 'body', 'txn_id', 'url', 'status', 'detail'];
var PUSH_BATCH_AT_ = 4;    // this many new charges in one run become one "N new charges" push
var PUSH_IDS_MAX_ = 40;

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

function ensureTab_(book, name, headers) {
  var sh = book.getSheetByName(name);
  if (sh) return sh;
  sh = book.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  return sh;
}

/** Devices with notifications on: [{ endpoint, keys, row }]. */
function pushSubs_(book) {
  var sh = book.getSheetByName('PushSubs');
  if (!sh) return [];
  return readTab_(sh).map(function (r, i) {
    var k = null; try { k = JSON.parse(r.keys); } catch (e) {}
    return { endpoint: String(r.endpoint || ''), keys: k, row: i + 2 };
  }).filter(function (s) { return /^https:\/\//.test(s.endpoint) && s.keys && s.keys.p256dh && s.keys.auth; });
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

/**
 * Sends one push to every saved device and records it. Returns true if at least one device got it.
 * Never throws: a push problem must not stop the email capture.
 */
function push_(kind, title, body, url, tag, txnId) {
  var status = 'failed', detail = '', book = null;
  try {
    book = ss_();
    var subs = pushSubs_(book), r = null;
    if (!subs.length) detail = 'No device has notifications on yet. Open Hanaro, tap the bell, then Turn on.';
    else {
      r = pushCall_(subs, String(title).slice(0, 120), String(body).slice(0, 400), url, tag);
      if (r.error) detail = r.error;
      else {
        status = r.sent ? 'sent' : 'failed';
        detail = (r.sent ? r.sent + ' device' + (r.sent === 1 ? '' : 's') : 'The push server reached no device') + (r.errors.length ? '. ' + r.errors.join('; ') : '') + (r.gone.length ? '. ' + r.gone.length + ' old device removed' : '');
        pushForget_(book, subs, r.gone);
        if (r.sent) pushTouch_(book, subs, r.gone);
      }
    }
    appendObjects_(ensureTab_(book, 'Notifs', NOTIFS_HEADERS_), [{ id: 'n_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12), time: nowIso_(), kind: kind, title: title, body: body, txn_id: txnId || '', url: url, status: status, detail: detail }]);
    if (status !== 'sent') log_(book.getSheetByName('Log'), 'warn', 'Push not delivered: ' + title, detail);
  } catch (e) {
    try { if (book) log_(book.getSheetByName('Log'), 'error', 'Push failed: ' + e.message, title); } catch (e2) {}
    return false;
  }
  return status === 'sent';
}

/** Removes devices the push server says are gone. The device list is settings, so the row is deleted. */
function pushForget_(book, subs, gone) {
  if (!gone || !gone.length) return;
  var sh = book.getSheetByName('PushSubs');
  subs.filter(function (s) { return gone.indexOf(s.endpoint) !== -1; }).sort(function (a, b) { return b.row - a.row; }).forEach(function (s) { sh.deleteRow(s.row); });
}

/** Marks the time a device was last reached. Rows are looked up again because forgetting a device moves the rows below it. */
function pushTouch_(book, subs, gone) {
  var sh = book.getSheetByName('PushSubs'), h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], c = h.indexOf('last_ok') + 1;
  if (!c) return;
  var rowOf = {}; pushSubs_(book).forEach(function (s) { rowOf[s.endpoint] = s.row; });
  subs.forEach(function (s) { if ((gone || []).indexOf(s.endpoint) === -1 && rowOf[s.endpoint]) sh.getRange(rowOf[s.endpoint], c).setValue(nowIso_()); });
}

/** Run once from the editor after adding PUSH_URL and PUSH_SECRET. Checks both, asks the push server if it accepts the secret, and sends a test if a device is saved. */
function pushSetup() {
  var p = PropertiesService.getScriptProperties(), pu = p.getProperty('PUSH_URL'), ps = p.getProperty('PUSH_SECRET');
  if (!pu) throw new Error('Add the script property PUSH_URL first (Project Settings, Script Properties). It is HQP_URL from the HQ notify file.');
  if (!/^https:\/\//.test(pu)) throw new Error('PUSH_URL should start with https://. Check it was copied in full.');
  if (!ps) throw new Error('Add the script property PUSH_SECRET first (Project Settings, Script Properties). It is HQP_SECRET from the HQ notify file.');
  var book = ss_();
  ensureTab_(book, 'PushSubs', PUSHSUBS_HEADERS_); ensureTab_(book, 'Notifs', NOTIFS_HEADERS_);
  var check = pushCall_([], 'check', '', './', 'check');
  if (check.error) throw new Error(check.error);
  var subs = pushSubs_(book);
  if (!subs.length) { Logger.log('Push server accepted the secret. No device has notifications on yet. Open Hanaro, tap the bell, then Turn on. Then use Send test there.'); return; }
  if (!push_('test', 'Hanaro test', 'Push alerts from the capture project work.', './', 'test-' + Date.now(), '')) throw new Error('The test push was not delivered. See the Notifs and Log tabs in the Sheet for the reason.');
  Logger.log('Test push sent to ' + subs.length + ' device' + (subs.length === 1 ? '' : 's') + '.');
}
