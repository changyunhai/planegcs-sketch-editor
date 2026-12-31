/** Measures geometry consistently for the dimension solver and canvas annotations. */
import {
    curve,
    distance,
    isPointRef,
    line,
    point,
    pointPosition,
    type Dimension,
    type Geometries,
    type Line,
    type XY,
} from './document';

export type LineFrame = { start: XY; end: XY; unit: XY; size: number };
export type Witnesses = [XY, XY];

/** Computes endpoints, length and unit direction for a valid segment. */
export function lineFrame(data: Geometries, key: string): LineFrame {
    const item: Line = line(data, key);
    const start: XY = point(data, item.start);
    const end: XY = point(data, item.end);
    const size: number = distance(start, end);
    return { start, end, size, unit: { x: (end.x - start.x) / size, y: (end.y - start.y) / size } };
}

/** Returns the signed rotation from the first line direction to the second, in radians. */
export function signedAngle(a: XY, b: XY): number {
    return Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
}

/** Projects the point onto the infinite supporting line, not just the visible segment. */
export function projectToLine(p: XY, frame: LineFrame): XY {
    const { start, unit }: LineFrame = frame;
    const along: number = (p.x - start.x) * unit.x + (p.y - start.y) * unit.y;
    return { x: start.x + along * unit.x, y: start.y + along * unit.y };
}

/** Returns the two positions at the ends of a linear dimension. */
export function dimensionWitnesses(
    data: Geometries,
    item: Extract<Dimension, { type: 'distance' | 'length' }>,
): Witnesses {
    const [a, b]: string[] = item.refs;
    if (item.type === 'length') {
        const frame: LineFrame = lineFrame(data, a);
        return [frame.start, frame.end];
    }
    const aIsPoint: boolean = isPointRef(data, a);
    const bIsPoint: boolean = isPointRef(data, b);
    if (aIsPoint && bIsPoint) {
        return [pointPosition(data, a), pointPosition(data, b)];
    }
    if (aIsPoint) {
        const p: XY = pointPosition(data, a);
        return [p, projectToLine(p, lineFrame(data, b))];
    }
    const p: XY = bIsPoint ? pointPosition(data, b) : lineFrame(data, b).start;
    return [projectToLine(p, lineFrame(data, a)), p];
}

/** Reads the current value in millimeters, or degrees for angles. */
export function measureDimension(data: Geometries, item: Dimension): number {
    if (item.type === 'radius') {
        return curve(data, item.refs[0]).radius;
    }
    if (item.type === 'angle') {
        return (
            (Math.abs(signedAngle(lineFrame(data, item.refs[0]).unit, lineFrame(data, item.refs[1]).unit)) * 180) /
            Math.PI
        );
    }
    const [a, b]: Witnesses = dimensionWitnesses(data, item);
    return distance(a, b);
}
