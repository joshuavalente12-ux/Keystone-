"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("splash", {
  onState: (cb) => ipcRenderer.on("splash-state", (_e, s) => cb(s)),
  cancel: () => ipcRenderer.send("splash-cancel"),
});
