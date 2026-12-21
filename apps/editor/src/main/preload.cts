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
  clearChanges: () => ipcRenderer.invoke("codemap:clear-changes"),
  openRepo: () => ipcRenderer.invoke("codemap:open-repo"),
  recentMaps: () => ipcRenderer.invoke("codemap:recent-maps"),
  openMap: (root) => ipcRenderer.invoke("codemap:open-map", root),
  openCode: (id) => ipcRenderer.invoke("codemap:open-code", id),
  openFile: (file, line) => ipcRenderer.invoke("codemap:open-file", file, line),
  savePosition: (view, id, p) => ipcRenderer.invoke("codemap:save-position", view, id, p),
  saveSize: (id, size) => ipcRenderer.invoke("codemap:save-size", id, size),
  saveView: (view) => ipcRenderer.invoke("codemap:save-view", view),
  openFolder: (path) => ipcRenderer.invoke("codemap:open-folder", path),
  revealFile: (file) => ipcRenderer.invoke("codemap:reveal-file", file),
  copyText: (text) => ipcRenderer.invoke("codemap:copy-text", text),
  copyBrief: (id) => ipcRenderer.invoke("codemap:copy-brief", id),
  updateComponent: (id, update) => ipcRenderer.invoke("codemap:update-component", id, update),
  createComponent: (spec) => ipcRenderer.invoke("codemap:create-component", spec),
  addGoal: (componentId, text, change) => ipcRenderer.invoke("codemap:edit-goal", componentId, { add: { text, ...(change ? { change } : {}) } }),
  setGoalChange: (componentId, goalId, change) => ipcRenderer.invoke("codemap:edit-goal", componentId, { update: { id: goalId, change } }),
  checkChangeId: (id) => ipcRenderer.invoke("codemap:check-change-id", id),
  createChange: (spec) => ipcRenderer.invoke("codemap:create-change", spec),
  updateChange: (id, update) => ipcRenderer.invoke("codemap:update-change", id, update),
  finishChange: (id) => ipcRenderer.invoke("codemap:finish-change", id),
  editNote: (changeId, edit) => ipcRenderer.invoke("codemap:edit-note", changeId, edit),
  designDone: (changeId) => ipcRenderer.invoke("codemap:design-done", changeId),
  copyChangeBrief: (id) => ipcRenderer.invoke("codemap:copy-change-brief", id),
  updateGoal: (componentId, goalId, text) => ipcRenderer.invoke("codemap:edit-goal", componentId, { update: { id: goalId, text } }),
  removeGoal: (componentId, goalId, lines, notes) => ipcRenderer.invoke("codemap:edit-goal", componentId, { remove: goalId, lines, notes }),
  componentStructure: (id) => ipcRenderer.invoke("codemap:component-structure", id),
  tryGrouping: (parent, groups) => ipcRenderer.invoke("codemap:try-grouping", parent, groups),
  writeGrouping: (parent, groups, description) => ipcRenderer.invoke("codemap:write-grouping", parent, groups, description),
  dismissDescribe: (component) => ipcRenderer.invoke("codemap:dismiss-describe", component),
  planDeleteComponent: (id) => ipcRenderer.invoke("codemap:plan-delete-component", id),
  deleteComponent: (id) => ipcRenderer.invoke("codemap:delete-component", id),
  moveComponent: (id, parent) => ipcRenderer.invoke("codemap:move-component", id, parent),
  checkMoveComponent: (id, parent) => ipcRenderer.invoke("codemap:check-move-component", id, parent),
  checkConnect: (line) => ipcRenderer.invoke("codemap:check-connect", line),
  connectComponents: (line) => ipcRenderer.invoke("codemap:connect-components", line),
  setLineNote: (line, note) => ipcRenderer.invoke("codemap:set-line-note", line, note),
  disconnectComponents: (line) => ipcRenderer.invoke("codemap:disconnect-components", line),
  planRemoval: (line, goal) => ipcRenderer.invoke("codemap:plan-removal", line, goal),
  keepLine: (line) => ipcRenderer.invoke("codemap:keep-line", line),
  checkNewComponentId: (id) => ipcRenderer.invoke("codemap:check-new-component-id", id),
  previewCovers: (covers, componentId) => ipcRenderer.invoke("codemap:preview-covers", covers, componentId),
  pickCovers: () => ipcRenderer.invoke("codemap:pick-covers"),
  // Dropped File objects only carry their path on this side of the bridge.
  saveCodebase: (spec) => ipcRenderer.invoke("codemap:save-codebase", spec),
  removeCodebase: (id) => ipcRenderer.invoke("codemap:remove-codebase", id),
  checkCodebaseId: (id) => ipcRenderer.invoke("codemap:check-codebase-id", id),
  pickFolder: () => ipcRenderer.invoke("codemap:pick-folder"),
  dropCovers: (files) => ipcRenderer.invoke("codemap:paths-to-covers", files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
};

contextBridge.exposeInMainWorld("codemap", bridge);
