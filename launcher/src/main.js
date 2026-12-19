/**
 * Keystone Launcher: Keystone Arcade in its own window, plus installing and running PC games
 * (Windows builds and Godot games, even ones uploaded as a Godot project) with the computer's
 * full hardware. Pressing Play opens a loading splash while the game downloads/starts.
 */
"use strict";
const { app, BrowserWindow, ipcMain, net, shell, Menu } = require("electron");
const path = require("node:path");
const { Library } = require("./games.js");

const SITE = process.env.KEYSTONE_SITE || "https://www.keystonearcade.com/";
const SITE_ORIGINS = new Set([
  "https://www.keystonearcade.com",
  "https://keystonearcade.com",
  "https://keystone-arcade.floot.app",
  ...(process.env.KEYSTONE_SITE ? [new URL(process.env.KEYSTONE_SITE).origin] : []),
]);

if (!app.requestSingleInstanceLock()) app.quit();
// Website "Install" buttons open keystone://play/<game id> (like steam:// links).
if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient("keystone", process.execPath, [path.resolve(process.argv[1])]);
else app.setAsDefaultProtocolClient("keystone");

/**
 * The game a launch asks for: keystone://play/83 (from the website) or --game=83 (from the
 * installer that was downloaded from that game's page).
 */
function requestedGame(argv) {
  for (const a of argv) {
    const m = /^keystone:\/\/(?:play|install|game)\/(\d+)/i.exec(a) || /^--game=(\d+)$/.exec(a);
    if (m) return Number(m[1]);
  }
  return null;
}

/** Opens the game's page in the launcher and has it install (if needed) and start the game. */
function openGame(id) {
  if (!mainWin || !Number.isInteger(id)) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
  mainWin.loadURL(new URL(`games/${id}?autoplay=1`, SITE).href);
}

let mainWin = null;
let library = null;
const splashes = new Map(); // game id -> splash window
const aborts = new Map(); // game id -> AbortController for a download in progress

const isSite = (url) => {
  try {
    return SITE_ORIGINS.has(new URL(url).origin);
  } catch {
    return false;
  }
};

/** Only game files on Keystone Arcade itself may be downloaded through the launcher. */
function checkGame(g) {
  if (!g || !Number.isInteger(Number(g.id))) throw new Error("Bad game.");
  for (const u of [g.fileUrl, ...(g.fileParts ?? [])]) {
    // https only, except for a local site set with KEYSTONE_SITE (development and tests).
    const local = process.env.KEYSTONE_SITE && new URL(u).origin === new URL(process.env.KEYSTONE_SITE).origin;
    if (!isSite(u) || (new URL(u).protocol !== "https:" && !local)) throw new Error("That file isn't on Keystone Arcade.");
  }
  return {
    id: Number(g.id),
    title: String(g.title ?? "Game").slice(0, 120),
    fileUrl: g.fileUrl,
    fileParts: Array.isArray(g.fileParts) ? g.fileParts.slice(0, 10) : null,
    fileName: String(g.fileName ?? "game.zip").slice(0, 200),
    fileSize: Number(g.fileSize) || 0,
    thumbUrl: typeof g.thumbUrl === "string" && isSite(g.thumbUrl) ? g.thumbUrl : null,
  };
}

function createMain() {
  mainWin = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#02030a",
    // Hidden until the site's start-up intro is on screen, so the app opens straight into it.
    show: false,
    title: "Keystone Launcher",
    icon: path.join(__dirname, "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: process.env.KEYSTONE_SITE ? [`--keystone-site=${new URL(process.env.KEYSTONE_SITE).origin}`] : [],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Like a console: the start-up intro plays its sound without a click first.
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  const first = requestedGame(process.argv);
  mainWin.loadURL(first ? new URL(`games/${first}?autoplay=1`, SITE).href : new URL("?launch=app", SITE).href);
  // Shown when the page says its first screen is up (see kl:ready), or after a few seconds anyway.
  const reveal = () => mainWin && !mainWin.isDestroyed() && !mainWin.isVisible() && mainWin.show();
  mainWin.webContents.once("did-finish-load", () => setTimeout(reveal, 2500));
  setTimeout(reveal, 8000);
  // Links to other sites open in the normal browser; Keystone Arcade (and its sign-in and
  // payment pages, which it navigates to itself) stay in the launcher.
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (!isSite(url) && /^https?:/.test(url)) shell.openExternal(url);
    else if (isSite(url)) mainWin.loadURL(url);
    return { action: "deny" };
  });
  mainWin.on("closed", () => (mainWin = null));
}

