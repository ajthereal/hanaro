/**
 * Hanaro capture: the only part that reads Gmail. captureRun runs every 5 minutes. It reads new bank emails,
 * saves every one to Inbox_Raw, turns parsed ones into Transactions, sends anything it cannot read to Review,
 * then pairs typed entries with the bank emails (reconcile_) before it lets go of the lock. Alerts go out after that.
 * Needs Parsers.gs, Push.gs and the Sheet helpers in the same project.
 */
var SENDER_QUERY = 'from:(bca@bca.co.id OR kartukreditbca@bca.co.id OR CREDITCARD.NOTIFICATION@cimbniaga.co.id OR jenius_noreply@smbci.com OR notification@uob.co.id OR noreply_UOB@uob.co.id)';
var INITIAL_LOOKBACK_DAYS = 7;
var MAX_THREADS_PER_RUN = 100;
var MAX_PAGES = 20;          // up to 2000 threads in one run (a long gap, or a new install)
var OVERLAP_SECONDS = 1800; // each run looks back 30 minutes so a slow or late email is never dropped

function accountFor_(accounts, t) {
  var last = String(t.account_last || '');
  if (last) {
    for (var i = 0; i < accounts.length; i++) {
      var a = accounts[i];
      if (String(a.last4 || '') === last) return a;
    }
  }
  return null;
}

/** Whose charge, for the push: the account's owner. A shared account (e.g. "AJ + Cynthia") gives no name, since the email cannot tell who paid. */
function whoLabel_(acc) {
  if (!acc) return '';
  if (String(acc.entity || '') === 'PT') return 'PT AHU';
  var o = String(acc.owner || '').trim();
  return (o && o.indexOf('+') === -1 && o !== 'TBD') ? o : '';
}

function ruleFor_(rules, payee) {
  var p = ruleKey(payee);
  for (var i = 0; i < rules.length; i++) {
    var m = ruleKey(rules[i].match_text);
    if (m.length >= 3 && p.indexOf(m) !== -1) return rules[i];
  }
  return null;
}

/** How long captureRun waits for the lock. If the app is saving something it skips this run; the next one catches up. */
var CAPTURE_LOCK_WAIT_MS_ = 5000;

