/** Renders the sketch and translates canvas interactions into command-layer operations. */
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Stage, Layer, Line, Circle, Rect, Text, Group, Path } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { Commands } from './commands';
import {
    arcParts,
    arcPoint,
    arcPointId,
    curve,
    distance,
    getExpression,
    originId,
    point,
    pointPosition,
    sketchGroups,
    type ArcPart,
    type Constraint,
    type Curve,
    type Dimension,
    type Geometries,
    type Geometry,
    type Sketch,
    type SketchGroup,
    type XY,
} from './document';
import type { Witnesses } from './dimensionGeometry';
import { dimensionLayout, dimensionPlacement, type DimensionLayout } from './dimensionLayout';
import {
    arcPlacement,
    draw,
    drawArc,
    fit,
    linePlacement,
    model,
    pick,
    project,
    snapPixels,
    type ArcMode,
    type ArcPlacement,
    type Pick,
    type Tool,
    type View,
} from './interaction';
import { SketchError, type Messages, type Notice } from './localization';
import { layoutRelationMarkers, relationBadgeSize, relationGlyphs, type RelationMarker } from './relationMarkers';

type Props = {
    cmd: Commands;
    tool: Tool;
    arcMode: ArcMode;
    selected: string[];
    setSelected: (ids: string[]) => void;
    report: (notice: Notice | null) => void;
    cancelOperation: () => void;
    fitToken: number;
    snap: boolean;
    showConstraints: boolean;
    showDimensions: boolean;
    text: Messages['canvas'];
    selectRelation: (key: string, multiple: boolean) => void;
    pickConstraintGeometry: ((key: string) => void) | null;
};
type Shape = { data: Geometries; id: string; view: View; active: boolean };
type DimensionShape = Shape & { item: Dimension; label: string; interactive: boolean };
type Renderer<T> = (props: T) => ReactElement | null;
type Press = { key: string; pointer: number; screen: XY; origin: XY };
type PanPress = { pointer: number; button: number; screen: XY; offset: XY; moved: boolean };
const dragThreshold: number = 3;
/** Converts a model bearing to a position on a screen-space circle. */
function atBearing(center: XY, radius: number, angle: number): XY {
    return { x: center.x + radius * Math.cos(angle), y: center.y - radius * Math.sin(angle) };
}

/** Builds the SVG path for a counterclockwise arc in model coordinates. */
function arcPath(center: XY, radius: number, startAngle: number, sweep: number): string {
    const a: XY = atBearing(center, radius, startAngle);
    const b: XY = atBearing(center, radius, startAngle + sweep);
    return `M ${a.x} ${a.y} A ${radius} ${radius} 0 ${sweep > Math.PI ? 1 : 0} 0 ${b.x} ${b.y}`;
}

