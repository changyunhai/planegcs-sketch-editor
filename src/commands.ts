/** Owns sketch edits, live drag transactions, and undo/redo history. */
import type { GcsWrapper } from '@salusoft89/planegcs';
import {
    acceptsDimension,
    empty,
    readSketch,
    dimensionRules,
    distance,
    findDimension,
    id,
    isAnchoredRelation,
    originId,
    point,
    relationRules,
    sketchGroups,
    validRelationSelection,
    type Constraints,
    type Dimension,
    type DimensionType,
    type Geometries,
    type Geometry,
    type GeometryType,
    type Line,
    type Relation,
    type Sketch,
    type SketchGroup,
    type SketchItem,
    type XY,
} from './document';
import { SketchError } from './localization';
import { changeDimensionFormula, evaluate, nameDimensionExpressions } from './expressions';
import { solve } from './solver';
import { dragFrame, dragSnap, dropPoint, grab, type Drag, type DragFrame } from './drag';
import { drawLine, linePlacement, type LinePlacement, type Pick } from './interaction';

type Info = ReturnType<typeof solve>;
type Changes<T> = Map<string, T | undefined>;
type GroupChanges = { [K in SketchGroup]: Changes<Sketch[K][string]> };
type Patch = { changes: GroupChanges; info: Info };
type Entry = { before: Patch; after: Patch };
type Source = 'begin' | 'live' | 'commit' | 'rollback' | 'undo' | 'redo' | 'open';
type Listener = (source: Source, ids: string[]) => void;
type DirectionRelation = 'horizontal' | 'vertical' | 'parallel' | 'perpendicular';
type DragBaseline = { start: Sketch; info: Info };
type GeometryDragSession = DragBaseline & { kind: 'geometry'; grab: Drag; snap?: string };
type DimensionDragSession = DragBaseline & { kind: 'dimension'; key: string; placement: XY; origin: XY };
type DragSession = GeometryDragSession | DimensionDragSession;
type Frame = { next: Sketch; info: Info; reached: boolean };

/** Calculates reversible record changes for a single typed group, ignoring numeric noise from the solver. */
function diffGroup<T extends SketchItem>(
    before: Record<string, T>,
    after: Record<string, T>,
): [Changes<T>, Changes<T>] {
    const removed: Changes<T> = new Map();
    const added: Changes<T> = new Map();
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const x: T | undefined = before[key];
        const y: T | undefined = after[key];
        if (x === y || (x?.type === 'point' && y?.type === 'point' && distance(x, y) < 1e-8)) {
            continue;
        }
        if (JSON.stringify(x) === JSON.stringify(y)) {
            continue;
        }
        removed.set(key, x);
        added.set(key, y);
    }
    return [removed, added];
}

/** Builds the undo/redo entry without flattening any of the document's groups. */
function diff(before: Sketch, after: Sketch, initial: Info, final: Info): Entry {
    const [g0, g1]: [Changes<Geometry>, Changes<Geometry>] = diffGroup(before.geometries, after.geometries);
    const [c0, c1]: [GroupChanges['constraints'], GroupChanges['constraints']] = diffGroup(
        before.constraints,
        after.constraints,
    );
    const [e0, e1]: [GroupChanges['expressions'], GroupChanges['expressions']] = diffGroup(
        before.expressions,
        after.expressions,
    );
    const [d0, d1]: [GroupChanges['dimensions'], GroupChanges['dimensions']] = diffGroup(
        before.dimensions,
        after.dimensions,
    );
    return {
        before: { info: initial, changes: { geometries: g0, constraints: c0, expressions: e0, dimensions: d0 } },
        after: { info: final, changes: { geometries: g1, constraints: c1, expressions: e1, dimensions: d1 } },
    };
}

/** Applies a group patch while keeping the previous group's records immutable. */
function applyGroup<T>(current: Record<string, T>, changes: Changes<T>): Record<string, T> {
    if (!changes.size) {
        return current;
    }
    const next: Record<string, T> = { ...current };
    for (const [key, item] of changes) {
        if (item === undefined) {
            delete next[key];
        } else {
            next[key] = item;
        }
    }
    return next;
}

/** Lists changed record IDs across the four groups for editor subscriptions. */
function changedIds(changes: GroupChanges): string[] {
    return sketchGroups.flatMap((group: SketchGroup): string[] => [...changes[group].keys()]);
}