function captureRun() {
  var book = null, lock = null, locked = false, alerts = [];
  try {
    book = book_();
    var props = PropertiesService.getScriptProperties();
    var last = Number(props.getProperty('LAST_TS') || 0);
    if (!last) last = Math.floor(Date.now() / 1000) - INITIAL_LOOKBACK_DAYS * 86400;
    var started = Math.floor(Date.now() / 1000);

    // Gmail is read before the lock is taken, so the app is never kept waiting for it.
    var query = SENDER_QUERY + ' after:' + (last - OVERLAP_SECONDS);
    var threads = [], truncated = false;
    for (var pg = 0; pg < MAX_PAGES; pg++) {
      var part = GmailApp.search(query, pg * MAX_THREADS_PER_RUN, MAX_THREADS_PER_RUN);
      threads = threads.concat(part);
      if (part.length < MAX_THREADS_PER_RUN) break;
      if (pg === MAX_PAGES - 1) truncated = true;
    }
    var msgs = [];
    threads.forEach(function (th) { th.getMessages().forEach(function (m) { msgs.push(m); }); });

    lock = LockService.getScriptLock();
    if (!lock.tryLock(CAPTURE_LOCK_WAIT_MS_)) return; // busy: skip this run, the 30-minute overlap lets the next run catch up
    locked = true;

    // Cheap exit first: most minutes there is nothing new, so skip reading the big tabs.
    if (!threads.length) {
      props.setProperty('LAST_TS', String(started));
      setSummary_(book, 'last_sync_ok', nowIso_());
      return;
    }
    var tx = book.getSheetByName('Transactions');
    var seenIds = {};
    column_(book.getSheetByName('Inbox_Raw'), 'message_id').forEach(function (v) { if (v) seenIds[v] = true; });
    // An email already turned into a transaction is never added twice, even if its Inbox_Raw row was lost in an earlier failed run.
    column_(book.getSheetByName('Transactions'), 'source_message_id').forEach(function (v) { if (v) seenIds[v] = true; });
    var seenKeys = {};
    rows_(book, 'DedupeIndex').forEach(function (r) { seenKeys[r.dedupe_key] = r.transaction_id; });
    var accounts = rows_(book, 'Accounts');
    var rules = rows_(book, 'Rules');
    var txAll = null; // read only if a foreign-currency charge shows up

    var inboxRows = [], txRows = [], ddRows = [], pings = [], counts = { parsed: 0, failed: 0, ignored: 0, dup: 0 };

    msgs.forEach(function (m) {
      var mid = m.getHeader('Message-ID') || m.getId();
      if (seenIds[mid]) return;
      if (Math.floor(m.getDate().getTime() / 1000) < last - OVERLAP_SECONDS) return;
      seenIds[mid] = true;
      var res = parseEmail({
        from: m.getFrom(), subject: m.getSubject(), messageId: mid,
        dateIso: m.getDate().toISOString(), html: m.getBody(), plain: m.getPlainBody()
      });
      var row = {
        message_id: mid, received_at: m.getDate().toISOString(), sender: m.getFrom(), subject: m.getSubject(),
        parser: res.parser || (res.txn && res.txn.parser) || '', parse_status: res.status,
        parse_error: res.error || res.reason || '', processed_at: nowIso_()
      };
      if (res.status === 'parsed' && res.txn.orig_currency && res.txn.orig_currency !== 'IDR' && (res.txn.idr_amount === null || res.txn.idr_amount === undefined)) {
        // Charged abroad: the bank email has no rupiah amount, so estimate it. The real amount can be typed in later.
        if (!txAll) txAll = rows_(book, 'Transactions');
        var fr = fxEstimate_(txAll, res.txn.orig_currency);
        if (fr) {
          res.txn.fx_rate = fr.rate;
          res.txn.idr_amount = Math.round(res.txn.orig_amount * fr.rate);
        } else {
          res = { status: 'failed', parser: res.txn.parser, error: 'Charged in ' + res.txn.orig_currency + ' ' + res.txn.orig_amount.toFixed(2) + ' and no exchange rate could be found. Please enter the rupiah amount by hand.' };
          row.parse_status = 'failed'; row.parse_error = res.error;
        }
      }
      if (res.status === 'parsed') {
        counts.parsed++;
        var t = res.txn;
        var key = t.dedupe_key;
        var status = 'auto', linked = '';
        if (seenKeys[key]) {
          if (t.bank_ref) { counts.dup++; row.parse_status = 'duplicate'; row.transaction_id = seenKeys[key]; inboxRows.push(row); return; }
          status = 'possible_duplicate'; linked = seenKeys[key];
        }
        var acc = accountFor_(accounts, t);
        var rule = ruleFor_(rules, t.payee);
        var flags = t.flags.slice();
        if (acc && Number(acc.pay_within_days) > 0 && t.txn_type === 'purchase') flags.push('pay_now');
        var id = newTxnId_();
        txRows.push({
          id: id, date: t.date, timestamp: t.timestamp, txn_type: t.txn_type, idr_amount: t.idr_amount,
          orig_currency: t.orig_currency || 'IDR', orig_amount: t.orig_amount === undefined ? '' : t.orig_amount, fx_rate: t.fx_rate || '',
          account: acc ? acc.account : t.bank + ' ...' + (t.account_last || '?'),
          payee: t.payee, category: rule ? rule.category : '', bucket: rule ? rule.bucket : '',
          source: 'email', bank_ref: t.bank_ref || '', source_message_id: mid, links_to_id: linked,
          settled: t.settled, status: status, flags: flags.join(','), memo: t.memo || '',
          created_at: nowIso_(), updated_at: nowIso_()
        });
        if (rule && String(rule.auto_confirm).toUpperCase() === 'Y') txRows[txRows.length - 1].flags += (flags.length ? ',' : '') + 'rule:' + rule.rule_id;
        if (t.txn_type === 'purchase' && status === 'auto') pings.push({ id: id, amount: t.idr_amount, orig: (t.orig_currency && t.orig_currency !== 'IDR') ? t.orig_currency + ' ' + Number(t.orig_amount).toFixed(2) : '', account: acc ? acc.account : t.bank + ' ...' + (t.account_last || '?'), who: whoLabel_(acc), unknown: !acc, payNow: flags.indexOf('pay_now') !== -1, ms: Date.parse(t.timestamp) });
        ddRows.push({ dedupe_key: key, bank: t.bank, account_last4: t.account_last, bank_ref: t.bank_ref || '', transaction_id: id, created_at: nowIso_() });
        seenKeys[key] = id;
        row.transaction_id = id;
      } else if (res.status === 'failed') {
        counts.failed++;
        var fid = newTxnId_();
        txRows.push({
          id: fid, date: Utilities.formatDate(m.getDate(), 'Asia/Jakarta', 'yyyy-MM-dd'), timestamp: m.getDate().toISOString(),
          txn_type: '', idr_amount: '', account: '', payee: m.getSubject(), source: 'email', source_message_id: mid,
          settled: 'N', status: 'needs_review', memo: 'Could not read this email: ' + res.error,
          created_at: nowIso_(), updated_at: nowIso_()
        });
        row.transaction_id = fid;
      } else { counts.ignored++; }
      inboxRows.push(row);
    });
    // Order matters: money rows first. If a later write fails, the next run sees these ids and does not add them again.
    append_(book, 'Transactions', txRows);
    append_(book, 'DedupeIndex', ddRows);
    append_(book, 'Inbox_Raw', inboxRows);
    alerts = planNew_(tx, pings, counts.failed);
    if (truncated) {
      log_(book, 'warn', 'Capture run saw more than ' + (MAX_PAGES * MAX_THREADS_PER_RUN) + ' emails', 'Older emails may not have been read. Run setup again after raising MAX_PAGES.', 'capture');
    } else props.setProperty('LAST_TS', String(started));
    var merged = txRows.length ? reconcileAfterCapture_(book) : 0;
    if (txRows.length || merged) bump_(); // the app's cached reads must see the new rows at once
    setSummary_(book, 'last_sync_ok', nowIso_());
    setSummary_(book, 'last_sync_counts', JSON.stringify(counts));
    if (txRows.length || counts.failed) log_(book, counts.failed ? 'warn' : 'info', 'Capture run', JSON.stringify(counts), 'capture');
  } catch (e) {
    try { if (book) { log_(book, 'error', 'Capture run failed: ' + e.message, String(e.stack || ''), 'capture'); setSummary_(book, 'last_sync_error', e.message); } } catch (e2) {}
    throw e; // shows in Apps Script's own failure e-mails too
  } finally {
    if (locked) lock.releaseLock();
    // Alerts go out after the lock is let go: a slow push server never holds up the app. push_ never throws.
    alerts.forEach(function (n) { push_(n.kind, n.title, n.body, n.url, n.tag, n.txnId); });
  }
}

