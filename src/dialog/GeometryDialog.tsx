/** Provides geometric constraint icons and a compact form for the selected relation. */
import type { ReactElement } from 'react';
import { Button } from 'antd';
import { createLucideIcon, type LucideIcon } from 'lucide-react';
import {
    acceptsRelation,
    originId,
    relationRules,
    validRelationSelection,
    type Geometries,
    type Relation,
} from '../document';
import { IconAction } from '../EditorToolbar';
import { formatText, type Messages } from '../localization';
import { relationGlyphs } from '../relationMarkers';
import { GeometrySelect } from './GeometrySelect';
import type { DialogProps, RelationControls } from './types';

type Tool = { icon: LucideIcon; relation: Relation };

const order: readonly Relation[] = [
    'coincident',
    'pointOnCurve',
    'tangent',
    'parallel',
    'perpendicular',
    'horizontal',
    'vertical',
    'horizontalAlignment',
    'verticalAlignment',
    'midpoint',
    'collinear',
    'concentric',
    'equalLength',
    'equalRadius',
    'fixed',
];
const tools: readonly Tool[] = order.map((relation: Relation): Tool => ({
    relation,
    icon: createLucideIcon(relation, [['path', { d: relationGlyphs[relation], key: 'glyph' }]]),
}));

/** Renders a single strip of icons with localized names and help available on hover or focus. */
export function GeometryTools({
    relation,
    chooseRelation,
    text,
}: {
    relation: Relation | undefined;
    chooseRelation: (type: Relation) => void;
    text: Messages;
}): ReactElement {
    return (
        <>
            {tools.map(({ relation: key, icon }: Tool): ReactElement => (
                <IconAction
                    key={key}
                    size="small"
                    icon={icon}
                    label={text.entities[key]}
                    description={text.geometry.help[key]}
                    type={relation === key ? 'primary' : 'text'}
                    aria-pressed={relation === key}
                    onClick={(): void => chooseRelation(key)}
                />
            ))}
        </>
    );
}

/** Submits the selected geometry for the active relation. */
export function GeometryDialog({
    cmd,
    selection,
    setSelected,
    names,
    text,
    relation,
    addRelation,
}: DialogProps & RelationControls): ReactElement {
    const data: Geometries = cmd.doc.geometries;
    const rule: (typeof relationRules)[Relation] = relationRules[relation];
    const entity: string =
        rule.kinds[0] === 'point'
            ? text.geometry.points
            : rule.kinds[0] === 'line'
              ? text.geometry.segments
              : text.geometry.curves;
    const prompt: string =
        relation === 'pointOnCurve' || relation === 'midpoint' || relation === 'tangent'
            ? text.geometry.mixedHint[relation]
            : formatText(rule.min === 1 ? text.geometry.singleHint : text.geometry.pairHint, { entity });
    const refs: string[] = selection.filter((key: string): boolean => acceptsRelation(data, relation, key));
    return (
        <div className="grid gap-2">
            <p className="text-xs text-slate-600">{text.geometry.help[relation]}</p>
            <div className="grid gap-1">
                <h3 className="text-sm font-semibold text-slate-700">{text.geometry.selectionSection}</h3>
                <p className="text-xs text-slate-600">{`${prompt} ${text.geometry.pickHint}`}</p>
            </div>
            <GeometrySelect
                data={data}
                names={names}
                kinds={rule.kinds}
                includeArcPoints={rule.arcPoints === true}
                includeOrigin={acceptsRelation(data, relation, originId)}
                value={refs}
                label={prompt}
                onChange={setSelected}
                {...(rule.max === undefined ? {} : { max: rule.max })}
            />
            <Button
                type="primary"
                disabled={!validRelationSelection(data, relation, refs) || cmd.active}
                onClick={(): void => addRelation(relation, refs)}
            >
                {text.geometry.add}
            </Button>
        </div>
    );
}
