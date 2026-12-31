/** Displays sketch geometry, editable relations, and the most recent sketch issue. */
import {
    useEffect,
    useId,
    useRef,
    useState,
    type MouseEvent,
    type ReactElement,
    type ReactNode,
    type Ref,
} from 'react';
import { Alert, Empty, Tabs, Tooltip } from 'antd';
import { CircleDot, Link2, Minus, Plus, Ruler, Slash, Spline, Trash2, type LucideIcon } from 'lucide-react';
import {
    arcPoint,
    getExpression,
    originId,
    pointPosition,
    sketchOrigin,
    type Constraint,
    type Dimension,
    type Geometries,
    type Geometry,
    type GeometryType,
    type Sketch,
    type XY,
} from './document';
import { IconAction } from './EditorToolbar';
import { formatDimensionEquation } from './expressions';
import { formatText, type Messages } from './localization';

type GeometryEntry = [string, Geometry];
type RuleEntry = [string, Constraint | Dimension];
type OpenState = [boolean, (value: boolean) => void];
export type SidebarTab = 'geometry' | 'relations' | 'issues';
type Props = {
    doc: Sketch;
    names: ReadonlyMap<string, string>;
    values: ReadonlyMap<string, number>;
    selection: readonly string[];
    tab: SidebarTab;
    setTab: (tab: SidebarTab) => void;
    select: (key: string, multiple: boolean) => void;
    showDimension: (key: string) => void;
    discard: (keys: string[]) => void;
    active: boolean;
    issue: string;
    text: Messages;
};

type RowProps = {
    icon: LucideIcon;
    name: string;
    selected: boolean;
    select: (event: MouseEvent<HTMLButtonElement>) => void;
    text: Messages;
    detail?: string | undefined;
    equation?: string | undefined;
    edit?: (() => void) | undefined;
    action?: ReactNode;
    children?: ReactNode;
    buttonRef?: Ref<HTMLButtonElement> | undefined;
};

