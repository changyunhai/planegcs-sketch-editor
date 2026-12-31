/** Edits user parameters and shows their evaluated expression results. */
import { useState, type ChangeEvent, type FormEvent, type ReactElement } from 'react';
import { Button, Input, Tooltip } from 'antd';
import { id, type Expression, type Sketch } from '../document';
import { expressionValue, updateExpression } from '../expressions';
import { formatText } from '../localization';
import type { DialogProps } from './types';

/** Edits both user-created parameters and the named expressions that drive dimensions. */
export function ExpressionsDialog({ cmd, execute, discard, text }: DialogProps): ReactElement {
    const [name, setName]: [string, (value: string) => void] = useState('');
    const [formula, setFormula]: [string, (value: string) => void] = useState('');
    const owned: Set<string> = new Set();
    for (const dimension of Object.values(cmd.doc.dimensions)) {
        if (typeof dimension.formula !== 'string') {
            owned.add(dimension.formula.expressionId);
        }
    }
    return (
        <div className="grid gap-3">
            <form
                className="flex gap-2"
                onSubmit={(event: FormEvent<HTMLFormElement>): void => {
                    event.preventDefault();
                    if (
                        execute((doc: Sketch): void => {
                            doc.expressions[id()] = { type: 'expression', name: name.trim(), formula };
                        })
                    ) {
                        setName('');
                        setFormula('');
                    }
                }}
            >
                <Input
                    style={{ width: '30%' }}
                    placeholder={text.expressions.namePlaceholder}
                    value={name}
                    onChange={(event: ChangeEvent<HTMLInputElement>): void => setName(event.target.value)}
                    required
                />
                <Input
                    placeholder={text.expressions.formulaPlaceholder}
                    value={formula}
                    onChange={(event: ChangeEvent<HTMLInputElement>): void => setFormula(event.target.value)}
                    required
                />
                <Button htmlType="submit" type="primary">
                    {text.expressions.add}
                </Button>
            </form>
            <div className="grid grid-cols-[1fr_2fr_1fr_auto] items-center gap-2 rounded bg-slate-100 p-2 text-xs text-slate-600">
                <span>{text.expressions.name}</span>
                <span>{text.expressions.formula}</span>
                <span>{text.expressions.result}</span>
                <span>{text.expressions.actions}</span>
            </div>
            {Object.entries(cmd.doc.expressions).map(([key, item]: [string, Expression]): ReactElement => (
                <form
                    key={JSON.stringify([key, item.name, item.formula])}
                    className="grid grid-cols-[1fr_2fr_1fr_auto] items-center gap-2"
                    onSubmit={(event: FormEvent<HTMLFormElement>): void => {
                        event.preventDefault();
                        const fields: FormData = new FormData(event.currentTarget);
                        const name: string = String(fields.get('name')).trim();
                        const formula: string = String(fields.get('formula'));
                        execute((doc: Sketch): void => updateExpression(doc, key, name, formula));
                    }}
                >
                    <Input
                        name="name"
                        aria-label={formatText(text.expressions.editName, { name: item.name })}
                        required
                        defaultValue={item.name}
                    />
                    <Input name="formula" aria-label={item.name} required defaultValue={item.formula} />
                    <span className="truncate">{+expressionValue(cmd.info.values, item.name).toPrecision(10)}</span>
                    <div>
                        <Button type="link" size="small" htmlType="submit">
                            {text.expressions.update}
                        </Button>
                        <Tooltip title={owned.has(key) ? text.expressions.linkedDelete : undefined}>
                            <Button
                                type="text"
                                danger
                                size="small"
                                disabled={owned.has(key)}
                                onClick={(): void => discard([key])}
                            >
                                {text.app.delete}
                            </Button>
                        </Tooltip>
                    </div>
                </form>
            ))}
            <small className="text-slate-500">{text.expressions.hint}</small>
        </div>
    );
}
