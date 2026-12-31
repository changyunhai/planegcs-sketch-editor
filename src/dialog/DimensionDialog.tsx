/** Provides driving dimension icons and an expression form for the selected dimension type. */
import { useState, type FormEvent, type ReactElement, type ChangeEvent } from 'react';
import { Button, Input } from 'antd';
import { createLucideIcon, type LucideIcon } from 'lucide-react';
import {
    acceptsDimension,
    dimensionFormula,
    dimensionRules,
    findDimension,
    type Dimension,
    type DimensionType,
    type Geometries,
} from '../document';
import { lineFrame, measureDimension } from '../dimensionGeometry';
import { IconAction } from '../EditorToolbar';
import { formatText, type Messages } from '../localization';
import { GeometrySelect } from './GeometrySelect';
import type { DialogProps, DimensionControls } from './types';

const blue: string = '#087caf';
const amber: string = '#ad6400';
const icons: Readonly<Record<DimensionType, LucideIcon>> = {
    length: createLucideIcon('DimensionLength', [
        ['path', { key: 'geometry', d: 'M3 19h18', stroke: blue }],
        ['path', { key: 'measure', d: 'M3 9v8m18-8v8M3 13h5m8 0h5m-11-3 4 6m0-6-4 6', stroke: amber }],
    ]),
    distance: createLucideIcon('DimensionDistance', [
        ['path', { key: 'geometry', d: 'M3 4v16M21 4v16', stroke: blue }],
        ['path', { key: 'measure', d: 'M6 12h2m8 0h2m-8-3 4 6m0-6-4 6', stroke: amber }],
    ]),
    angle: createLucideIcon('DimensionAngle', [
        ['path', { key: 'geometry', d: 'm3 20 9-16M3 20h18', stroke: blue }],
        ['path', { key: 'measure', d: 'M10 10a12 12 0 0 1 5 10m-3-3 3 3 3-3', stroke: amber }],
    ]),
    radius: createLucideIcon('DimensionRadius', [
        ['path', { key: 'geometry', d: 'M4 5a15 15 0 0 1 15 15M4 14v6m-3-3h6', stroke: blue }],
        ['path', { key: 'measure', d: 'm5 17 10-10m-4 0h4v4m3-8v6m0-6h2a1.5 1.5 0 0 1 0 3h-2m2 0 2 3', stroke: amber }],
    ]),
};
const modes: readonly DimensionType[] = ['length', 'distance', 'angle', 'radius'];

/** Renders icon-only dimension tools outside the floating form. */
export function DimensionTools({
    dimension,
    chooseDimension,
    text,
}: {
    dimension: DimensionType | undefined;
    chooseDimension: (type: DimensionType) => void;
    text: Messages;
}): ReactElement {
    return (
        <>
            {modes.map((type: DimensionType): ReactElement => (
                <IconAction
                    key={type}
                    size="small"
                    icon={icons[type]}
                    label={text.entities[type]}
                    description={text.dimension.help[type]}
                    color="primary"
                    variant={type === dimension ? 'filled' : 'text'}
                    aria-pressed={type === dimension}
                    onClick={(): void => chooseDimension(type)}
                />
            ))}
        </>
    );
}

/** Presents type-specific selection rules and prefills an existing dimension's formula. */
export function DimensionDialog({
    cmd,
    selection,
    setSelected,
    names,
    dimension,
    setDimension,
    text,
}: DialogProps & DimensionControls): ReactElement {
    const [draft, setDraft]: [string | null, (value: string | null) => void] = useState<string | null>(null);
    const data: Geometries = cmd.doc.geometries;
    const rule: (typeof dimensionRules)[DimensionType] = dimensionRules[dimension];
    const refs: string[] = selection.filter((key: string): boolean => acceptsDimension(data, dimension, key));
    const ready: boolean = refs.length >= rule.min && (rule.max === undefined || refs.length <= rule.max);
    const existing: [string, Dimension] | undefined = ready
        ? findDimension(cmd.doc.dimensions, dimension, refs)
        : undefined;
    const formula: string = draft ?? (existing ? dimensionFormula(cmd.doc.expressions, existing[1]) : '');
    const currentValue: number | null = existing
        ? measureDimension(data, existing[1])
        : dimension === 'length' && refs.length === 1
          ? lineFrame(data, refs[0]).size
          : null;
    const valueLabel: string = dimension === 'length' ? text.dimension.formulaLabel : text.dimension.valueLabel;
    return (
        <form
            className="grid gap-2"
            onSubmit={(event: FormEvent<HTMLFormElement>): void => {
                event.preventDefault();
                if (ready && formula.trim()) {
                    setDimension(dimension, refs, formula);
                }
            }}
        >
            <p className="text-xs text-slate-600">{text.dimension.help[dimension]}</p>
            <div className="grid gap-1">
                <h3 className="text-sm font-semibold text-slate-700">{text.dimension.selectionSection}</h3>
                <p className="text-xs text-slate-600">{text.geometry.pickHint}</p>
            </div>
            <GeometrySelect
                data={data}
                names={names}
                kinds={rule.kinds}
                includeOrigin={dimension === 'distance'}
                value={refs}
                label={text.dimension.placeholder[dimension]}
                onChange={setSelected}
                {...(rule.max === undefined ? {} : { max: rule.max })}
            />
            {currentValue !== null && (
                <p className="text-xs text-slate-600">
                    {formatText(text.dimension.currentValue, {
                        value: `${+currentValue.toFixed(4)}${dimension === 'angle' ? '°' : ' mm'}`,
                    })}
                </p>
            )}
            <Input
                required
                aria-label={valueLabel}
                placeholder={text.dimension.formulaPlaceholder}
                value={formula}
                onChange={(event: ChangeEvent<HTMLInputElement>): void => setDraft(event.currentTarget.value)}
            />
            <Button type="primary" htmlType="submit" disabled={cmd.active || !ready || !formula.trim()}>
                {dimension === 'length' ? text.dimension.applyLength : text.dimension.apply}
            </Button>
        </form>
    );
}
