/**
 * Hanaro setup. Run `setup` once from the editor after pasting the bundle (and again after any change to the schedule).
 * It replaces every trigger of the project with the five below, then runs one capture so Google asks for Gmail permission,
 * and touches Drive so Google asks for Drive permission (receipt photos).
 */
function setup() {
  PropertiesService.getScriptProperties().deleteProperty('LAST_TS'); // re-read the last 7 days; already-saved emails are skipped
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('captureRun').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('watchdogRun').timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger('autoConfirmRun').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('backupRun').timeBased().atHour(2).everyDays(1).create();
  ScriptApp.newTrigger('eveningRun').timeBased().atHour(21).everyDays(1).create();
  DriveApp.getRootFolder(); // asks for Drive permission once, used for receipt photos
  captureRun();             // first run now, so Google asks for Gmail permission once
}
