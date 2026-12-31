/** Defines the sketch data model and its structural and semantic validation. */
import Ajv from 'ajv';
import schema from './sketch.schema.json';
import type {
    Arc,
    Circle,
    Constraint,
    Dimension,
    Dimensions,
    Expression,
    Expressions,
    Geometries,
    Geometry,
    Line,
    Point,
    Relation,
    Sketch,
} from './sketch.generated';
import { SketchError } from './localization';

export type {
    Arc,
    Circle,
    Constraint,
    Constraints,
    Dimension,
    Dimensions,
    Expression,
    Expressions,
    Geometries,
    Geometry,
    Line,
    Point,
    Relation,
    Sketch,
} from './sketch.generated';
export type XY = Pick<Point, 'x' | 'y'>;
export type GeometryType = Geometry['type'];
export type Curve = Arc | Circle;
export type DimensionType = Dimension['type'];
export type SketchItem = Geometry | Constraint | Dimension | Expression;
export type SketchGroup = 'geometries' | 'constraints' | 'expressions' | 'dimensions';
export const sketchGroups: readonly SketchGroup[] = ['geometries', 'constraints', 'expressions', 'dimensions'];
const check = new Ajv().compile<Sketch>(schema);
/** Validates the persisted format before treating an external value as a sketch. */
export function readSketch(value: unknown): Sketch {
    const supported: number = schema.properties.version.const;
    if (
        typeof value === 'object' &&
        value !== null &&
        'version' in value &&
        typeof value.version === 'number' &&
        value.version !== supported
    ) {
        throw new SketchError('unsupportedSketchVersion', { version: value.version, supported });
    }
    if (!check(value)) {
        const error: NonNullable<typeof check.errors>[number] | undefined = check.errors?.[0];
        throw new SketchError('invalidSketch', { path: error?.instancePath || '/', detail: error?.message ?? '' });
    }
    return value;
}
/** Creates an independent blank document from the schema's defaults. */
export function empty(): Sketch {
    return readSketch(structuredClone(schema.default));
}
export const id = () => crypto.randomUUID();
export const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
export const originId: string = '@origin';
export const sketchOrigin: Readonly<Point> = Object.freeze({ type: 'point', x: 0, y: 0 });

export const arcParts: readonly ['start', 'end', 'mid'] = ['start', 'end', 'mid'];
export type ArcPart = (typeof arcParts)[number];
export type ArcPoint = { id: string; part: ArcPart };
export const fullTurn: number = 2 * Math.PI;

/** Returns the positive counterclockwise sweep between two bearings, in radians. */
export function ccwSweep(from: number, to: number): number {
    const sweep: number = (to - from) % fullTurn;
    return sweep < 0 ? sweep + fullTurn : sweep;
}

/** Names a point of an arc without using an independent geometry ID. */
export function arcPointId(key: string, part: ArcPart): string {
    return `${key}:${part}`;
}

/** Resolves an arc point reference only if its owning arc still exists. */
export function arcPoint(data: Geometries, key: string): ArcPoint | undefined {
    const [id, part, extra]: string[] = key.split(':');
    if (extra !== undefined || (part !== 'start' && part !== 'end' && part !== 'mid')) {
        return;
    }
    if (data[id]?.type === 'arc') {
        return { id, part };
    }
}

/** Lists normal points and, when requested, the selectable points of each arc. */
export function pointRefs(data: Geometries, includeArc: boolean): string[] {
    return Object.entries(data).flatMap(([key, item]: [string, Geometry]): string[] =>
        item.type === 'point'
            ? [key]
            : includeArc && item.type === 'arc'
              ? arcParts.map((part: ArcPart): string => arcPointId(key, part))
              : [],
    );
}

/** Evaluates one of the three dependent positions on the counterclockwise sweep. */
export function arcPosition(arc: Arc, center: XY, part: ArcPart): XY {
    const angle: number =
        arc.startAngle + (part === 'start' ? 0 : part === 'end' ? arc.sweepAngle : arc.sweepAngle / 2);
    return { x: center.x + arc.radius * Math.cos(angle), y: center.y + arc.radius * Math.sin(angle) };
}

/** Gets the position of the fixed origin, a standalone point, or an arc point. */
export function pointPosition(data: Geometries, key: string): XY {
    if (key === originId) {
        return sketchOrigin;
    }
    const sub: ArcPoint | undefined = arcPoint(data, key);
    if (!sub) {
        return point(data, key);
    }
    const arc: Curve = curve(data, sub.id);
    if (arc.type !== 'arc') {
        throw new SketchError('invalidPoint', { id: key });
    }
    return arcPosition(arc, point(data, arc.center), sub.part);
}