const renderers: {
    line: Renderer<Shape>;
    point: Renderer<Shape>;
    curve: Renderer<Shape>;
    dimension: Renderer<DimensionShape>;
} = {
    /** Renders the segment joining two geometric endpoints. */
    line({ data, id, view, active }: Shape): ReactElement | null {
        const item = data[id];
        if (item.type !== 'line') {
            return null;
        }
        const a = project(point(data, item.start), view),
            b = project(point(data, item.end), view);
        return (
            <Line
                name={id}
                points={[a.x, a.y, b.x, b.y]}
                stroke={active ? '#e66d14' : '#087f78'}
                strokeWidth={active ? 3 : 2}
                hitStrokeWidth={12}
            />
        );
    },
    /** Renders a point and its larger pointer hit area. */
    point({ data, id, view, active }: Shape): ReactElement {
        return (
            <Circle
                name={id}
                {...project(pointPosition(data, id), view)}
                radius={active ? 6 : 4}
                fill={active ? '#e66d14' : '#0e9488'}
                stroke="white"
                strokeWidth={1}
                hitStrokeWidth={9}
            />
        );
    },
    /** Renders a selectable outline for a circle or its trimmed arc. */
    curve({ data, id, view, active }: Shape): ReactElement {
        const item: Curve = curve(data, id);
        const center: XY = project(point(data, item.center), view);
        const radius: number = item.radius * view.scale;
        const stroke: string = active ? '#e66d14' : '#087f78';
        return item.type === 'circle' ? (
            <Circle name={id} {...center} radius={radius} stroke={stroke} strokeWidth={2} hitStrokeWidth={12} />
        ) : (
            <Path
                name={id}
                data={arcPath(center, radius, item.startAngle, item.sweepAngle)}
                stroke={stroke}
                strokeWidth={2}
                hitStrokeWidth={12}
            />
        );
    },
    /** Renders the named grip and thin blue CAD-style dimension and extension lines. */
    dimension({ data, id, view, active, item, label, interactive }: DimensionShape): ReactElement {
        const color: string = active ? '#2348b6' : '#395dcc';
        const layout: DimensionLayout = dimensionLayout(data, item, view.scale);
        const { arc, arrows, guides, strokes, labelBearing, handle, origin }: DimensionLayout = layout;
        const upright: number = Math.cos(labelBearing) < -1e-8 ? labelBearing + Math.PI : labelBearing;
        const labelSide: number = arc ? labelBearing - Math.PI / 2 : upright + Math.PI / 2;
        const labelPosition: XY = atBearing(project(handle, view), 10, labelSide);
        const width: number = 9 * label.length + 4;

        /** Projects a witness or dimension stroke from model units to canvas pixels. */
        function pixels([a, b]: Witnesses): number[] {
            const start: XY = project(a, view);
            const end: XY = project(b, view);
            return [start.x, start.y, end.x, end.y];
        }

        return (
            <Group
                listening={interactive}
                onPointerEnter={(event: KonvaEventObject<PointerEvent>): void => {
                    event.target.getStage()!.container().style.cursor = 'move';
                }}
                onPointerLeave={(event: KonvaEventObject<PointerEvent>): void => {
                    event.target.getStage()!.container().style.cursor = '';
                }}
            >
                {guides.map((guide: Witnesses, index: number): ReactElement => (
                    <Line key={index} points={pixels(guide)} stroke={color} strokeWidth={0.75} listening={false} />
                ))}
                {strokes.map((stroke: Witnesses, index: number): ReactElement => (
                    <Line
                        key={index}
                        name={id}
                        points={pixels(stroke)}
                        stroke={color}
                        strokeWidth={1}
                        hitStrokeWidth={11}
                    />
                ))}
                {arc && (
                    <Path
                        name={id}
                        data={arcPath(project(origin, view), arc.radius * view.scale, arc.start, arc.sweep)}
                        stroke={color}
                        strokeWidth={1}
                        hitStrokeWidth={11}
                    />
                )}
                {arrows.map(({ tip, bearing }, index: number): ReactElement => (
                    <Line
                        key={index}
                        {...project(tip, view)}
                        rotation={(-bearing * 180) / Math.PI}
                        points={[0, 0, -7, -2, -7, 2]}
                        fill={color}
                        closed
                        listening={false}
                    />
                ))}
                <Text
                    name={id}
                    {...labelPosition}
                    offsetX={width / 2}
                    offsetY={7}
                    width={width}
                    align="center"
                    rotation={(-upright * 180) / Math.PI}
                    text={label}
                    fill={color}
                    fontSize={14}
                    fontFamily="monospace"
                />
            </Group>
        );
    },
};