/** Pairs typed entries with the bank emails that just arrived (same work the app does after each save). Never throws; returns how many pairs were merged. */
function reconcileAfterCapture_(book) {
  var n = 0;
  DEFER_AUDIT_ = true;
  try { n = reconcile_(book, 'system'); }
  catch (e) { try { log_(book, 'error', 'Matching failed: ' + e.message, String(e.stack || ''), 'capture'); } catch (e2) {} }
  finally { try { flushAudit_(book); } finally { DEFER_AUDIT_ = false; } }
  return n;
}

/** Entries typed in the app in the last 12 hours, so a charge you already recorded does not ping again. */
function recentManualAmounts_(tx) {
  var last = tx.getLastRow(); if (last < 2) return [];
  var start = Math.max(2, last - 200), h = tx.getRange(1, 1, 1, tx.getLastColumn()).getValues()[0];
  var v = tx.getRange(start, 1, last - start + 1, h.length).getValues();
  var iS = h.indexOf('source'), iA = h.indexOf('idr_amount'), iT = h.indexOf('timestamp'), out = [];
  v.forEach(function (r) { if (r[iS] === 'manual' && (Date.now() - new Date(r[iT]).getTime()) < 12 * 3600 * 1000) out.push(Number(r[iA])); });
  return out;
}

/** The alerts for one run: one per charge, or one summary for many. Amounts and account names only, never who it was paid to. A charge you already typed in the app does not ping. Returns the alerts; captureRun sends them. */
function planNew_(tx, pings, failed) {
  if (pings.length) {
    var manual = recentManualAmounts_(tx);
    pings = pings.filter(function (p) { var i = manual.indexOf(Number(p.amount)); if (i !== -1) { manual.splice(i, 1); return false; } return true; });
  }
  return planPushes_(pings, failed);
}

/** Rupiah per 1 unit of a foreign currency: the card's last real rate (last 60 days) first, then today's market rate. Never invented; null if neither is found. */
function fxEstimate_(rows, cur) {
  var cutoff = Utilities.formatDate(new Date(Date.now() - 60 * 86400000), 'Asia/Jakarta', 'yyyy-MM-dd'), best = null;
  rows.forEach(function (r) {
    if (r.orig_currency !== cur || !(Number(r.fx_rate) > 0) || String(r.date).slice(0, 10) < cutoff || String(r.flags).indexOf('fx_est') !== -1) return;
    if (!best || String(r.timestamp) > best.ts) best = { ts: String(r.timestamp), rate: Number(r.fx_rate) };
  });
  if (best) return { rate: best.rate, source: 'card' };
  try {
    var resp = UrlFetchApp.fetch('https://open.er-api.com/v6/latest/' + cur, { muteHttpExceptions: true });
    if (resp.getResponseCode() === 200) {
      var j = JSON.parse(resp.getContentText()), rate = j && j.rates && j.rates.IDR;
      if (rate > 0) return { rate: rate, source: 'market' };
    }
  } catch (e) {}
  return null;
}
