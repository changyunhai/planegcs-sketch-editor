/** Routes each panel ID to its dialog and supplies the localized title. */
import type { ReactElement } from 'react';
import { Alert } from 'antd';
import { DimensionDialog } from './DimensionDialog';
import { DraggableModal } from './DraggableModal';
import { ExpressionsDialog } from './ExpressionsDialog';
import { GeometryDialog } from './GeometryDialog';
import type { DialogProps, DimensionControls, PanelState, RelationControls } from './types';

export type { Panel, PanelState } from './types';
export { DimensionTools } from './DimensionDialog';
export { GeometryTools } from './GeometryDialog';

type Props = DialogProps &
    Pick<RelationControls, 'addRelation'> &
    Pick<DimensionControls, 'setDimension'> & {
        panel: PanelState;
        container: HTMLElement | null;
    };

/** Opens a form only once its type has been chosen from the separate canvas strip. */
export function Dialogs({ panel, container, ...props }: Props): ReactElement | null {
    const { text }: Pick<DialogProps, 'text'> = props;
    const floating: boolean = panel.kind !== 'expressions';
    let title: string;
    let form: ReactElement;
    if (panel.kind === 'geometry') {
        if (panel.type === undefined) {
            return null;
        }
        title = text.entities[panel.type];
        form = <GeometryDialog {...props} relation={panel.type} />;
    } else if (panel.kind === 'dimension') {
        if (panel.type === undefined) {
            return null;
        }
        title = text.entities[panel.type];
        form = <DimensionDialog key={`${panel.type}:${panel.source ?? ''}`} {...props} dimension={panel.type} />;
    } else {
        title = text.panels.expressions;
        form = <ExpressionsDialog {...props} />;
    }
    return (
        <DraggableModal title={title} floating={floating} close={props.close} container={floating ? container : null}>
            {props.message && <Alert type="error" title={props.message} className="mb-2" />}
            {form}
        </DraggableModal>
    );
}
