/** Translates a grab into temporary PlaneGCS rules and checks its intended motion. */
import type { SketchPrimitive } from '@salusoft89/planegcs';
import {
    arcPoint,
    arcPointId,
    ccwSweep,
    curve,
    distance,
    fullTurn,
    originId,
    point,
    pointPosition,
    pointRefs,
    type Arc,
    type ArcPoint,
    type Constraint,
    type Curve,
    type Geometries,
    type Geometry,
    type Sketch,
    type XY,
} from './document';
import { SketchError } from './localization';

type Grab = { origin: XY };
type CurveGrab = { key: string; shape: Curve; center: XY };
export type Drag =
    | (Grab & { kind: 'point'; key: string; start: XY })
    | (Grab & { kind: 'line'; start: string; end: string; a: XY; b: XY })
    | (Grab & CurveGrab & { kind: 'moveCurve' | 'radius' })
    | (Grab & CurveGrab & { kind: 'arcEnd'; ref: string; other: string; start: XY; opposite: XY });

export type DragFrame = {
    locks?: readonly SketchPrimitive[];
    goals: readonly SketchPrimitive[];
    seed?: { key: string; arc: Arc; center: XY };
    preserved?: (data: Geometries) => boolean;
    reached: (data: Geometries) => boolean;
};

const shapeTolerance: number = 1e-6;
const pointerTolerance: number = 1e-5;

/** Captures the initial geometry and the actual pointer offset for a hit. */
export function grab(data: Geometries, key: string, origin?: XY): Drag {
    const sub: ArcPoint | undefined = arcPoint(data, key);
    if (sub) {
        const shape: Curve = curve(data, sub.id);
        const center: XY = point(data, shape.center);
        const start: XY = pointPosition(data, key);
        if (sub.part === 'mid') {
            return { kind: 'radius', key: sub.id, shape, center, origin: origin ?? start };
        }
        const other: string = arcPointId(sub.id, sub.part === 'start' ? 'end' : 'start');
        return {
            kind: 'arcEnd',
            key: sub.id,
            shape,
            center,
            ref: key,
            other,
            start,
            opposite: pointPosition(data, other),
            origin: origin ?? start,
        };
    }
    const item: Geometry | undefined = data[key];
    if (item?.type === 'line') {
        const a: XY = point(data, item.start);
        return { kind: 'line', start: item.start, end: item.end, a, b: point(data, item.end), origin: origin ?? a };
    }
    if (item?.type === 'arc' || item?.type === 'circle') {
        const center: XY = point(data, item.center);
        return {
            kind: item.type === 'arc' ? 'moveCurve' : 'radius',
            key,
            shape: item,
            center,
            origin: origin ?? (item.type === 'arc' ? center : { x: center.x + item.radius, y: center.y }),
        };
    }
    const start: XY = point(data, key);
    for (const [owner, shape] of Object.entries(data)) {
        if ((shape.type === 'arc' || shape.type === 'circle') && shape.center === key) {
            return { kind: 'moveCurve', key: owner, shape, center: start, origin: origin ?? start };
        }
    }
    return { kind: 'point', key, start, origin: origin ?? start };
}

/** Returns the point eligible for a coincidence drop, never an entire moved shape. */
export function dropPoint(drag: Drag): string | undefined {
    if (drag.kind === 'point') {
        return drag.key;
    }
    if (drag.kind === 'arcEnd') {
        return drag.ref;
    }
}

/** Picks another point within the model-space hit tolerance, excluding the moving coincidence group. */
export function dragSnap(doc: Sketch, drag: Drag, pos: XY, tolerance: number): string | undefined {
    if (drag.kind !== 'point' && drag.kind !== 'arcEnd') {
        return;
    }
    const ref: string = drag.kind === 'point' ? drag.key : drag.ref;
    const data: Geometries = doc.geometries;
    const target: XY = desired(drag, pos, drag.start);
    const joined: Set<string> = new Set([ref]);
    const links: string[][] = Object.values(doc.constraints)
        .filter((item: Constraint): boolean => item.type === 'coincident')
        .map((item: Constraint): string[] => item.refs);
    for (const key of joined) {
        for (const [a, b] of links) {
            if (a === key) {
                joined.add(b);
            }
            if (b === key) {
                joined.add(a);
            }
        }
    }
    const excluded: Set<string> = new Set(joined);
    for (const [key, item] of Object.entries(data)) {
        if (item.type === 'line' && (joined.has(item.start) || joined.has(item.end))) {
            excluded.add(item.start);
            excluded.add(item.end);
        } else if (item.type === 'arc') {
            const points: string[] = [
                item.center,
                arcPointId(key, 'start'),
                arcPointId(key, 'end'),
                arcPointId(key, 'mid'),
            ];
            if (points.some((p: string): boolean => joined.has(p))) {
                for (const p of points) {
                    excluded.add(p);
                }
            }
        }
    }
    let best: string | undefined;
    let nearest: number = tolerance;
    for (const key of [...pointRefs(data, true), originId]) {
        if (excluded.has(key)) {
            continue;
        }
        const d: number = distance(target, pointPosition(data, key));
        if (d < nearest) {
            nearest = d;
            best = key;
        }
    }
    return best;
}

