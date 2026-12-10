// The one-file bundle for Apps Script: no top-level name declared twice (Apps Script would silently keep the last one),
// no Telegram left, exactly one Sheet ID placeholder, valid syntax, and nothing from apps-script/oneoff inside.
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
let failed = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) { failed++; console.log('FAIL', name, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)); } else console.log('ok  ', name); };

const bundle = cp.execFileSync('node', [path.join(__dirname, '../tools/bundle.js')], { maxBuffer: 1 << 26 }).toString();

// Every top-level declaration starts in column 0: function X(, var/let/const X = ..., and further names after a comma on that line.
const seen = {}, dups = [];
bundle.split('\n').forEach((line) => {
  let m = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line);
  if (m) { if (seen[m[1]]) dups.push(m[1]); seen[m[1]] = 1; return; }
  m = /^(?:var|let|const)\s+(.*)$/.exec(line);
  if (!m) return;
  const names = [];
  // split the declaration on top-level commas only
  let depth = 0, cur = '', q = '';
  for (const ch of m[1]) {
    if (q) { cur += ch; if (ch === q) q = ''; continue; }
    if (ch === '\'' || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '/' && cur.endsWith('/')) { cur = cur.slice(0, -1); break; } // the rest of the line is a comment
    if ('([{'.includes(ch)) depth++; if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { names.push(cur); cur = ''; } else cur += ch;
  }
  names.push(cur);
  names.forEach((d) => { const n = /^\s*([A-Za-z_$][\w$]*)\s*(=|;|$)/.exec(d); if (n) { if (seen[n[1]]) dups.push(n[1]); seen[n[1]] = 1; } });
});
eq('no top-level name is declared twice in the bundle', dups, []);
eq('the bundle declares the names the triggers and the web app need', ['captureRun', 'watchdogRun', 'autoConfirmRun', 'backupRun', 'eveningRun', 'setup', 'makeKeys', 'doPost', 'doGet', 'pushCheck', 'SHEET_ID'].filter((n) => !seen[n]), []);
eq('no old trigger functions are left', ['reconcileRun', 'eveningSend', 'setupTriggers', 'pushSetup', 'ss_', 'readTab_', 'appendObjects_'].filter((n) => seen[n]), []);
eq('the bundle never mentions Telegram', /telegram/i.test(bundle), false);
eq('exactly one Sheet ID placeholder', (bundle.match(/PASTE_SHEET_ID_HERE/g) || []).length, 1);
eq('the bundle starts with its header line', bundle.split('\n')[0].startsWith('// Hanaro: built by tools/bundle.js, paste the whole file into the one file of the Hanaro Apps Script project. Type the Sheet ID once at SHEET_ID.'), true);
eq('nothing from the one-off files is in the bundle', /importYnab|migrateToV2|YnabImport|Migrate\.gs/.test(bundle), false);

const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hanaro-bundle-')), 'Hanaro.js');
fs.writeFileSync(tmp, bundle);
let syntax = 'ok';
try { cp.execFileSync('node', ['--check', tmp], { stdio: 'pipe' }); } catch (e) { syntax = String(e.stderr || e).slice(0, 400); }
eq('the bundle has valid syntax', syntax, 'ok');

// No source file outside the bundle may mention Telegram either (comments included), apart from this test.
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name === '.git') ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const hits = walk(path.join(__dirname, '..')).filter((f) => !/tests[\\/]bundle\.js$/.test(f) && /\.(gs|js|md|html|json)$/.test(f) && /telegram/i.test(fs.readFileSync(f, 'utf8')));
eq('no file in the repo mentions Telegram', hits.map((f) => path.relative(path.join(__dirname, '..'), f)), []);

module.exports = failed;
if (require.main === module) { console.log(failed ? failed + ' FAILED' : 'Bundle tests passed'); process.exit(failed ? 1 : 0); }
