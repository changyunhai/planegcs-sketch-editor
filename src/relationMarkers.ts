/** Defines shared geometric relation glyphs and positions their canvas badges. */
import {
    arcPosition,
    curve,
    distance,
    isPointRef,
    point,
    pointPosition,
    type Constraint,
    type Constraints,
    type Curve,
    type Geometries,
    type Relation,
    type XY,
} from './document';
import { lineFrame, projectToLine, type LineFrame } from './dimensionGeometry';
import { project, type View } from './interaction';

export const relationGlyphs: Readonly<Record<Relation, string>> = {
    coincident: 'M3 19 10.6 12.9M13.5 12H21M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
    pointOnCurve: 'M3 19q4-8 7-8m4 0q3 0 7-6M14 11a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
    tangent: 'M3 6h18M18 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0Z',
    parallel: 'm3 17 14-14m-10 18L21 7',
    perpendicular: 'M3 14h18m-9 0V4',
    horizontal: 'M5 12h14',
    vertical: 'M12 5v14',
    horizontalAlignment: 'M3 12h18M5 8v8m14-8v8',
    verticalAlignment: 'M12 3v18M8 5h8m-8 14h8',
    midpoint: 'M12 3v6m0 6v6M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    collinear: 'm3 21 7-7m4-4 7-7',
    concentric: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    equalLength: 'M5 9h14M5 15h14',
    equalRadius: 'M5 17a7 7 0 0 1 7-7m0 7a7 7 0 0 1 7-7',
    fixed: 'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
};

export const relationBadgeSize: number = 20;
type Viewport = { width: number; height: number };
export type RelationMarker = { id: string; type: Relation; center: XY };

/** Locates contact on the supporting line or circles of a solved tangent relation. */
function tangentContact(data: Geometries, a: string, b: string): XY {
    if (data[a].type === 'line' || data[b].type === 'line') {
        const [line, round]: [string, string] = data[a].type === 'line' ? [a, b] : [b, a];
        return projectToLine(point(data, curve(data, round).center), lineFrame(data, line));
    }
    const first: Curve = curve(data, a);
    const second: Curve = curve(data, b);
    const p: XY = point(data, first.center);
    const q: XY = point(data, second.center);
    const span: number = distance(p, q);
    const factor: number = ((span < second.radius && first.radius < second.radius ? -1 : 1) * first.radius) / span;
    return { x: p.x + (q.x - p.x) * factor, y: p.y + (q.y - p.y) * factor };
}

/** Chooses the point, contact, or geometry center that a solved relation's badge follows. */
function relationAnchor(data: Geometries, { refs: [a, b], type }: Constraint): XY {
    switch (type) {
        case 'coincident':
        case 'fixed':
        case 'horizontalAlignment':
        case 'verticalAlignment':
            return pointPosition(data, a);
        case 'pointOnCurve':
        case 'midpoint':
            return pointPosition(data, isPointRef(data, a) ? a : b);
        case 'tangent':
            return tangentContact(data, a, b);
        case 'concentric':
            return point(data, curve(data, a).center);
        case 'equalRadius': {
            const shape: Curve = curve(data, a);
            const center: XY = point(data, shape.center);
            return shape.type === 'arc'
                ? arcPosition(shape, center, 'mid')
                : { x: center.x + shape.radius, y: center.y };
        }
        case 'horizontal':
        case 'vertical':
        case 'parallel':
        case 'perpendicular':
        case 'collinear':
        case 'equalLength': {
            const { start, end }: LineFrame = lineFrame(data, a);
            return { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
        }
    }
}

const directions: readonly XY[] = [
    { x: 1, y: -1 },
    { x: -1, y: -1 },
    { x: 1, y: 1 },
    { x: -1, y: 1 },
    { x: 0, y: -1 },
    { x: 0, y: 1 },
    { x: 1, y: 0 },
    { x: -1, y: 0 },
];

/** Places constant-size badges beside visible anchors, separating badges at crowded geometry. */
export function layoutRelationMarkers(
    data: Geometries,
    constraints: Constraints,
    view: View,
    size: Viewport,
): RelationMarker[] {
    const placed: RelationMarker[] = [];
    const half: number = relationBadgeSize / 2;
    const gap: number = relationBadgeSize + 2;
    for (const [id, item] of Object.entries(constraints)) {
        const anchor: XY = project(relationAnchor(data, item), view);
        if (anchor.x < -half || anchor.y < -half || anchor.x > size.width + half || anchor.y > size.height + half) {
            continue;
        }
        const preferred: XY = {
            x: Math.max(half, Math.min(size.width - half, anchor.x + 14)),
            y: Math.max(half, Math.min(size.height - half, anchor.y - 14)),
        };
        let center: XY | undefined;
        for (let offset: number = 14; !center && offset < Math.max(size.width, size.height); offset += gap) {
            for (const direction of directions) {
                const x: number = anchor.x + direction.x * offset;
                const y: number = anchor.y + direction.y * offset;
                if (x < half || y < half || x > size.width - half || y > size.height - half) {
                    continue;
                }
                if (
                    placed.every(
                        (marker: RelationMarker): boolean =>
                            Math.abs(marker.center.x - x) >= gap || Math.abs(marker.center.y - y) >= gap,
                    )
                ) {
                    center = { x, y };
                    break;
                }
            }
        }
        placed.push({ id, type: item.type, center: center ?? preferred });
    }
    return placed;
}
