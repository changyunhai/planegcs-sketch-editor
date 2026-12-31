/** Exercises sketch transactions and diagnostics against the real PlaneGCS WASM. */
import { make_gcs_wrapper } from '@salusoft89/planegcs';
import { test, expect, afterAll } from 'vitest';
import { Commands } from './commands';
import {
    arcPointId,
    curve,
    dimensionFormula,
    rectangle,
    originId,
    point,
    pointPosition,
    distance,
    empty,
    readSketch,
    segment,
    type Arc,
    type ArcPart,
    type Constraint,
    type Curve,
    type Expression,
    type Geometries,
    type Geometry,
    type Sketch,
    type XY,
} from './document';
import { formatDimensionEquation, updateExpression } from './expressions';
import { dimensionLayout, dimensionPlacement, type DimensionLayout } from './dimensionLayout';
import { draw, drawArc, linePlacement, remove, type Pick } from './interaction';
import { formatNotice, messages, SketchError, type Notice } from './localization';
import { layoutRelationMarkers, relationBadgeSize, type RelationMarker } from './relationMarkers';
import schema from './sketch.schema.json';

const g = await make_gcs_wrapper();
afterAll(() => g.destroy_gcs_module());

test('a point distance from the origin uses one degree of freedom and survives reopening', (): void => {
    const c: Commands = new Commands(g);
    c.open(JSON.stringify(empty()));
    expect(c.info.dof).toBe(0);
    c.execute((doc: Sketch): void => {
        doc.geometries.p = { type: 'point', x: 0, y: 0 };
    });
    expect(c.info.dof).toBe(2);
    c.setDimension('distance', [originId, 'p'], '20');
    expect(c.info.dof).toBe(1);
    expect(distance(point(c.doc.geometries, 'p'), pointPosition(c.doc.geometries, originId))).toBeCloseTo(20);
    c.setDimension('distance', ['p', originId], '25');
    const saved: string = c.save();
    expect((): void => c.begin(originId)).toThrow('The sketch origin cannot be moved or deleted');
    expect((): void => c.execute((doc: Sketch): void => remove(doc, [originId]))).toThrow(SketchError);
    expect(c.save()).toBe(saved);
    c.open(saved);
    expect(Object.keys(c.doc.geometries)).toEqual(['p']);
    expect(Object.values(c.doc.dimensions)).toMatchObject([{ refs: [originId, 'p'] }]);
    expect(c.info.dof).toBe(1);
    expect(c.save()).toBe(saved);
});

test('the origin is a fixed witness for a point-to-line distance', (): void => {
    const c: Commands = new Commands(g);
    const line: string = c.execute((doc: Sketch): string => {
        const edge: ReturnType<typeof segment> = segment(doc.geometries, { x: 10, y: 5 }, { x: 25, y: 5 });
        doc.constraints.horizontal = { type: 'horizontal', refs: [edge.line] };
        return edge.line;
    });
    c.setDimension('distance', [line, originId], '8');
    const item: Geometry = c.doc.geometries[line];
    if (item.type !== 'line') {
        throw new Error('Expected the guide segment');
    }
    expect(point(c.doc.geometries, item.start).y).toBeCloseTo(8);
    expect(point(c.doc.geometries, item.end).y).toBeCloseTo(8);
    expect(c.info.dof).toBe(2);
});

test.each(['explicit constraint', 'drag snap'])('a point is anchored to the origin by %s', (method: string): void => {
    const c: Commands = new Commands(g);
    c.execute((doc: Sketch): void => {
        doc.geometries.p = { type: 'point', x: 12, y: 4 };
    });
    if (method === 'explicit constraint') {
        c.addRelation('coincident', ['p', originId]);
    } else {
        c.begin('p');
        expect(c.move({ x: 0.1, y: -0.1 }, 0.5)).toBe(true);
        expect(c.snapPoint).toBe(originId);
        c.end();
    }
    expect(point(c.doc.geometries, 'p')).toMatchObject({ x: 0, y: 0 });
    expect(Object.values(c.doc.constraints)[0]).toMatchObject({
        type: 'coincident',
        refs: expect.arrayContaining(['p', originId]),
    });
    expect(c.info.dof).toBe(0);
    c.undo();
    expect(c.info.dof).toBe(2);
    expect(pointPosition(c.doc.geometries, originId)).toMatchObject({ x: 0, y: 0 });
    c.redo();
    expect(c.info.dof).toBe(0);
});

test('chain segments use solved end points and commit automatic axes and joins in one undo step', (): void => {
    const c: Commands = new Commands(g);
    const first: string = c.addLine({ x: 0, y: 0 }, { x: 40, y: 3 });
    expect(point(c.doc.geometries, first).y).toBeCloseTo(0);
    const before: string = c.save();
    const start: Pick = { ...point(c.doc.geometries, first), snap: first };
    expect((): string => c.addLine(start, start)).toThrow('The segment is too short');
    expect(c.save()).toBe(before);

    const second: string = c.addLine(start, { x: 43, y: 40 });
    const nextLine: Geometry | undefined = Object.values(c.doc.geometries).find(
        (item: Geometry): boolean => item.type === 'line' && item.end === second,
    );
    if (nextLine?.type !== 'line') {
        throw new Error('Second segment was not created');
    }
    expect(nextLine.start).not.toBe(first);
    expect(distance(point(c.doc.geometries, nextLine.start), point(c.doc.geometries, first))).toBeCloseTo(0);
    expect(point(c.doc.geometries, second).x).toBeCloseTo(40);
    expect(Object.values(c.doc.constraints).map((item: Constraint): string => item.type)).toEqual([
        'horizontal',
        'coincident',
        'vertical',
    ]);
    expect(Object.values(c.doc.constraints)).toContainEqual({ type: 'coincident', refs: [nextLine.start, first] });
    const chained: string = c.save();
    c.undo();
    expect(c.save()).toBe(before);
    c.redo();
    expect(c.save()).toBe(chained);
});

test('axis preview leaves angles over five degrees and off-axis endpoint snaps untouched', (): void => {
    const start: Pick = { x: 0, y: 0 };
    const near: Pick = { x: -100, y: 100 * Math.tan((4.9 * Math.PI) / 180) };
    const steep: Pick = { x: -100, y: 100 * Math.tan((5.1 * Math.PI) / 180) };
    expect(linePlacement(start, near)).toEqual({ end: { x: -100, y: 0 }, axis: 'horizontal' });
    expect(linePlacement(start, steep)).toEqual({ end: steep });
    const snapped: Pick = { ...near, snap: 'existing' };
    expect(linePlacement(start, snapped)).toEqual({ end: snapped });
});

test('joining two fixed aligned points does not add a redundant axis constraint', (): void => {
    const c: Commands = new Commands(g);
    c.execute((doc: Sketch): void => {
        doc.geometries.a = { type: 'point', x: 5, y: 6 };
        doc.geometries.b = { type: 'point', x: 10, y: 6 };
        doc.constraints.aFixed = { type: 'fixed', refs: ['a'] };
        doc.constraints.bFixed = { type: 'fixed', refs: ['b'] };
    });
    const end: string = c.addLine({ x: 5, y: 6, snap: 'a' }, { x: 10, y: 6, snap: 'b' });
    expect(point(c.doc.geometries, end)).toEqual(point(c.doc.geometries, 'b'));
    expect(Object.values(c.doc.constraints).map((item: Constraint): string => item.type)).toEqual([
        'fixed',
        'fixed',
        'coincident',
        'coincident',
    ]);
    expect(c.info.dof).toBe(0);
});

