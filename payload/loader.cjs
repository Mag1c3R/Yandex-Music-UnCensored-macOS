'use strict';

// Called synchronously by the local bootstrap before the client's original main entry.
// No Chromium switches, window preferences, protocol handlers or security fuses are changed.
const fs = require('node:fs');
const path = require('node:path');
const WORLD = 1001; // An application-specific isolated world (> Electron's reserved 999).
const PRELOAD = path.join(__dirname, 'preload.cjs');
const instances = new WeakMap();

// Do not follow a pre-existing link to native credentials or settings when
// creating mod data in the official profile. The profile itself may be a
// user-relocated path, but YMUC is restricted to its own plain child folder.
function statIfExists(file) {
  try { return fs.lstatSync(file); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}
const resolvedPath = value => process.platform === 'win32' ?
  path.resolve(value).toLowerCase() : path.resolve(value);
function modDirectory(profile) {
  if (typeof profile !== 'string' || !path.isAbsolute(profile)) throw Error('MOD_STORAGE_UNSAFE');
  const directory = path.join(profile, 'ymuc');
  fs.mkdirSync(directory, { recursive: true });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      resolvedPath(fs.realpathSync(directory)) !== resolvedPath(path.join(fs.realpathSync(profile), 'ymuc'))) {
    throw Error('MOD_STORAGE_UNSAFE');
  }
  return directory;
}
function resolveModStorage(profile) {
  const file = path.join(modDirectory(profile), 'settings.json');
  const stat = statIfExists(file);
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1)) throw Error('MOD_STORAGE_UNSAFE');
  return file;
}