/** The loading backdrop shown from the moment Play is pressed until the game's window is up. */
function openSplash(game) {
  let s = splashes.get(game.id);
  if (s && !s.isDestroyed()) {
    s.focus();
    return s;
  }
  s = new BrowserWindow({
    width: 640,
    height: 360,
    frame: false,
    resizable: false,
    center: true,
    show: false,
    backgroundColor: "#0b0d1a",
    alwaysOnTop: true,
    skipTaskbar: false,
    title: `${game.title} · Loading`,
    webPreferences: { preload: path.join(__dirname, "splash-preload.js"), contextIsolation: true, sandbox: true },
  });
  s.loadFile(path.join(__dirname, "splash.html"), {
    query: { title: game.title, cover: game.thumbUrl ?? "" },
  });
  s.once("ready-to-show", () => s.show());
  s.on("closed", () => splashes.delete(game.id));
  splashes.set(game.id, s);
  return s;
}

const PHASE_TEXT = {
  download: "Downloading game",
  unpack: "Installing",
  engine: "Getting the game engine (first time only)",
  prepare: "Preparing game for first launch",
  start: "Starting",
};

function tell(game, state) {
  const s = splashes.get(game.id);
  if (s && !s.isDestroyed()) s.webContents.send("splash-state", state);
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("launcher-state", { id: game.id, ...state });
}

async function play(game) {
  const status = await library.status(game.id, game.fileUrl);
  if (status.running) throw new Error("This game is already running.");
  openSplash(game);
  const ac = new AbortController();
  aborts.set(game.id, ac);
  const onProgress = (p) => tell(game, { phase: p.phase, progress: p.progress, text: PHASE_TEXT[p.phase] });
  try {
    if (!status.upToDate) {
      tell(game, { phase: "download", progress: 0, text: status.installed ? "Downloading update" : PHASE_TEXT.download });
      await library.install(game, onProgress, ac.signal);
    }
    const started = Date.now();
    const child = await library.launch(game.id, { onProgress, signal: ac.signal });
    tell(game, { phase: "start", progress: 1, text: "Starting", running: true });
    // Keep the backdrop up while the game opens its window; if it quits right away, say so.
    const early = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 5000);
      child.once("exit", (code) => {
        clearTimeout(t);
        resolve(code);
      });
    });
    if (early !== null && early !== 0) throw new Error(`The game closed right away (code ${early}).`);
    const s = splashes.get(game.id);
    if (s && !s.isDestroyed()) s.close();
    child.once("exit", () => tell(game, { phase: "stopped", running: false, playedMs: Date.now() - started }));
    if (mainWin && !mainWin.isDestroyed()) mainWin.minimize();
    child.once("exit", () => mainWin && !mainWin.isDestroyed() && mainWin.restore());
    return { ok: true };
  } catch (e) {
    const msg = ac.signal.aborted ? "Cancelled." : e.message;
    tell(game, { phase: "error", text: msg });
    throw new Error(msg);
  } finally {
    aborts.delete(game.id);
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  library = new Library(app.getPath("userData"), (url, init) => net.fetch(url, init));

  const fromSite = (e) => {
    if (!isSite(e.senderFrame?.url ?? "")) throw new Error("Not allowed.");
  };
  ipcMain.on("kl:ready", (e) => {
    if (mainWin && e.sender === mainWin.webContents && !mainWin.isVisible()) mainWin.show();
  });
  ipcMain.handle("kl:status", async (e, id, fileUrl) => (fromSite(e), library.status(Number(id), fileUrl)));
  ipcMain.handle("kl:library", async (e) => (fromSite(e), library.list()));
  ipcMain.handle("kl:play", async (e, g) => (fromSite(e), play(checkGame(g))));
  ipcMain.handle("kl:install", async (e, g) => {
    fromSite(e);
    const game = checkGame(g);
    const ac = new AbortController();
    aborts.set(game.id, ac);
    try {
      return await library.install(game, (p) => tell(game, { phase: p.phase, progress: p.progress, text: PHASE_TEXT[p.phase] }), ac.signal);
    } finally {
      aborts.delete(game.id);
    }
  });
  ipcMain.handle("kl:uninstall", async (e, id) => (fromSite(e), library.uninstall(Number(id))));
  ipcMain.handle("kl:folder", async (e, id) => (fromSite(e), shell.openPath(library.gameDir(Number(id)))));
  ipcMain.handle("kl:stop", async (e, id) => (fromSite(e), library.stop(Number(id))));
  // From the splash's Cancel / Close button.
  ipcMain.on("splash-cancel", (e) => {
    for (const [id, s] of splashes) {
      if (s.webContents === e.sender) {
        aborts.get(id)?.abort();
        s.close();
      }
    }
  });

  createMain();
});

app.on("second-instance", (_e, argv) => {
  const id = requestedGame(argv);
  if (id) return openGame(id);
  if (mainWin) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.focus();
  }
});
app.on("open-url", (e, url) => {
  e.preventDefault();
  const id = requestedGame([url]);
  if (id) app.isReady() ? openGame(id) : process.argv.push(url);
});
app.on("window-all-closed", () => app.quit());