/** Resolves a point reference without allowing non-point entities through. */
export function point(data: Geometries, key: string): Point {
    const p: Geometry | undefined = data[key];
    if (p?.type !== 'point') {
        throw new SketchError('invalidPoint', { id: key });
    }
    return p;
}

/** Resolves a line reference for geometric dimensions. */
export function line(data: Geometries, key: string): Line {
    const item: Geometry | undefined = data[key];
    if (item?.type !== 'line') {
        throw new SketchError('lineRequired');
    }
    return item;
}

/** Resolves a circle or circular arc reference. */
export function curve(data: Geometries, key: string): Curve {
    const item: Geometry | undefined = data[key];
    if (item?.type !== 'circle' && item?.type !== 'arc') {
        throw new SketchError('curveRequired');
    }
    return item;
}

type SegmentIds = { start: string; end: string; line: string };

/** Adds a line and its own two endpoints, returning their stable IDs. */
export function segment(data: Geometries, a: XY, b: XY): SegmentIds {
    const start: string = id();
    const end: string = id();
    const line: string = id();
    data[start] = { type: 'point', x: a.x, y: a.y };
    data[end] = { type: 'point', x: b.x, y: b.y };
    data[line] = { type: 'line', start, end };
    return { start, end, line };
}

/** Creates four independent line segments and adds the relations that keep them rectangular. */
export function rectangle(doc: Sketch, a: XY, b: XY): SegmentIds[] {
    const corners: XY[] = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
    const edges: SegmentIds[] = corners.map((p: XY, i: number): SegmentIds =>
        segment(doc.geometries, p, corners[(i + 1) % 4]),
    );
    edges.forEach(({ line, end }: SegmentIds, i: number): void => {
        doc.constraints[id()] = { type: 'coincident', refs: [end, edges[(i + 1) % 4].start] };
        if (i === 0) {
            doc.constraints[id()] = { type: 'horizontal', refs: [line] };
        } else {
            doc.constraints[id()] = { type: 'perpendicular', refs: [edges[i - 1].line, line] };
        }
    });
    return edges;
}

type RelationRule = { kinds: readonly GeometryType[]; min: 1 | 2; max?: 2; arcPoints?: true };
export const relationRules: Readonly<Record<Relation | 'length', RelationRule>> = {
    fixed: { kinds: ['point'], min: 1 },
    coincident: { kinds: ['point'], min: 2, arcPoints: true },
    horizontal: { kinds: ['line'], min: 1 },
    vertical: { kinds: ['line'], min: 1 },
    length: { kinds: ['line'], min: 1 },
    parallel: { kinds: ['line'], min: 2 },
    collinear: { kinds: ['line'], min: 2 },
    perpendicular: { kinds: ['line'], min: 2 },
    horizontalAlignment: { kinds: ['point'], min: 2, arcPoints: true },
    verticalAlignment: { kinds: ['point'], min: 2, arcPoints: true },
    pointOnCurve: { kinds: ['point', 'line', 'circle', 'arc'], min: 2, max: 2, arcPoints: true },
    midpoint: { kinds: ['point', 'line'], min: 2, max: 2, arcPoints: true },
    tangent: { kinds: ['line', 'circle', 'arc'], min: 2, max: 2 },
    concentric: { kinds: ['circle', 'arc'], min: 2 },
    equalLength: { kinds: ['line'], min: 2 },
    equalRadius: { kinds: ['circle', 'arc'], min: 2 },
};

/** Whether the reference is the origin, an independent point, or a dependent arc point. */
export function isPointRef(data: Geometries, key: string): boolean {
    return key === originId || data[key]?.type === 'point' || arcPoint(data, key) !== undefined;
}

/** Tests individual picks before a complete combination is available. */
export function acceptsRelation(data: Geometries, type: Relation | 'length', key: string): boolean {
    const rule: RelationRule = relationRules[type];
    if (key === originId) {
        return type !== 'fixed' && rule.kinds.includes('point');
    }
    return rule.kinds.includes(data[key]?.type) || (rule.arcPoints === true && arcPoint(data, key) !== undefined);
}

/** Validates a batch or a mixed pair without requiring the user to click in a particular order. */
export function validRelationSelection(data: Geometries, type: Relation | 'length', refs: readonly string[]): boolean {
    const { min, max }: RelationRule = relationRules[type];
    if (
        refs.length < min ||
        (max !== undefined && refs.length > max) ||
        new Set(refs).size !== refs.length ||
        refs.some((key: string): boolean => !acceptsRelation(data, type, key))
    ) {
        return false;
    }
    const [a, b]: readonly string[] = refs;
    if (type === 'pointOnCurve' || type === 'midpoint') {
        return isPointRef(data, a) !== isPointRef(data, b);
    }
    if (type === 'tangent') {
        return data[a].type !== 'line' || data[b].type !== 'line';
    }
    return true;
}

