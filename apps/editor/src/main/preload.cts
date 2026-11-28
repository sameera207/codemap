import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type { EditorState, PortolanBridge } from "../shared/state.js";

const bridge: PortolanBridge = {
  onState(cb) {
    const listener = (_: IpcRendererEvent, state: EditorState) => cb(state);
    ipcRenderer.on("portolan:state", listener);
    ipcRenderer.send("portolan:ready");
    return () => ipcRenderer.off("portolan:state", listener);
  },
  refresh: () => ipcRenderer.invoke("portolan:refresh"),
  openRepo: () => ipcRenderer.invoke("portolan:open-repo"),
  revealFile: (file) => ipcRenderer.invoke("portolan:reveal-file", file),
  copyText: (text) => ipcRenderer.invoke("portolan:copy-text", text),
  copyBrief: (id) => ipcRenderer.invoke("portolan:copy-brief", id),
  updateBox: (id, update) => ipcRenderer.invoke("portolan:update-box", id, update),
  createBox: (spec) => ipcRenderer.invoke("portolan:create-box", spec),
  planDeleteBox: (id) => ipcRenderer.invoke("portolan:plan-delete-box", id),
  deleteBox: (id) => ipcRenderer.invoke("portolan:delete-box", id),
  moveBox: (id, parent) => ipcRenderer.invoke("portolan:move-box", id, parent),
  checkMoveBox: (id, parent) => ipcRenderer.invoke("portolan:check-move-box", id, parent),
  checkConnect: (line) => ipcRenderer.invoke("portolan:check-connect", line),
  connectBoxes: (line) => ipcRenderer.invoke("portolan:connect-boxes", line),
  setLineNote: (line, note) => ipcRenderer.invoke("portolan:set-line-note", line, note),
  disconnectBoxes: (line) => ipcRenderer.invoke("portolan:disconnect-boxes", line),
  checkNewBoxId: (id) => ipcRenderer.invoke("portolan:check-new-box-id", id),
  previewCovers: (covers, boxId) => ipcRenderer.invoke("portolan:preview-covers", covers, boxId),
  pickCovers: () => ipcRenderer.invoke("portolan:pick-covers"),
  // Dropped File objects only carry their path on this side of the bridge.
  dropCovers: (files) => ipcRenderer.invoke("portolan:paths-to-covers", files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
};

contextBridge.exposeInMainWorld("portolan", bridge);