/** Applies pointer motion relative to the original grab, without jumping to the stroke center. */
function desired(drag: Grab, pos: XY, base: XY): XY {
    return { x: base.x + (pos.x - drag.origin.x), y: base.y + (pos.y - drag.origin.y) };
}

/** Creates an auxiliary mouse point and a lower-priority coincidence goal. */
function movePoint(key: string, pos: XY): SketchPrimitive[] {
    const mouse: string = `$mouse-${key}`;
    return [
        { id: mouse, type: 'point', ...pos, fixed: true },
        { id: `$move-${key}`, type: 'p2p_coincident', p1_id: key, p2_id: mouse, temporary: true },
    ];
}

/** Holds a point in place for one solve without making existing coincidences permanently fixed. */
function holdPoint(key: string, pos: XY): SketchPrimitive[] {
    return [
        { id: '$drag-hold-x', type: 'coordinate_x', p_id: key, x: pos.x, driving: true },
        { id: '$drag-hold-y', type: 'coordinate_y', p_id: key, y: pos.y, driving: true },
    ];
}

/** Creates a native scalar equality; only the mouse goal is low priority. */
function radiusRule(key: string, radius: number, temporary: boolean): SketchPrimitive {
    return {
        id: '$drag-radius',
        type: 'equal',
        param1: { o_id: key, prop: 'radius' },
        param2: radius,
        driving: true,
        temporary,
    };
}

/** Compares an arc's bearing and sweep while allowing equivalent bearings a full turn apart. */
function sameArcAngles(shape: Curve, actual: Curve): boolean {
    if (shape.type !== 'arc') {
        return true;
    }
    if (actual.type !== 'arc') {
        return false;
    }
    const turn: number = ccwSweep(shape.startAngle, actual.startAngle);
    return (
        Math.min(turn, fullTurn - turn) <= shapeTolerance &&
        Math.abs(actual.sweepAngle - shape.sweepAngle) <= shapeTolerance
    );
}

/** Seeds the native solve on the center branch nearest the last valid frame. */
function arcEndSeed(
    drag: Extract<Drag, { kind: 'arcEnd' }>,
    data: Geometries,
    target: XY,
): NonNullable<DragFrame['seed']> {
    const current: Curve = curve(data, drag.key);
    if (current.type !== 'arc') {
        throw new SketchError('invalidDragPosition');
    }
    const r: number = drag.shape.radius;
    const d: number = distance(drag.opposite, target);
    if (d < shapeTolerance || d > 2 * r + shapeTolerance) {
        throw new SketchError('unreachableArcEnd');
    }
    const midpoint: XY = { x: (target.x + drag.opposite.x) / 2, y: (target.y + drag.opposite.y) / 2 };
    const height: number = Math.sqrt(Math.max(0, (r - d / 2) * (r + d / 2)));
    const x: number = ((drag.opposite.y - target.y) * height) / d;
    const y: number = ((target.x - drag.opposite.x) * height) / d;
    const a: XY = { x: midpoint.x + x, y: midpoint.y + y };
    const b: XY = { x: midpoint.x - x, y: midpoint.y - y };
    const previous: XY = point(data, current.center);
    const center: XY = distance(previous, a) <= distance(previous, b) ? a : b;
    const bearing: (p: XY) => number = (p: XY): number => Math.atan2(p.y - center.y, p.x - center.x);
    const moving: number = bearing(target);
    const other: number = bearing(drag.opposite);
    const starts: boolean = drag.ref === arcPointId(drag.key, 'start');
    const start: number = starts ? moving : other;
    const end: number = starts ? other : moving;
    const startAngle: number = current.startAngle + ccwSweep(current.startAngle - Math.PI, start) - Math.PI;
    return { key: drag.key, center, arc: { ...current, startAngle, sweepAngle: ccwSweep(start, end) } };
}

