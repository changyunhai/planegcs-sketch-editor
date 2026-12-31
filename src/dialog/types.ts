/** Defines stable panel identifiers and shared dialog dependencies. */
import type { Commands } from '../commands';
import type { DimensionType, Relation, Sketch } from '../document';
import type { Messages } from '../localization';

export type PanelState =
    | { kind: 'expressions' }
    | { kind: 'geometry'; type?: Relation }
    | { kind: 'dimension'; type?: DimensionType; source?: string };
export type Panel = PanelState['kind'];
export type DialogProps = {
    cmd: Commands;
    names: Map<string, string>;
    selection: string[];
    setSelected: (ids: string[]) => void;
    execute: (change: (doc: Sketch) => void) => boolean;
    discard: (ids: string[]) => void;
    message: string;
    text: Messages;
    close: () => void;
};

export type RelationControls = {
    relation: Relation;
    addRelation: (type: Relation, refs: readonly string[]) => void;
};
export type DimensionControls = {
    dimension: DimensionType;
    setDimension: (type: DimensionType, refs: readonly string[], formula: string) => void;
};