test('relation markers keep coincident and point-on-curve badges individually pickable near an arc endpoint', (): void => {
    const doc: Sketch = empty();
    doc.geometries = {
        o: { type: 'point', x: 0, y: 0 },
        arc: { type: 'arc', center: 'o', radius: 5, startAngle: 0, sweepAngle: Math.PI },
        p: { type: 'point', x: 5, y: 0 },
        q: { type: 'point', x: 10, y: 0 },
        guide: { type: 'line', start: 'p', end: 'q' },
    };
    const start: string = arcPointId('arc', 'start');
    doc.constraints.join = { type: 'coincident', refs: [start, 'p'] };
    doc.constraints.on = { type: 'pointOnCurve', refs: ['guide', start] };
    const markers: RelationMarker[] = layoutRelationMarkers(
        doc.geometries,
        doc.constraints,
        { x: 100, y: 100, scale: 2 },
        { width: 220, height: 200 },
    );
    expect(markers.map(({ id }: RelationMarker): string => id)).toEqual(['join', 'on']);
    const [a, b]: XY[] = markers.map(({ center }: RelationMarker): XY => center);
    expect(distance(a, { x: 110, y: 100 })).toBeLessThan(25);
    expect(distance(b, { x: 110, y: 100 })).toBeLessThan(25);
    expect(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))).toBeGreaterThan(relationBadgeSize);
});

test('tangent badges follow the solved contact, including when a line is picked second', (): void => {
    const doc: Sketch = empty();
    const g: Geometries = doc.geometries;
    const line: string = segment(g, { x: 0, y: 0 }, { x: 70, y: 0 }).line;
    g.o = { type: 'point', x: 20, y: 10 };
    g.inner = { type: 'point', x: 26, y: 10 };
    g.outer = { type: 'circle', center: 'o', radius: 10 };
    g.round = { type: 'circle', center: 'inner', radius: 4 };
    doc.constraints.lineTouch = { type: 'tangent', refs: ['outer', line] };
    doc.constraints.innerTouch = { type: 'tangent', refs: ['round', 'outer'] };
    const [lineTouch, innerTouch]: RelationMarker[] = layoutRelationMarkers(
        g,
        doc.constraints,
        { x: 100, y: 100, scale: 4 },
        { width: 400, height: 200 },
    );
    expect(distance(lineTouch.center, { x: 180, y: 100 })).toBeLessThan(25);
    expect(distance(innerTouch.center, { x: 220, y: 60 })).toBeLessThan(25);
});

test('the v2 template is independent and rejects malformed or misclassified records', (): void => {
    const doc: Sketch = empty();
    doc.geometries.p = { type: 'point', x: 0, y: 1 };
    expect(empty()).toEqual(schema.default);
    expect(empty().geometries).not.toHaveProperty('p');
    const { c }: ReturnType<typeof setup> = setup();
    const saved: string = c.save();
    for (const invalid of [
        { ...doc, unit: 'inch' },
        { ...doc, dimensions: undefined },
        { ...doc, entities: {} },
        { ...doc, geometries: { p: { type: 'point', x: 1 } } },
        { ...doc, constraints: { p: doc.geometries.p } },
    ]) {
        expect((): void => c.open(JSON.stringify(invalid))).toThrow('Invalid sketch format');
        expect(c.save()).toBe(saved);
    }
});

test('collinearity aligns two independent segments in one undoable command', (): void => {
    const c: Commands = new Commands(g);
    const refs: string[] = [];
    c.execute((d: Sketch): void => {
        refs.push(segment(d.geometries, { x: 0, y: 0 }, { x: 40, y: 0 }).line);
        refs.push(segment(d.geometries, { x: 50, y: 5 }, { x: 80, y: 7 }).line);
    });
    const saved: string = c.save();
    c.execute((d: Sketch): void => {
        d.constraints.rule = { type: 'collinear', refs };
    });
    expect(c.info.dof).toBe(6);
    c.open(c.save());
    expect(c.doc.constraints.rule.type).toBe('collinear');
    c.execute((d: Sketch): void => {
        delete d.constraints.rule;
    });
    c.undo();
    expect(c.doc.constraints.rule.type).toBe('collinear');
    expect(c.save()).not.toBe(saved);
});
/** Creates an editor with one rectangular sketch. */
function setup(): { c: Commands; edges: ReturnType<typeof rectangle> } {
    const c: Commands = new Commands(g);
    let edges!: ReturnType<typeof rectangle>;
    c.execute((data: Sketch): void => {
        edges = rectangle(data, { x: 0, y: 0 }, { x: 120, y: 60 });
    });
    return { c, edges };
}

test('parameter-driven geometry saves and reloads in four separate groups', (): void => {
    const { c, edges }: ReturnType<typeof setup> = setup();
    expect(c.info.dof).toBe(4);
    c.execute((doc: Sketch): void => {
        doc.expressions.h = { type: 'expression', name: 'H', formula: 'W > 100 ? W * sin(pi/6) : 20' };
        doc.expressions.w = { type: 'expression', name: 'W', formula: '140' };
        doc.dimensions.width = { type: 'length', refs: [edges[0].line], formula: 'W', offset: 10 };
        doc.dimensions.height = { type: 'length', refs: [edges[1].line], formula: 'H', offset: 10 };
    });
    expect(c.info.dof).toBe(2);
    const { start, end }: ReturnType<typeof segment> = edges[1];
    expect(distance(point(c.doc.geometries, start), point(c.doc.geometries, end))).toBeCloseTo(70);
    const saved: string = c.save();
    const exported: Sketch = readSketch(JSON.parse(saved));
    expect(exported).not.toHaveProperty('entities');
    expect(Object.keys(exported.geometries)).toHaveLength(12);
    expect(Object.keys(exported.constraints)).toHaveLength(8);
    expect(exported.expressions.w.formula).toBe('140');
    expect(exported.dimensions.height).toMatchObject({ type: 'length', refs: [edges[1].line], offset: 10 });
    expect(dimensionFormula(exported.expressions, exported.dimensions.height)).toBe('H');
    expect((): void =>
        c.execute((doc: Sketch): void => {
            doc.expressions.w = { type: 'expression', name: 'W', formula: 'H' };
        }),
    ).toThrow(/cycle/i);
    expect((): void =>
        c.execute((doc: Sketch): void => {
            doc.dimensions.bad = { type: 'length', refs: [edges[0].line], formula: '12', offset: 10 };
        }),
    ).toThrow();
    expect(c.save()).toBe(saved);
    c.undo();
    expect(c.info.dof).toBe(4);
    c.redo();
    expect(c.save()).toBe(saved);
    c.open(saved);
    expect(c.save()).toBe(saved);
    expect(c.info.dof).toBe(2);
    expect(c.canUndo).toBe(false);
});

test('dragging a dimension edits only its annotation and saves one undoable placement', (): void => {
    const { c, edges }: ReturnType<typeof setup> = setup();
    c.setDimension('length', [edges[0].line], '120');
    const key: string = Object.keys(c.doc.dimensions)[0];
    const before: string = c.save();
    const original: Sketch = c.doc;
    const baseline: XY = dimensionPlacement(dimensionLayout(original.geometries, original.dimensions[key], 2));
    const origin: XY = { x: 7, y: 3 };
    c.beginDimension(key, baseline, origin);
    expect(c.canUndo).toBe(false);
    expect((): string => c.save()).toThrow(SketchError);
    c.move({ x: 17, y: 8 });
    expect((): boolean => c.move({ x: Infinity, y: 0 })).toThrow(SketchError);
    c.move({ x: 87, y: -27 }, 100);
    const layout: DimensionLayout = dimensionLayout(c.doc.geometries, c.doc.dimensions[key], 2);
    expect(layout.handle.x - layout.origin.x).toBeCloseTo(80);
    expect(layout.handle.y - layout.origin.y).toBeCloseTo(-17);
    c.end();
    expect(c.doc.geometries).toBe(original.geometries);
    expect(c.doc.constraints).toBe(original.constraints);
    expect(c.doc.expressions).toBe(original.expressions);
    const after: string = c.save();
    c.undo();
    expect(c.save()).toBe(before);
    c.redo();
    expect(c.save()).toBe(after);
    c.beginDimension(key, dimensionPlacement(layout), origin);
    c.move({ x: 1, y: 100 });
    c.end(true);
    expect(c.save()).toBe(after);
    c.open(after);
    const reopened: DimensionLayout = dimensionLayout(c.doc.geometries, c.doc.dimensions[key], 4);
    expect(reopened.handle.x).toBeCloseTo(layout.handle.x);
    expect(reopened.handle.y).toBeCloseTo(layout.handle.y);
    c.setDimension('length', [edges[0].line], '130');
    expect(c.doc.dimensions[key].placement).toEqual({ x: 80, y: -17 });
});