/** Provides an expansion control separate from the entity selection button. */
function Row({
    icon: Icon,
    name,
    selected,
    select,
    text,
    detail,
    equation,
    edit,
    action,
    children,
    buttonRef,
}: RowProps): ReactElement {
    const [expanded, setExpanded]: OpenState = useState(false);
    const childrenId: string = useId();
    const label: string = formatText(expanded ? text.sidebar.collapseItem : text.sidebar.expandItem, { name });
    return (
        <div>
            <div className="flex min-w-0 items-center gap-1 px-2">
                {children ? (
                    <Tooltip title={label}>
                        <button
                            type="button"
                            aria-label={label}
                            aria-expanded={expanded}
                            aria-controls={childrenId}
                            className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-slate-500 hover:bg-slate-100"
                            onClick={(): void => setExpanded(!expanded)}
                        >
                            {expanded ? <Minus size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
                        </button>
                    </Tooltip>
                ) : (
                    <span className="w-5 shrink-0" />
                )}
                <button
                    ref={buttonRef}
                    type="button"
                    aria-pressed={selected}
                    title={equation ? `${detail}\n${equation}` : detail}
                    className="flex min-w-0 flex-1 cursor-pointer scroll-mt-12 items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-slate-100 aria-pressed:bg-blue-50 aria-pressed:text-blue-700"
                    onClick={select}
                    onDoubleClick={edit}
                >
                    <Icon size={14} className="shrink-0 text-teal-700" aria-hidden="true" />
                    <span className="shrink-0">{name}</span>
                    {equation ? (
                        <span className="ml-auto min-w-0 text-right font-mono text-xs text-slate-500">
                            <span className="block wrap-break-word">{detail}</span>
                            <span className="block wrap-break-word">{equation}</span>
                        </span>
                    ) : (
                        detail && <span className="ml-auto truncate font-mono text-xs text-slate-500">{detail}</span>
                    )}
                </button>
                {action}
            </div>
            {children && (
                <div id={childrenId} hidden={!expanded} className="ml-5 border-l border-slate-200 pl-1">
                    {children}
                </div>
            )}
        </div>
    );
}

/** Indexes direct references and their incident lines or endpoints for geometry expansion. */
function indexRules(data: Geometries, rules: readonly RuleEntry[]): Map<string, RuleEntry[]> {
    const parents: Map<string, string> = new Map();
    for (const [key, entity] of Object.entries(data)) {
        if (entity.type === 'line') {
            parents.set(entity.start, key);
            parents.set(entity.end, key);
        } else if (entity.type === 'circle' || entity.type === 'arc') {
            parents.set(entity.center, key);
        }
    }
    const result: Map<string, RuleEntry[]> = new Map();
    for (const entry of rules) {
        const keys: Set<string> = new Set(entry[1].refs);
        for (const ref of entry[1].refs) {
            const entity: Geometry | undefined = data[ref];
            if (entity?.type === 'line') {
                keys.add(entity.start);
                keys.add(entity.end);
            } else if (entity?.type === 'circle' || entity?.type === 'arc') {
                keys.add(entity.center);
            } else {
                const parent: string | undefined = parents.get(ref) ?? arcPoint(data, ref)?.id;
                if (parent) {
                    keys.add(parent);
                }
            }
        }
        for (const key of keys) {
            const matches: RuleEntry[] | undefined = result.get(key);
            if (matches) {
                matches.push(entry);
            } else {
                result.set(key, [entry]);
            }
        }
    }
    return result;
}

const groups: readonly GeometryType[] = ['point', 'line', 'circle', 'arc'];
const geometryIcons: Readonly<Record<GeometryType, LucideIcon>> = {
    point: Plus,
    line: Slash,
    circle: CircleDot,
    arc: Spline,
};

/** Allows traversal between sketch geometry and its relations without changing the model. */
export function SketchSidebar({
    doc,
    names,
    values,
    selection,
    tab,
    setTab,
    select,
    showDimension,
    discard,
    active,
    issue,
    text,
}: Props): ReactElement {
    const data: Geometries = doc.geometries;
    const entries: GeometryEntry[] = Object.entries(data);
    const constraints: RuleEntry[] = Object.entries(doc.constraints);
    const dimensions: RuleEntry[] = Object.entries(doc.dimensions);
    const rules: RuleEntry[] = [...constraints, ...dimensions];
    const related: Map<string, RuleEntry[]> = indexRules(data, rules);
    const selectedRelation: string | undefined = selection.find((key: string): boolean =>
        Object.hasOwn(doc.constraints, key),
    );
    const selectedRow: React.RefObject<HTMLButtonElement | null> = useRef<HTMLButtonElement>(null);
    useEffect((): void => {
        if (tab !== 'relations' || !selectedRelation) {
            return;
        }
        const row: HTMLButtonElement | null = selectedRow.current;
        const section: HTMLDetailsElement | null | undefined = row?.closest('details');
        if (section) {
            section.open = true;
        }
        row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [tab, selection, selectedRelation]);

    /** Shows the localized entity name, falling back to its stable identifier when necessary. */
    function name(key: string): string {
        return names.get(key) ?? key;
    }

    /** Renders a geometry item with selectable related constraints when shown in Geometry. */
    function geometryRow(key: string, showRelated: boolean): ReactElement | null {
        const item: Geometry | undefined = key === originId ? sketchOrigin : data[key];
        if (!item) {
            if (!arcPoint(data, key)) {
                return null;
            }
            const p: XY = pointPosition(data, key);
            return (
                <Row
                    key={key}
                    icon={geometryIcons.point}
                    name={name(key)}
                    detail={`${+p.x.toFixed(2)}, ${+p.y.toFixed(2)}`}
                    selected={selection.includes(key)}
                    select={(event: MouseEvent<HTMLButtonElement>): void =>
                        select(key, event.shiftKey || event.ctrlKey)
                    }
                    text={text}
                />
            );
        }
        const matches: readonly RuleEntry[] = showRelated ? (related.get(key) ?? []) : [];
        const detail: string =
            item.type === 'point'
                ? `${+item.x.toFixed(2)}, ${+item.y.toFixed(2)}`
                : item.type === 'line'
                  ? `${name(item.start)} → ${name(item.end)}`
                  : `R ${+item.radius.toFixed(2)}`;
        return (
            <Row
                key={key}
                icon={geometryIcons[item.type]}
                name={name(key)}
                detail={detail}
                selected={selection.includes(key)}
                select={(event: MouseEvent<HTMLButtonElement>): void => select(key, event.shiftKey || event.ctrlKey)}
                edit={item.type === 'point' ? undefined : (): void => showDimension(key)}
                text={text}
            >
                {matches.length > 0 && matches.map((entry: RuleEntry): ReactElement => ruleRow(entry, false))}
            </Row>
        );
    }

    /** Renders a relation with optional expansion to its exact geometric references. */
    function ruleRow([key, item]: RuleEntry, showReferences: boolean): ReactElement {
        const label: string = name(key);
        const refs: string = item.refs.map(name).join(' / ');
        const driving: boolean = 'formula' in item;
        const equation: string | undefined = !('formula' in item)
            ? undefined
            : typeof item.formula === 'string'
              ? `= ${item.formula}`
              : formatDimensionEquation(getExpression(doc.expressions, item.formula.expressionId), values);
        return (
            <Row
                key={key}
                icon={driving ? Ruler : Link2}
                name={label}
                detail={refs}
                equation={equation}
                selected={selection.includes(key)}
                buttonRef={showReferences && key === selectedRelation ? selectedRow : undefined}
                select={(event: MouseEvent<HTMLButtonElement>): void => select(key, event.shiftKey || event.ctrlKey)}
                edit={driving ? (): void => showDimension(key) : undefined}
                text={text}
                action={
                    showReferences && (
                        <IconAction
                            type="text"
                            size="small"
                            icon={Trash2}
                            label={formatText(text.sidebar.deleteEntity, { name: label })}
                            disabled={active}
                            onClick={(): void => discard([key])}
                        />
                    )
                }
            >
                {showReferences && item.refs.map((ref: string): ReactElement | null => geometryRow(ref, false))}
            </Row>
        );
    }

    /** Groups rows under an expandable heading with a visible count. */
    function section(key: string, label: string, rows: readonly ReactNode[]): ReactElement {
        return (
            <details key={key} open>
                <summary className="cursor-pointer bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700">
                    {label} <span className="float-right">{rows.length}</span>
                </summary>
                {rows}
            </details>
        );
    }

    const headings: Readonly<Record<GeometryType, string>> = {
        point: text.app.points,
        line: text.app.segments,
        circle: text.app.circles,
        arc: text.app.arcs,
    };
    const geometry: ReactElement = (
        <>
            {geometryRow(originId, true)}
            {groups.map((type: GeometryType): ReactElement =>
                section(
                    type,
                    headings[type],
                    entries
                        .filter(([, item]: GeometryEntry): boolean => item.type === type)
                        .map(([key]: GeometryEntry): ReactElement | null => geometryRow(key, true)),
                ),
            )}
            {!entries.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text.app.emptyGeometry} />}
        </>
    );
    const relations: ReactElement = (
        <>
            {section(
                'dimension',
                text.sidebar.dimensions,
                dimensions.map((entry: RuleEntry): ReactElement => ruleRow(entry, true)),
            )}
            {section(
                'persistent',
                text.sidebar.persistent,
                constraints.map((entry: RuleEntry): ReactElement => ruleRow(entry, true)),
            )}
            {!rules.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text.sidebar.noRelations} />}
        </>
    );
    return (
        <aside aria-label={text.sidebar.title} className="h-full overflow-auto bg-white">
            <Tabs
                size="small"
                activeKey={tab}
                onChange={(key: string): void => {
                    if (key === 'geometry' || key === 'relations' || key === 'issues') {
                        setTab(key);
                    }
                }}
                tabBarGutter={12}
                classNames={{ header: 'sticky top-0 z-10 bg-white px-2', content: 'pb-2' }}
                items={[
                    { key: 'geometry', label: text.sidebar.geometry, children: geometry },
                    { key: 'relations', label: text.sidebar.relations, children: relations },
                    {
                        key: 'issues',
                        label: (
                            <span>
                                {text.sidebar.issues}
                                {issue && (
                                    <span
                                        aria-hidden="true"
                                        className="ml-1 inline-block size-1.5 rounded-full bg-red-500"
                                    />
                                )}
                            </span>
                        ),
                        children: issue ? (
                            <Alert type="error" showIcon title={issue} className="mx-2 wrap-anywhere" />
                        ) : (
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text.sidebar.noIssues} />
                        ),
                    },
                ]}
            />
        </aside>
    );
}
