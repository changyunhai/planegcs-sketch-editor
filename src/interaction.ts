/** Implements sketch tools, snapping, and model-to-canvas coordinate conversions. */
import {
    arcPoint,
    ccwSweep,
    distance,
    id,
    originId,
    pointPosition,
    pointRefs,
    rectangle,
    segment,
    sketchGroups,
    type Geometries,
    type Geometry,
    type Point,
    type Sketch,
    type XY,
} from './document';
import { SketchError } from './localization';
import { pruneDimensionExpressions } from './expressions';

export type Tool = 'select' | 'line' | 'rectangle' | 'point' | 'circle' | 'arc';
export type ArcMode = 'threePoint' | 'center';
export type Pick = XY & { snap?: string };
export type View = { x: number; y: number; scale: number };
export type ArcPlacement = { center: Pick; radius: number; startAngle: number; sweepAngle: number };
export type LinePlacement = { end: Pick; axis?: 'horizontal' | 'vertical' };
export const snapPixels: number = 9;
const axisSlope: number = Math.tan((5 * Math.PI) / 180);
export function project(p: XY, v: View) {
    return { x: v.x + p.x * v.scale, y: v.y - p.y * v.scale };
}
export function model(p: XY, v: View) {
    return { x: (p.x - v.x) / v.scale, y: (v.y - p.y) / v.scale };
}
/** Picks a model position, snapping only to points within the screen-space threshold. */
export function pick(data: Geometries, pos: XY, view: View, snap: boolean): Pick {
    const p = model(pos, view);
    let nearest: number = snapPixels / view.scale;
    let best: Pick | undefined;
    if (snap) {
        for (const key of [...pointRefs(data, false), originId]) {
            const item: XY = pointPosition(data, key);
            const d = distance(p, item);
            if (d < nearest) {
                best = { x: item.x, y: item.y, snap: key };
                nearest = d;
            }
        }
    }
    return best ?? { x: Math.round(p.x), y: Math.round(p.y) };
}

/** Locks a segment within five degrees of an axis, without overriding an off-axis endpoint snap. */
export function linePlacement(start: Pick, end: Pick): LinePlacement {
    const dx: number = Math.abs(end.x - start.x);
    const dy: number = Math.abs(end.y - start.y);
    if (dx > 0 && dy <= dx * axisSlope && (!end.snap || dy < 1e-8)) {
        return { end: end.snap ? end : { x: end.x, y: start.y }, axis: 'horizontal' };
    }
    if (dy > 0 && dx <= dy * axisSlope && (!end.snap || dx < 1e-8)) {
        return { end: end.snap ? end : { x: start.x, y: end.y }, axis: 'vertical' };
    }
    return { end };
}
/** Measures the counterclockwise sweep from the arc's start to its end in model radians. */
function arcAngles(center: XY, start: XY, end: XY): { startAngle: number; sweepAngle: number } {
    const startAngle: number = Math.atan2(start.y - center.y, start.x - center.x);
    const endAngle: number = Math.atan2(end.y - center.y, end.x - center.x);
    return { startAngle, sweepAngle: ccwSweep(startAngle, endAngle) };
}

/**
 * Converts three picks to a counterclockwise trim in model coordinates.
 * Center mode takes center, start, end; three-point mode takes both endpoints, then a point on the desired sweep.
 * Returns null for a degenerate placement so a pointer preview can be omitted.
 */
export function arcPlacement(mode: ArcMode, a: Pick, b: Pick, c: Pick): ArcPlacement | null {
    let center: Pick = a;
    let start: XY = b;
    let end: XY = c;
    if (mode === 'threePoint') {
        if (distance(a, b) < 1e-6 || distance(a, c) < 1e-6 || distance(b, c) < 1e-6) {
            return null;
        }
        const ab: XY = { x: b.x - a.x, y: b.y - a.y };
        const ac: XY = { x: c.x - a.x, y: c.y - a.y };
        const scale: number = Math.max(Math.abs(ab.x), Math.abs(ab.y), Math.abs(ac.x), Math.abs(ac.y));
        const u: XY = { x: ab.x / scale, y: ab.y / scale };
        const v: XY = { x: ac.x / scale, y: ac.y / scale };
        const determinant: number = 2 * (u.x * v.y - u.y * v.x);
        if (!(Math.abs(determinant) > 1e-12)) {
            return null;
        }
        const uu: number = u.x * u.x + u.y * u.y;
        const vv: number = v.x * v.x + v.y * v.y;
        center = {
            x: a.x + scale * ((uu * v.y - vv * u.y) / determinant),
            y: a.y + scale * ((vv * u.x - uu * v.x) / determinant),
        };
        const through: number = arcAngles(center, a, c).sweepAngle;
        const forward: number = arcAngles(center, a, b).sweepAngle;
        if (through === 0 || through === forward) {
            return null;
        }
        // Both click orders use the same positive, counterclockwise representation on disk.
        start = through < forward ? a : b;
        end = through < forward ? b : a;
    }
    const radius: number = distance(center, start);
    const endRadius: number = distance(center, end);
    const angles: ReturnType<typeof arcAngles> = arcAngles(center, start, end);
    if (
        !Number.isFinite(radius) ||
        radius < 1e-6 ||
        !Number.isFinite(endRadius) ||
        endRadius < 1e-6 ||
        angles.sweepAngle < 1e-6 ||
        angles.sweepAngle > 2 * Math.PI - 1e-6
    ) {
        return null;
    }
    return { center, radius, ...angles };
}