test('live solve, single history step, failure retains last valid, escape restores', () => {
    const { c, edges } = setup();
    const key = edges[0].start;
    const before = c.save();
    c.begin(key);
    c.move({ x: 5, y: 3 });
    c.move({ x: 10, y: 6 });
    expect(point(c.doc.geometries, key).x).toBeCloseTo(10);
    expect(point(c.doc.geometries, edges[3].end).x).toBeCloseTo(10);
    expect(() => c.move({ x: NaN, y: 8 })).toThrow();
    c.end();
    expect(point(c.doc.geometries, key).x).toBeCloseTo(10);
    const after = c.save();
    c.undo();
    expect(c.save()).toBe(before);
    c.begin(key);
    c.move({ x: 20, y: 7 });
    c.end(true);
    expect(c.save()).toBe(before);
    c.redo();
    expect(c.save()).toBe(after);
});

test('dropping a line endpoint joins the lines and undo restores both the position and constraint', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const a: ReturnType<typeof segment> = segment(draft.geometries, { x: 0, y: 0 }, { x: 12, y: 0 });
    const b: ReturnType<typeof segment> = segment(draft.geometries, { x: 30, y: 10 }, { x: 46, y: 10 });
    c.open(JSON.stringify(draft));
    const before: string = c.save();
    c.begin(a.end);
    expect(c.move({ x: 28, y: 10 }, 3)).toBe(true);
    expect(c.snapPoint).toBe(b.start);
    expect(c.doc.constraints).toEqual({});
    c.end();
    const joined: string = c.save();
    expect(Object.values(c.doc.constraints)).toEqual([{ type: 'coincident', refs: [b.start, a.end] }]);
    expect(c.info.dof).toBe(6);
    c.undo();
    expect(c.save()).toBe(before);
    c.redo();
    expect(c.save()).toBe(joined);

    c.begin(b.line, { x: 37, y: 10 });
    expect(c.move({ x: 42, y: 14 }, 3)).toBe(true);
    c.end();
    expect(distance(point(c.doc.geometries, a.end), { x: 35, y: 14 })).toBeLessThan(1e-6);
    expect(distance(point(c.doc.geometries, a.end), point(c.doc.geometries, b.start))).toBeLessThan(1e-6);
    c.begin(a.end);
    c.move({ x: 37, y: 14 }, 3);
    expect(c.snapPoint).toBeUndefined();
    c.end();
    expect(Object.keys(c.doc.constraints)).toHaveLength(1);
});

test('leaving a snap target, cancelling a drag, or disabling snap does not create coincidence', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const a: ReturnType<typeof segment> = segment(draft.geometries, { x: 0, y: 0 }, { x: 12, y: 0 });
    draft.geometries.target = { type: 'point', x: 25, y: 5 };
    c.open(JSON.stringify(draft));
    const before: string = c.save();
    c.begin(a.end);
    c.move({ x: 24, y: 5 }, 2);
    expect(c.snapPoint).toBe('target');
    c.end(true);
    expect(c.save()).toBe(before);
    c.begin(a.end);
    c.move({ x: 24, y: 5 }, 2);
    c.move({ x: 19, y: 9 }, 2);
    c.end();
    expect(c.doc.constraints).toEqual({});
    c.begin(a.end);
    c.move({ x: 25, y: 5 });
    c.end();
    expect(c.doc.constraints).toEqual({});
    expect(distance(point(c.doc.geometries, a.end), point(c.doc.geometries, 'target'))).toBeLessThan(1e-6);
});

test('a redundant drop leaves only the previous valid geometry and relations', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const edge: ReturnType<typeof segment> = segment(draft.geometries, { x: 0, y: 0 }, { x: 20, y: 0 });
    draft.geometries.anchor = { type: 'point', x: 0, y: 0 };
    draft.geometries.target = { type: 'point', x: 0, y: 0 };
    draft.constraints.anchors = { type: 'fixed', refs: ['anchor'] };
    draft.constraints.targets = { type: 'fixed', refs: ['target'] };
    draft.constraints.join = { type: 'coincident', refs: ['anchor', edge.start] };
    c.open(JSON.stringify(draft));
    const before: string = c.save();
    c.begin(edge.start);
    c.move({ x: 1, y: 0 }, 2);
    expect(c.snapPoint).toBe('target');
    expect((): void => c.end()).toThrow(/Redundant constraints/);
    expect(c.active).toBe(false);
    expect(c.save()).toBe(before);
    expect(c.canUndo).toBe(false);
});

test('a horizontal line translates without adding a redundant constraint or changing its length', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const a: ReturnType<typeof segment> = segment(draft.geometries, { x: 2, y: 4 }, { x: 14, y: 4 });
    draft.constraints.h = { type: 'horizontal', refs: [a.line] };
    c.open(JSON.stringify(draft));
    c.begin(a.line, { x: 9, y: 4 });
    expect(c.move({ x: 12, y: 12 })).toBe(true);
    c.end();
    expect(distance(point(c.doc.geometries, a.start), { x: 5, y: 12 })).toBeLessThan(1e-6);
    expect(distance(point(c.doc.geometries, a.end), { x: 17, y: 12 })).toBeLessThan(1e-6);
    expect(c.doc.constraints).toEqual(draft.constraints);
});

test('the circle rim resizes about its center but does not overwrite a driving radius', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    draft.geometries.center = { type: 'point', x: 1, y: 2 };
    draft.geometries.anchor = { type: 'point', x: 1, y: 2 };
    draft.geometries.circle = { type: 'circle', center: 'center', radius: 10 };
    draft.constraints.fixed = { type: 'fixed', refs: ['anchor'] };
    draft.constraints.join = { type: 'coincident', refs: ['center', 'anchor'] };
    c.open(JSON.stringify(draft));
    c.begin('circle', { x: 11, y: 2 });
    expect(c.move({ x: 16, y: 2 })).toBe(true);
    c.end();
    expect(curve(c.doc.geometries, 'circle').radius).toBeCloseTo(15, 7);
    expect(point(c.doc.geometries, 'center')).toEqual(draft.geometries.center);
    c.setDimension('radius', ['circle'], '12');
    const driven: string = c.save();
    c.begin('circle', { x: 13, y: 2 });
    expect(c.move({ x: 21, y: 2 })).toBe(false);
    c.end();
    expect(c.save()).toBe(driven);
});

test('redundant direction, fixed drag, invalid file and no-op keep committed state', () => {
    const { c, edges } = setup();
    const key = edges[0].start;
    expect(() =>
        c.execute((d: Sketch): void => {
            d.constraints.dup = { type: 'horizontal', refs: [edges[0].line] };
        }),
    ).toThrow();
    c.execute((d: Sketch): void => {
        d.constraints.lock = { type: 'fixed', refs: [key] };
    });
    const saved = c.save();
    c.begin(key);
    expect(() => c.move({ x: 30, y: 5 })).toThrow('The endpoint is fixed');
    c.end();
    expect(() => c.open('{"version":1,"unit":"mm","entities":{}}')).toThrow(
        'Cannot open sketch version 1; this editor accepts only version 2.',
    );
    expect(c.save()).toBe(saved);
    c.undo();
    expect(c.doc.constraints.lock).toBeUndefined();
});

test('existing diagnostics can be shown in either language without losing their details', (): void => {
    const notice: Notice = { kind: 'constrained', error: new SketchError('unsatisfiedConstraint', { id: 'c1' }) };
    expect(formatNotice(notice, messages['en-US'])).toBe(
        'Movement limited by constraints · Constraint not satisfied: c1',
    );
    expect(formatNotice(notice, messages['zh-CN'])).toBe('约束受限 · 约束未满足：c1');
    expect(formatNotice({ kind: 'error', error: new SyntaxError('invalid token') }, messages['zh-CN'])).toContain(
        'invalid token',
    );
});

