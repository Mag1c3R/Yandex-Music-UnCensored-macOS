'use strict';

// Copy-only runtime isolation. Nothing in this module changes the official
// installation, Electron fuses, certificates, renderer security, or app archive.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
let physicalFs;
try { physicalFs = require('original-fs'); } catch {}

const PROFILE_NAME = 'profile';
const COPY_MARKER = '.ymuc-copy.json';
const MENUVERSION = 'ru.yandex.desktop.music.ymuc';
const HASH = /^[a-f0-9]{64}$/i;
const fail = code => { throw new Error(code); };
const normalize = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && normalize(a) === normalize(b);
function contained(root, value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return false;
  const relative = path.relative(normalize(root), normalize(value));
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
function plainDir(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(fs.realpathSync(file), file)) fail('COPY_DIRECTORY_UNSAFE');
}
function plainFile(file, limit) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) fail('COPY_FILE_UNSAFE');
  return fs.readFileSync(file, 'utf8');
}
function lockMethod(target, name, fn, required = true) {
  if (typeof target?.[name] !== 'function') {
    if (required) fail('COPY_API_UNSUPPORTED');
    return;
  }
  try {
    Object.defineProperty(target, name, { value: fn, writable: false, configurable: false });
    if (target[name] !== fn) fail('COPY_API_GUARD_FAILED');
  } catch { fail('COPY_API_GUARD_FAILED'); }
}
function lockFlag(target, name) {
  if (typeof target?.[name] !== 'boolean') fail('COPY_UPDATER_UNSUPPORTED');
  try {
    Object.defineProperty(target, name, { get: () => false, set: () => {}, configurable: false });
    if (target[name] !== false) fail('COPY_UPDATER_GUARD_FAILED');
  } catch { fail('COPY_UPDATER_GUARD_FAILED'); }
}

// The current stock 5.130.1 client imports the package's singleton and invokes
// these APIs. Block its update traffic/download/install in the COPY only.
// Keep the original object's netSession and certificate checks intact.
function lockUpdater(updater, diagnostic = () => {}) {
  const methods = ['checkForUpdates', 'checkForUpdatesAndNotify', 'downloadUpdate', 'quitAndInstall'];
  const flags = ['autoDownload', 'autoInstallOnAppQuit', 'autoRunAppAfterInstall'];
  if (!updater || methods.some(name => typeof updater[name] !== 'function') ||
      flags.some(name => typeof updater[name] !== 'boolean')) fail('COPY_UPDATER_UNSUPPORTED');
  for (const flag of flags) lockFlag(updater, flag);
  const skipCheck = () => { diagnostic('copy-update-check-blocked'); return Promise.resolve(null); };
  lockMethod(updater, 'checkForUpdates', skipCheck);
  lockMethod(updater, 'checkForUpdatesAndNotify', skipCheck);
  lockMethod(updater, 'downloadUpdate', () => {
    diagnostic('copy-update-download-blocked');
    return Promise.reject(new Error('COPY_UPDATES_DISABLED'));
  });
  const skipInstall = () => { diagnostic('copy-update-install-blocked'); return false; };
  lockMethod(updater, 'quitAndInstall', skipInstall);
  // Defense in depth for the package's BaseUpdater internals. These methods
  // are not directly invoked by the researched stock main.
  lockMethod(updater, 'install', skipInstall, false);
  lockMethod(updater, 'doInstall', skipInstall, false);
}

