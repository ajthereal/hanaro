# Hanaro

A small family money app with three jobs: track spending, track bank balances, and track credit card use and limits.
Bank emails are captured into a private Google Sheet and act as the "clearing" link: a typed entry is cleared when
its bank email arrives, and a bank email nobody typed in shows up in Review as a possibly missing entry.
Entries can be typed in the app (spending, income, transfers, card payments), edited, deleted and undone.
Categories are the same groups and categories as in the budgeting app the family used before.

This repository holds code only. No keys, links, balances or personal data are stored here.

- One Apps Script project, "Hanaro", made from one pasted file (`node tools/bundle.js > Hanaro.gs`). The source is split by job:
  - `apps-script/shared`: Sheet helpers (`Sheet.gs`, the one `SHEET_ID`), push alerts and notification history (`Push.gs`), `setup()` (`Setup.gs`).
  - `apps-script/capture`: reads bank emails and writes them to the Sheet (`Main.gs`, `Parsers.gs`), watchdog, evening summary, auto-confirm and backup (`Ops.gs`).
  - `apps-script/api`: the app's web app (`Api.gs`). Hashed keys, two roles, every edit written to the Audit tab. `Logic.gs`, `Core.gs` and `Hints.gs` are pure.
  - `apps-script/oneoff`: the YNAB import and the v2 migration. They have already run and are not in the bundle.
- `docs`: the installable phone app (GitHub Pages serves this folder).
- `tests`: run `node tests/run.js` before every change. `node tests/e2e/run.js` drives the real app in a phone-size
  browser against a pretend server (needs Playwright). `node tests/e2e/compat.js <folder>` checks the app against an
  older copy of the API code.
- `tools/bundle.js`: joins the project files into one `Hanaro.gs` for pasting into Apps Script. `node tools/bundle.js --core > docs/core.js`
  rebuilds the copy of the sums that the phone runs (a test fails if it is out of date).
- `apps-script/api/Core.gs`: the sums (tracked balances, card owed and available, clearing, spending by group). The same code
  runs in Apps Script, on the phone and in the tests.
- `apps-script/oneoff/Migrate.gs`: one-time move to v2 (`migrateToV2`). Already run.

How the app stays fast: the phone keeps its own copy of the data (`docs/engine.js`, IndexedDB), opens from it at once and
works out every screen itself. A refresh runs behind the screen and brings only what changed. A change shows on every
screen before it is sent.

Balances: a bank balance is the last figure that was confirmed plus everything entered since. A card or loan figure is
what is owed. Nothing is guessed; an account with no confirmed figure is shown as not set.

How saving works: every entry gets its own id on the phone and is kept there until the server confirms it, so a
lost connection or a repeated send never loses or doubles an entry. Delete hides a row (it stays in the history).

Setup values (the Sheet ID in the Apps Script project, the app link and each person's key) are entered once in the
Apps Script project or on the device and are never committed.

Budget (see `plans/budget.md`): every transfer from a company account to a personal account, and every income entry into a personal
account, fills the plan from the top: Four Walls, bills and minimums, card overspend, everyday, starter emergency fund, debt snowball.
The ladder is a pure function in `apps-script/api/Core.gs` (`fillLadder_`, `budgetRun_`), tested in `tests/budget.js`; the budget actions
are tested in `tests/budget-api.js`. The budget tabs (`Budget`, `BudgetMoves`, `BudgetSettings`, `DebtOrder`) are made the first time they are
written and are append-only. An older server without them keeps working: the Budget tab then asks for the new Code.gs
(`node tests/e2e/compat.js`).

## Push alerts

New bank charges, unreadable emails, the watchdog and the evening summary arrive as notifications in the Hanaro Home Screen app,
on the owner's devices only. Tapping a charge opens Review at that card with its category picker open (a confirmed one opens its entry
and says "Already confirmed"). Four or more charges in one run become one "N new charges" alert. Alerts show amounts and account
names only, never who was paid. Home has a bell with the history of every alert and whether its charge is sorted.

How it works: the app saves each device in the Sheet tab `PushSubs` (owner only). `apps-script/shared/Push.gs` (`push_()`) sends
through the same small push server that HQ uses and adds one row per attempt to the tab `Notifs` (never edited; a failed send is
also written to `Log` with the reason). Both tabs are made the first time they are needed.

What runs when (`setup()` creates the triggers): `captureRun` every 5 minutes (reads Gmail, saves new charges, pairs typed entries with
their bank emails, then sends the alerts), `watchdogRun` every 30 minutes, `autoConfirmRun` hourly, `backupRun` at 02:00, `eveningRun`
at 21:00 (works out the summary and pushes it once a day).

One-time setup for AJ (iPhone only):
1. Create one Apps Script project. In its one file paste the whole of `Hanaro.gs` (made with `node tools/bundle.js`) and type the
   Sheet ID once at `SHEET_ID` near the top.
2. Project Settings, Script Properties: add `PUSH_URL` and `PUSH_SECRET` (the same values as `HQP_URL` and `HQP_SECRET` at the top of
   HQ's notify file; never put them in GitHub). Run `makeKeys` once and note the two keys it shows.
3. Choose `setup` and Run once. Google asks to allow Gmail, Drive and outside connections; allow them.
4. Choose `pushCheck` and Run once. It checks both properties and that the server accepts the secret (any error says exactly what to fix).
5. Deploy, New deployment, Web app (execute as you, anyone can open). The app talks to that link.
6. Open Hanaro from the Home Screen icon. If it says it was updated, tap Reload. Go to Account, Status, Notifications, Turn on, allow
   notifications, then Send test. The test also appears in the bell history.

After any later change: paste the new `Hanaro.gs` over the old one, then Deploy, Manage deployments, Edit (pencil), Version: New version, Deploy.
Run `setup` again only if the schedule changed.

If a notification does not arrive: open the bell on Home (or `Notifs` and `Log` in the Sheet). Each attempt has a plain reason,
for example "No device has notifications on yet" or "PUSH_SECRET is not set".