// Only fixed event codes, never URLs, track IDs, cookies, user data or error stacks.
// Keep the two newest 256 KiB logs. Resolve the profile lazily after copy isolation.
function createDiagnosticLog(getProfile) {
  return code => {
    if (typeof code !== 'string' || !/^[a-z0-9._-]{1,80}$/.test(code)) return;
    try {
      const directory = modDirectory(getProfile());
      const file = path.join(directory, 'loader.log');
      const stat = statIfExists(file);
      if (stat) {
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) return;
        if (stat.size > 256 * 1024) {
          fs.rmSync(file + '.1', { force: true });
          fs.renameSync(file, file + '.1');
        }
      }
      fs.appendFileSync(file, new Date().toISOString() + ' ' + code + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch {}
  };
}

// Keep this gate identical to the standalone, sandbox-compatible preload's gate.
// The native desktop build serves its exported pages from music-application://desktop.
// Do not attach to web pages, login/error pages, subresources, or arbitrary local files.
function isMusicPage(value) {
  try {
    if (typeof value !== 'string' || !/^music-application:\/\/desktop(?:[/?#]|$)/.test(value)) return false;
    const u = new URL(value);
    if (u.protocol !== 'music-application:' || u.hostname !== 'desktop' ||
        u.port || u.username || u.password) return false;
    const pathname = u.pathname || '/';
    if (pathname === '/') return true;
    if (!pathname.startsWith('/') || pathname.includes('//') ||
        /\\|%(?:2f|5c|00|2e)/i.test(pathname)) return false;
    const parts = pathname.split('/').slice(1).filter(Boolean);
    const route = parts[0];
    if (!route || (route === 'index' && parts.length > 1) ||
        parts.some(part => part.includes('.') && !part.endsWith('.html'))) return false;
    // The 5.130.1 stock ASAR contains myvibe.html and multivibe.html too.
    if (/^(?:index|(?:album|artist|chart|collection|concert|concerts|entities|genre|kids|label|landing|mixes|multivibe|music-history|mymusic|myvibe|muzmarket|non-music|playlist|playlists|post|rewind2024|search|settings|slides|tag|users|video))(?:\.html)?$/.test(route)) {
      return !route.endsWith('.html') || pathname === '/' + route;
    }
  } catch {}
  return false;
}

function codeForPage(code, needsAPI) {
  // Validate in the target document as well: execution may be queued during navigation.
  // Never publish the Electron API to the page world.
  return `(() => {
    if (window.top !== window || location.protocol !== 'music-application:' ||
        location.hostname !== 'desktop' || location.port ||
        !(${isMusicPage.toString()})(location.href)) return false;
    ${needsAPI ? "if (window.__YMUC_DESKTOP_API__?.version !== 1) return false;" : ""}
    ${code}
    // A main bundle can return early (unsupported origin), or stop after
    // setting its startup marker. Report readiness only when the status
    // endpoint was installed, not merely when this wrapper ran.
    ;return ${needsAPI ? "true" : "typeof window.__fkBrowserStatus === 'function'"};
  })()
  //# sourceURL=ymuc/${needsAPI ? 'isolated-renderer.js' : 'main-renderer.js'}`;
}

function install(options = {}) {
  const electron = options.electron || require('electron');
  const app = electron.app;
  if (instances.has(app)) return instances.get(app);
  const logger = options.logger || console;
  const diagnostic = typeof options.diagnostic === 'function' ? options.diagnostic :
    createDiagnosticLog(() => app.getPath('userData'));
  const record = code => { try { diagnostic(code); } catch {} };
  const warn = (code, msg) => {
    record(code);
    try { logger.warn('[YMUC] ' + msg); } catch {}
  };

  // In copy mode this MUST succeed before the original main is loaded. It
  // throws on an unrecognized client/updater/profile; the copy bootstrap must
  // not catch the error and proceed to start stock main in that case.
  if (options.copyMode === true) {
    require('./copy-runtime.cjs').prepareCopyEnvironment(electron, { diagnostic: record });
    record('loader-start-copy');
  } else {
    record('loader-start');
    record('direct-native-profile');
    record('direct-vendor-updater-unmodified');
  }
  try {
    const versions = [['app', app.getVersion?.()], ['electron', process.versions.electron]];
    for (const [kind, version] of versions) {
      if (typeof version === 'string' && /^[a-z0-9._-]{1,32}$/i.test(version)) {
        record('runtime-' + kind + '-' + version.toLowerCase());
      }
    }
  } catch {}

  const sessions = new WeakSet();
  const windows = new WeakMap();
  let serviceReady = false;
  let scripts;

  function registerSession(ses) {
    if (!ses || sessions.has(ses)) return;
    try {
      // Prefer the modern non-destructive registration API. For older releases
      // retain every stock preload; never replace the client's preload file.
      if (typeof ses.registerPreloadScript === 'function') {
        ses.registerPreloadScript({ type: 'frame', id: 'ymuc-desktop-v1', filePath: PRELOAD });
        record('session-preload-modern-ok');
      } else if (typeof ses.getPreloads === 'function' && typeof ses.setPreloads === 'function') {
        const originals = ses.getPreloads();
        if (!originals.includes(PRELOAD)) ses.setPreloads([...originals, PRELOAD]);
        record('session-preload-legacy-ok');
      } else {
        warn('session-preload-api-missing', 'Session preload registration is unsupported.');
        return;
      }
      sessions.add(ses);
    } catch { warn('session-preload-failed', 'Cannot register the isolated frame preload.'); }
  }

  function windowRejection(wc) {
    try {
      if (!wc || wc.isDestroyed()) return 'window-destroyed';
      if (wc.getType() !== 'window') return 'not-browser-window';
      if (!sessions.has(wc.session)) return 'session-not-registered';
      if (!isMusicPage(wc.getURL())) return 'url-not-music';
      if (!wc.mainFrame || !isMusicPage(wc.mainFrame.url)) return 'native-frame-not-ready';
      // Verify the stock renderer's preferences without changing them.
      // Respect the original sandbox state; never opt out of sandboxing.
      if (typeof wc.getLastWebPreferences !== 'function') return 'preferences-unavailable';
      const pref = wc.getLastWebPreferences();
      if (!pref || typeof pref !== 'object') return 'preferences-unavailable';
      if (pref.nodeIntegration === true || pref.nodeIntegrationInSubFrames === true ||
          pref.contextIsolation === false || pref.webSecurity === false) return 'unsafe-preferences';
      // The preload independently checks process.contextIsolated === true.
      return '';
    } catch { return 'window-inspection-failed'; }
  }
  const isDesktopWindow = wc => !windowRejection(wc);

  function validateEvent(event) {
    try {
      const wc = event?.sender;
      const frame = event?.senderFrame;
      return !!(serviceReady && wc && windows.get(wc)?.active === true &&
        frame && frame === wc.mainFrame && frame.detached !== true &&
        isDesktopWindow(wc) && isMusicPage(frame.url));
    } catch { return false; }
  }

  function prepare() {
    if (serviceReady) return;
    record('initialization-start');
    try {
      const bundles = options.bundles || require('./renderer/bundle.cjs');
      const codeMain = bundles.buildRendererMainBundle();
      const codeIsolated = bundles.buildRendererIsolatedBundle();
      const css = bundles.buildRendererCSS();
      if (![codeMain, codeIsolated, css].every(value => typeof value === 'string')) {
        throw new Error('Invalid renderer assets');
      }
      scripts = {
        main: codeForPage(codeMain, false),
        isolated: codeForPage(codeIsolated, true),
        css,
      };
      record('renderer-bundles-ready');
    } catch {
      warn('renderer-bundles-failed', 'Renderer assets are unavailable; stock client continues.');
      return;
    }
    let storagePath;
    try {
      storagePath = resolveModStorage(app.getPath('userData'));
    } catch {
      warn('mod-storage-unsafe', 'Mod storage cannot be safely confined to its own profile folder; stock client continues.');
      return;
    }
    try {
      registerSession(electron.session.defaultSession);
      (options.register || require('./service/index.cjs').register)(
        electron, validateEvent, {
          storagePath,
          // A new single-toggle activation enables the mod. Existing explicit
          // preferences remain authoritative; external sources stay opt-in.
          defaultEnabled: options.copyMode !== true
        }
      );
      serviceReady = true;
      record('initialization-ready');
      if (process.platform === 'darwin' && electron.ipcMain) {
        try { require('./yamuc-notice.cjs').register(electron, validateEvent); }
        catch { record('yamuc-notice-failed'); }
      }
      // Recover when an independently registered window already exists (a
      // post-ready host, for example). No forced reloads: Electron may require
      // an ordinary user restart if its document predates session registration.
      const existing = electron.BrowserWindow?.getAllWindows?.() || [];
      for (const win of existing) {
        attachWindow(win);
        const wc = win.webContents, state = windows.get(wc);
        if (state && wc.isLoadingMainFrame?.() === false) void mount(wc, state, 'existing-window');
      }
    } catch {
      warn('initialization-service-failed', 'Desktop module initialization failed; stock client continues.');
    }
  }

  function invalidate(state) {
    state.generation++;
    state.active = false;
    state.mounting = false;
    state.mounted = false;
    state.lastSkip = '';
  }

  async function mount(wc, state, trigger) {
    if (state.mounting || state.mounted) return;
    const rejected = !serviceReady ? 'service-not-ready' : windowRejection(wc);
    const skip = rejected || (typeof wc.executeJavaScriptInIsolatedWorld !== 'function' ? 'isolated-api-missing' : '');
    if (skip) {
      if (state.lastSkip !== skip) { record('mount-skip-' + skip); state.lastSkip = skip; }
      return;
    }
    state.lastSkip = '';
    record('mount-attempt-' + trigger);
    const generation = state.generation;
    const frame = wc.mainFrame;
    const current = () => state.generation === generation &&
      isDesktopWindow(wc) && wc.mainFrame === frame;
    state.mounting = true;
    // The isolated renderer can invoke its API during bootstrap, but the
    // authorization is tied to this observed document and revoked on navigation.
    state.active = true;
    try {
      let isolatedOK;
      try {
        isolatedOK = await wc.executeJavaScriptInIsolatedWorld(
          WORLD, [{ code: scripts.isolated }], false);
      } catch {
        if (state.generation === generation) {
          state.active = false;
          warn('mount-isolated-failed', 'Isolated renderer setup failed.');
        }
        return;
      }
      if (!current()) return;
      if (isolatedOK !== true) {
        state.active = false;
        warn('mount-preload-missing', 'Secure desktop preload not available; skipping renderer.');
        return;
      }
      record('mount-isolated-ok');
      // Main-world native-player integration is optional: settings, local
      // search, service and theme must remain working if that adapter fails.
      state.mounted = true;
      try {
        const mainOK = await wc.executeJavaScript(scripts.main, false);
        if (current()) {
          if (mainOK === true) record('mount-main-script-executed');
          else record('mount-main-unavailable');
        }
      } catch {
        if (current()) warn('mount-main-failed', 'Native player integration unavailable; settings remain active.');
      }
      if (!current()) return;
      if (scripts.css) {
        try {
          if (state.cssKey && typeof wc.removeInsertedCSS === 'function') {
            try { await wc.removeInsertedCSS(state.cssKey); } catch {}
          }
          if (!current()) return;
          const key = await wc.insertCSS(scripts.css, { cssOrigin: 'user' });
          // A navigation could have committed while insertion was in flight.
          if (!current() && typeof wc.removeInsertedCSS === 'function') {
            await wc.removeInsertedCSS(key);
          } else if (current()) {
            state.cssKey = key;
            record('mount-css-ok');
          }
        } catch { if (current()) warn('mount-css-failed', 'Desktop styles could not be inserted.'); }
      }
      if (current()) record('mount-ready');
    } catch {
      if (state.generation === generation) {
        if (!state.mounted) state.active = false;
        warn('mount-unexpected-failure', 'Renderer setup failed; stock client continues.');
      }
    } finally {
      if (state.generation === generation) state.mounting = false;
    }
  }

  function attachWindow(win) {
    try {
      const wc = win.webContents;
      if (!wc || windows.has(wc) || wc.getType() !== 'window') return;
      registerSession(wc.session);
      const state = { generation: 0, active: false, mounting: false, mounted: false, lastSkip: '', cssKey: null };
      windows.set(wc, state);
      record('window-attached');
      // Electron 36 still reports positional navigation arguments; newer
      // versions also provide isMainFrame/isSameDocument on the event.
      wc.on('did-start-navigation', (event, _url, isInPlace, isMainFrame) => {
        const main = typeof isMainFrame === 'boolean' ? isMainFrame : event?.isMainFrame;
        const same = typeof isInPlace === 'boolean' ? isInPlace : event?.isSameDocument;
        if (main === true && same !== true) invalidate(state);
      });
      wc.on('render-process-gone', () => { invalidate(state); record('window-renderer-gone'); });
      wc.once('destroyed', () => { invalidate(state); windows.delete(wc); record('window-destroyed'); });
      wc.on('preload-error', (_event, file) => {
        // Match our own preload only; do not persist a native error or file path.
        try { if (path.resolve(file) === path.resolve(PRELOAD)) record('preload-execution-failed'); } catch {}
      });
      wc.on('dom-ready', () => { void mount(wc, state, 'dom-ready'); });
      // Some builds finish committing the native frame URL after dom-ready.
      // A late ready event or in-page navigation should still get a mount.
      wc.on('did-finish-load', () => { void mount(wc, state, 'did-finish-load'); });
      wc.on('did-navigate-in-page', (event, _url, isMainFrame) => {
        const main = typeof isMainFrame === 'boolean' ? isMainFrame : event?.isMainFrame;
        if (main === true) void mount(wc, state, 'did-navigate-in-page');
      });
    } catch { warn('window-attach-failed', 'Window setup skipped.'); }
  }

  const result = Object.freeze({ validateEvent });
  instances.set(app, result);
  app.on('session-created', registerSession);
  app.on('browser-window-created', (_event, win) => attachWindow(win));
  if (app.isReady()) prepare();
  else app.once('ready', prepare);
  return result;
}

module.exports = { install, isMusicPage, WORLD, createDiagnosticLog, resolveModStorage };