// Confirm that this client uses the known external updater architecture.
// Unknown future updater arrangements are refused instead of risking a write
// to the official application's update cache, files, or installer registration.
function verifyUpdaterSource(appPath) {
  let pkg;
  try { pkg = JSON.parse(plainFile(path.join(appPath, 'package.json'), 200000)); }
  catch { fail('COPY_PACKAGE_UNSUPPORTED'); }
  if (pkg?.name !== 'YandexMusic' ||
      typeof pkg?.dependencies?.['electron-updater'] !== 'string') fail('COPY_UPDATER_UNSUPPORTED');
  for (const relative of ['index.js', 'main/lib/updater.js']) {
    try {
      const source = plainFile(path.join(appPath, relative), 4000000);
      if (/require\(\s*['"]electron-updater['"]\s*\)/.test(source) &&
          /\.autoUpdater\.checkForUpdates\s*\(/.test(source) &&
          /\.autoUpdater\.downloadUpdate\s*\(/.test(source) &&
          /\.autoUpdater\.quitAndInstall\s*\(/.test(source)) return;
    } catch {}
  }
  fail('COPY_UPDATER_SOURCE_UNSUPPORTED');
}

function getCopiedUpdater(appPath) {
  const req = createRequire(path.join(appPath, 'package.json'));
  let entry;
  try { entry = req.resolve('electron-updater'); } catch { fail('COPY_UPDATER_UNAVAILABLE'); }
  if (!contained(appPath, entry)) fail('COPY_UPDATER_ORIGIN_UNSAFE');
  return req('electron-updater');
}

function prepareCopyEnvironment(electron, options = {}) {
  const app = electron.app;
  const diagnostic = typeof options.diagnostic === 'function' ? options.diagnostic : () => {};
  if (!app || app.isReady()) fail('COPY_BOOTSTRAP_TOO_LATE');
  let root, exe, appPath, profile;
  try {
    exe = app.getPath('exe');
    root = path.dirname(exe);
    plainDir(root);
    const exeStat = fs.lstatSync(exe);
    if (!exeStat.isFile() || exeStat.isSymbolicLink() || !samePath(fs.realpathSync(exe), exe)) fail('COPY_EXECUTABLE_UNSAFE');
    appPath = app.getAppPath();
    if (!samePath(appPath, path.join(root, 'resources', 'app.asar')) ||
        !samePath(path.dirname(options.moduleDir || __dirname), appPath)) fail('COPY_LOCATION_MISMATCH');
    plainDir(path.join(root, 'resources'));
    // Electron normally presents an ASAR as a virtual directory. Inspect
    // the actual archive using its supported original-fs module, not by
    // following a reparse point to another installed client's archive.
    if (physicalFs) {
      const archive = physicalFs.lstatSync(appPath);
      if (!archive.isFile() || archive.isSymbolicLink() ||
          !samePath(physicalFs.realpathSync(appPath), appPath)) fail('COPY_ARCHIVE_UNSAFE');
    }
    const marker = JSON.parse(plainFile(path.join(root, COPY_MARKER), 16000));
    if (marker?.format !== 1 || marker.product !== 'ymuc-desktop-copy' ||
        marker.exe !== path.basename(exe) || !HASH.test(marker.asarSha || '') ||
        !HASH.test(marker.exeSha || '') || !HASH.test(marker.runtimeSha || '') || !['unprotected', 'embedded-integrity'].includes(marker.mode)) fail('COPY_MARKER_INVALID');
    profile = path.join(root, PROFILE_NAME);
    if (!fs.existsSync(profile)) fs.mkdirSync(profile);
    plainDir(profile);
  } catch (error) {
    // Don't log to the potentially original profile before verifying ownership.
    if (/^COPY_[A-Z_]+$/.test(error?.message || '')) throw error;
    fail('COPY_OWNERSHIP_UNVERIFIED');
  }

  // Set both paths before requiring stock code (including electron-store and
  // the single-instance lock). No original profile data is copied.
  const originalSetPath = app.setPath.bind(app);
  const logs = path.join(profile, 'logs');
  const crashes = path.join(profile, 'Crashpad');
  const cache = path.join(profile, 'cache');
  const modData = path.join(profile, 'ymuc');
  for (const target of [logs, crashes, cache, modData]) {
    if (!fs.existsSync(target)) fs.mkdirSync(target);
    plainDir(target);
  }
  const savedSettings = path.join(modData, 'settings.json');
  if (fs.existsSync(savedSettings)) {
    const stat = fs.lstatSync(savedSettings);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('COPY_SETTINGS_UNSAFE');
  }
  try {
    originalSetPath('userData', profile);
    originalSetPath('sessionData', profile);
    originalSetPath('logs', logs);
    originalSetPath('crashDumps', crashes);
    originalSetPath('userCache', cache);
    if (!samePath(app.getPath('userData'), profile) || !samePath(app.getPath('sessionData'), profile) ||
        !samePath(app.getPath('logs'), logs) || !samePath(app.getPath('crashDumps'), crashes) ||
        !samePath(app.getPath('userCache'), cache)) fail('COPY_PATH_ISOLATION_FAILED');
  } catch { fail('COPY_PATH_ISOLATION_FAILED'); }
  diagnostic('copy-profile-ready');

  try {
    // A copy must not migrate storage back to the official profile. Current
    // stock 5.130.1 never calls setPath, but future incompatible attempts fail.
    const expected = new Map([['userData', profile], ['sessionData', profile], ['logs', logs], ['crashDumps', crashes], ['userCache', cache]]);
    lockMethod(app, 'setPath', (name, value) => {
      if (expected.has(name) && !samePath(value, expected.get(name))) {
        diagnostic('copy-path-override-blocked');
        fail('COPY_PATH_OVERRIDE');
      }
      return originalSetPath(name, value);
    });
    if (typeof app.setAppLogsPath === 'function') {
      const originalSetLogs = app.setAppLogsPath.bind(app);
      lockMethod(app, 'setAppLogsPath', (value = logs) => {
        if (!samePath(value, logs)) { diagnostic('copy-path-override-blocked'); fail('COPY_PATH_OVERRIDE'); }
        return originalSetLogs(logs);
      });
    }
    // The current client registers yandexmusic: for OS deep links; leave that
    // registry entry and the official startup/shortcut settings unchanged.
    const noRegistryWrite = () => { diagnostic('copy-registry-write-blocked'); return false; };
    lockMethod(app, 'setAsDefaultProtocolClient', noRegistryWrite);
    lockMethod(app, 'removeAsDefaultProtocolClient', noRegistryWrite, false);
    lockMethod(app, 'setLoginItemSettings', noRegistryWrite, false);
    if (typeof app.setAppUserModelId === 'function') {
      const setID = app.setAppUserModelId.bind(app);
      setID(MENUVERSION);
      lockMethod(app, 'setAppUserModelId', () => setID(MENUVERSION));
    }
    lockMethod(electron.shell, 'writeShortcutLink', noRegistryWrite, false);
    diagnostic('copy-os-integration-isolated');

    verifyUpdaterSource(appPath);
    const updaterModule = options.updaterProvider ? options.updaterProvider() : getCopiedUpdater(appPath);
    const updater = updaterModule?.autoUpdater;
    lockUpdater(updater, diagnostic);
    if (updaterModule.autoUpdater !== updater) fail('COPY_UPDATER_SINGLETON_UNSUPPORTED');
    // The researched client uses electron-updater, not Electron's built-in
    // updater, but also refuse built-in checks/installs in the copied process.
    if (electron.autoUpdater) {
      lockMethod(electron.autoUpdater, 'checkForUpdates', () => { diagnostic('copy-update-check-blocked'); }, false);
      lockMethod(electron.autoUpdater, 'quitAndInstall', () => { diagnostic('copy-update-install-blocked'); }, false);
    }
    diagnostic('copy-updater-locked');
  } catch (error) {
    diagnostic('copy-environment-refused');
    if (/^COPY_[A-Z_]+$/.test(error?.message || '')) throw error;
    fail('COPY_ENVIRONMENT_UNSUPPORTED');
  }
  return Object.freeze({ profile });
}

module.exports = { prepareCopyEnvironment, lockUpdater, verifyUpdaterSource };