/** Commits only the supporting circle and trim; three-point placement picks are not model entities. */
export function drawArc(doc: Sketch, mode: ArcMode, a: Pick, b: Pick, c: Pick): void {
    const placement: ArcPlacement | null = arcPlacement(mode, a, b, c);
    if (!placement) {
        throw new SketchError(mode === 'threePoint' ? 'invalidThreePointArc' : 'invalidArc');
    }
    const { center, ...trim }: ArcPlacement = placement;
    const centerId: string = id();
    doc.geometries[id()] = { type: 'arc', center: centerId, ...trim };
    doc.geometries[centerId] = { type: 'point', x: center.x, y: center.y };
    if (center.snap) {
        doc.constraints[id()] = { type: 'coincident', refs: [centerId, center.snap] };
    }
}

/** Joins a new point to an existing point, leaving each line's endpoint records independent. */
function join(doc: Sketch, p: Pick, key: string): void {
    if (p.snap) {
        doc.constraints[id()] = { type: 'coincident', refs: [key, p.snap] };
    }
}

/** Adds one segment and its relations, returning the new endpoint ID for continued drawing. */
export function drawLine(doc: Sketch, start: Pick, { end, axis }: LinePlacement): string {
    const edge: ReturnType<typeof segment> = segment(doc.geometries, start, end);
    join(doc, start, edge.start);
    join(doc, end, edge.end);
    if (axis) {
        doc.constraints[id()] = { type: axis, refs: [edge.line] };
    }
    return edge.end;
}

/** Creates geometry and adds any snapped endpoint or center relations to their separate group. */
export function draw(doc: Sketch, tool: Exclude<Tool, 'select' | 'arc' | 'line'>, a: Pick, b: Pick): void {
    if (tool === 'point') {
        const key: string = id();
        doc.geometries[key] = { type: 'point', x: a.x, y: a.y };
        join(doc, a, key);
    } else if (tool === 'rectangle') {
        const edges: ReturnType<typeof rectangle> = rectangle(doc, a, b);
        join(doc, a, edges[0].start);
        join(doc, b, edges[2].start);
    } else if (tool === 'circle') {
        const radius: number = distance(a, b);
        if (radius < 1e-6) {
            throw new SketchError('invalidRadius');
        }
        const center: string = id();
        doc.geometries[id()] = { type: 'circle', center, radius };
        doc.geometries[center] = { type: 'point', x: a.x, y: a.y };
        join(doc, a, center);
    }
}

/** Removes selected records, incident line endpoints, and relations or dimensions referencing deleted geometry. */
export function remove(doc: Sketch, keys: readonly string[]): void {
    if (keys.includes(originId)) {
        throw new SketchError('immutableOrigin');
    }
    const data: Geometries = doc.geometries;
    const deleted: Set<string> = new Set(keys);
    for (const [key, item] of Object.entries(data)) {
        if (item.type === 'line' && (deleted.has(item.start) || deleted.has(item.end))) {
            deleted.add(key);
        }
        if ((item.type === 'circle' || item.type === 'arc') && deleted.has(item.center)) {
            deleted.add(key);
        }
    }
    for (const key of deleted) {
        const item: Geometry | undefined = data[key];
        if (item?.type === 'line') {
            deleted.add(item.start);
            deleted.add(item.end);
        } else if (item?.type === 'circle' || item?.type === 'arc') {
            deleted.add(item.center);
        }
    }
    for (const group of ['constraints', 'dimensions'] as const) {
        for (const [key, item] of Object.entries(doc[group])) {
            if (
                item.refs.some(
                    (ref: string): boolean => deleted.has(ref) || deleted.has(arcPoint(data, ref)?.id ?? ref),
                )
            ) {
                deleted.add(key);
            }
        }
    }
    const detached: Set<string> = new Set();
    for (const [key, item] of Object.entries(doc.dimensions)) {
        if (deleted.has(key) && typeof item.formula !== 'string' && !deleted.has(item.formula.expressionId)) {
            detached.add(item.formula.expressionId);
        }
    }
    for (const group of sketchGroups) {
        for (const key of deleted) {
            delete doc[group][key];
        }
    }
    pruneDimensionExpressions(doc, detached);
}

/** Fits the viewport to the bounding box of the sketch's points. */
export function fit(data: Geometries, width: number, height: number): View {
    const pts: XY[] = Object.values(data).filter((p: Geometry): p is Point => p.type === 'point');
    for (const shape of Object.values(data)) {
        if (shape.type === 'circle' || shape.type === 'arc') {
            const center: Geometry = data[shape.center];
            if (center.type === 'point') {
                pts.push(
                    { x: center.x - shape.radius, y: center.y - shape.radius },
                    { x: center.x + shape.radius, y: center.y + shape.radius },
                );
            }
        }
    }
    if (!pts.length) {
        return { x: width / 2, y: height / 2, scale: 3 };
    }
    const xs = pts.map((p) => p.x),
        ys = pts.map((p) => p.y);
    const left = Math.min(...xs),
        right = Math.max(...xs),
        top = Math.max(...ys),
        bottom = Math.min(...ys);
    const scale = Math.min(10, (width * 0.74) / (right - left), (height * 0.74) / (top - bottom));
    return { x: (width - (left + right) * scale) / 2, y: (height + (top + bottom) * scale) / 2, scale };
}