/** Identifies relations whose first selection stays fixed during initial placement. */
export function isAnchoredRelation(type: Relation): type is 'coincident' | 'collinear' {
    return type === 'coincident' || type === 'collinear';
}

type DimensionRule = { kinds: readonly GeometryType[]; min: number; max?: number };
export const dimensionRules: Readonly<Record<DimensionType, DimensionRule>> = {
    length: { kinds: ['line'], min: 1 },
    distance: { kinds: ['point', 'line'], min: 2, max: 2 },
    angle: { kinds: ['line'], min: 2, max: 2 },
    radius: { kinds: ['circle', 'arc'], min: 1, max: 1 },
};

/** Tests dimension operands, allowing the system origin wherever distance accepts a point. */
export function acceptsDimension(data: Geometries, type: DimensionType, key: string): boolean {
    if (key === originId) {
        return type === 'distance';
    }
    const item: Geometry | undefined = data[key];
    return item !== undefined && dimensionRules[type].kinds.includes(item.type);
}

/** Finds a dimension by type and referenced objects, independent of pick order. */
export function findDimension(
    data: Dimensions,
    type: DimensionType,
    refs: readonly string[],
): [string, Dimension] | undefined {
    return Object.entries(data).find(
        ([, item]: [string, Dimension]): boolean =>
            item.type === type &&
            item.refs.length === refs.length &&
            item.refs.every((key: string): boolean => refs.includes(key)),
    );
}

/** Resolves the expression by record ID, independent of its editable parameter name. */
export function getExpression(expressions: Expressions, key: string): Expression {
    if (!Object.hasOwn(expressions, key)) {
        throw new SketchError('invalidReference', { id: key });
    }
    return expressions[key];
}

/** Returns the editable formula text for either a named dimension or a legacy inline formula. */
export function dimensionFormula(expressions: Expressions, item: Dimension): string {
    return typeof item.formula === 'string'
        ? item.formula
        : getExpression(expressions, item.formula.expressionId).formula;
}

/** Validates IDs, geometry, and references before sending the sketch to PlaneGCS. */
export function validate(doc: Sketch): void {
    readSketch(doc);
    const ids: Set<string> = new Set();
    for (const group of sketchGroups) {
        for (const key of Object.keys(doc[group])) {
            if (key in Object.prototype) {
                throw new SketchError('invalidId');
            }
            if (ids.has(key)) {
                throw new SketchError('duplicateId', { id: key });
            }
            ids.add(key);
        }
    }
    const data: Geometries = doc.geometries;
    const endpoints: Set<string> = new Set();
    for (const item of Object.values(data)) {
        if (item.type === 'point') {
            continue;
        }
        const refs: string[] = item.type === 'line' ? [item.start, item.end] : [item.center];
        for (const ref of refs) {
            if (endpoints.has(ref)) {
                throw new SketchError('sharedEndpoint');
            }
            endpoints.add(ref);
            point(data, ref);
        }
        if (item.type === 'line' && distance(point(data, item.start), point(data, item.end)) < 1e-6) {
            throw new SketchError('shortLine');
        }
    }
    for (const [key, item] of Object.entries(doc.constraints)) {
        if (item.refs.length !== relationRules[item.type].min || !validRelationSelection(data, item.type, item.refs)) {
            throw new SketchError('invalidReference', { id: key });
        }
    }
    const owned: Set<string> = new Set();
    for (const [key, item] of Object.entries(doc.dimensions)) {
        if (item.refs.some((ref: string): boolean => !acceptsDimension(data, item.type, ref))) {
            throw new SketchError('invalidReference', { id: key });
        }
        if (typeof item.formula !== 'string') {
            const expressionId: string = item.formula.expressionId;
            if (!Object.hasOwn(doc.expressions, expressionId) || owned.has(expressionId)) {
                throw new SketchError('invalidReference', { id: key });
            }
            owned.add(expressionId);
        }
        const [a, b]: string[] = item.refs;
        if (
            item.type === 'distance' &&
            data[a]?.type === 'line' &&
            data[b]?.type === 'line' &&
            !findParallel(doc.constraints, a, b)
        ) {
            throw new SketchError('parallelDistanceRequired');
        }
    }
}

/** Requires an explicit parallel relation between the two lines of an inter-line distance. */
function findParallel(constraints: Sketch['constraints'], a: string, b: string): boolean {
    return Object.values(constraints).some(
        (item: Constraint): boolean => item.type === 'parallel' && item.refs.includes(a) && item.refs.includes(b),
    );
}
