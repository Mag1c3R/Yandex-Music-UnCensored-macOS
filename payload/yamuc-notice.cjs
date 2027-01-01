'use strict';
// macOS only (main process): the card «Вышел YaMUC для macOS», once per launch.
// The renderer side is renderer/desktop-yamuc.cjs. The "already shown" flag lives in
// this process, so page navigations, reloads and other windows do not repeat the card,
// and a new launch shows it again. The address is fixed here: the page cannot choose it.
const PAGE = 'https://github.com/Mag1c3R/YaMUC-macOS/releases/latest';

function register(electron, validateEvent) {
  let shown = false;
  electron.ipcMain.handle('ymuc:yamuc-notice', async (event, action) => {
    if (validateEvent(event) !== true) return false;
    if (action === 'claim') {
      if (shown) return false;
      shown = true;
      return true;
    }
    if (action === 'open' && shown) {
      try { await electron.shell.openExternal(PAGE); return true; } catch { return false; }
    }
    return false;
  });
}

module.exports = { register, PAGE };
