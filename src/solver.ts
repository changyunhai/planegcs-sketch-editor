/** Maps sketches into PlaneGCS and verifies the returned geometry. */
import { SolveStatus, type GcsWrapper, type SketchPrimitive } from '@salusoft89/planegcs';
import {
    arcParts,
    arcPointId,
    arcPosition,
    ccwSweep,
    fullTurn,
    isPointRef,
    originId,
    sketchOrigin,
    validate,
    point,
    pointPosition,
    line,
    curve,
    distance,
    type Arc,
    type Constraint,
    type Constraints,
    type Curve,
    type Dimension,
    type Dimensions,
    type Geometries,
    type Geometry,
    type Line,
    type Sketch,
    type XY,
} from './document';
import { lineFrame, signedAngle, measureDimension, type LineFrame } from './dimensionGeometry';
import { evaluate } from './expressions';
import { SketchError } from './localization';
import type { DragFrame } from './drag';

type SolveFailure = { error: SketchError; related?: readonly string[] };
type Pair = [first: string, second: string];

/** Orders a validated mixed pair with its point first. */
function pointAndShape(data: Geometries, a: string, b: string): Pair {
    return isPointRef(data, a) ? [a, b] : [b, a];
}

/** Orders a validated line/curve pair or identifies a pair of circular curves. */
function tangentLine(data: Geometries, a: string, b: string): Pair | undefined {
    if (data[a].type === 'line') {
        return [a, b];
    }
    if (data[b].type === 'line') {
        return [b, a];
    }
}

/** Measures signed perpendicular distance to the supporting line. */
function lineOffset(p: XY, { start, unit }: LineFrame): number {
    return unit.x * (p.y - start.y) - unit.y * (p.x - start.x);
}

/** Chooses the internal branch from the current geometry, not from driven-radius seeds. */
function internalTangent(data: Geometries, a: Curve, b: Curve): boolean {
    return (
        Math.abs(a.radius - b.radius) >= 1e-6 &&
        distance(point(data, a.center), point(data, b.center)) < Math.max(a.radius, b.radius)
    );
}

/** Measures the geometric residual of a solved relation in model coordinates. */
function relationResidual(data: Geometries, item: Constraint): number {
    const [a, b]: string[] = item.refs;
    switch (item.type) {
        case 'fixed':
            return 0;
        case 'coincident':
            return distance(pointPosition(data, a), pointPosition(data, b));
        case 'horizontal':
            return lineFrame(data, a).unit.y;
        case 'vertical':
            return lineFrame(data, a).unit.x;
        case 'horizontalAlignment':
            return pointPosition(data, a).y - pointPosition(data, b).y;
        case 'verticalAlignment':
            return pointPosition(data, a).x - pointPosition(data, b).x;
        case 'collinear':
        case 'parallel':
        case 'perpendicular': {
            const first: LineFrame = lineFrame(data, a);
            const second: LineFrame = lineFrame(data, b);
            const { unit: u }: LineFrame = first;
            const { unit: v }: LineFrame = second;
            if (item.type === 'perpendicular') {
                return u.x * v.x + u.y * v.y;
            }
            const cross: number = u.x * v.y - u.y * v.x;
            return item.type === 'parallel'
                ? cross
                : Math.max(Math.abs(cross), Math.abs(lineOffset(second.start, first)));
        }
        case 'midpoint': {
            const [p, shape]: Pair = pointAndShape(data, a, b);
            const { start, end }: LineFrame = lineFrame(data, shape);
            return distance(pointPosition(data, p), { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 });
        }
        case 'pointOnCurve': {
            const [p, shape]: Pair = pointAndShape(data, a, b);
            const pos: XY = pointPosition(data, p);
            if (data[shape].type === 'line') {
                return lineOffset(pos, lineFrame(data, shape));
            }
            const round: Curve = curve(data, shape);
            return distance(pos, point(data, round.center)) - round.radius;
        }
        case 'tangent': {
            const pair: Pair | undefined = tangentLine(data, a, b);
            if (pair) {
                const round: Curve = curve(data, pair[1]);
                return Math.abs(lineOffset(point(data, round.center), lineFrame(data, pair[0]))) - round.radius;
            }
            const first: Curve = curve(data, a);
            const second: Curve = curve(data, b);
            const span: number = distance(point(data, first.center), point(data, second.center));
            if (span < 1e-6) {
                return Infinity;
            }
            return Math.min(
                Math.abs(span - first.radius - second.radius),
                Math.abs(span - Math.abs(first.radius - second.radius)),
            );
        }
        case 'concentric':
            return distance(point(data, curve(data, a).center), point(data, curve(data, b).center));
        case 'equalLength':
            return lineFrame(data, a).size - lineFrame(data, b).size;
        case 'equalRadius':
            return curve(data, a).radius - curve(data, b).radius;
    }
}