test('joins four points to the first without fixing it permanently, and undoes the batch together', (): void => {
    const c: Commands = new Commands(g);
    c.execute(({ geometries: data }: Sketch): void => {
        data.a = { type: 'point', x: 10, y: 20 };
        data.b = { type: 'point', x: 15, y: 30 };
        data.c = { type: 'point', x: 25, y: 8 };
        data.d = { type: 'point', x: 36, y: -3 };
    });
    const before: string = c.save();
    c.addRelation('coincident', ['a', 'b', 'c', 'd']);
    expect(point(c.doc.geometries, 'a')).toEqual({ type: 'point', x: 10, y: 20 });
    for (const key of ['b', 'c', 'd']) {
        expect(distance(point(c.doc.geometries, key), point(c.doc.geometries, 'a'))).toBeLessThan(1e-6);
    }
    expect(c.info.dof).toBe(2);
    const joined: string = c.save();
    c.undo();
    expect(c.save()).toBe(before);
    c.redo();
    expect(c.save()).toBe(joined);
    c.begin('a');
    expect(c.move({ x: 50, y: 60 })).toBe(true);
    c.end();
    expect(point(c.doc.geometries, 'd').x).toBeCloseTo(50);
});

test('aligns several segments to the first without moving its endpoints', (): void => {
    const c: Commands = new Commands(g);
    c.execute(({ geometries: data, constraints }: Sketch): void => {
        data.a = { type: 'point', x: 10, y: 20 };
        data.b = { type: 'point', x: 50, y: 20 };
        data.c = { type: 'point', x: 12, y: 40 };
        data.d = { type: 'point', x: 12, y: 50 };
        data.e = { type: 'point', x: 60, y: 40 };
        data.f = { type: 'point', x: 75, y: 55 };
        data.first = { type: 'line', start: 'a', end: 'b' };
        data.second = { type: 'line', start: 'c', end: 'd' };
        data.third = { type: 'line', start: 'e', end: 'f' };
        constraints.horizontal = { type: 'horizontal', refs: ['first'] };
    });
    c.addRelation('collinear', ['first', 'second', 'third']);
    expect(point(c.doc.geometries, 'a')).toEqual({ type: 'point', x: 10, y: 20 });
    expect(point(c.doc.geometries, 'b')).toEqual({ type: 'point', x: 50, y: 20 });
    for (const key of ['c', 'd', 'e', 'f']) {
        expect(point(c.doc.geometries, key).y).toBeCloseTo(20);
    }
    expect(c.info.dof).toBe(7);
});

test('rejects an incompatible follower without committing any of the relation batch', (): void => {
    const c: Commands = new Commands(g);
    c.execute(({ geometries: data, constraints }: Sketch): void => {
        data.a = { type: 'point', x: 10, y: 20 };
        data.b = { type: 'point', x: 15, y: 30 };
        data.c = { type: 'point', x: 25, y: 8 };
        constraints.fixed = { type: 'fixed', refs: ['c'] };
    });
    const before: string = c.save();
    expect((): void => c.addRelation('coincident', ['a', 'b', 'c'])).toThrow(SketchError);
    expect(c.save()).toBe(before);
});

test.each(['parallel', 'perpendicular'] as const)(
    'batches %s relative to a movable first segment',
    (relation: 'parallel' | 'perpendicular'): void => {
        const c: Commands = new Commands(g);
        const lines: ReturnType<typeof segment>[] = [];
        c.execute(({ geometries: data, constraints }: Sketch): void => {
            lines.push(segment(data, { x: 0, y: 0 }, { x: 30, y: 0 }));
            const second: ReturnType<typeof segment> = segment(
                data,
                { x: 50, y: 20 },
                relation === 'parallel' ? { x: 50, y: 45 } : { x: 75, y: 20 },
            );
            lines.push(second, segment(data, { x: 90, y: 25 }, { x: 120, y: 45 }));
            constraints.fixedStart = { type: 'fixed', refs: [second.start] };
            constraints.fixedEnd = { type: 'fixed', refs: [second.end] };
        });
        const before: string = c.save();
        const [first, second, third]: ReturnType<typeof segment>[] = lines;
        c.addRelation(relation, [first.line, second.line, third.line]);
        const data: Geometries = c.doc.geometries;
        expect(point(data, first.start).x).toBeCloseTo(point(data, first.end).x);
        const axis: 'x' | 'y' = relation === 'parallel' ? 'x' : 'y';
        expect(point(data, third.start)[axis]).toBeCloseTo(point(data, third.end)[axis]);
        c.undo();
        expect(c.save()).toBe(before);
    },
);

test.each(['horizontal', 'vertical'] as const)(
    'applies %s independently to three selected segments',
    (relation: 'horizontal' | 'vertical'): void => {
        const c: Commands = new Commands(g);
        const lines: ReturnType<typeof segment>[] = [];
        c.execute(({ geometries: data }: Sketch): void => {
            lines.push(segment(data, { x: 0, y: 0 }, { x: 30, y: 10 }));
            lines.push(
                segment(data, { x: 40, y: 30 }, relation === 'horizontal' ? { x: 40, y: 60 } : { x: 52, y: 30 }),
            );
            lines.push(segment(data, { x: 80, y: 55 }, { x: 70, y: 45 }));
        });
        c.addRelation(
            relation,
            lines.map(({ line }: ReturnType<typeof segment>): string => line),
        );
        const axis: 'x' | 'y' = relation === 'horizontal' ? 'y' : 'x';
        for (const { start, end } of lines) {
            expect(point(c.doc.geometries, start)[axis]).toBeCloseTo(point(c.doc.geometries, end)[axis]);
        }
    },
);

test('fixes every selected point and releases the batch with one undo', (): void => {
    const c: Commands = new Commands(g);
    c.execute(({ geometries: data }: Sketch): void => {
        data.a = { type: 'point', x: 1, y: 2 };
        data.b = { type: 'point', x: 3, y: 4 };
        data.c = { type: 'point', x: 5, y: 6 };
    });
    const before: string = c.save();
    c.addRelation('fixed', ['a', 'b', 'c']);
    expect(c.info.dof).toBe(0);
    c.undo();
    expect(c.save()).toBe(before);
});

test('shares a length formula across new and existing dimensions without replacing their labels', (): void => {
    const c: Commands = new Commands(g);
    const lines: ReturnType<typeof segment>[] = [];
    c.execute(({ geometries: data, dimensions, expressions }: Sketch): void => {
        lines.push(segment(data, { x: 0, y: 0 }, { x: 30, y: 0 }));
        lines.push(segment(data, { x: 40, y: 20 }, { x: 62, y: 41 }));
        lines.push(segment(data, { x: 80, y: 65 }, { x: 75, y: 45 }));
        dimensions.existing = { type: 'length', refs: [lines[0].line], formula: '30', offset: 19 };
        expressions.w = { type: 'expression', name: 'W', formula: '40' };
    });
    const before: string = c.save();
    const refs: string[] = lines.map(({ line }: ReturnType<typeof segment>): string => line);
    const original: typeof c.doc.dimensions.existing = c.doc.dimensions.existing;
    c.setLengths(refs, 'W / 2');
    expect(c.doc.dimensions.existing).toEqual(original);
    const added: Expression[] = Object.values(c.doc.expressions).filter(
        (item: Expression): boolean => item.name !== 'W',
    );
    expect(added.map((item: Expression): string => item.name)).toEqual(['L1', 'L2', 'L3']);
    expect(added.every((item: Expression): boolean => item.formula === 'W / 2')).toBe(true);
    for (const { start, end } of lines) {
        expect(distance(point(c.doc.geometries, start), point(c.doc.geometries, end))).toBeCloseTo(20);
    }
    const applied: string = c.save();
    expect((): void => c.setLengths(refs, 'W - 40')).toThrow(SketchError);
    expect(c.save()).toBe(applied);
    c.undo();
    expect(c.save()).toBe(before);
});

test('drives the distance between initially overlapping points using an expression', (): void => {
    const c: Commands = new Commands(g);
    c.execute((doc: Sketch): void => {
        doc.geometries.a = { type: 'point', x: 0, y: 0 };
        doc.geometries.b = { type: 'point', x: 0, y: 0 };
        doc.constraints.anchor = { type: 'fixed', refs: ['a'] };
        doc.expressions.span = { type: 'expression', name: 'Span', formula: '20' };
    });
    const before: string = c.save();
    c.setDimension('distance', ['b', 'a'], 'Span');
    expect(point(c.doc.geometries, 'a')).toMatchObject({ x: 0, y: 0 });
    expect(distance(point(c.doc.geometries, 'a'), point(c.doc.geometries, 'b'))).toBeCloseTo(20);
    const [key]: string[] = Object.keys(c.doc.dimensions);
    c.setDimension('distance', ['a', 'b'], 'Span / 2');
    expect(Object.keys(c.doc.dimensions)).toEqual([key]);
    expect(distance(point(c.doc.geometries, 'a'), point(c.doc.geometries, 'b'))).toBeCloseTo(10);
    c.undo();
    c.undo();
    expect(c.save()).toBe(before);
});

