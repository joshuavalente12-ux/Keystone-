/**
 * What Keystone Arcade's pages can ask the launcher to do (window.keystoneLauncher). Only
 * exposed on Keystone Arcade itself; the main process checks the page again on every call.
 */
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const ALLOWED = ["https://www.keystonearcade.com", "https://keystonearcade.com", "https://keystone-arcade.floot.app"];
const site = process.argv.find((a) => a.startsWith("--keystone-site="));
if (site) ALLOWED.push(site.slice("--keystone-site=".length));

if (ALLOWED.includes(location.origin)) {
  const listeners = new Set();
  ipcRenderer.on("launcher-state", (_e, s) => listeners.forEach((cb) => cb(s)));
  contextBridge.exposeInMainWorld("keystoneLauncher", {
    version: "1.2.0",
    platform: process.platform,
    /** { installed, upToDate, running, bytes } */
    status: (id, fileUrl) => ipcRenderer.invoke("kl:status", id, fileUrl),
    library: () => ipcRenderer.invoke("kl:library"),
    /** Installs/updates if needed, shows the loading splash and starts the game. */
    play: (game) => ipcRenderer.invoke("kl:play", game),
    install: (game) => ipcRenderer.invoke("kl:install", game),
    uninstall: (id) => ipcRenderer.invoke("kl:uninstall", id),
    openFolder: (id) => ipcRenderer.invoke("kl:folder", id),
    stop: (id) => ipcRenderer.invoke("kl:stop", id),
    /** Download/launch progress: { id, phase, progress, text, running } */
    onState: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  });
}
