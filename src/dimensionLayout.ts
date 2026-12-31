/** Lays out dimension graphics on their model-space witness geometry without changing the solve. */
import { ccwSweep, curve, distance, point, type Curve, type Dimension, type Geometries, type XY } from './document';
import { dimensionWitnesses, lineFrame, signedAngle, type LineFrame, type Witnesses } from './dimensionGeometry';

type Arrowhead = { tip: XY; bearing: number };
type AngleArc = { radius: number; start: number; sweep: number };
export type DimensionLayout = {
    origin: XY;
    handle: XY;
    labelBearing: number;
    guides: Witnesses[];
    strokes: Witnesses[];
    arrows: Arrowhead[];
    arc?: AngleArc;
};

/** Evaluates a point at a signed distance along a model-space bearing in radians. */
function along(p: XY, span: number, bearing: number): XY {
    return { x: p.x + span * Math.cos(bearing), y: p.y + span * Math.sin(bearing) };
}

/** Returns the vector from the reference origin to the annotation handle, in millimeters. */
export function dimensionPlacement({ origin, handle }: DimensionLayout): XY {
    return { x: handle.x - origin.x, y: handle.y - origin.y };
}

/** Joins an arc endpoint to its reference segment when the ray extends beyond it. */
function angleWitness(frame: LineFrame, end: XY): Witnesses {
    const { start, unit, size }: LineFrame = frame;
    const along: number = Math.max(0, Math.min(size, (end.x - start.x) * unit.x + (end.y - start.y) * unit.y));
    return [{ x: start.x + along * unit.x, y: start.y + along * unit.y }, end];
}

/** Uses the intersection of the supporting lines and indicates the actual solved angular sector. */
function angleLayout(
    first: LineFrame,
    second: LineFrame,
    placement: XY | undefined,
    defaultRadius: number,
): DimensionLayout {
    const a: XY = first.unit;
    const b: XY = second.unit;
    const det: number = a.x * b.y - a.y * b.x;
    const turn: number = signedAngle(a, b);
    const theta: number = Math.atan2(a.y, a.x);
    // Parallel lines have no finite intersection. Use a translated ray for 0° and 180°.
    const span: number =
        Math.abs(det) < 1e-8
            ? 0
            : ((second.start.x - first.start.x) * b.y - (second.start.y - first.start.y) * b.x) / det;
    const origin: XY = { x: first.start.x + span * a.x, y: first.start.y + span * a.y };
    const radius: number = placement ? Math.max(1e-6, Math.hypot(placement.x, placement.y)) : defaultRadius;
    const mid: number = theta + turn / 2;
    const towardsSegments: number =
        first.size / 2 - span + second.size / 2 + (second.start.x - origin.x) * b.x + (second.start.y - origin.y) * b.y;
    const direction: number = placement
        ? Math.atan2(placement.y, placement.x)
        : mid + (towardsSegments < 0 ? Math.PI : 0);
    const center: number = mid + (Math.cos(direction - mid) < 0 ? Math.PI : 0);
    const half: number = Math.abs(turn) / 2;
    const shift: number = ccwSweep(center - Math.PI, direction) - Math.PI;
    const labelAngle: number = center + Math.max(-half, Math.min(half, shift));
    const handle: XY = along(origin, radius, labelAngle);
    const start: number = center - half;
    const sweep: number = 2 * half;
    const low: XY = along(origin, radius, start);
    const high: XY = along(origin, radius, start + sweep);
    const guides: Witnesses[] =
        turn < 0
            ? [angleWitness(second, low), angleWitness(first, high)]
            : [angleWitness(first, low), angleWitness(second, high)];
    if (sweep < 1e-8) {
        return { origin, handle, labelBearing: theta, guides, strokes: [[origin, handle]], arrows: [] };
    }
    return {
        origin,
        handle,
        labelBearing: labelAngle + Math.PI / 2,
        guides,
        strokes: [],
        arc: { radius, start, sweep },
        arrows: [
            { tip: low, bearing: start - Math.PI / 2 },
            { tip: high, bearing: start + sweep + Math.PI / 2 },
        ],
    };
}

/** Lays out a radius arrow on the rim, keeping an arc's arrow on the visible sweep. */
function radiusLayout(shape: Curve, origin: XY, placement: XY | undefined, gap: number): DimensionLayout {
    const normal: number = shape.type === 'arc' ? shape.startAngle + shape.sweepAngle / 2 : Math.PI / 4;
    const span: number = placement ? Math.hypot(placement.x, placement.y) : shape.radius + gap;
    const direction: number = placement && span > 1e-8 ? Math.atan2(placement.y, placement.x) : normal;
    let bearing: number = direction;
    if (shape.type === 'arc' && ccwSweep(shape.startAngle, direction) > shape.sweepAngle) {
        const end: number = shape.startAngle + shape.sweepAngle;
        bearing = Math.cos(direction - shape.startAngle) >= Math.cos(direction - end) ? shape.startAngle : end;
    }
    const edge: XY = along(origin, shape.radius, bearing);
    const handle: XY = along(origin, span, direction);
    const bent: boolean = Math.cos(direction - bearing) < 1 - 1e-10;
    const lead: boolean = bent || span > shape.radius;
    return {
        origin,
        handle,
        labelBearing: bent ? Math.atan2(handle.y - edge.y, handle.x - edge.x) : bearing,
        guides: [],
        strokes: lead
            ? [
                  [origin, edge],
                  [edge, handle],
              ]
            : [[origin, edge]],
        arrows: [{ tip: edge, bearing }],
    };
}

/** Computes grips, witness lines, and arrow positions; scale converts legacy pixel offsets into model distances. */
export function dimensionLayout(data: Geometries, item: Dimension, scale: number): DimensionLayout {
    const [a, b]: string[] = item.refs;
    if (item.type === 'angle') {
        return angleLayout(
            lineFrame(data, a),
            lineFrame(data, b),
            item.placement,
            Math.max(42, Math.abs(item.offset)) / scale,
        );
    }
    if (item.type === 'radius') {
        const shape: Curve = curve(data, a);
        return radiusLayout(shape, point(data, shape.center), item.placement, Math.abs(item.offset) / (2 * scale));
    }

    const [p, q]: Witnesses = dimensionWitnesses(data, item);
    const origin: XY = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const bearing: number = Math.atan2(q.y - p.y, q.x - p.x);
    const normal: number = bearing + Math.PI / 2;
    const h: number = item.placement
        ? item.placement.x * Math.cos(normal) + item.placement.y * Math.sin(normal)
        : -item.offset / scale;
    const dx: number = item.placement ? item.placement.x * Math.cos(bearing) + item.placement.y * Math.sin(bearing) : 0;
    const base: XY = along(origin, h, normal);
    const half: number = distance(p, q) / 2;
    const start: XY = along(p, h, normal);
    const end: XY = along(q, h, normal);
    return {
        origin,
        handle: along(base, dx, bearing),
        labelBearing: bearing,
        guides: [
            [p, start],
            [q, end],
        ],
        strokes: [[along(base, Math.min(-half, dx), bearing), along(base, Math.max(half, dx), bearing)]],
        arrows: [
            { tip: start, bearing: bearing + Math.PI },
            { tip: end, bearing },
        ],
    };
}