/** Lists the points explicitly fixed by the sketch. */
function fixedPoints(data: Constraints): Set<string> {
    const fixed: Set<string> = new Set();
    for (const entity of Object.values(data)) {
        if (entity.type === 'fixed') {
            fixed.add(entity.refs[0]);
        }
    }
    return fixed;
}

/** Seeds collinearity with full-length followers so perpendicular ones do not collapse to a point. */
function seedCollinearity(doc: Sketch, anchor: Line, followers: readonly string[]): void {
    const data: Geometries = doc.geometries;
    const origin: XY = point(data, anchor.start);
    const end: XY = point(data, anchor.end);
    const length: number = distance(origin, end);
    const ux: number = (end.x - origin.x) / length;
    const uy: number = (end.y - origin.y) / length;
    const fixed: Set<string> = fixedPoints(doc.constraints);

    for (const key of followers) {
        const line: Geometry = data[key];
        if (line.type !== 'line') {
            throw new SketchError('collinearLines');
        }
        const fixedStart: boolean = fixed.has(line.start);
        const fixedEnd: boolean = fixed.has(line.end);
        if (fixedStart && fixedEnd) {
            continue;
        }
        const a: XY = point(data, line.start);
        const b: XY = point(data, line.end);
        const direction: number = (b.x - a.x) * ux + (b.y - a.y) * uy < 0 ? -1 : 1;
        const span: number = distance(a, b) * direction;
        if (fixedEnd) {
            data[line.start] = { type: 'point', x: b.x - ux * span, y: b.y - uy * span };
        } else {
            const offset: number = (a.x - origin.x) * ux + (a.y - origin.y) * uy;
            const start: XY = fixedStart ? a : { x: origin.x + offset * ux, y: origin.y + offset * uy };
            if (!fixedStart) {
                data[line.start] = { type: 'point', ...start };
            }
            data[line.end] = { type: 'point', x: start.x + ux * span, y: start.y + uy * span };
        }
    }
}

/** Restarts a collapsed direction solve from full-length segments, without pinning a free reference. */
function seedDirections(doc: Sketch, type: DirectionRelation, refs: readonly string[]): void {
    const data: Geometries = doc.geometries;
    const fixed: Set<string> = fixedPoints(doc.constraints);
    const lines: Line[] = refs.map((key: string): Line => {
        const line: Geometry = data[key];
        if (line.type !== 'line') {
            throw new SketchError('lineRequired');
        }
        return line;
    });
    let axis: XY = { x: type === 'vertical' ? 0 : 1, y: type === 'vertical' ? 1 : 0 };
    if (type === 'parallel' || type === 'perpendicular') {
        const axial: Set<string> = new Set();
        for (const item of Object.values(doc.constraints)) {
            if (item.type === 'horizontal' || item.type === 'vertical') {
                axial.add(item.refs[0]);
            }
        }
        const guide: Line =
            lines.find((line: Line): boolean => fixed.has(line.start) && fixed.has(line.end)) ??
            lines[refs.findIndex((key: string): boolean => axial.has(key))] ??
            lines[0];
        const a: XY = point(data, guide.start);
        const b: XY = point(data, guide.end);
        const span: number = distance(a, b);
        const direction: XY = { x: (b.x - a.x) / span, y: (b.y - a.y) / span };
        axis = type === 'perpendicular' && guide !== lines[0] ? { x: direction.y, y: -direction.x } : direction;
    }
    const across: XY = { x: -axis.y, y: axis.x };
    for (const [index, line] of lines.entries()) {
        const fixedStart: boolean = fixed.has(line.start);
        const fixedEnd: boolean = fixed.has(line.end);
        if (fixedStart && fixedEnd) {
            continue;
        }
        const a: XY = point(data, line.start);
        const b: XY = point(data, line.end);
        const direction: XY = type === 'perpendicular' && index > 0 ? across : axis;
        const sign: number = (b.x - a.x) * direction.x + (b.y - a.y) * direction.y < 0 ? -1 : 1;
        const span: number = distance(a, b) * sign;
        const dx: number = direction.x * span;
        const dy: number = direction.y * span;
        const start: XY = fixedStart
            ? a
            : fixedEnd
              ? { x: b.x - dx, y: b.y - dy }
              : { x: (a.x + b.x - dx) / 2, y: (a.y + b.y - dy) / 2 };
        if (!fixedStart) {
            data[line.start] = { type: 'point', ...start };
        }
        if (!fixedEnd) {
            data[line.end] = { type: 'point', x: start.x + dx, y: start.y + dy };
        }
    }
}

