/** Shares the removable, ordered geometry picker across constraint dialogs. */
import type { ReactElement } from 'react';
import { Select } from 'antd';
import { originId, pointRefs, type Geometries, type GeometryType } from '../document';

type Props = {
    data: Geometries;
    names: ReadonlyMap<string, string>;
    kinds: readonly GeometryType[];
    max?: number;
    includeArcPoints?: boolean;
    includeOrigin?: boolean;
    value: string[];
    onChange: (refs: string[]) => void;
    label: string;
};
type Option = { value: string; label: string };

/** Lists only compatible objects while preserving the order of the selected tags. */
export function GeometrySelect({
    data,
    names,
    kinds,
    max,
    includeArcPoints,
    includeOrigin,
    value,
    onChange,
    label,
}: Props): ReactElement {
    const keys: string[] = Object.keys(data).filter((key: string): boolean => kinds.includes(data[key].type));
    if (includeArcPoints) {
        keys.push(...pointRefs(data, true).filter((key: string): boolean => !Object.hasOwn(data, key)));
    }
    if (includeOrigin) {
        keys.unshift(originId);
    }
    const options: Option[] = keys.map((key: string): Option => ({ value: key, label: names.get(key) ?? key }));
    return (
        <Select<string[], Option>
            mode="multiple"
            size="small"
            className="w-full"
            allowClear
            placeholder={label}
            options={options}
            value={value}
            aria-label={label}
            onChange={onChange}
            {...(max === undefined ? {} : { maxCount: max })}
        />
    );
}
