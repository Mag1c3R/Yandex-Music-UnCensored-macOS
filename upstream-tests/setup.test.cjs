const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const dir = path.join(__dirname, '..', 'setup');
const raw = fs.readFileSync(path.join(dir, 'Setup.cs'));
const cs = raw.toString('utf8');
const cmd = fs.readFileSync(path.join(dir, 'Setup.cmd'), 'utf8');

test('single-file native WinForms opens only embedded payload and does not invoke PowerShell', () => {
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(cs, /\[STAThread\]/);
  assert.match(cs, /using \(EmbeddedPayload\s+\w+\s*=\s*EmbeddedPayload\.Open\(\)\)/);
  assert.match(cs, /Application\.Run\(new SetupForm\(\w+\.Root\)\)/);
  assert.doesNotMatch(cs.slice(0,cs.indexOf('internal static class InstallPaths')), /--root|BaseDirectory|Распакуйте весь архив/);
  assert.doesNotMatch(cmd, /powershell|ExecutionPolicy|Bypass|csc\.exe/i);
});

test('installed native Yandex Music path and Cyrillic executable detected; manual selection supported', () => {
  assert.match(cs, /"Programs", "YandexMusic", "resources", "app\.asar"/);
  assert.match(cs, /"Яндекс Музыка\.exe"/);
  assert.match(cs, /new OpenFileDialog\(\)/);
  assert.match(cs, /dialog\.CheckFileExists = true/);
  assert.match(cs, /String\.Equals\(Path\.GetFileName\(full\), "app\.asar"/);
});

test('single toggle dispatches verified patcher APIs and does not terminate processes', () => {
  const ui = cs.slice(cs.indexOf('internal sealed class SetupForm'));
  assert.match(ui, /AsarPatcher\.ToggleStatus\(asar, exe\)/);
  assert.match(ui, /InspectState\(s\.Asar, s\.Exe\)/);
  assert.match(ui, /AsarPatcher\.Enable\(asar, exe, payload, consent\)/);
  assert.match(ui, /AsarPatcher\.Disable\(asar, exe\)/);
  assert.match(cs, /Process\.GetProcessesByName/);
  assert.doesNotMatch(cs, /\.Kill\(|taskkill|Stop-Process/);
  assert.doesNotMatch(ui, /PrepareCopy|GetCopyExecutable|CopyStatus|CreateCopy|LaunchCopy|InstallAddon|RemoveAddon|--user-data-dir=/);
});

test('protected enable requires explicit consent; launch original only after verified enable', () => {
  const ui = cs.slice(cs.indexOf('internal sealed class SetupForm'));
  const toggle = ui.slice(ui.indexOf('void ToggleAction('), ui.indexOf('void LaunchOriginal('));
  assert.match(toggle, /ready-protected/);
  assert.match(ui, /Нажимая «Включить мод»[^\n]*цифровая подпись/);
  assert.match(toggle, /bool consent = state == "ready-protected" && consentLabel.Text == ProtectedNotice && consentLabel.Visible/);
  assert.match(toggle, /AsarPatcher\.Enable\(asar, exe, payload, consent\)/);
  assert.match(toggle, /AsarPatcher\.ToggleStatus\(asar, exe\) != "enabled"/);
  assert.match(toggle, /LaunchOriginal\(exe\)/);
  const launch = ui.slice(ui.indexOf('void LaunchOriginal('), ui.indexOf('void SaveDiagnostics('));
  assert.match(launch, /new ProcessStartInfo\(exe\)/);
  assert.match(launch, /WaitForExit\(3500\)/);
  assert.match(launch, /Process\.Start\(info\)/);
  assert.doesNotMatch(launch, /Arguments|user-data-dir|Copy/);
});

test('diagnostic report uses explicit local save dialog and omits raw messages', () => {
  assert.match(cs, /new SaveFileDialog\(\)/);
  assert.match(cs, /File\.WriteAllLines\(dialog\.FileName/);
  assert.match(cs, /no usernames, paths, tokens or account data/);
  assert.match(cs, /error\.GetType\(\)\.Name/);
  assert.doesNotMatch(cs, /Log\([^;\n]*\.Message\)/);
});


test('startup log is read from the standard profile only, bounded and exact-allowlisted', () => {
  assert.match(cs, /Path\.Combine\(appData, "YandexMusic"\)/);
  assert.match(cs, /Path\.Combine\(logs, "loader\.log"\)/);
  assert.match(cs, /MaxBytes = 257 \* 1024/);
  assert.match(cs, /MaxEvents = 400/);
  assert.match(cs, /FileMode\.Open, FileAccess\.Read/);
  assert.match(cs, /Allowed\.Contains\(code\)/);
  assert.match(cs, /TryParseExact/);
  assert.match(cs, /lines\.AddRange\(startup\)/);
});

test('verified older payload can use one update action without creating a client copy', () => {
  const ui = cs.slice(cs.indexOf('internal sealed class SetupForm'));
  assert.match(ui, /AsarPatcher\.ToggleUpdateAvailable\(asar, exe, payload\)/);
  assert.match(ui, /"update-ready"/);
  assert.match(ui, /ДОСТУПНА 0\.4\.2 • ФАЙЛЫ ПРОВЕРЕНЫ/);
  assert.doesNotMatch(ui, /0\.4\.0 →|Проверены файлы мода 0\.4\.0/);
  assert.match(ui, /"Обновить мод"/);
  assert.match(ui, /AsarPatcher\.Update\(asar, exe, payload, consent\)/);
  assert.match(ui, /AsarPatcher\.TogglePayloadMatches\(asar, exe, payload\)/);
  assert.match(ui, /if \(updating\) consent = consentLabel.Text == UpdateNotice && consentLabel.Visible/);
  assert.match(ui, /AsarPatcher\.ToggleStatus\(asar, exe\) != "enabled"/);
  assert.doesNotMatch(ui, /PrepareCopy|GetCopyExecutable|--user-data-dir=/);
});