/** Ensures a batch has enough distinct targets of the type its persisted constraints require. */
function validateTargets(data: Geometries, type: Relation | 'length', refs: readonly string[]): void {
    if (!validRelationSelection(data, type, refs)) {
        throw new SketchError('invalidRelationSelection');
    }
}

/** Owns the committed document, the active drag, and undo/redo transactions. */
export class Commands {
    private gcs: GcsWrapper;
    private listeners = new Set<Listener>();
    private past: Entry[] = [];
    private future: Entry[] = [];
    private drag?: DragSession;
    doc: Sketch = empty();
    info: Info = { dof: 0, values: new Map() };
    revision = 0;

    constructor(gcs: GcsWrapper) {
        this.gcs = gcs;
    }
    subscribe = (listener: Listener) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };
    private emit(source: Source, ids: string[]) {
        this.revision++;
        for (const listener of this.listeners) {
            listener(source, ids);
        }
    }
    get active() {
        return !!this.drag;
    }
    get snapPoint(): string | undefined {
        return this.drag?.kind === 'geometry' ? this.drag.snap : undefined;
    }
    get canUndo() {
        return !this.active && this.past.length > 0;
    }
    get canRedo() {
        return !this.active && this.future.length > 0;
    }
    /** Rejects operations that require a committed sketch while a drag is active. */
    private idle(): void {
        if (this.active) {
            throw new SketchError('finishDrag');
        }
    }
    /** Loads a supported sketch atomically; failed validation or solving leaves the previous history intact. */
    open(json: string): void {
        this.idle();
        const payload: unknown = JSON.parse(json);
        const doc: Sketch = readSketch(payload);
        if (Object.values(doc.dimensions).some((item: Dimension): boolean => typeof item.formula === 'string')) {
            // Check legacy symbols before automatic names can accidentally resolve an unknown parameter.
            evaluate(doc.expressions, doc.dimensions);
        }
        nameDimensionExpressions(doc);
        this.info = solve(this.gcs, doc);
        this.doc = doc;
        this.past = [];
        this.future = [];
        this.emit(
            'open',
            sketchGroups.flatMap((group: SketchGroup): string[] => Object.keys(doc[group])),
        );
    }
    /** Serializes the grouped document without editor state or history. */
    save(): string {
        this.idle();
        return JSON.stringify(this.doc, null, 2);
    }
    /** Commits an edit after validating both its placement and its persistent constraints. */
    execute<T>(change: (doc: Sketch) => T, anchors: readonly string[] = []): T {
        this.idle();
        const next: Sketch = structuredClone(this.doc);
        const result: T = change(next);
        nameDimensionExpressions(next);
        if (anchors.length) {
            solve(this.gcs, next, undefined, anchors);
        }
        // Measure freedom and check redundancy without keeping temporary anchors in the model.
        const info: Info = solve(this.gcs, anchors.length ? structuredClone(next) : next);
        this.commit(diff(this.doc, next, this.info, info));
        return result;
    }
    /** Draws one segment as a single edit and returns its committed endpoint for the next segment. */
    addLine(start: Pick, end: Pick): string {
        const placement: LinePlacement = linePlacement(start, end);
        try {
            return this.execute((doc: Sketch): string => drawLine(doc, start, placement));
        } catch (error: unknown) {
            // When both ends already enforce the axis, keep the coincident joins without duplicating that rule.
            if (
                !start.snap ||
                !end.snap ||
                !placement.axis ||
                !(error instanceof SketchError) ||
                error.code !== 'redundantConstraints'
            ) {
                throw error;
            }
            return this.execute((doc: Sketch): string => drawLine(doc, start, { end: placement.end }));
        }
    }
    /** Adds a unary relation to each target or relates each follower to the first, in one undo step. */
    addRelation(type: Relation, refs: readonly string[]): void {
        this.idle();
        const data: Geometries = this.doc.geometries;
        validateTargets(data, type, refs);
        const unary: boolean = relationRules[type].min === 1;
        const [first, ...others]: string[] = [...refs];
        const anchor: Geometry | undefined = data[first];
        const anchors: readonly string[] =
            isAnchoredRelation(type) && !refs.includes(originId)
                ? anchor?.type === 'line'
                    ? [anchor.start, anchor.end]
                    : [first]
                : [];
        const add: (candidate: Sketch) => void = (candidate: Sketch): void => {
            if (type === 'collinear' && anchor?.type === 'line') {
                seedCollinearity(candidate, anchor, others);
            }
            for (const ref of unary ? refs : others) {
                candidate.constraints[id()] = { type, refs: unary ? [ref] : [first, ref] };
            }
        };
        try {
            this.execute(add, anchors);
        } catch (error: unknown) {
            if (
                !(error instanceof SketchError) ||
                error.code !== 'shortLine' ||
                (type !== 'horizontal' && type !== 'vertical' && type !== 'parallel' && type !== 'perpendicular')
            ) {
                throw error;
            }
            this.execute((candidate: Sketch): void => {
                seedDirections(candidate, type, refs);
                add(candidate);
            });
        }
    }
    /** Applies a shared length formula to every selected segment, preserving existing dimension labels and IDs. */
    setLengths(refs: readonly string[], formula: string): void {
        this.idle();
        validateTargets(this.doc.geometries, 'length', refs);
        this.execute((doc: Sketch): void => {
            const dimensions: Map<string, [string, Dimension]> = new Map();
            for (const [key, item] of Object.entries(doc.dimensions)) {
                if (item.type === 'length') {
                    dimensions.set(item.refs[0], [key, item]);
                }
            }
            for (const ref of refs) {
                const existing: [string, Dimension] | undefined = dimensions.get(ref);
                if (existing) {
                    doc.dimensions[existing[0]] = changeDimensionFormula(doc, existing[1], formula);
                } else {
                    doc.dimensions[id()] = { type: 'length', refs: [ref], formula, offset: -26 };
                }
            }
        });
    }
    /** Applies a driving dimension, preserving its ID and annotation offset when editing. */
    setDimension(type: DimensionType, refs: readonly string[], formula: string): void {
        if (type === 'length') {
            this.setLengths(refs, formula);
            return;
        }
        this.idle();
        const rule: (typeof dimensionRules)[DimensionType] = dimensionRules[type];
        const data: Geometries = this.doc.geometries;
        if (
            refs.length !== rule.min ||
            new Set(refs).size !== refs.length ||
            refs.some((key: string): boolean => !acceptsDimension(data, type, key))
        ) {
            throw new SketchError('invalidDimensionSelection');
        }
        this.execute((doc: Sketch): void => {
            const current: [string, Dimension] | undefined = findDimension(doc.dimensions, type, refs);
            if (current) {
                const [key, item]: [string, Dimension] = current;
                doc.dimensions[key] = changeDimensionFormula(doc, item, formula);
            } else {
                const [a, b]: string[] = [...refs];
                doc.dimensions[id()] =
                    type === 'radius'
                        ? { type, refs: [a], formula, offset: -26 }
                        : { type, refs: [a, b], formula, offset: -26 };
            }
        });
    }
    /** Begins a grab with stable geometry and pointer baselines for subsequent frames. */
    begin(key: string, origin?: XY): void {
        this.idle();
        if (key === originId) {
            throw new SketchError('immutableOrigin');
        }
        // Each frame replaces changed records. The original references remain a stable baseline.
        this.drag = {
            kind: 'geometry',
            grab: grab(this.doc.geometries, key, origin),
            start: this.doc,
            info: this.info,
        };
        this.emit('begin', [key]);
    }
    /** Begins an annotation-only edit from its displayed model-space placement and pointer origin. */
    beginDimension(key: string, placement: XY, origin: XY): void {
        this.idle();
        if (!Object.hasOwn(this.doc.dimensions, key)) {
            throw new SketchError('invalidReference', { id: key });
        }
        this.drag = { kind: 'dimension', key, placement, origin, start: this.doc, info: this.info };
        this.emit('begin', [key]);
    }
    /** Updates a dimension placement directly or solves and publishes a valid geometry drag frame. */
    move(pos: XY, snapTolerance?: number): boolean {
        const drag: DragSession | undefined = this.drag;
        if (!drag) {
            throw new SketchError('dragNotStarted');
        }
        if (drag.kind === 'dimension') {
            this.moveDimension(drag, pos);
            return true;
        }
        delete drag.snap;
        if (drag.grab.kind === 'point' && fixedPoints(this.doc.constraints).has(drag.grab.key)) {
            throw new SketchError('fixedPoint');
        }
        const candidate: string | undefined =
            snapTolerance === undefined ? undefined : dragSnap(this.doc, drag.grab, pos, snapTolerance);
        if (candidate) {
            try {
                const { next, info, reached }: Frame = this.solveFrame(drag.grab, pos, candidate);
                if (reached) {
                    drag.snap = candidate;
                    this.publishFrame(next, info);
                    return true;
                }
            } catch (error: unknown) {
                if (
                    !(error instanceof SketchError) ||
                    (error.code !== 'unreachableArcEnd' &&
                        error.code !== 'dragShapeChanged' &&
                        error.code !== 'noSolution' &&
                        error.code !== 'invalidArc' &&
                        error.code !== 'shortLine')
                ) {
                    throw error;
                }
            }
        }
        const { next, info, reached }: Frame = this.solveFrame(drag.grab, pos);
        this.publishFrame(next, info);
        return reached;
    }
    /** Moves only the annotation, preserving the original pointer-to-handle offset. */
    private moveDimension(drag: DimensionDragSession, pos: XY): void {
        const { key, origin, placement, start }: DimensionDragSession = drag;
        const item: Dimension = start.dimensions[key];
        const next: XY = { x: placement.x + (pos.x - origin.x), y: placement.y + (pos.y - origin.y) };
        if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) {
            throw new SketchError('invalidDimensionPlacement');
        }
        this.doc = {
            ...start,
            dimensions: {
                ...start.dimensions,
                [key]: pos.x === origin.x && pos.y === origin.y ? item : { ...item, placement: next },
            },
        };
        this.emit('live', [key]);
    }
    /** Evaluates a frame without changing the last accepted geometry. */
    private solveFrame(grabbed: Drag, pos: XY, snap?: string): Frame {
        const next: Sketch = { ...this.doc, geometries: { ...this.doc.geometries } };
        const frame: DragFrame = dragFrame(grabbed, this.doc.geometries, pos, snap);
        const info: Info = solve(this.gcs, next, frame);
        return { next, info, reached: frame.reached(next.geometries) };
    }
    /** Publishes geometry while keeping the committed sketch's freedom during a drag. */
    private publishFrame(next: Sketch, info: Info): void {
        const ids: string[] = Object.keys(next.geometries).filter(
            (k: string): boolean => next.geometries[k] !== this.doc.geometries[k],
        );
        this.doc = next;
        this.info = { ...info, dof: this.info.dof };
        this.emit('live', ids);
    }
    /** Commits the drag and any feasible drop relation in a single undo entry, or restores the baseline. */
    end(cancel: boolean = false): void {
        const drag: DragSession | undefined = this.drag;
        if (!drag) {
            return;
        }
        const { start, info }: DragBaseline = drag;
        delete this.drag;
        let final: Sketch = this.doc;
        let finalInfo: Info = this.info;
        try {
            const source: string | undefined = drag.kind === 'geometry' ? dropPoint(drag.grab) : undefined;
            if (!cancel && drag.kind === 'geometry' && source && drag.snap) {
                const next: Sketch = {
                    ...final,
                    geometries: { ...final.geometries },
                    constraints: { ...final.constraints },
                };
                next.constraints[id()] = { type: 'coincident', refs: [drag.snap, source] };
                finalInfo = solve(this.gcs, next);
                final = next;
            }
        } finally {
            const entry: Entry = diff(start, final, info, finalInfo);
            this.doc = start;
            this.info = info;
            if (cancel) {
                this.emit('rollback', changedIds(entry.before.changes));
            } else {
                this.commit(entry);
            }
        }
    }
    /** Records only nonempty edits in history. */
    private commit(entry: Entry): void {
        if (sketchGroups.some((group: SketchGroup): boolean => entry.after.changes[group].size > 0)) {
            this.past.push(entry);
            this.future = [];
        }
        this.apply(entry.after, 'commit');
    }
    /** Applies a transaction or history step and notifies the editor after all groups are updated. */
    private apply(patch: Patch, source: Source): void {
        const changes: GroupChanges = patch.changes;
        this.doc = {
            ...this.doc,
            geometries: applyGroup(this.doc.geometries, changes.geometries),
            constraints: applyGroup(this.doc.constraints, changes.constraints),
            expressions: applyGroup(this.doc.expressions, changes.expressions),
            dimensions: applyGroup(this.doc.dimensions, changes.dimensions),
        };
        this.info = patch.info;
        this.emit(source, changedIds(changes));
    }
    undo() {
        if (!this.canUndo) {
            return;
        }
        const entry = this.past.pop()!;
        this.future.push(entry);
        this.apply(entry.before, 'undo');
    }
    redo() {
        if (!this.canRedo) {
            return;
        }
        const entry = this.future.pop()!;
        this.past.push(entry);
        this.apply(entry.after, 'redo');
    }
}
