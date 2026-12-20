import { createContext } from "react";

/** What the inspector can ask the canvas to do with a component's code: open it in the editor (L4), or drill in. */
export interface CodeActions {
  openCode(id: string): void;
  openFile(file: string, line?: number): void;
  drill(id: string): void;
}

export const CodeActionsContext = createContext<CodeActions>({ openCode() {}, openFile() {}, drill() {} });