/** Checks geometric residuals because convergence alone does not establish feasibility. */
function verify(
    data: Geometries,
    constraints: Constraints,
    dimensions: Dimensions,
    values: ReadonlyMap<string, number>,
): void {
    for (const [key, item] of Object.entries(constraints)) {
        checkResidual(key, relationResidual(data, item));
    }
    for (const [key, size] of values) {
        checkResidual(key, measureDimension(data, dimensions[key]) - size);
    }
}

/** Maps one driving dimension into the native PlaneGCS relation, preserving the current angle orientation. */
function dimensionRule(data: Geometries, id: string, item: Dimension, size: number): SketchPrimitive {
    const [a, b]: string[] = item.refs;
    switch (item.type) {
        case 'length': {
            const segment: Line = line(data, a);
            return { id, type: 'p2p_distance', p1_id: segment.start, p2_id: segment.end, distance: size };
        }
        case 'distance': {
            const aIsPoint: boolean = isPointRef(data, a);
            const bIsPoint: boolean = isPointRef(data, b);
            if (aIsPoint && bIsPoint) {
                return { id, type: 'p2p_distance', p1_id: a, p2_id: b, distance: size };
            }
            if (aIsPoint) {
                return { id, type: 'p2l_distance', p_id: a, l_id: b, distance: size };
            }
            return { id, type: 'p2l_distance', p_id: bIsPoint ? b : line(data, b).start, l_id: a, distance: size };
        }
        case 'angle': {
            const sign: number = signedAngle(lineFrame(data, a).unit, lineFrame(data, b).unit) < 0 ? -1 : 1;
            return { id, type: 'l2l_angle_ll', l1_id: a, l2_id: b, angle: (sign * size * Math.PI) / 180 };
        }
        case 'radius':
            return data[a].type === 'arc'
                ? { id, type: 'equal', param1: { o_id: a, prop: 'radius' }, param2: size, driving: true }
                : { id, type: 'circle_radius', c_id: a, radius: size };
    }
}

/** Gives initially coincident points a direction for positive distance and circular relations. */
function radialSeeds(doc: Sketch, values: ReadonlyMap<string, number>, fixed: ReadonlySet<string>): Map<string, XY> {
    const data: Geometries = doc.geometries;
    const seeds: Map<string, XY> = new Map();
    /** Separates a free independent point from a coincident point without moving a fixed point. */
    function separate(a: string, b: string, span: number): void {
        if (a === b) {
            return;
        }
        const first: XY = seeds.get(a) ?? pointPosition(data, a);
        const second: XY = seeds.get(b) ?? pointPosition(data, b);
        if (distance(first, second) > 1e-10) {
            return;
        }
        if (data[b]?.type === 'point' && !fixed.has(b)) {
            seeds.set(b, { x: first.x + span, y: first.y });
        } else if (data[a]?.type === 'point' && !fixed.has(a)) {
            seeds.set(a, { x: second.x + span, y: second.y });
        }
    }
    for (const [id, size] of values) {
        const item: Dimension = doc.dimensions[id];
        if (item.type !== 'distance') {
            continue;
        }
        const [a, b]: [string, string] = item.refs;
        if (isPointRef(data, a) && isPointRef(data, b)) {
            separate(a, b, size);
        }
    }
    for (const item of Object.values(doc.constraints)) {
        const [a, b]: string[] = item.refs;
        if (item.type === 'pointOnCurve') {
            const [p, shape]: Pair = pointAndShape(data, a, b);
            if (data[shape].type === 'line') {
                continue;
            }
            const round: Curve = curve(data, shape);
            separate(round.center, p, round.radius);
        } else if (item.type === 'tangent' && !tangentLine(data, a, b)) {
            const first: Curve = curve(data, a);
            const second: Curve = curve(data, b);
            const span: number = internalTangent(data, first, second)
                ? Math.abs(first.radius - second.radius)
                : first.radius + second.radius;
            separate(first.center, second.center, span);
        }
    }
    return seeds;
}