test('rejects a positive distance between points constrained to coincide', (): void => {
    const c: Commands = new Commands(g);
    c.execute((doc: Sketch): void => {
        doc.geometries.a = { type: 'point', x: 0, y: 0 };
        doc.geometries.b = { type: 'point', x: 0, y: 0 };
        doc.constraints.join = { type: 'coincident', refs: ['a', 'b'] };
    });
    expect(Object.keys(c.doc.constraints)).toEqual(['join']);
    const before: string = c.save();
    expect((): void => c.setDimension('distance', ['a', 'b'], '20')).toThrow(SketchError);
    expect(c.save()).toBe(before);
});

test('measures a point to the supporting line even outside the segment and in either selection order', (): void => {
    const c: Commands = new Commands(g);
    c.execute((doc: Sketch): void => {
        doc.geometries.a = { type: 'point', x: 0, y: 0 };
        doc.geometries.b = { type: 'point', x: 20, y: 0 };
        doc.geometries.p = { type: 'point', x: 50, y: -7 };
        doc.geometries.axis = { type: 'line', start: 'a', end: 'b' };
        doc.constraints.aFixed = { type: 'fixed', refs: ['a'] };
        doc.constraints.bFixed = { type: 'fixed', refs: ['b'] };
    });
    c.setDimension('distance', ['axis', 'p'], '15');
    expect(point(c.doc.geometries, 'p').y).toBeCloseTo(-15);
    expect(point(c.doc.geometries, 'p').x).toBeCloseTo(50);
    c.setDimension('distance', ['p', 'axis'], '8');
    expect(point(c.doc.geometries, 'p').y).toBeCloseTo(-8);
    expect(Object.keys(c.doc.dimensions)).toHaveLength(1);
});

test('line-to-line distance requires an explicit parallel constraint and drives perpendicular separation', (): void => {
    const c: Commands = new Commands(g);
    c.execute((doc: Sketch): void => {
        doc.geometries.a = { type: 'point', x: 0, y: 0 };
        doc.geometries.b = { type: 'point', x: 30, y: 0 };
        doc.geometries.c = { type: 'point', x: 50, y: 5 };
        doc.geometries.d = { type: 'point', x: 80, y: 5 };
        doc.geometries.first = { type: 'line', start: 'a', end: 'b' };
        doc.geometries.second = { type: 'line', start: 'c', end: 'd' };
        doc.constraints.aFixed = { type: 'fixed', refs: ['a'] };
        doc.constraints.bFixed = { type: 'fixed', refs: ['b'] };
    });
    const before: string = c.save();
    expect((): void => c.setDimension('distance', ['first', 'second'], '12')).toThrow(
        'requires an existing Parallel constraint',
    );
    expect(c.save()).toBe(before);
    c.addRelation('parallel', ['first', 'second']);
    c.setDimension('distance', ['first', 'second'], '12');
    expect(point(c.doc.geometries, 'c').y).toBeCloseTo(12);
    expect(point(c.doc.geometries, 'd').y).toBeCloseTo(12);
    const solved: string = c.save();
    c.open(solved);
    expect(c.save()).toBe(solved);
});

test('drives a clockwise angle in degrees and leaves the sketch unchanged for an out-of-range angle', (): void => {
    const c: Commands = new Commands(g);
    c.execute((doc: Sketch): void => {
        doc.geometries.a = { type: 'point', x: 0, y: 0 };
        doc.geometries.b = { type: 'point', x: 30, y: 0 };
        doc.geometries.c = { type: 'point', x: 50, y: 20 };
        doc.geometries.d = { type: 'point', x: 80, y: 10 };
        doc.geometries.first = { type: 'line', start: 'a', end: 'b' };
        doc.geometries.second = { type: 'line', start: 'c', end: 'd' };
        doc.constraints.aFixed = { type: 'fixed', refs: ['a'] };
        doc.constraints.bFixed = { type: 'fixed', refs: ['b'] };
        doc.constraints.cFixed = { type: 'fixed', refs: ['c'] };
    });
    c.setDimension('angle', ['first', 'second'], '120 / 2');
    const tip: ReturnType<typeof point> = point(c.doc.geometries, 'd');
    expect((Math.atan2(tip.y - 20, tip.x - 50) * 180) / Math.PI).toBeCloseTo(-60);
    const before: string = c.save();
    expect((): void => c.setDimension('angle', ['first', 'second'], '181')).toThrow('between 0 and 180 degrees');
    expect(c.save()).toBe(before);
    for (const degrees of [0, 180]) {
        c.setDimension('angle', ['first', 'second'], String(degrees));
        const end: ReturnType<typeof point> = point(c.doc.geometries, 'd');
        expect(Math.abs((Math.atan2(end.y - 20, end.x - 50) * 180) / Math.PI)).toBeCloseTo(degrees);
        const layout: DimensionLayout = dimensionLayout(c.doc.geometries, Object.values(c.doc.dimensions)[0], 3);
        expect(Number.isFinite(layout.handle.x) && Number.isFinite(layout.handle.y)).toBe(true);
        expect(layout.arc?.sweep ?? 0).toBeCloseTo((degrees * Math.PI) / 180);
    }
});

test('angle annotations meet both supporting lines at their intersection and keep the sweep on the opposite side', (): void => {
    const doc: Sketch = empty();
    const slope: number = Math.sqrt(3);
    const first: string = segment(doc.geometries, { x: 2, y: 0 }, { x: 16, y: 0 }).line;
    const second: string = segment(doc.geometries, { x: 2, y: 2 * slope }, { x: 6, y: 6 * slope }).line;
    doc.dimensions.angle = { type: 'angle', refs: [first, second], formula: '60', offset: -26 };
    const initial: DimensionLayout = dimensionLayout(doc.geometries, doc.dimensions.angle, 2);
    expect(initial.origin.x).toBeCloseTo(0);
    expect(initial.origin.y).toBeCloseTo(0);
    expect(initial.arc?.start).toBeCloseTo(0);
    expect(initial.arc?.sweep).toBeCloseTo(Math.PI / 3);
    const moved: DimensionLayout = dimensionLayout(
        doc.geometries,
        { ...doc.dimensions.angle, placement: { x: -30, y: -10 } },
        2,
    );
    expect(moved.arc?.start).toBeCloseTo(Math.PI);
    expect(moved.arc?.sweep).toBeCloseTo(Math.PI / 3);
    expect(moved.handle.x).toBeCloseTo(-30);
    expect(moved.handle.y).toBeCloseTo(-10);
    expect(moved.arrows[0].tip.y).toBeCloseTo(0);
    expect(moved.arrows[1].tip.y).toBeCloseTo(slope * moved.arrows[1].tip.x);
});

test.each(['circle', 'arc'] as const)(
    'draws a %s, drives its radius, and preserves it when reopening',
    (tool: 'circle' | 'arc'): void => {
        const c: Commands = new Commands(g);
        const center: XY = { x: 3, y: 4 };
        const rim: XY = { x: 13, y: 4 };
        c.execute((doc: Sketch): void => {
            if (tool === 'arc') {
                drawArc(doc, 'center', center, rim, { x: 3, y: 14 });
            } else {
                draw(doc, tool, center, rim);
            }
        });
        const key: string = Object.keys(c.doc.geometries).find(
            (id: string): boolean => c.doc.geometries[id].type === tool,
        )!;
        const initial: Curve = curve(c.doc.geometries, key);
        const before: string = c.save();
        c.setDimension('radius', [key], '25');
        expect(curve(c.doc.geometries, key)).toEqual({ ...initial, radius: 25 });
        if (initial.type === 'arc') {
            expect(initial.sweepAngle).toBeCloseTo(Math.PI / 2);
        }
        const solved: string = c.save();
        c.undo();
        expect(c.save()).toBe(before);
        c.open(solved);
        expect(c.save()).toBe(solved);
        c.execute((doc: Sketch): void => remove(doc, [key]));
        expect(c.doc.geometries).toEqual({});
        expect(c.doc.dimensions).toEqual({});
        expect(c.doc.expressions).toEqual({});
    },
);