/** Renders a fixed-size marker that selects a persistent relation, never its underlying geometry. */
function RelationBadge({ marker, active }: { marker: RelationMarker; active: boolean }): ReactElement {
    const { center, id, type }: RelationMarker = marker;
    const half: number = relationBadgeSize / 2;
    const color: string = active ? '#2348b6' : '#395dcc';
    return (
        <Group name="relation-badge" {...center}>
            <Rect
                name={id}
                x={-half}
                y={-half}
                width={relationBadgeSize}
                height={relationBadgeSize}
                fill={active ? '#dbeafe' : '#ffffff'}
                stroke={active ? color : '#a9bced'}
                strokeWidth={1}
                cornerRadius={4}
                onPointerEnter={(event: KonvaEventObject<PointerEvent>): void => {
                    event.target.getStage()!.container().style.cursor = 'pointer';
                }}
                onPointerLeave={(event: KonvaEventObject<PointerEvent>): void => {
                    event.target.getStage()!.container().style.cursor = '';
                }}
            />
            <Path
                x={-7}
                y={-7}
                scaleX={14 / 24}
                scaleY={14 / 24}
                data={relationGlyphs[type]}
                stroke={color}
                strokeWidth={2.2}
                lineCap="round"
                lineJoin="round"
                listening={false}
            />
        </Group>
    );
}