/** Rejects solutions whose residual for an individual relation or dimension exceeds tolerance. */
function checkResidual(key: string, error: number): void {
    if (!Number.isFinite(error) || Math.abs(error) > 1e-6) {
        throw new SketchError('unsatisfiedConstraint', { id: key });
    }
}

/** Adds the dependent native midpoint as two equal half-sweeps and a curve evaluation. */
function midpointRules(id: string, arc: Arc, params: Map<string, number>, rules: SketchPrimitive[]): void {
    const angle: string = `$mid-angle-${id}`;
    const half: string = `$half-sweep-${id}`;
    params.set(angle, arc.startAngle + arc.sweepAngle / 2);
    params.set(half, arc.sweepAngle / 2);
    rules.push(
        {
            id: `$mid-before-${id}`,
            type: 'difference',
            param1: { o_id: id, prop: 'start_angle' },
            param2: angle,
            difference: half,
        },
        {
            id: `$mid-after-${id}`,
            type: 'difference',
            param1: angle,
            param2: { o_id: id, prop: 'end_angle' },
            difference: half,
        },
        { id: `$mid-on-${id}`, type: 'curve_value', p_id: arcPointId(id, 'mid'), a_id: id, u: angle },
    );
}

/** Solves a candidate sketch; gesture rules and initial relation anchors never enter the document. */
export function solve(
    g: GcsWrapper,
    doc: Sketch,
    drag?: DragFrame,
    anchors: readonly string[] = [],
): {
    dof: number;
    values: Map<string, number>;
} {
    validate(doc);
    const {
        geometries: data,
        constraints,
        dimensions,
    }: {
        geometries: Geometries;
        constraints: Constraints;
        dimensions: Dimensions;
    } = doc;
    const { values, sizes }: ReturnType<typeof evaluate> = evaluate(doc.expressions, dimensions);
    const fixed: Set<string> = new Set(anchors);
    const referenced: Set<string> = new Set(anchors);
    const params: Map<string, number> = new Map();
    const arcRadii: Map<string, number> = new Map();
    const arcPoints: Set<string> = new Set();
    const points: SketchPrimitive[] = [];
    const shapes: SketchPrimitive[] = [];
    const rules: SketchPrimitive[] = [];
    for (const item of Object.values(constraints)) {
        if (item.type === 'fixed') {
            fixed.add(item.refs[0]);
        } else {
            for (const ref of item.refs) {
                referenced.add(ref);
            }
        }
    }
    for (const [key, size] of sizes) {
        const item: Dimension = dimensions[key];
        if (item.type === 'radius' && data[item.refs[0]].type === 'arc') {
            arcRadii.set(item.refs[0], size);
        }
        if (item.type === 'distance' && item.refs.includes(originId)) {
            referenced.add(originId);
        }
    }
    if (referenced.has(originId)) {
        points.push({ id: originId, ...sketchOrigin, fixed: true });
    }
    const arcSeed: DragFrame['seed'] = drag?.seed && !fixed.has(drag.seed.arc.center) ? drag.seed : undefined;
    const seeds: ReadonlyMap<string, XY> = radialSeeds(doc, sizes, fixed);
    for (const [id, item] of Object.entries(data)) {
        if (item.type === 'point') {
            const { x, y }: XY = arcSeed?.arc.center === id ? arcSeed.center : (seeds.get(id) ?? item);
            points.push({ id, type: 'point', x, y, fixed: fixed.has(id) });
        } else if (item.type === 'line') {
            shapes.push({ id, type: 'line', p1_id: item.start, p2_id: item.end });
        } else if (item.type === 'circle') {
            shapes.push({ id, type: 'circle', c_id: item.center, radius: item.radius });
        } else {
            const base: Arc = arcSeed?.key === id ? arcSeed.arc : item;
            // Start on the driving radius so an otherwise free trim does not twist during a resize.
            const arc: Arc = { ...base, radius: arcRadii.get(id) ?? base.radius };
            const center: XY =
                arcSeed?.key === id ? arcSeed.center : (seeds.get(arc.center) ?? point(data, arc.center));
            for (const part of arcParts) {
                const key: string = arcPointId(id, part);
                if (part === 'mid' && !referenced.has(key)) {
                    continue;
                }
                arcPoints.add(key);
                const p: XY = fixed.has(key) ? pointPosition(data, key) : arcPosition(arc, center, part);
                points.push({ id: key, type: 'point', ...p, fixed: fixed.has(key) });
                if (part === 'mid') {
                    midpointRules(id, arc, params, rules);
                }
            }
            shapes.push({
                id,
                type: 'arc',
                c_id: arc.center,
                radius: arc.radius,
                start_id: arcPointId(id, 'start'),
                end_id: arcPointId(id, 'end'),
                start_angle: arc.startAngle,
                end_angle: arc.startAngle + arc.sweepAngle,
            });
            rules.push({ id: `$arc-${id}`, type: 'arc_rules', a_id: id });
        }
    }
    for (const [id, item] of Object.entries(constraints)) {
        const [a, b]: string[] = item.refs;
        switch (item.type) {
            case 'fixed':
                break;
            case 'coincident':
                rules.push({ id, type: 'p2p_coincident', p1_id: a, p2_id: b });
                break;
            case 'collinear': {
                const line: Geometry = data[b];
                if (line.type !== 'line') {
                    throw new SketchError('collinearLines');
                }
                rules.push({ id, type: 'parallel', l1_id: a, l2_id: b });
                rules.push({ id: `$on-${id}`, type: 'point_on_line_pl', p_id: line.start, l_id: a });
                break;
            }
            case 'parallel':
            case 'perpendicular':
                rules.push({
                    id,
                    type: item.type === 'parallel' ? 'parallel' : 'perpendicular_ll',
                    l1_id: a,
                    l2_id: b,
                });
                break;
            case 'horizontal':
            case 'vertical':
                rules.push({ id, type: item.type === 'horizontal' ? 'horizontal_l' : 'vertical_l', l_id: a });
                break;
            case 'horizontalAlignment':
            case 'verticalAlignment':
                rules.push({
                    id,
                    type: item.type === 'horizontalAlignment' ? 'horizontal_pp' : 'vertical_pp',
                    p1_id: a,
                    p2_id: b,
                });
                break;
            case 'midpoint': {
                const [p, shape]: Pair = pointAndShape(data, a, b);
                const segment: Line = line(data, shape);
                rules.push({ id, type: 'p2p_symmetric_ppp', p1_id: segment.start, p2_id: segment.end, p_id: p });
                break;
            }
            case 'pointOnCurve': {
                const [p, shape]: Pair = pointAndShape(data, a, b);
                const kind: Geometry['type'] = data[shape].type;
                if (kind === 'line') {
                    rules.push({ id, type: 'point_on_line_pl', p_id: p, l_id: shape });
                } else if (kind === 'circle') {
                    rules.push({ id, type: 'point_on_circle', p_id: p, c_id: shape });
                } else {
                    rules.push({ id, type: 'point_on_arc', p_id: p, a_id: shape });
                }
                break;
            }
            case 'tangent': {
                const pair: Pair | undefined = tangentLine(data, a, b);
                if (pair) {
                    const [l, c]: Pair = pair;
                    rules.push(
                        data[c].type === 'circle'
                            ? { id, type: 'tangent_lc', l_id: l, c_id: c }
                            : { id, type: 'tangent_la', l_id: l, a_id: c },
                    );
                } else {
                    const first: Curve = curve(data, a);
                    const second: Curve = curve(data, b);
                    rules.push({
                        id,
                        type: 'tangent_circumf',
                        p1_id: first.center,
                        p2_id: second.center,
                        rd1: { o_id: a, prop: 'radius' },
                        rd2: { o_id: b, prop: 'radius' },
                        internal: internalTangent(data, first, second),
                    });
                }
                break;
            }
            case 'concentric':
                rules.push({ id, type: 'p2p_coincident', p1_id: curve(data, a).center, p2_id: curve(data, b).center });
                break;
            case 'equalLength':
                rules.push({ id, type: 'equal_length', l1_id: a, l2_id: b });
                break;
            case 'equalRadius':
                rules.push({
                    id,
                    type: 'equal',
                    param1: { o_id: a, prop: 'radius' },
                    param2: { o_id: b, prop: 'radius' },
                });
                break;
        }
    }
    for (const [id, size] of sizes) {
        rules.push(dimensionRule(data, id, dimensions[id], size));
    }
    if (!points.length) {
        return { dof: 0, values };
    }
    const locks: readonly SketchPrimitive[] = drag?.locks ?? [];
    /** Loads a fresh system with the supplied frame locks and checks native diagnostics. */
    function run(frameLocks: readonly SketchPrimitive[]): SolveFailure | undefined {
        for (const [key, value] of params) {
            g.push_sketch_param(key, value, false);
        }
        g.push_primitives_and_params([...points, ...shapes, ...rules, ...frameLocks, ...(drag?.goals ?? [])]);
        const status = g.solve();
        const conflicts = g.get_gcs_conflicting_constraints();
        const redundant = [...g.get_gcs_redundant_constraints(), ...g.get_gcs_partially_redundant_constraints()];
        if (conflicts.length) {
            return {
                error: new SketchError('conflictingConstraints', { ids: conflicts.join(', ') }),
                related: conflicts,
            };
        }
        if (!anchors.length && redundant.length) {
            return {
                error: new SketchError('redundantConstraints', { ids: redundant.join(', ') }),
                related: redundant,
            };
        }
        if (status !== SolveStatus.Success && status !== SolveStatus.Converged) {
            return { error: new SketchError('noSolution') };
        }
    }
    /** Restarts with the original input, not a partially applied frame. */
    function retry(frameLocks: readonly SketchPrimitive[]): SolveFailure | undefined {
        g.clear_data();
        return run(frameLocks);
    }
    try {
        let active: readonly SketchPrimitive[] = locks;
        let failure: SolveFailure | undefined = run(active);
        while (active.length && failure?.related) {
            const related: readonly string[] = failure.related;
            const remaining: SketchPrimitive[] = active.filter(
                (lock: SketchPrimitive): boolean => !related.includes(lock.id),
            );
            if (remaining.length === active.length) {
                break;
            }
            active = remaining;
            failure = retry(active);
        }
        if (active.length && failure?.related) {
            // PlaneGCS can attribute an overlap to a sketch rule rather than the frame lock.
            // Keep every independent lock, never remove a sketch rule, and still verify the whole gesture.
            const kept: SketchPrimitive[] = [];
            failure = retry(kept);
            if (!failure) {
                for (const lock of active) {
                    const issue: SolveFailure | undefined = retry([...kept, lock]);
                    if (!issue) {
                        kept.push(lock);
                    } else if (!issue.related) {
                        throw issue.error;
                    }
                }
                failure = retry(kept);
            }
        }
        if (failure) {
            throw failure.error;
        }
        g.apply_solution();
        for (const p of g.sketch_index.get_primitives()) {
            if (p.type === 'point' && data[p.id]?.type === 'point') {
                const old = point(data, p.id);
                if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
                    throw new SketchError('invalidSolvedPosition');
                }
                if (!fixed.has(p.id) && distance(old, p) > 1e-10) {
                    data[p.id] = { type: 'point', x: p.x, y: p.y };
                }
            } else if (p.type === 'circle') {
                const old: ReturnType<typeof curve> = curve(data, p.id);
                if (!Number.isFinite(p.radius) || p.radius < 1e-6) {
                    throw new SketchError('invalidRadius');
                }
                if (Math.abs(old.radius - p.radius) > 1e-10) {
                    data[p.id] = { ...old, radius: p.radius };
                }
            } else if (p.type === 'arc') {
                const old: Geometry = data[p.id];
                if (old.type !== 'arc' || !Number.isFinite(p.radius) || p.radius < 1e-6) {
                    throw new SketchError('invalidRadius');
                }
                const startAngle: number = old.startAngle + ccwSweep(old.startAngle - Math.PI, p.start_angle) - Math.PI;
                const sweepAngle: number = ccwSweep(p.start_angle, p.end_angle);
                if (!Number.isFinite(startAngle) || !(sweepAngle > 1e-9 && sweepAngle < fullTurn - 1e-9)) {
                    throw new SketchError('invalidArc');
                }
                if (
                    Math.abs(p.radius - old.radius) > 1e-10 ||
                    Math.abs(startAngle - old.startAngle) > 1e-10 ||
                    Math.abs(sweepAngle - old.sweepAngle) > 1e-10
                ) {
                    data[p.id] = { ...old, radius: p.radius, startAngle, sweepAngle };
                }
            }
        }
        for (const key of arcPoints) {
            checkResidual(key, distance(pointPosition(data, key), g.sketch_index.get_sketch_point(key)));
        }
        validate(doc);
        verify(data, constraints, dimensions, sizes);
        if (drag?.preserved && !drag.preserved(data)) {
            throw new SketchError('dragShapeChanged');
        }
        return { dof: g.gcs.dof(), values };
    } finally {
        g.clear_data();
    }
}