test.each<[string, XY, XY, XY, number, number]>([
    ['minor', { x: 13, y: 4 }, { x: 3, y: 14 }, { x: 9, y: 12 }, 0, Math.PI / 2],
    ['minor with reversed endpoints', { x: 3, y: 14 }, { x: 13, y: 4 }, { x: 9, y: 12 }, 0, Math.PI / 2],
    ['major', { x: 13, y: 4 }, { x: 3, y: 14 }, { x: -7, y: 4 }, Math.PI / 2, (3 * Math.PI) / 2],
])(
    'saves a %s three-point arc in the existing format',
    (_case: string, a: XY, b: XY, through: XY, start: number, sweep: number): void => {
        const c: Commands = new Commands(g);
        c.execute((doc: Sketch): void => drawArc(doc, 'threePoint', a, b, through));
        const saved: string = c.save();
        const exported: Sketch = readSketch(JSON.parse(saved));
        const arc: Geometry | undefined = Object.values(exported.geometries).find(
            (item: Geometry): boolean => item.type === 'arc',
        );
        if (arc?.type !== 'arc') {
            throw new Error('Expected the saved sketch to contain an arc');
        }
        expect(Object.keys(arc).sort()).toEqual(['center', 'radius', 'startAngle', 'sweepAngle', 'type']);
        expect(Object.keys(exported.geometries)).toHaveLength(2);
        const center: XY = point(exported.geometries, arc.center);
        expect(center.x).toBeCloseTo(3);
        expect(center.y).toBeCloseTo(4);
        expect(arc.radius).toBeCloseTo(10);
        expect(arc.startAngle).toBeCloseTo(start);
        expect(arc.sweepAngle).toBeCloseTo(sweep);
        c.open(saved);
        expect(c.save()).toBe(saved);
    },
);

test('rejects repeated or collinear arc picks without changing the sketch', (): void => {
    const c: Commands = new Commands(g);
    const a: XY = { x: 0, y: 0 };
    const b: XY = { x: 10, y: 0 };
    const before: string = c.save();
    for (const through of [a, { x: 5, y: 0 }]) {
        expect((): void => c.execute((doc: Sketch): void => drawArc(doc, 'threePoint', a, b, through))).toThrow(
            SketchError,
        );
    }
    expect(c.save()).toBe(before);
    expect(c.canUndo).toBe(false);
});

test.each(['start', 'end'] as const)(
    'drags an arc %s on its original radius and keeps the far end fixed',
    (part: ArcPart): void => {
        const c: Commands = new Commands(g);
        const draft: Sketch = empty();
        draft.geometries.center = { type: 'point', x: 0, y: 0 };
        draft.geometries.arc = { type: 'arc', center: 'center', radius: 10, startAngle: 0, sweepAngle: Math.PI / 2 };
        const ref: string = arcPointId('arc', part);
        const other: string = arcPointId('arc', part === 'start' ? 'end' : 'start');
        const start: XY = pointPosition(draft.geometries, ref);
        const opposite: XY = pointPosition(draft.geometries, other);
        const edge: ReturnType<typeof segment> = segment(draft.geometries, start, { x: 28, y: 24 });
        draft.constraints.join = { type: 'coincident', refs: [ref, edge.start] };
        c.open(JSON.stringify(draft));
        c.setDimension('radius', ['arc'], '10');
        c.begin(ref);
        const target: XY = part === 'start' ? { x: 12, y: 4 } : { x: -4, y: 11 };
        expect(c.move(target)).toBe(true);
        const valid: Geometries = c.doc.geometries;
        expect(distance(pointPosition(valid, ref), target)).toBeLessThan(1e-6);
        expect(distance(pointPosition(valid, other), opposite)).toBeLessThan(1e-6);
        expect(distance(point(valid, edge.start), target)).toBeLessThan(1e-6);
        expect(distance(point(valid, 'center'), { x: 0, y: 0 })).toBeGreaterThan(1);
        expect(curve(valid, 'arc').radius).toBeCloseTo(10, 7);
        expect((): boolean => c.move({ x: 40, y: 40 })).toThrow(/at its current radius/);
        expect(c.doc.geometries).toBe(valid);
        c.end();
    },
);

test.each(['center', 'arc'] as const)(
    '%s translates a major arc and its shared midpoint without changing the sweep',
    (grab: 'center' | 'arc'): void => {
        const c: Commands = new Commands(g);
        const draft: Sketch = empty();
        draft.geometries.center = { type: 'point', x: 4, y: 5 };
        draft.geometries.arc = {
            type: 'arc',
            center: 'center',
            radius: 10,
            startAngle: (350 * Math.PI) / 180,
            sweepAngle: (240 * Math.PI) / 180,
        };
        const mid: XY = pointPosition(draft.geometries, 'arc:mid');
        const edge: ReturnType<typeof segment> = segment(draft.geometries, mid, { x: 28, y: 24 });
        c.open(JSON.stringify(draft));
        c.addRelation('coincident', ['arc:mid', edge.start]);
        c.setDimension('radius', ['arc'], '10');
        const origin: XY = grab === 'center' ? point(c.doc.geometries, 'center') : mid;
        c.begin(grab, origin);
        expect(c.move({ x: origin.x + 3, y: origin.y + 4 })).toBe(true);
        c.end();
        expect(curve(c.doc.geometries, 'arc')).toEqual(draft.geometries.arc);
        expect(distance(point(c.doc.geometries, 'center'), { x: 7, y: 9 })).toBeLessThan(1e-6);
        expect(distance(point(c.doc.geometries, edge.start), { x: mid.x + 3, y: mid.y + 4 })).toBeLessThan(1e-6);
        const saved: string = c.save();
        c.open(saved);
        expect(c.save()).toBe(saved);
        c.execute((next: Sketch): void => remove(next, ['arc']));
        expect(c.doc.constraints).toEqual({});
    },
);

test('dragging a major arc midpoint changes only its radius, even with a coincident point', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const center: XY = { x: 4, y: 5 };
    const arc: Arc = {
        type: 'arc',
        center: 'center',
        radius: 10,
        startAngle: (350 * Math.PI) / 180,
        sweepAngle: (240 * Math.PI) / 180,
    };
    draft.geometries.center = { type: 'point', ...center };
    draft.geometries.arc = arc;
    const mid: XY = pointPosition(draft.geometries, 'arc:mid');
    const edge: ReturnType<typeof segment> = segment(draft.geometries, mid, { x: 28, y: 24 });
    draft.constraints.join = { type: 'coincident', refs: ['arc:mid', edge.start] };
    c.open(JSON.stringify(draft));
    const before: string = c.save();
    const origin: XY = { x: mid.x + 0.5, y: mid.y - 0.25 };
    const unit: XY = { x: (mid.x - center.x) / arc.radius, y: (mid.y - center.y) / arc.radius };
    c.begin('arc:mid', origin);
    const tangential: XY = { x: origin.x - 6 * unit.y, y: origin.y + 6 * unit.x };
    expect(c.move(tangential)).toBe(true);
    expect(curve(c.doc.geometries, 'arc').radius).toBeCloseTo(10, 7);
    expect(c.move({ x: tangential.x + 5 * unit.x, y: tangential.y + 5 * unit.y })).toBe(true);
    const valid: Geometries = c.doc.geometries;
    const actual: Curve = curve(valid, 'arc');
    if (actual.type !== 'arc') {
        throw new Error('Expected the resized arc');
    }
    expect(actual.radius).toBeCloseTo(15, 7);
    expect(actual.startAngle).toBeCloseTo(arc.startAngle, 7);
    expect(actual.startAngle + actual.sweepAngle).toBeCloseTo(arc.startAngle + arc.sweepAngle, 7);
    expect(distance(point(valid, 'center'), center)).toBeLessThan(1e-6);
    expect(distance(point(valid, edge.start), pointPosition(valid, 'arc:mid'))).toBeLessThan(1e-6);
    expect((): boolean => c.move({ x: origin.x - 11 * unit.x, y: origin.y - 11 * unit.y })).toThrow(/radius/i);
    expect(c.doc.geometries).toBe(valid);
    c.end();
    expect(c.doc.constraints).toEqual(draft.constraints);
    const after: string = c.save();
    c.undo();
    expect(c.save()).toBe(before);
    c.redo();
    expect(c.save()).toBe(after);
});

