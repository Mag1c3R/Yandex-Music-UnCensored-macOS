const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, '..', 'setup', 'Setup.cs'), 'utf8');
const ui = source.slice(source.indexOf('internal sealed class SetupForm'));

test('installer uses original graphite/lime palette and custom-painted controls', () => {
  assert.match(source, /static class InstallerTheme/);
  assert.match(source, /Color\.FromArgb\(198, 251, 71\)/);
  assert.match(source, /class ThemeButton : Button/);
  assert.match(source, /class ThemeCard : Panel/);
  assert.match(source, /SmoothingMode\.AntiAlias/);
  assert.doesNotMatch(ui, /new TabControl\(|new TabPage\(/);
  assert.match(ui, /pathBox\.BorderStyle = BorderStyle\.None/);
  assert.match(ui, /pathBox\.BackColor = InstallerTheme\.Input/);
});

test('one visible primary action toggles the original installed client', () => {
  assert.match(ui, /toggle = ButtonAt\("Включить мод"[^\n]*ToggleAction/);
  assert.match(ui, /"Отключить мод"/);
  assert.match(ui, /"Восстановить оригинал"/);
  assert.equal((ui.match(/ButtonKind\.Accent/g) || []).length, 1);
  assert.doesNotMatch(ui, /ShowMode|copyPage|directPage|addonPage|Создать копию|Запустить копию|ymusic_mod/);
});

test('native button semantics, focus feedback, DPI scaling, diagnostic access', () => {
  assert.match(source, /AccessibleRole = AccessibleRole\.PushButton/);
  assert.match(source, /OnGotFocus/);
  assert.match(source, /Focused && Enabled/);
  assert.match(ui, /AutoScaleMode = AutoScaleMode\.Dpi/);
  assert.match(ui, /AutoScroll = true/);
  assert.match(ui, /Screen\.FromControl\(this\)\.WorkingArea/);
  assert.match(ui, /ButtonAt\("Сохранить диагностику"[^\n]*SaveDiagnostics/);
  assert.match(ui, /0\.4\.2 beta/);
});
