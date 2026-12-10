# Hanaro: rules for working in this repo

Family money app for AJ and Cynthia. English UI only. Plain error messages; never fail silently.

- This repo is PUBLIC. Code only. Never commit: tokens, the Sheet ID or Apps Script URLs, real balances, names of people, account or card numbers, or real email samples. Test samples must be invented.
- Data lives in the Google Sheet "Hanaro Money Master" (Drive). History is append-only; every edit is written to the Audit tab.
- Never write to YNAB. Reading only, for migration.
- One Apps Script project "Hanaro": `node tools/bundle.js` builds the single file to paste. Source is split in apps-script/shared (Sheet helpers, Push, Setup), apps-script/capture (Gmail: Main, Ops, Parsers) and apps-script/api (web app: Api, plus the pure Logic, Core, Hints). apps-script/oneoff has already run and is not bundled. No name may be declared twice (tests/bundle.js checks).
- Parsers: every change must keep `node tests/run.js` passing. A known-sender email that cannot be parsed must become needs_review, never skipped.
- The meaning behind the name is private. Do not explain it anywhere in the repo or the app.
- Commits: small, plain messages. Scheduled tasks run on Sonnet.