test('dragging the arc midpoint cannot move an arc with a driving radius', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    draft.geometries.center = { type: 'point', x: 4, y: 5 };
    draft.geometries.arc = { type: 'arc', center: 'center', radius: 10, startAngle: 0, sweepAngle: Math.PI };
    c.open(JSON.stringify(draft));
    c.setDimension('radius', ['arc'], '10');
    const before: string = c.save();
    c.begin('arc:mid');
    expect(c.move({ x: 4, y: 20 })).toBe(false);
    c.end();
    expect(c.save()).toBe(before);
});

test('dropping on an arc endpoint stores the subpoint reference without adding a point record', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    draft.geometries.center = { type: 'point', x: 0, y: 0 };
    draft.geometries.arc = { type: 'arc', center: 'center', radius: 10, startAngle: 0, sweepAngle: Math.PI / 2 };
    const edge: ReturnType<typeof segment> = segment(draft.geometries, { x: 20, y: 0 }, { x: 30, y: 0 });
    c.open(JSON.stringify(draft));
    c.begin(edge.start);
    expect(c.move({ x: 11, y: 0 }, 2)).toBe(true);
    expect(c.snapPoint).toBe('arc:start');
    c.end();
    expect(Object.values(c.doc.constraints)).toEqual([{ type: 'coincident', refs: ['arc:start', edge.start] }]);
    expect(Object.keys(c.doc.geometries).sort()).toEqual(Object.keys(draft.geometries).sort());
});

test('named angle and radius equations follow parameter changes and renames without changing their links', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const a: string = segment(draft.geometries, { x: 0, y: 0 }, { x: 30, y: 0 }).line;
    const b: string = segment(draft.geometries, { x: 40, y: 40 }, { x: 70, y: 70 }).line;
    draft.geometries.center = { type: 'point', x: 80, y: 30 };
    draft.geometries.circle = { type: 'circle', center: 'center', radius: 10 };
    draft.expressions.angle = { type: 'expression', name: 'angle', formula: '45' };
    draft.expressions.a10 = { type: 'expression', name: 'A10', formula: '5' };
    c.open(JSON.stringify(draft));
    c.setDimension('angle', [a, b], 'angle');
    c.setDimension('radius', ['circle'], '20');
    const [angleId, angle]: [string, Expression] = Object.entries(c.doc.expressions).find(
        ([, item]: [string, Expression]): boolean => item.name === 'A1',
    )!;
    const radius: Expression = Object.values(c.doc.expressions).find(
        (item: Expression): boolean => item.name === 'R1',
    )!;
    expect(formatDimensionEquation(angle, c.info.values)).toBe('A1=angle=45');
    expect(formatDimensionEquation(radius, c.info.values)).toBe('R1=20');
    c.setDimension('radius', ['circle'], 'A1 / 3 + A10');
    const dimensions: Sketch['dimensions'] = c.doc.dimensions;
    const before: string = c.save();
    expect((): void => c.execute((doc: Sketch): void => updateExpression(doc, angleId, 'A10', 'angle'))).toThrow(
        SketchError,
    );
    expect(c.save()).toBe(before);
    c.execute((doc: Sketch): void => updateExpression(doc, angleId, 'Tilt', 'angle'));
    expect(c.doc.dimensions).toEqual(dimensions);
    expect(formatDimensionEquation(c.doc.expressions[angleId], c.info.values)).toBe('Tilt=angle=45');
    expect(c.info.values.get('A1')).toBeUndefined();
    expect(Object.values(c.doc.expressions).find((item: Expression): boolean => item.name === 'R1')?.formula).toBe(
        'Tilt / 3 + A10',
    );
    c.undo();
    expect(c.save()).toBe(before);
    c.redo();
    c.execute((doc: Sketch): void => updateExpression(doc, 'angle', 'angle', '60'));
    expect(curve(c.doc.geometries, 'circle').radius).toBeCloseTo(25);
});

test('opening inline v2 dimensions adds distinct names without changing existing parameter names', (): void => {
    const c: Commands = new Commands(g);
    const old: Sketch = empty();
    const edge: ReturnType<typeof segment> = segment(old.geometries, { x: 0, y: 0 }, { x: 30, y: 0 });
    old.expressions.width = { type: 'expression', name: 'L1', formula: '40' };
    old.dimensions.widthDim = { type: 'length', refs: [edge.line], formula: 'L1 / 2', offset: 13 };
    c.open(JSON.stringify(old));
    expect(Object.values(c.doc.expressions).map((item: Expression): string => item.name)).toEqual(['L1', 'L2']);
    expect(c.info.values.get('L2')).toBe(20);
    expect(c.doc.dimensions.widthDim.offset).toBe(13);
    const saved: string = c.save();
    c.open(saved);
    expect(c.save()).toBe(saved);
    old.dimensions.widthDim = { ...old.dimensions.widthDim, formula: 'L2' };
    expect((): void => c.open(JSON.stringify(old))).toThrow('L2');
    expect(c.save()).toBe(saved);
});

test.each([
    ['horizontalAlignment', 'y', 'x'],
    ['verticalAlignment', 'x', 'y'],
] as const)(
    '%s constrains only one coordinate, including a circular arc point',
    (type: 'horizontalAlignment' | 'verticalAlignment', aligned: keyof XY, free: keyof XY): void => {
        const c: Commands = new Commands(g);
        const draft: Sketch = empty();
        draft.geometries.center = { type: 'point', x: 5, y: 7 };
        draft.geometries.arc = { type: 'arc', center: 'center', radius: 5, startAngle: 0, sweepAngle: Math.PI / 2 };
        draft.geometries.a = { type: 'point', x: -18, y: -11 };
        draft.geometries.b = { type: 'point', x: -10, y: -9 };
        c.open(JSON.stringify(draft));
        const before: number = c.info.dof;
        c.addRelation(type, ['arc:mid', 'a', 'b']);
        const pos: XY = pointPosition(c.doc.geometries, 'arc:mid');
        for (const key of ['a', 'b']) {
            expect(point(c.doc.geometries, key)[aligned]).toBeCloseTo(pos[aligned], 7);
            expect(point(c.doc.geometries, key)[free]).toBe(point(draft.geometries, key)[free]);
        }
        expect(c.info.dof).toBe(before - 2);
        expect(Object.keys(c.doc.constraints)).toHaveLength(2);
    },
);

test('a midpoint accepts the segment first and malformed mixed selections leave history unchanged', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const edge: ReturnType<typeof segment> = segment(draft.geometries, { x: 0, y: 0 }, { x: 12, y: 6 });
    draft.constraints.first = { type: 'fixed', refs: [edge.start] };
    draft.constraints.second = { type: 'fixed', refs: [edge.end] };
    draft.geometries.p = { type: 'point', x: 4, y: 12 };
    c.open(JSON.stringify(draft));
    const before: string = c.save();
    expect((): void => c.addRelation('midpoint', ['p', edge.start])).toThrow(SketchError);
    expect((): void => c.addRelation('pointOnCurve', ['p', edge.line, edge.start])).toThrow(SketchError);
    expect(c.save()).toBe(before);
    c.addRelation('midpoint', [edge.line, 'p']);
    expect(distance(point(c.doc.geometries, 'p'), { x: 6, y: 3 })).toBeLessThan(1e-6);
    const saved: string = c.save();
    c.undo();
    expect(c.save()).toBe(before);
    c.open(saved);
    expect(c.save()).toBe(saved);
});

