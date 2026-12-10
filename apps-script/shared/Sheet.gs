/**
 * Hanaro Sheet helpers, used by every part of the one Apps Script project.
 * Type the Sheet ID once at SHEET_ID in the pasted copy. Never commit it.
 */
var SHEET_ID = 'PASTE_SHEET_ID_HERE';   // set once in the pasted copy, never committed

function book_() { return SpreadsheetApp.openById(SHEET_ID); }

function nowIso_(tz) { return Utilities.formatDate(new Date(), tz || 'Asia/Jakarta', "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function jakartaToday_() { return Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd'); }

/* ---------- reading the Sheet ---------- */

function cellOut_(c, tz) { return (c instanceof Date) ? Utilities.formatDate(c, tz, "yyyy-MM-dd'T'HH:mm:ssXXX") : c; }

/** Every row of a tab as objects keyed by header. n > 0 reads only the newest n rows (one call for the header, one for the rows). */
function rowsFrom_(book, name, n) {
  var sh = book.getSheetByName(name);
  if (!sh) throw new Error('The Sheet has no tab called ' + name + '.');
  var tz = book.getSpreadsheetTimeZone(), h, v, first = 2;
  if (!n) {
    v = sh.getDataRange().getValues();
    if (v.length < 2) return [];
    h = v[0]; v = v.slice(1);
  } else {
    var last = sh.getLastRow(), cols = sh.getLastColumn();
    if (last < 2 || cols < 1) return [];
    h = sh.getRange(1, 1, 1, cols).getValues()[0];
    first = (last - 1 > n) ? last - n + 1 : 2;
    v = sh.getRange(first, 1, last - first + 1, cols).getValues();
  }
  // A date cell comes back as a Date whose midnight depends on the time zones involved, which can land on the day before.
  // The text the Sheet shows for a date-only column is always right, so use that for the day columns.
  var dayCol = {}, nrows = v.length;
  h.forEach(function (k, j) {
    if (/(^|_)date($|_)/.test(String(k)) && nrows > 0) {
      var shown = sh.getRange(first, j + 1, nrows, 1).getDisplayValues();
      dayCol[j] = shown;
    }
  });
  return v.map(function (r, i) {
    var o = { _row: first + i };
    h.forEach(function (k, j) {
      var shown = dayCol[j] ? dayCol[j][i][0] : '';
      o[k] = (r[j] instanceof Date && /^\d{4}-\d{2}-\d{2}$/.test(shown)) ? shown : cellOut_(r[j], tz);
    });
    return o;
  });
}
function rows_(book, name) { return rowsFrom_(book, name, 0); }
function rowsTail_(book, name, n) { return rowsFrom_(book, name, n); }

/** One column of a tab from row 2 down, as an array. Used for totals that must cover every row, not just the newest. */
function column_(sh, header) {
  var last = sh.getLastRow(), cols = sh.getLastColumn();
  if (last < 2) return [];
  var h = sh.getRange(1, 1, 1, cols).getValues()[0], i = h.indexOf(header);
  if (i < 0) return [];
  return sh.getRange(2, i + 1, last - 1, 1).getValues().map(function (r) { return r[0]; });
}

function append_(book, name, objs) {
  if (!objs.length) return;
  var sh = book.getSheetByName(name);
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var out = objs.map(function (o) { return h.map(function (k) { return o[k] === undefined ? '' : o[k]; }); });
  sh.getRange(sh.getLastRow() + 1, 1, out.length, h.length).setValues(out);
}

/** One line in the Log tab. component says which part wrote it (default 'api'). */
function log_(book, level, message, detail, component) {
  append_(book, 'Log', [{ timestamp: nowIso_(), component: component || 'api', level: level, message: message, detail: detail || '' }]);
}

function ensureTab_(book, name, headers) {
  var sh = book.getSheetByName(name);
  if (!sh) { sh = book.insertSheet(name); sh.getRange(1, 1, 1, headers.length).setValues([headers]); }
  return sh;
}

/** Sets one key in the Summary tab (adds the row if the key is new). */
function setSummary_(book, key, value) {
  var sh = book.getSheetByName('Summary'), rows = sh.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (rows[i][0] === key) { sh.getRange(i + 1, 2, 1, 2).setValues([[value, nowIso_()]]); return; }
  sh.appendRow([key, value, nowIso_()]);
}