/** Displays geometry and reports interaction errors without storing translated strings. */
export function Canvas({
    cmd,
    tool,
    arcMode,
    selected,
    setSelected,
    report,
    cancelOperation,
    fitToken,
    snap,
    showConstraints,
    showDimensions,
    text,
    selectRelation,
    pickConstraintGeometry,
}: Props): ReactElement {
    const host = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 1, height: 1 });
    const [view, setView] = useState<View>({ x: 0, y: 0, scale: 3 });
    const [draftStart, setDraftStart]: [Pick | string | undefined, (value: Pick | string | undefined) => void] =
        useState<Pick | string>();
    const [second, setSecond]: [Pick | undefined, (value: Pick | undefined) => void] = useState<Pick>();
    const [cursor, setCursor] = useState<Pick>({ x: 0, y: 0 });
    const pan: React.RefObject<PanPress | null> = useRef<PanPress | null>(null);
    const press: React.RefObject<Press | null> = useRef<Press | null>(null);
    const doc: Sketch = cmd.doc;
    const data: Geometries = doc.geometries;
    const carried: Geometry | undefined = typeof draftStart === 'string' ? data[draftStart] : undefined;
    const first: Pick | undefined =
        typeof draftStart === 'string'
            ? carried?.type === 'point'
                ? { x: carried.x, y: carried.y, snap: draftStart }
                : undefined
            : draftStart;
    const geometry: [string, Geometry][] = Object.entries(data);
    const markers: RelationMarker[] = useMemo(
        (): RelationMarker[] => (showConstraints ? layoutRelationMarkers(data, doc.constraints, view, size) : []),
        [data, doc.constraints, showConstraints, size, view],
    );
    const inspectAnnotations: boolean = tool === 'select' && !pickConstraintGeometry;
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) =>
            setSize({ width: entry.contentRect.width, height: entry.contentRect.height }),
        );
        observer.observe(host.current!);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        setView(fit(cmd.doc.geometries, size.width, size.height));
    }, [size, fitToken, cmd]);
    useEffect(() => {
        setDraftStart(undefined);
        setSecond(undefined);
    }, [tool, arcMode, fitToken]);
    useEffect(() => {
        function finish(cancel: boolean): void {
            press.current = null;
            pan.current = null;
            try {
                cmd.end(cancel);
            } catch (error: unknown) {
                report({ kind: 'constrained', error });
            }
        }
        function stop(e: PointerEvent): void {
            if (e.button === 0 && press.current?.pointer === e.pointerId) {
                finish(false);
            }
            if (pan.current?.pointer === e.pointerId && pan.current.button === e.button) {
                pan.current = null;
            }
        }
        function blur(): void {
            finish(true);
        }
        function cancel(e: KeyboardEvent): void {
            if (e.key === 'Escape') {
                setDraftStart(undefined);
                setSecond(undefined);
                finish(true);
                report(null);
            }
        }
        window.addEventListener('pointerup', stop);
        window.addEventListener('blur', blur);
        window.addEventListener('keydown', cancel);
        return () => {
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('blur', blur);
            window.removeEventListener('keydown', cancel);
        };
    }, [cmd, report]);
    const grid = view.scale * 10 ** Math.ceil(Math.log10(14 / view.scale));
    const start: XY | undefined = first && project(first, view);
    const end: XY = project(tool === 'line' && first ? linePlacement(first, cursor).end : cursor, view);
    const snapped: XY | undefined = cmd.snapPoint ? project(pointPosition(data, cmd.snapPoint), view) : undefined;
    const threePoint: boolean = tool === 'arc' && arcMode === 'threePoint';
    const arcPreview: ArcPlacement | null =
        tool === 'arc' && first && second ? arcPlacement(arcMode, first, second, cursor) : null;
    const curveHint: string =
        tool === 'circle'
            ? first
                ? text.circleEdge
                : text.circleCenter
            : threePoint
              ? first
                  ? second
                      ? text.arcThrough
                      : text.arcSecondEndpoint
                  : text.arcFirstEndpoint
              : tool === 'arc'
                ? first
                    ? second
                        ? text.arcEnd
                        : text.arcStart
                    : text.arcCenter
                : '';
    const marked: Set<string> = new Set(selected);
    for (const key of selected) {
        const item: Constraint | Dimension | undefined = doc.constraints[key] ?? doc.dimensions[key];
        if (item) {
            for (const ref of item.refs) {
                marked.add(ref);
            }
        }
    }
    const originColor: string = marked.has(originId) ? '#e66d14' : '#2348b6';
    return (
        <div
            className="canvas h-full"
            ref={host}
            style={{
                backgroundPosition: `${view.x}px ${view.y}px`,
                backgroundSize: `${grid}px ${grid}px`,
                cursor: tool === 'select' ? 'default' : 'crosshair',
            }}
        >
            <Stage
                {...size}
                onContextMenu={(e) => e.evt.preventDefault()}
                onWheel={(e) => {
                    e.evt.preventDefault();
                    const pos = e.target.getStage()!.getPointerPosition()!;
                    const p = model(pos, view),
                        scale = Math.min(80, Math.max(0.03, view.scale * (e.evt.deltaY > 0 ? 0.85 : 1 / 0.85)));
                    setView({ scale, x: pos.x - p.x * scale, y: pos.y + p.y * scale });
                }}
                onPointerDown={(e) => {
                    const pos = e.target.getStage()!.getPointerPosition()!;
                    if (pan.current || press.current) {
                        return;
                    }
                    if (e.evt.button !== 0) {
                        if (e.evt.button !== 1 && e.evt.button !== 2) {
                            return;
                        }
                        pan.current = {
                            pointer: e.evt.pointerId,
                            button: e.evt.button,
                            screen: pos,
                            offset: { x: pos.x - view.x, y: pos.y - view.y },
                            moved: false,
                        };
                        if (e.evt.target instanceof Element) {
                            e.evt.target.setPointerCapture(e.evt.pointerId);
                        }
                        return;
                    }
                    if (pickConstraintGeometry) {
                        pickConstraintGeometry(e.target.name());
                        return;
                    }
                    if (tool !== 'select') {
                        const p = pick(data, pos, view, snap);
                        if (!first && tool !== 'point') {
                            setDraftStart(p);
                            setCursor(p);
                            return;
                        }
                        try {
                            const a: Pick = first ?? p;
                            if (tool === 'arc') {
                                if (!second) {
                                    if (distance(a, p) < 1e-6) {
                                        throw new SketchError(threePoint ? 'invalidThreePointArc' : 'invalidRadius');
                                    }
                                    setSecond(p);
                                    setCursor(p);
                                    report(null);
                                    return;
                                }
                                cmd.execute((d: Sketch): void => drawArc(d, arcMode, a, second, p));
                            } else if (tool === 'line') {
                                const endpoint: string = cmd.addLine(a, p);
                                setDraftStart(endpoint);
                                setCursor(point(cmd.doc.geometries, endpoint));
                                report(null);
                                return;
                            } else {
                                cmd.execute((d: Sketch): void => draw(d, tool, a, p));
                            }
                            setDraftStart(undefined);
                            setSecond(undefined);
                            report(null);
                        } catch (error: unknown) {
                            report({ kind: 'error', error });
                        }
                        return;
                    }
                    const key = e.target.name();
                    if (!key) {
                        setSelected([]);
                        return;
                    }
                    if (Object.hasOwn(doc.constraints, key)) {
                        selectRelation(key, e.evt.shiftKey);
                        return;
                    }
                    if (e.evt.shiftKey) {
                        setSelected(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);
                    } else {
                        setSelected([key]);
                        if (doc.dimensions[key] || data[key] || arcPoint(data, key)) {
                            press.current = { key, pointer: e.evt.pointerId, screen: pos, origin: model(pos, view) };
                            if (e.evt.target instanceof Element) {
                                e.evt.target.setPointerCapture(e.evt.pointerId);
                            }
                        }
                    }
                }}
                onPointerUp={(e: KonvaEventObject<PointerEvent>): void => {
                    const held: PanPress | null = pan.current;
                    if (!held || held.pointer !== e.evt.pointerId || held.button !== e.evt.button) {
                        return;
                    }
                    pan.current = null;
                    const pos: XY = e.target.getStage()!.getPointerPosition()!;
                    if (held.button !== 2 || held.moved || distance(held.screen, pos) >= dragThreshold) {
                        return;
                    }
                    setDraftStart(undefined);
                    setSecond(undefined);
                    if (tool === 'line' && first) {
                        report(null);
                    } else {
                        cancelOperation();
                    }
                }}
                onPointerMove={(e: KonvaEventObject<PointerEvent>): void => {
                    const pos = e.target.getStage()!.getPointerPosition()!;
                    const panning: PanPress | null = pan.current;
                    if (panning) {
                        if (panning.pointer !== e.evt.pointerId) {
                            return;
                        }
                        if (panning.moved || distance(pos, panning.screen) >= dragThreshold) {
                            panning.moved = true;
                            setView({ ...view, x: pos.x - panning.offset.x, y: pos.y - panning.offset.y });
                        }
                        return;
                    }
                    setCursor(pick(data, pos, view, snap && tool !== 'select'));
                    const held: Press | null = press.current;
                    if (!held || held.pointer !== e.evt.pointerId) {
                        return;
                    }
                    try {
                        if (!cmd.active) {
                            if (distance(pos, held.screen) < dragThreshold) {
                                return;
                            }
                            const item: Dimension | undefined = doc.dimensions[held.key];
                            if (item) {
                                cmd.beginDimension(
                                    held.key,
                                    dimensionPlacement(dimensionLayout(data, item, view.scale)),
                                    held.origin,
                                );
                            } else {
                                cmd.begin(held.key, held.origin);
                            }
                        }
                        report(
                            cmd.move(model(pos, view), snap ? snapPixels / view.scale : undefined)
                                ? null
                                : { kind: 'constrained' },
                        );
                    } catch (error: unknown) {
                        report({ kind: 'constrained', error });
                    }
                }}
                onPointerCancel={(): void => {
                    press.current = null;
                    pan.current = null;
                    cmd.end(true);
                }}
            >
                <Layer>
                    <Line points={[0, view.y, size.width, view.y]} stroke="#e8b7b5" listening={false} />
                    <Line points={[view.x, 0, view.x, size.height]} stroke="#a9c6e8" listening={false} />
                    <Text x={view.x + 9} y={view.y + 6} text="0" fill="#8092a9" listening={false} />
                    {geometry.map(([key, item]: [string, Geometry]): ReactElement | null =>
                        item.type === 'line' ? (
                            <renderers.line key={key} id={key} data={data} view={view} active={marked.has(key)} />
                        ) : null,
                    )}
                    {geometry.map(([key, item]: [string, Geometry]): ReactElement | null =>
                        item.type === 'circle' || item.type === 'arc' ? (
                            <renderers.curve key={key} id={key} data={data} view={view} active={marked.has(key)} />
                        ) : null,
                    )}
                    {showDimensions &&
                        Object.entries(doc.dimensions).map(([key, item]: [string, Dimension]): ReactElement => (
                            <renderers.dimension
                                key={key}
                                id={key}
                                item={item}
                                data={data}
                                view={view}
                                active={marked.has(key)}
                                label={
                                    typeof item.formula === 'string'
                                        ? item.formula
                                        : getExpression(doc.expressions, item.formula.expressionId).name
                                }
                                interactive={inspectAnnotations}
                            />
                        ))}
                    <Circle
                        name={originId}
                        x={view.x}
                        y={view.y}
                        radius={6}
                        fill="white"
                        stroke={originColor}
                        strokeWidth={1.5}
                        hitStrokeWidth={8}
                    />
                    <Circle x={view.x} y={view.y} radius={2} fill={originColor} listening={false} />
                    {tool === 'select' &&
                        geometry.flatMap(([key, item]: [string, Geometry]): ReactElement[] =>
                            item.type === 'arc'
                                ? arcParts.map((part: ArcPart): ReactElement => {
                                      const ref: string = arcPointId(key, part);
                                      return (
                                          <renderers.point
                                              key={ref}
                                              id={ref}
                                              data={data}
                                              view={view}
                                              active={marked.has(ref)}
                                          />
                                      );
                                  })
                                : [],
                        )}
                    {geometry.map(([key, item]: [string, Geometry]): ReactElement | null =>
                        item.type === 'point' ? (
                            <renderers.point key={key} id={key} data={data} view={view} active={marked.has(key)} />
                        ) : null,
                    )}
                    {start && tool === 'rectangle' && (
                        <Rect
                            x={start.x}
                            y={start.y}
                            width={end.x - start.x}
                            height={end.y - start.y}
                            stroke="#3866e3"
                            dash={[5, 4]}
                            listening={false}
                        />
                    )}
                    {start && (tool === 'line' || (threePoint && !second)) && (
                        <Line
                            points={[start.x, start.y, end.x, end.y]}
                            stroke="#3866e3"
                            dash={[5, 4]}
                            listening={false}
                        />
                    )}
                    {start && (tool === 'circle' || (tool === 'arc' && arcMode === 'center' && !second)) && (
                        <Circle
                            {...start}
                            radius={distance(start, end)}
                            stroke="#3866e3"
                            dash={[5, 4]}
                            listening={false}
                        />
                    )}
                    {arcPreview && (
                        <Path
                            data={arcPath(
                                project(arcPreview.center, view),
                                arcPreview.radius * view.scale,
                                arcPreview.startAngle,
                                arcPreview.sweepAngle,
                            )}
                            stroke="#3866e3"
                            dash={[5, 4]}
                            listening={false}
                        />
                    )}
                    {threePoint && start && <Circle {...start} radius={4} fill="#3866e3" listening={false} />}
                    {threePoint && second && (
                        <Circle {...project(second, view)} radius={4} fill="#3866e3" listening={false} />
                    )}
                    {cursor.snap && <Circle {...end} radius={8} stroke="#e66d14" listening={false} />}
                    {snapped && <Circle {...snapped} radius={8} stroke="#e66d14" listening={false} />}
                </Layer>
                {showConstraints && (
                    <Layer listening={inspectAnnotations}>
                        {markers.map((marker: RelationMarker): ReactElement => (
                            <RelationBadge key={marker.id} marker={marker} active={marked.has(marker.id)} />
                        ))}
                    </Layer>
                )}
            </Stage>
            {curveHint ? (
                <div className="hint">{curveHint}</div>
            ) : (
                !first &&
                sketchGroups.every((group: SketchGroup): boolean => Object.keys(doc[group]).length === 0) && (
                    <div className="hint">{text.hint}</div>
                )
            )}
            <div className="coords">
                X {cursor.x.toFixed(1)}　Y {cursor.y.toFixed(1)}　·　{Math.round((view.scale / 3) * 100)}%
            </div>
        </div>
    );
}
