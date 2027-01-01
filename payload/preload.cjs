'use strict';

// Session frame preload. Standalone because a sandboxed Electron preload can
// require('electron'), but cannot use Node's filesystem/module loader.
// Expose only fixed, validated service calls to custom isolated world 1001.
(() => {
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
      if (/^(?:index|(?:album|artist|chart|collection|concert|concerts|entities|genre|kids|label|landing|mixes|multivibe|music-history|mymusic|myvibe|muzmarket|non-music|playlist|playlists|post|rewind2024|search|settings|slides|tag|users|video))(?:\.html)?$/.test(route)) {
        return !route.endsWith('.html') || pathname === '/' + route;
      }
    } catch {}
    return false;
  }
  // Preserve the host app's existing sandbox choice. Electron's worker
  // Node-integration setting may disable the OS sandbox in the stock app.
  // The main loader also refuses page Node-integration or disabled webSecurity.
  if (process.contextIsolated !== true ||
      process.isMainFrame !== true || window.top !== window ||
      !isMusicPage(location.href)) return;
  try {
    const { contextBridge, ipcRenderer } = require('electron');
    if (typeof contextBridge.exposeInIsolatedWorld !== 'function') return;
    contextBridge.exposeInIsolatedWorld(1001, '__YMUC_DESKTOP_API__', Object.freeze({
      version: 1,
      sendMessage: message => ipcRenderer.invoke('ymuc:message', message),
      get: keys => ipcRenderer.invoke('ymuc:get', keys),
      set: values => ipcRenderer.invoke('ymuc:set', values),
      onChanged(callback) {
        if (typeof callback !== 'function') return () => {};
        const listener = (_event, changes) => {
          if (isMusicPage(location.href)) callback(changes, 'local');
        };
        ipcRenderer.on('ymuc:changed', listener);
        return () => ipcRenderer.removeListener('ymuc:changed', listener);
      },
      // macOS only: the «Вышел YaMUC для macOS» card (yamuc-notice.cjs).
      ...(process.platform === 'darwin' ? {
        yamucNotice: action => ipcRenderer.invoke('ymuc:yamuc-notice', action),
      } : {}),
    }));
  } catch {
    // Older/unsupported execution environments fail closed; stock app still runs.
  }
})();