test.each(['line', 'circle', 'arc'] as const)(
    'constrains a point to the supporting geometry of a %s',
    (kind: 'line' | 'circle' | 'arc'): void => {
        const c: Commands = new Commands(g);
        const draft: Sketch = empty();
        draft.geometries.p = {
            type: 'point',
            x: kind === 'line' ? 16 : kind === 'arc' ? -10 : 0,
            y: kind === 'line' ? 4 : 0,
        };
        let subject: string = 'round';
        if (kind === 'line') {
            const edge: ReturnType<typeof segment> = segment(draft.geometries, { x: 0, y: 0 }, { x: 10, y: 0 });
            draft.constraints.first = { type: 'fixed', refs: [edge.start] };
            draft.constraints.second = { type: 'fixed', refs: [edge.end] };
            subject = edge.line;
        } else {
            draft.geometries.center = { type: 'point', x: 0, y: 0 };
            draft.constraints.fixed = { type: 'fixed', refs: ['center'] };
            draft.geometries.round =
                kind === 'circle'
                    ? { type: 'circle', center: 'center', radius: 6 }
                    : { type: 'arc', center: 'center', radius: 6, startAngle: 0, sweepAngle: Math.PI / 2 };
        }
        c.open(JSON.stringify(draft));
        if (kind !== 'line') {
            c.setDimension('radius', [subject], '6');
        }
        const before: number = c.info.dof;
        c.addRelation('pointOnCurve', [subject, 'p']);
        const expected: XY = { x: kind === 'line' ? 16 : kind === 'arc' ? -6 : 6, y: 0 };
        expect(distance(point(c.doc.geometries, 'p'), expected)).toBeLessThan(1e-6);
        expect(c.info.dof).toBe(before - 1);
    },
);

test('equal length propagates an edited driving dimension through the whole batch', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    const edges: ReturnType<typeof segment>[] = [7, 11, 5].map((width: number, i: number): ReturnType<typeof segment> =>
        segment(draft.geometries, { x: 0, y: i * 10 }, { x: width, y: i * 10 }),
    );
    c.open(JSON.stringify(draft));
    c.addRelation(
        'equalLength',
        edges.map((edge: ReturnType<typeof segment>): string => edge.line),
    );
    c.setDimension('length', [edges[0].line], '24');
    for (const { start, end } of edges) {
        expect(distance(point(c.doc.geometries, start), point(c.doc.geometries, end))).toBeCloseTo(24, 7);
    }
});

test('an arc and a circle can share both the center and a driven radius', (): void => {
    const c: Commands = new Commands(g);
    const draft: Sketch = empty();
    draft.geometries.a = { type: 'point', x: 1, y: 2 };
    draft.geometries.b = { type: 'point', x: 10, y: 9 };
    draft.geometries.arc = { type: 'arc', center: 'a', radius: 4, startAngle: 1, sweepAngle: 2 };
    draft.geometries.circle = { type: 'circle', center: 'b', radius: 9 };
    c.open(JSON.stringify(draft));
    c.addRelation('concentric', ['arc', 'circle']);
    c.addRelation('equalRadius', ['circle', 'arc']);
    c.setDimension('radius', ['arc'], '12');
    expect(distance(point(c.doc.geometries, 'a'), point(c.doc.geometries, 'b'))).toBeLessThan(1e-6);
    expect(curve(c.doc.geometries, 'circle').radius).toBeCloseTo(12, 7);
    const saved: string = c.save();
    c.open(saved);
    expect(c.save()).toBe(saved);
});

test.each(['circle', 'arc'] as const)(
    'a line is tangent to a %s without adding a contact point',
    (kind: 'circle' | 'arc'): void => {
        const c: Commands = new Commands(g);
        const draft: Sketch = empty();
        const edge: ReturnType<typeof segment> = segment(draft.geometries, { x: 0, y: 0 }, { x: 12, y: 0 });
        draft.constraints.first = { type: 'fixed', refs: [edge.start] };
        draft.constraints.second = { type: 'fixed', refs: [edge.end] };
        draft.geometries.center = { type: 'point', x: 5, y: 7 };
        draft.geometries.shape =
            kind === 'circle'
                ? { type: 'circle', center: 'center', radius: 4 }
                : { type: 'arc', center: 'center', radius: 4, startAngle: 0, sweepAngle: Math.PI };
        c.open(JSON.stringify(draft));
        c.setDimension('radius', ['shape'], '4');
        c.addRelation('tangent', ['shape', edge.line]);
        expect(Math.abs(point(c.doc.geometries, 'center').y)).toBeCloseTo(4, 7);
        expect(Object.keys(c.doc.geometries)).toHaveLength(5);
    },
);

test.each([
    { label: 'external', start: 17, smallRadius: 4, span: 14 },
    { label: 'internal', start: 2, smallRadius: 4, span: 6 },
    { label: 'coincident seeds', start: 0, smallRadius: 10, span: 20 },
])(
    'solves $label circular tangency',
    ({ start, smallRadius, span }: { label: string; start: number; smallRadius: number; span: number }): void => {
        const c: Commands = new Commands(g);
        const draft: Sketch = empty();
        draft.geometries.a = { type: 'point', x: 0, y: 0 };
        draft.geometries.b = { type: 'point', x: start, y: 0 };
        draft.geometries.arc = { type: 'arc', center: 'a', radius: 10, startAngle: 0, sweepAngle: Math.PI / 2 };
        draft.geometries.circle = { type: 'circle', center: 'b', radius: smallRadius };
        c.open(JSON.stringify(draft));
        c.setDimension('radius', ['arc'], '10');
        c.setDimension('radius', ['circle'], String(smallRadius));
        c.addRelation('tangent', ['arc', 'circle']);
        expect(distance(point(c.doc.geometries, 'a'), point(c.doc.geometries, 'b'))).toBeCloseTo(span, 7);
    },
);

test('deleting dimensions retains expressions with direct or transitive users and removes unused ones', (): void => {
    const { c, edges }: ReturnType<typeof setup> = setup();
    c.setLengths([edges[0].line], '120');
    c.setLengths([edges[1].line], 'L1 / 2');
    c.execute((doc: Sketch): void => {
        draw(doc, 'circle', { x: 150, y: 0 }, { x: 170, y: 0 });
        doc.expressions.out = { type: 'expression', name: 'Out', formula: 'L2 / 3' };
    });
    const circle: string = Object.keys(c.doc.geometries).find(
        (key: string): boolean => c.doc.geometries[key].type === 'circle',
    )!;
    c.setDimension('radius', [circle], '20');
    const before: string = c.save();
    c.execute((doc: Sketch): void => remove(doc, [edges[0].line, edges[1].line, circle]));
    expect(c.doc.dimensions).toEqual({});
    expect([...c.info.values.keys()].sort()).toEqual(['L1', 'L2', 'Out']);
    expect(c.info.values.get('Out')).toBe(20);
    c.undo();
    expect(c.doc).toEqual(readSketch(JSON.parse(before)));
});

test('v2 loading rejects reusing an ID in another group or dimensioning a parameter', (): void => {
    const { c, edges }: ReturnType<typeof setup> = setup();
    const before: string = c.save();
    const key: string = edges[0].line;
    const duplicate: Sketch = {
        ...c.doc,
        expressions: { [key]: { type: 'expression', name: 'W', formula: '120' } },
    };
    expect((): void => c.open(JSON.stringify(duplicate))).toThrow(`Sketch ID is used in more than one group: ${key}`);
    const wrongRef: Sketch = {
        ...c.doc,
        expressions: { p: { type: 'expression', name: 'W', formula: '120' } },
        dimensions: { size: { type: 'length', refs: ['p'], formula: 'W', offset: 10 } },
    };
    expect((): void => c.open(JSON.stringify(wrongRef))).toThrow('Invalid constraint reference: size');
    expect(c.save()).toBe(before);
});

test('deleting a segment removes its grouped dependents and undo restores them together', (): void => {
    const { c, edges }: ReturnType<typeof setup> = setup();
    const line: string = edges[0].line;
    c.setLengths([line], '120');
    const before: string = c.save();
    c.execute((doc: Sketch): void => remove(doc, [line]));
    expect(c.doc.geometries[line]).toBeUndefined();
    expect(c.doc.geometries[edges[0].start]).toBeUndefined();
    expect(Object.values(c.doc.constraints).some((rule: Constraint): boolean => rule.refs.includes(line))).toBe(false);
    expect(c.doc.dimensions).toEqual({});
    c.undo();
    expect(c.doc).toEqual(readSketch(JSON.parse(before)));
});
