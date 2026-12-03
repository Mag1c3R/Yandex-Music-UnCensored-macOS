'use strict';
// Self-update of the macOS port from GitHub releases (main process).
// Checks Mag1c3R/Yandex-Music-UnCensored-macOS on start and every 6 hours, downloads
// the release .pkg, verifies its SHA-256 against GitHub's asset digest and opens it
// in the standard macOS Installer (one confirmation: the administrator password).
// No helper apps or background agents.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO = 'Mag1c3R/Yandex-Music-UnCensored-macOS';
const ASSET = 'Yandex-Music-UnCensored-macOS.pkg';
const INTERVAL = 6 * 60 * 60 * 1000;
const MAX_SIZE = 64 * 1024 * 1024;

function currentVersion() {
  try { return String(require('../ymuc-version.json').version || '0'); } catch { return '0'; }
}
function compare(a, b) {
  const x = String(a).split('.'), y = String(b).split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = parseInt(x[i] || '0', 10) || 0, q = parseInt(y[i] || '0', 10) || 0;
    if (p !== q) return p > q ? 1 : -1;
  }
  return 0;
}
const allowedHost = h => h === 'github.com' || h.endsWith('.githubusercontent.com');

function createUpdater(electron, { fetchImpl = globalThis.fetch, notify = () => {} } = {}) {
  const version = currentVersion();
  const state = { version, latest: '', available: false, checking: false, installing: false,
    checkedAt: 0, error: '', stage: '' };
  let release = null, timer = null;
  const snapshot = () => ({ ok: true, ...state });
  const changed = () => { try { notify(snapshot()); } catch {} };

  async function check() {
    if (state.checking) return snapshot();
    state.checking = true; state.error = ''; changed();
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'YMUC-macOS' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw Error('GitHub ответил ' + res.status);
      const j = await res.json();
      const tag = String(j.tag_name || '').replace(/^v/, '');
      if (!/^\d+(\.\d+){0,3}$/.test(tag)) throw Error('неверная версия релиза');
      const asset = (j.assets || []).find(a => a && a.name === ASSET);
      const prefix = `https://github.com/${REPO}/releases/download/`;
      release = asset && String(asset.browser_download_url || '').startsWith(prefix) ? {
        version: tag, url: asset.browser_download_url, size: Number(asset.size) || 0,
        sha256: /^sha256:[0-9a-f]{64}$/i.test(asset.digest || '') ? asset.digest.slice(7).toLowerCase() : '',
      } : null;
      state.latest = tag;
      state.available = !!release && compare(tag, version) > 0;
      state.checkedAt = Date.now();
    } catch (e) {
      state.error = 'Не удалось проверить обновления: ' + (e && e.message || e);
    } finally {
      state.checking = false; changed();
    }
    return snapshot();
  }

  async function install() {
    if (state.installing) return snapshot();
    if (!state.available || !release) await check();
    if (!state.available || !release) return snapshot();
    if (!release.sha256) { state.error = 'В релизе нет контрольной суммы, обновите вручную со страницы релиза.'; changed(); return snapshot(); }
    state.installing = true; state.error = ''; state.stage = 'Скачиваем ' + release.version + '…'; changed();
    try {
      const res = await fetchImpl(release.url, { headers: { 'User-Agent': 'YMUC-macOS' }, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw Error('загрузка: ' + res.status);
      const final = new URL(res.url || release.url);
      if (final.protocol !== 'https:' || !allowedHost(final.hostname)) throw Error('неожиданный адрес загрузки');
      const data = Buffer.from(await res.arrayBuffer());
      if (!data.length || data.length > MAX_SIZE) throw Error('неверный размер файла');
      const hash = crypto.createHash('sha256').update(data).digest('hex');
      if (hash !== release.sha256) throw Error('контрольная сумма не совпала');
      const dir = path.join(electron.app.getPath('temp'), 'ymuc-update');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const f of fs.readdirSync(dir)) if (f.endsWith('.pkg')) try { fs.unlinkSync(path.join(dir, f)); } catch {}
      const file = path.join(dir, `Yandex-Music-UnCensored-${release.version}.pkg`);
      fs.writeFileSync(file, data, { mode: 0o600 });
      const err = await electron.shell.openPath(file);
      if (err) throw Error(err);
      state.stage = 'Открыт установщик ' + release.version + '. После установки закройте Яндекс Музыку (⌘Q) и откройте «Яндекс Музыка UnCensored».';
    } catch (e) {
      state.stage = '';
      state.error = 'Обновление не установлено: ' + (e && e.message || e);
    } finally {
      state.installing = false; changed();
    }
    return snapshot();
  }

  function start() {
    if (timer) return;
    setTimeout(() => { void check(); }, 20000).unref?.();
    timer = setInterval(() => { void check(); }, INTERVAL);
    timer.unref?.();
  }

  async function handle(message) {
    if (message.type === 'app-update-status') return snapshot();
    if (message.type === 'app-update-check') return await check();
    if (message.type === 'app-update-install') return await install();
    return { ok: false, error: 'Неподдерживаемый запрос' };
  }
  return Object.freeze({ handle, start, check, install, snapshot });
}

module.exports = { createUpdater, compare, ASSET, REPO };