/** Builds one frame from the initial grab; pins and shape rules are never persisted. */
export function dragFrame(drag: Drag, data: Geometries, pos: XY, snap?: string): DragFrame {
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
        throw new SketchError('invalidDragPosition');
    }
    if (drag.kind === 'point' || drag.kind === 'arcEnd') {
        const key: string = drag.kind === 'point' ? drag.key : drag.ref;
        const target: XY = snap === undefined ? desired(drag, pos, drag.start) : pointPosition(data, snap);
        const frame: DragFrame = {
            goals: movePoint(key, target),
            reached: (next: Geometries): boolean =>
                distance(pointPosition(next, key), snap === undefined ? target : pointPosition(next, snap)) <
                pointerTolerance,
        };
        if (drag.kind === 'arcEnd') {
            frame.locks = [...holdPoint(drag.other, drag.opposite), radiusRule(drag.key, drag.shape.radius, false)];
            frame.seed = arcEndSeed(drag, data, target);
            frame.preserved = (next: Geometries): boolean =>
                Math.abs(curve(next, drag.key).radius - drag.shape.radius) <= shapeTolerance &&
                distance(pointPosition(next, drag.other), drag.opposite) <= shapeTolerance;
        }
        return frame;
    }
    if (drag.kind === 'line') {
        const a: XY = desired(drag, pos, drag.a);
        const b: XY = desired(drag, pos, drag.b);
        const dx: number = drag.b.x - drag.a.x;
        const dy: number = drag.b.y - drag.a.y;
        return {
            goals: [...movePoint(drag.start, a), ...movePoint(drag.end, b)],
            locks: (['x', 'y'] as const).map((prop: 'x' | 'y'): SketchPrimitive => ({
                id: `$drag-d${prop}`,
                type: 'difference',
                param1: { o_id: drag.start, prop },
                param2: { o_id: drag.end, prop },
                difference: prop === 'x' ? dx : dy,
                driving: true,
            })),
            preserved: (next: Geometries): boolean => {
                const start: XY = point(next, drag.start);
                const end: XY = point(next, drag.end);
                return Math.hypot(end.x - start.x - dx, end.y - start.y - dy) <= shapeTolerance;
            },
            reached: (next: Geometries): boolean => distance(point(next, drag.start), a) < pointerTolerance,
        };
    }
    const { key, shape, center }: CurveGrab = drag;
    const angleLocks: SketchPrimitive[] = [];
    if (shape.type === 'arc') {
        angleLocks.push(
            {
                id: '$drag-bearing',
                type: 'equal',
                param1: { o_id: key, prop: 'start_angle' },
                param2: shape.startAngle,
                driving: true,
            },
            {
                id: '$drag-sweep',
                type: 'difference',
                param1: { o_id: key, prop: 'start_angle' },
                param2: { o_id: key, prop: 'end_angle' },
                difference: shape.sweepAngle,
                driving: true,
            },
        );
    }
    if (drag.kind === 'radius') {
        let change: number;
        if (shape.type === 'arc') {
            const bisector: number = shape.startAngle + shape.sweepAngle / 2;
            change = (pos.x - drag.origin.x) * Math.cos(bisector) + (pos.y - drag.origin.y) * Math.sin(bisector);
        } else {
            change = distance(center, pos) - distance(center, drag.origin);
        }
        const radius: number = shape.radius + change;
        if (radius < shapeTolerance || !Number.isFinite(radius)) {
            throw new SketchError('invalidRadius');
        }
        return {
            locks: [...holdPoint(shape.center, center), ...angleLocks],
            goals: [radiusRule(key, radius, true)],
            preserved: (next: Geometries): boolean =>
                distance(point(next, shape.center), center) <= shapeTolerance && sameArcAngles(shape, curve(next, key)),
            reached: (next: Geometries): boolean => Math.abs(curve(next, key).radius - radius) < pointerTolerance,
        };
    }
    const goal: XY = desired(drag, pos, center);
    return {
        goals: movePoint(shape.center, goal),
        locks: [radiusRule(key, shape.radius, false), ...angleLocks],
        preserved: (next: Geometries): boolean => {
            const actual: Curve = curve(next, key);
            return Math.abs(actual.radius - shape.radius) <= shapeTolerance && sameArcAngles(shape, actual);
        },
        reached: (next: Geometries): boolean => distance(point(next, shape.center), goal) < pointerTolerance,
    };
}
