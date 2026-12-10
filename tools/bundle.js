// Builds the two bundles from apps-script/. No Sheet ID or secret is ever written here.
//   node tools/bundle.js > Hanaro.gs             the whole project as one file to paste into the one file of the Hanaro Apps Script project (type the Sheet ID into the pasted copy only)
//   node tools/bundle.js --core > docs/core.js   the sums the phone runs itself (Logic.gs + Core.gs), exposed as window.HanaroCore
// apps-script/oneoff (YnabImport.gs, Migrate.gs) has already run and is not bundled.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '../apps-script');
const read = (f) => '// ===== ' + path.basename(f) + ' =====\n' + fs.readFileSync(path.join(root, f), 'utf8');
// Order is dependency-safe: top-level `var` values are set in this order, functions are available everywhere.
const FILES = ['shared/Sheet.gs', 'api/Logic.gs', 'api/Core.gs', 'api/Hints.gs', 'shared/Push.gs', 'capture/Parsers.gs', 'capture/Main.gs', 'capture/Ops.gs', 'api/Api.gs', 'shared/Setup.gs'];
if (process.argv.includes('--core')) {
  process.stdout.write('/* Built by tools/bundle.js --core from Logic.gs and Core.gs. Do not edit by hand. */\n(function (root) {\n  "use strict";\n' +
    '  var scope = {};\n' +
    '  var src = ' + JSON.stringify(read('api/Logic.gs') + '\nvar __logicExports = module.exports;\n' + read('api/Core.gs')) + ';\n' +
    '  var m = { exports: {} };\n' +
    '  root.HanaroCore = (new Function("module", src + "\\n;return Object.assign({}, __logicExports, module.exports);"))(m);\n})(typeof window !== "undefined" ? window : this);\n');
} else {
  process.stdout.write('// Hanaro: built by tools/bundle.js, paste the whole file into the one file of the Hanaro Apps Script project. Type the Sheet ID once at SHEET_ID.\n' + FILES.map(read).join('\n'));
}
