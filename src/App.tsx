/** Composes the localized editor UI without changing the underlying sketch state. */
import {
    useCallback,
    useEffect,
    useRef,
    useState,
    useSyncExternalStore,
    type ChangeEvent,
    type ReactElement,
} from 'react';
import { Button, ConfigProvider, Popconfirm, Select, Splitter, Tooltip } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import { createStore as createAtomStore, useAtom } from 'jotai';
import groupBy from 'lodash/groupBy.js';
import { ChevronLeft, ChevronRight, FilePlus2, FolderOpen, Save } from 'lucide-react';
import { useStore } from 'zustand';
import type { Commands } from './commands';
import {
    acceptsDimension,
    acceptsRelation,
    arcParts,
    arcPoint,
    arcPointId,
    dimensionRules,
    empty,
    originId,
    relationRules,
    sketchGroups,
    type Dimension,
    type DimensionType,
    type Geometries,
    type Geometry,
    type Relation,
    type Sketch,
    type SketchGroup,
    type SketchItem,
} from './document';
import { remove, type ArcMode, type Tool } from './interaction';
import { Canvas } from './Canvas';
import { Dialogs, DimensionTools, GeometryTools, type Panel, type PanelState } from './dialog';
import { createEditorStore, panelAtom, type EditorState } from './editorState';
import { EditorToolbar, IconAction } from './EditorToolbar';
import { SketchSidebar, type SidebarTab } from './SketchSidebar';
import {
    defaultLanguage,
    formatNotice,
    formatText,
    messages,
    type Language,
    type Messages,
    type Notice,
} from './localization';
import version from './version';

type Entry = [string, SketchItem];
type NoticeState = [Notice | null, (value: Notice | null) => void];
const antdLocales: Readonly<Record<Language, typeof enUS>> = { 'en-US': enUS, 'zh-CN': zhCN };
const languageOptions: { value: Language; label: string }[] = [
    { value: 'en-US', label: messages['en-US'].languageName },
    { value: 'zh-CN', label: messages['zh-CN'].languageName },
];

