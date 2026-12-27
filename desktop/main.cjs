// AskTheMove for Mac. Opens the browser app (copied into ./app) in its own window.
// Everything stays on this Mac: games and settings live in the app's own storage.
'use strict';
const path = require('node:path');
const { app, BrowserWindow, nativeTheme, protocol, shell, Menu } = require('electron');
const { loadHeaders, respond } = require('./serve.cjs');

const SCHEME = 'app';
const ORIGIN = `${SCHEME}://askthemove`;
const APP_DIR = path.join(__dirname, 'app');

// A standard, secure scheme gives the app a real origin, so IndexedDB, Web Workers,
// WebAssembly and fetch work the same as on the web.
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;

function isInternal(url) {
  return url === ORIGIN || url.startsWith(ORIGIN + '/');
}

function openOutside(url) {
  // Only web links leave the app, and they open in the default browser.
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 560,
    title: 'AskTheMove',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#14171a' : '#eef0ea',
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isInternal(url)) { event.preventDefault(); openOutside(url); }
  });
  win.loadURL(`${ORIGIN}/`);
  win.on('closed', () => { win = null; });
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  const headers = loadHeaders(APP_DIR);
  protocol.handle(SCHEME, (request) => respond(APP_DIR, headers, request));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'askthemove.online', click: () => shell.openExternal('https://askthemove.online') }] },
  ]));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
