/** Stores editor tools, selections, and display preferences outside the sketch document. */
import { atom } from 'jotai';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { PanelState } from './dialog/types';
import type { Tool } from './interaction';

export const panelAtom = atom<PanelState | undefined>(undefined);

export type EditorState = {
    tool: Tool;
    selected: string[];
    snap: boolean;
    showConstraints: boolean;
    showDimensions: boolean;
    setTool: (tool: Tool) => void;
    setSelected: (selected: string[]) => void;
    setSnap: (snap: boolean) => void;
    setShowConstraints: (visible: boolean) => void;
    setShowDimensions: (visible: boolean) => void;
};

/** Creates the editor's transient UI state with both annotation layers visible. */
export function createEditorStore(): StoreApi<EditorState> {
    return createStore<EditorState>()((set: StoreApi<EditorState>['setState']): EditorState => ({
        tool: 'select',
        selected: [],
        snap: true,
        showConstraints: true,
        showDimensions: true,
        setTool: (tool: Tool): void => set({ tool }),
        setSelected: (selected: string[]): void => set({ selected }),
        setSnap: (snap: boolean): void => set({ snap }),
        setShowConstraints: (showConstraints: boolean): void => set({ showConstraints }),
        setShowDimensions: (showDimensions: boolean): void => set({ showDimensions }),
    }));
}
