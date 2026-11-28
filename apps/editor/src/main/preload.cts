import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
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
  updateBox: (id, update) => ipcRenderer.invoke("portolan:update-box", id, update),
};

contextBridge.exposeInMainWorld("portolan", bridge);