/** Renders the editor and applies the same language to its text and Ant Design controls. */
export function App({ cmd }: { cmd: Commands }): ReactElement {
    useSyncExternalStore(cmd.subscribe, () => cmd.revision);
    const [language, setLanguage]: [Language, (value: Language) => void] = useState<Language>(defaultLanguage);
    const text: Messages = messages[language];
    const [editorStore] = useState(createEditorStore);
    const [atoms] = useState(createAtomStore);
    const {
        tool,
        setTool,
        selected,
        setSelected,
        snap,
        setSnap,
        showConstraints,
        showDimensions,
        setShowConstraints,
        setShowDimensions,
    }: EditorState = useStore(editorStore);
    const [sidebarTab, setSidebarTab]: [SidebarTab, (tab: SidebarTab) => void] = useState<SidebarTab>('geometry');
    const [notice, setNotice]: NoticeState = useState<Notice | null>(null);
    const [issue, setIssue]: NoticeState = useState<Notice | null>(null);
    const message: string = formatNotice(notice, text);
    const report: (value: Notice | null) => void = useCallback((value: Notice | null): void => {
        setNotice(value);
        if (value) {
            setIssue(value);
        }
    }, []);
    const [fitToken, fit] = useState(0);
    const [activePanel, setPanel]: [PanelState | undefined, (value: PanelState | undefined) => void] = useAtom(
        panelAtom,
        { store: atoms },
    );
    const [arcMode, setArcMode]: [ArcMode, (value: ArcMode) => void] = useState<ArcMode>('threePoint');
    const fileInput = useRef<HTMLInputElement>(null);
    const constraintHost: React.RefObject<HTMLDivElement | null> = useRef<HTMLDivElement>(null);
    const doc: Sketch = cmd.doc;
    const data: Geometries = doc.geometries;
    const entries: Entry[] = sketchGroups.flatMap((group: SketchGroup): Entry[] => Object.entries(doc[group]));
    const panel: Panel | undefined = activePanel?.kind;
    const relation: Relation | undefined = activePanel?.kind === 'geometry' ? activePanel.type : undefined;
    const dimension: DimensionType | undefined = activePanel?.kind === 'dimension' ? activePanel.type : undefined;
    const pickingConstraint: boolean = relation !== undefined || dimension !== undefined;
    const names: Map<string, string> = new Map([[originId, text.canvas.origin]]);
    const groups: Record<string, Entry[]> = groupBy(entries, ([, item]: Entry): string => item.type);
    for (const group of Object.values(groups)) {
        group.forEach(([key, item]: Entry, i: number): void => {
            const name: string = `${text.entities[item.type]} ${i + 1}`;
            names.set(key, name);
            if (item.type === 'arc') {
                for (const part of arcParts) {
                    names.set(arcPointId(key, part), `${name} · ${text.canvas.arcPoints[part]}`);
                }
            }
        });
    }
    const selection: string[] = selected.filter((key: string): boolean => names.has(key));
    const deletable: string[] = selection.filter((key: string): boolean => key !== originId && !arcPoint(data, key));
    useEffect(
        (): (() => void) =>
            cmd.subscribe((source, ids: string[]): void => {
                if (
                    source === 'open' ||
                    source === 'undo' ||
                    source === 'redo' ||
                    (source === 'commit' && ids.length)
                ) {
                    setIssue(null);
                }
            }),
        [cmd],
    );

    /** Switches relation types while keeping the ordered, compatible selection. */
    function chooseRelation(type: Relation): void {
        show({ kind: 'geometry', type });
        setSelected(
            selection
                .filter((key: string): boolean => acceptsRelation(data, type, key))
                .slice(0, relationRules[type].max),
        );
    }

    /** Keeps compatible dimension selections in pick order up to that tool's limit. */
    function dimensionSelection(type: DimensionType, refs: readonly string[]): string[] {
        const rule: (typeof dimensionRules)[DimensionType] = dimensionRules[type];
        return refs.filter((key: string): boolean => acceptsDimension(data, type, key)).slice(0, rule.max);
    }

    /** Switches dimension mode without carrying over incompatible targets. */
    function chooseDimension(type: DimensionType): void {
        const existing: Dimension | undefined = selection.length === 1 ? doc.dimensions[selection[0]] : undefined;
        show({ kind: 'dimension', type });
        setSelected(existing?.type === type ? [...existing.refs] : dimensionSelection(type, selection));
    }

    /** Adds a compatible object by click; selected tags can be removed in either constraint dialog. */
    function pickConstraintGeometry(key: string): void {
        if (selection.includes(key)) {
            return;
        }
        if (dimension !== undefined) {
            const next: string[] = dimensionSelection(dimension, [...selection, key]);
            if (next.includes(key)) {
                setSelected(next);
            }
        } else if (
            relation !== undefined &&
            acceptsRelation(data, relation, key) &&
            selection.length < (relationRules[relation].max ?? Infinity)
        ) {
            setSelected([...selection, key]);
        }
    }

    /** Selects a sidebar row with the same mode as the canvas. */
    function select(key: string, multiple: boolean): void {
        if (pickingConstraint) {
            pickConstraintGeometry(key);
            return;
        }
        setTool('select');
        if (!multiple) {
            setSelected([key]);
            return;
        }
        setSelected(
            selection.includes(key) ? selection.filter((id: string): boolean => id !== key) : [...selection, key],
        );
    }

    /** Reveals the persistent relation selected from a canvas badge. */
    function selectRelation(key: string, multiple: boolean): void {
        select(key, multiple);
        setSidebarTab('relations');
    }

    /** Applies a panel or type strip and resets the drawing tool and status. */
    function show(next?: PanelState): void {
        setPanel(next);
        report(null);
        setTool('select');
    }
    /** Opens only the type strip until an icon is chosen. */
    function togglePanel(kind: Panel): void {
        show(panel === kind ? undefined : { kind });
    }
    /** Closes the floating editor without hiding its type strip. */
    function closeDialog(): void {
        show(panel === 'geometry' || panel === 'dimension' ? { kind: panel } : undefined);
    }
    /** Opens the correct dimension type directly from a sidebar row. */
    function showDimension(key: string): void {
        if (panel === 'geometry' || cmd.active) {
            return;
        }
        const existing: Dimension | undefined = doc.dimensions[key];
        const geometry: Geometry | undefined = data[key];
        const type: DimensionType = existing?.type ?? (geometry?.type === 'line' ? 'length' : 'radius');
        show({ kind: 'dimension', type, source: key });
        setSelected(existing ? [...existing.refs] : dimensionSelection(type, [key]));
    }
    /** Activates a drawing tool and clears any open panel or previous selection. */
    function selectTool(next: Tool): void {
        show();
        setTool(next);
        setSelected([]);
    }
    /** Runs a command and records a localizable failure without closing its editor. */
    function run(action: () => void): boolean {
        try {
            action();
            report(null);
            return true;
        } catch (error: unknown) {
            report({ kind: 'error', error });
            return false;
        }
    }
    /** Applies a standard edit through the command layer. */
    function execute(change: (d: Sketch) => void): boolean {
        return run((): void => cmd.execute(change));
    }
    /** After applying an annotation, returns to its type strip with a fresh selection. */
    function applyAnnotation(action: () => void): void {
        if (run(action)) {
            closeDialog();
            setSelected([]);
        }
    }
    /** Applies a relation batch through the command layer. */
    function addRelation(type: Relation, refs: readonly string[]): void {
        applyAnnotation((): void => cmd.addRelation(type, refs));
    }
    /** Applies a dimension formula through the command layer. */
    function setDimension(type: DimensionType, refs: readonly string[], formula: string): void {
        applyAnnotation((): void => cmd.setDimension(type, refs, formula));
    }
    /** Deletes selected records and their dependent relations, then updates the selection. */
    function discard(keys: string[]): void {
        if (execute((d: Sketch): void => remove(d, keys))) {
            setSelected(selection.filter((key: string): boolean => !keys.includes(key)));
        }
    }
    /** Replaces the sketch only after the command layer accepts the imported JSON. */
    function open(json: string): void {
        try {
            cmd.open(json);
            setSelected([]);
            show();
            fit((n) => n + 1);
        } catch (error: unknown) {
            report({ kind: 'error', error });
        }
    }
    function save() {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([cmd.save()], { type: 'application/json' }));
        link.download = 'sketch.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
    useEffect((): void => {
        document.documentElement.lang = language;
        document.title = text.app.title;
    }, [language, text.app.title]);
    useEffect(() => {
        function key(e: KeyboardEvent) {
            if (e.target instanceof HTMLInputElement || panel === 'expressions' || pickingConstraint) {
                return;
            }
            if (e.key === 'Escape') {
                show();
                setSelected([]);
                return;
            }
            if (cmd.active) {
                return;
            }
            if (e.ctrlKey || e.metaKey) {
                if (e.key.toLowerCase() === 'z') {
                    e.preventDefault();
                    if (e.shiftKey) {
                        cmd.redo();
                    } else {
                        cmd.undo();
                    }
                }
                if (e.key.toLowerCase() === 'y') {
                    e.preventDefault();
                    cmd.redo();
                }
            } else if (e.key === 'Delete' && deletable.length) {
                discard(deletable);
            }
        }
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    });
    return (
        <ConfigProvider locale={antdLocales[language]} theme={{ token: { colorPrimary: '#215ecb', borderRadius: 6 } }}>
            <main className="grid h-dvh grid-rows-[auto_auto_minmax(0,1fr)_auto] overflow-hidden">
                <header className="flex flex-wrap items-center gap-2 bg-[#142942] px-4 py-2 text-white">
                    <Tooltip title={text.app.subtitle}>
                        <strong className="mr-2 tracking-widest">◇ SKETCH</strong>
                    </Tooltip>
                    <div className="flex-1" />
                    <Tooltip title={text.app.new}>
                        <span className="inline-flex">
                            <Popconfirm
                                title={text.app.clearSketch}
                                onConfirm={(): void => open(JSON.stringify(empty()))}
                                disabled={!entries.length}
                            >
                                <Button
                                    ghost
                                    disabled={cmd.active || !entries.length}
                                    aria-label={text.app.new}
                                    icon={<FilePlus2 size={18} aria-hidden="true" />}
                                />
                            </Popconfirm>
                        </span>
                    </Tooltip>
                    <IconAction
                        ghost
                        icon={FolderOpen}
                        label={text.app.open}
                        disabled={cmd.active}
                        onClick={(): void => fileInput.current?.click()}
                    />
                    <input
                        ref={fileInput}
                        hidden
                        type="file"
                        accept=".json"
                        onChange={async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
                            const file: File | undefined = e.target.files?.[0];
                            e.target.value = '';
                            if (file) {
                                try {
                                    open(await file.text());
                                } catch (error: unknown) {
                                    report({ kind: 'error', error });
                                }
                            }
                        }}
                    />
                    <div className="flex shrink-0 items-center gap-2">
                        <IconAction
                            type="primary"
                            icon={Save}
                            label={text.app.save}
                            disabled={cmd.active}
                            onClick={save}
                        />
                        <Select<Language>
                            aria-label={text.app.language}
                            className="min-w-24"
                            options={languageOptions}
                            value={language}
                            onChange={setLanguage}
                        />
                    </div>
                </header>
                <EditorToolbar
                    {...{ cmd, tool, arcMode, selectTool, panel, snap, text, showConstraints, showDimensions }}
                    show={togglePanel}
                    selectArcMode={(mode: ArcMode): void => {
                        setArcMode(mode);
                        selectTool('arc');
                    }}
                    canDelete={deletable.length > 0}
                    discard={(): void => discard(deletable)}
                    toggleSnap={(): void => setSnap(!snap)}
                    toggleConstraints={(): void => setShowConstraints(!showConstraints)}
                    toggleDimensions={(): void => setShowDimensions(!showDimensions)}
                    fit={(): void => fit((n: number): number => n + 1)}
                />
                <Splitter
                    className="min-h-0 overflow-hidden"
                    collapsible={{
                        icon: {
                            start: (
                                <Tooltip title={text.sidebar.collapse} aria-label={text.sidebar.collapse}>
                                    <ChevronLeft size={16} />
                                </Tooltip>
                            ),
                            end: (
                                <Tooltip title={text.sidebar.expand} aria-label={text.sidebar.expand}>
                                    <ChevronRight size={16} />
                                </Tooltip>
                            ),
                        },
                    }}
                >
                    <Splitter.Panel
                        defaultSize={246}
                        min={208}
                        max="70%"
                        collapsible={{ end: true, showCollapsibleIcon: true }}
                    >
                        <SketchSidebar
                            {...{ doc, names, select, discard, active: cmd.active, text, showDimension }}
                            selection={selected}
                            tab={sidebarTab}
                            setTab={setSidebarTab}
                            values={cmd.info.values}
                            issue={formatNotice(issue, text)}
                        />
                    </Splitter.Panel>
                    <Splitter.Panel className="overflow-hidden!">
                        <div className="relative h-full min-w-0">
                            <Canvas
                                {...{
                                    cmd,
                                    tool,
                                    arcMode,
                                    selected: selection,
                                    setSelected,
                                    report,
                                    fitToken,
                                    snap,
                                    showConstraints,
                                    showDimensions,
                                    selectRelation,
                                }}
                                text={text.canvas}
                                cancelOperation={(): void => {
                                    if (tool !== 'select' || activePanel) {
                                        selectTool('select');
                                    }
                                }}
                                pickConstraintGeometry={pickingConstraint ? pickConstraintGeometry : null}
                            />
                            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col">
                                {(panel === 'geometry' || panel === 'dimension') && (
                                    <div
                                        role="group"
                                        aria-label={
                                            panel === 'geometry'
                                                ? text.geometry.constraintSection
                                                : text.dimension.typeSection
                                        }
                                        className="pointer-events-auto flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-200 bg-white/80 px-2 py-1 [&>span]:shrink-0"
                                    >
                                        {panel === 'geometry' ? (
                                            <GeometryTools {...{ relation, chooseRelation, text }} />
                                        ) : (
                                            <DimensionTools {...{ dimension, chooseDimension, text }} />
                                        )}
                                    </div>
                                )}
                                <div ref={constraintHost} className="relative min-h-0 flex-1" />
                            </div>
                        </div>
                    </Splitter.Panel>
                </Splitter>
                <footer className="flex items-center gap-4 border-t border-slate-200 px-3 py-2 text-xs text-slate-500">
                    <strong className="shrink-0 text-teal-700">
                        {formatText(cmd.info.dof === 1 ? text.app.dofOne : text.app.dofOther, { count: cmd.info.dof })}
                    </strong>
                    <span role="status" className={message ? 'truncate text-red-700' : 'truncate'}>
                        {message ||
                            (pickingConstraint
                                ? text.geometry.pickHint
                                : `${text.tools[tool]} · ${tool === 'line' ? text.app.lineControls : text.app.controls}`)}
                    </span>
                    <span className="ml-auto shrink-0">build:{version[0]} / mm</span>
                </footer>
                {activePanel && (
                    <Dialogs
                        key={activePanel.kind}
                        panel={activePanel}
                        {...{
                            cmd,
                            names,
                            selection,
                            setSelected,
                            execute,
                            discard,
                            message,
                            text,
                            addRelation,
                            setDimension,
                        }}
                        container={constraintHost.current}
                        close={closeDialog}
                    />
                )}
            </main>
        </ConfigProvider>
    );
}
