import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type { EditorState, CodemapBridge } from "../shared/state.js";

const bridge: CodemapBridge = {
  onState(cb) {
    const listener = (_: IpcRendererEvent, state: EditorState) => cb(state);
    ipcRenderer.on("codemap:state", listener);
    ipcRenderer.send("codemap:ready");
    return () => ipcRenderer.off("codemap:state", listener);
  },
  refresh: () => ipcRenderer.invoke("codemap:refresh"),
  openRepo: () => ipcRenderer.invoke("codemap:open-repo"),
  recentMaps: () => ipcRenderer.invoke("codemap:recent-maps"),
  openMap: (root) => ipcRenderer.invoke("codemap:open-map", root),
  openFolder: (path) => ipcRenderer.invoke("codemap:open-folder", path),
  revealFile: (file) => ipcRenderer.invoke("codemap:reveal-file", file),
  copyText: (text) => ipcRenderer.invoke("codemap:copy-text", text),
  copyBrief: (id) => ipcRenderer.invoke("codemap:copy-brief", id),
  updateBox: (id, update) => ipcRenderer.invoke("codemap:update-box", id, update),
  createBox: (spec) => ipcRenderer.invoke("codemap:create-box", spec),
  planDeleteBox: (id) => ipcRenderer.invoke("codemap:plan-delete-box", id),
  deleteBox: (id) => ipcRenderer.invoke("codemap:delete-box", id),
  moveBox: (id, parent) => ipcRenderer.invoke("codemap:move-box", id, parent),
  checkMoveBox: (id, parent) => ipcRenderer.invoke("codemap:check-move-box", id, parent),
  checkConnect: (line) => ipcRenderer.invoke("codemap:check-connect", line),
  connectBoxes: (line) => ipcRenderer.invoke("codemap:connect-boxes", line),
  setLineNote: (line, note) => ipcRenderer.invoke("codemap:set-line-note", line, note),
  disconnectBoxes: (line) => ipcRenderer.invoke("codemap:disconnect-boxes", line),
  checkNewBoxId: (id) => ipcRenderer.invoke("codemap:check-new-box-id", id),
  previewCovers: (covers, boxId) => ipcRenderer.invoke("codemap:preview-covers", covers, boxId),
  pickCovers: () => ipcRenderer.invoke("codemap:pick-covers"),
  // Dropped File objects only carry their path on this side of the bridge.
  saveCodebase: (spec) => ipcRenderer.invoke("codemap:save-codebase", spec),
  removeCodebase: (id) => ipcRenderer.invoke("codemap:remove-codebase", id),
  checkCodebaseId: (id) => ipcRenderer.invoke("codemap:check-codebase-id", id),
  pickFolder: () => ipcRenderer.invoke("codemap:pick-folder"),
  dropCovers: (files) => ipcRenderer.invoke("codemap:paths-to-covers", files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
};

contextBridge.exposeInMainWorld("codemap", bridge);
