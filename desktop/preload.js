"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wholeboardDesktop", {
  isDesktop: true,
  platform: process.platform,
  getState: () => ipcRenderer.invoke("wb:get-state"),
  connectLocal: () => ipcRenderer.invoke("wb:connect-local"),
  connectRemote: (url) => ipcRenderer.invoke("wb:connect-remote", url),
  getLogs: () => ipcRenderer.invoke("wb:get-logs"),
  openConnectDialog: () => ipcRenderer.invoke("wb:open-connect"),
  onStatus: (cb) => {
    const fn = (_ev, msg) => cb(msg);
    ipcRenderer.on("wb:status", fn);
    return () => ipcRenderer.removeListener("wb:status", fn);
  },
});
