/** Manages and evaluates sketch parameter dependencies and driving dimension expressions. */
import { parse, isFunctionNode, isSymbolNode, isOperatorNode, SymbolNode, type MathNode } from 'mathjs';
import { DepGraph } from 'dependency-graph';
import {
    getExpression,
    id,
    type Dimension,
    type Dimensions,
    type DimensionType,
    type Expression,
    type Expressions,
    type Sketch,
} from './document';
import { SketchError } from './localization';

const functions = new Set('sin cos tan asin acos atan atan2 abs sqrt min max round floor ceil exp log pow'.split(' '));
const constants = new Set(['pi', 'e', 'true', 'false']);
const allowed = new Set([
    'OperatorNode',
    'ConstantNode',
    'ConditionalNode',
    'FunctionNode',
    'SymbolNode',
    'ParenthesisNode',
]);

const dimensionPrefixes: Readonly<Record<DimensionType, string>> = {
    length: 'L',
    distance: 'D',
    angle: 'A',
    radius: 'R',
};

/** Gives every new or legacy inline dimension its own named expression, skipping existing names. */
export function nameDimensionExpressions(doc: Sketch): void {
    const names: Set<string> = new Set(Object.values(doc.expressions).map((item: Expression): string => item.name));
    const next: Record<DimensionType, number> = { length: 1, distance: 1, angle: 1, radius: 1 };
    for (const [key, item] of Object.entries(doc.dimensions)) {
        if (typeof item.formula !== 'string') {
            continue;
        }
        let name: string;
        do {
            name = `${dimensionPrefixes[item.type]}${next[item.type]++}`;
        } while (names.has(name));
        names.add(name);
        const expressionId: string = id();
        doc.expressions[expressionId] = { type: 'expression', name, formula: item.formula };
        doc.dimensions[key] = { ...item, formula: { expressionId } };
    }
}

/** Updates a dimension's formula without replacing or renaming its linked expression. */
export function changeDimensionFormula(doc: Sketch, item: Dimension, formula: string): Dimension {
    if (typeof item.formula === 'string') {
        return { ...item, formula };
    }
    const key: string = item.formula.expressionId;
    doc.expressions[key] = { ...getExpression(doc.expressions, key), formula };
    return item;
}

/** Identifies references to parameter values rather than built-ins or function names. */
function isParameter(node: MathNode, path: string): node is SymbolNode {
    return isSymbolNode(node) && path !== 'fn' && !constants.has(node.name);
}

/** Updates a name and formula together, rewriting only references to the renamed parameter. */
export function updateExpression(doc: Sketch, key: string, name: string, formula: string): void {
    const original: Expression = getExpression(doc.expressions, key);
    doc.expressions[key] = { ...original, name, formula };
    if (original.name === name) {
        return;
    }

    /** Rewrites parameter symbols without touching partial matches, function names, or unchanged text. */
    function rewrite(text: string): string {
        let changed: boolean = false;
        const node: MathNode = parse(text).transform((part: MathNode, path: string): MathNode => {
            if (!isParameter(part, path) || part.name !== original.name) {
                return part;
            }
            changed = true;
            return new SymbolNode(name);
        });
        return changed ? node.toString() : text;
    }
    for (const [expressionId, item] of Object.entries(doc.expressions)) {
        const formula: string = rewrite(item.formula);
        if (formula !== item.formula) {
            doc.expressions[expressionId] = { ...item, formula };
        }
    }
    for (const [dimensionId, item] of Object.entries(doc.dimensions)) {
        if (typeof item.formula !== 'string') {
            continue;
        }
        const formula: string = rewrite(item.formula);
        if (formula !== item.formula) {
            doc.dimensions[dimensionId] = { ...item, formula };
        }
    }
}

/** Drops detached dimension expressions only if no remaining formula depends on them. */
export function pruneDimensionExpressions(doc: Sketch, detached: ReadonlySet<string>): void {
    if (!detached.size) {
        return;
    }
    const byName: Map<string, string> = new Map();
    for (const key of detached) {
        byName.set(getExpression(doc.expressions, key).name, key);
    }
    const retained: Set<string> = new Set();
    const formulas: string[] = [];
    for (const [key, item] of Object.entries(doc.expressions)) {
        if (!detached.has(key)) {
            formulas.push(item.formula);
        }
    }
    for (const item of Object.values(doc.dimensions)) {
        if (typeof item.formula === 'string') {
            formulas.push(item.formula);
        }
    }
    for (let index: number = 0; index < formulas.length; index++) {
        parse(formulas[index]).traverse((node: MathNode, path: string): void => {
            const key: string | undefined = isParameter(node, path) ? byName.get(node.name) : undefined;
            if (key === undefined || retained.has(key)) {
                return;
            }
            retained.add(key);
            formulas.push(getExpression(doc.expressions, key).formula);
        });
    }
    for (const key of detached) {
        if (!retained.has(key)) {
            delete doc.expressions[key];
        }
    }
}

/** Reads the result of a named expression from the same evaluation snapshot as the solve. */
export function expressionValue(values: ReadonlyMap<string, number>, name: string): number {
    const value: number | undefined = values.get(name);
    if (value === undefined) {
        throw new SketchError('undefinedParameter', { name });
    }
    return value;
}

/** Formats numeric inputs once, or shows the original formula followed by its evaluated result. */
export function formatDimensionEquation(item: Expression, values: ReadonlyMap<string, number>): string {
    const result: number = +expressionValue(values, item.name).toPrecision(10);
    const formula: string = item.formula.trim();
    return Number.isFinite(Number(formula)) ? `${item.name}=${result}` : `${item.name}=${formula}=${result}`;
}

/** Evaluates parameters in dependency order, then validates each driving dimension's value. */
export function evaluate(
    expressions: Expressions,
    dimensions: Dimensions,
): {
    values: Map<string, number>;
    sizes: Map<string, number>;
} {
    const graph: DepGraph<MathNode> = new DepGraph();
    const names: Set<string> = new Set();
    for (const item of Object.values(expressions)) {
        if (
            !/^[A-Za-z_]\w*$/.test(item.name) ||
            functions.has(item.name) ||
            constants.has(item.name) ||
            names.has(item.name)
        ) {
            throw new SketchError('invalidParameter', { name: item.name });
        }
        names.add(item.name);
        graph.addNode(item.name, parse(item.formula));
    }
    /** Restricts expression syntax and records the owner's parameter dependencies. */
    function check(node: MathNode, owner?: string): void {
        node.traverse((part: MathNode, path: string): void => {
            if (!allowed.has(part.type)) {
                throw new SketchError('unsupportedExpression', { type: part.type });
            }
            if (
                isOperatorNode(part) &&
                !['+', '-', '*', '/', '^', '%', '>', '<', '>=', '<=', '==', '!=', 'and', 'or', 'not'].includes(part.op)
            ) {
                throw new SketchError('unsupportedOperator');
            }
            if (isFunctionNode(part) && !functions.has(part.fn.name)) {
                throw new SketchError('unsupportedFunction', { name: part.fn.name });
            }
            if (!isParameter(part, path)) {
                return;
            }
            if (!names.has(part.name)) {
                throw new SketchError('undefinedParameter', { name: part.name });
            }
            if (owner) {
                graph.addDependency(owner, part.name);
            }
        });
    }
    for (const name of names) {
        check(graph.getNodeData(name), name);
    }
    const values = new Map<string, number>();
    /** Rejects nonnumeric and nonfinite results before passing values to the solver. */
    function number(node: MathNode): number {
        const result: unknown = node.evaluate(values);
        if (typeof result !== 'number' || !Number.isFinite(result)) {
            throw new SketchError('nonFiniteExpression');
        }
        return result;
    }
    for (const name of graph.overallOrder()) {
        values.set(name, number(graph.getNodeData(name)));
    }
    const sizes: Map<string, number> = new Map();
    for (const [key, item] of Object.entries(dimensions)) {
        let size: number;
        if (typeof item.formula === 'string') {
            const node: MathNode = parse(item.formula);
            check(node);
            size = number(node);
        } else {
            size = expressionValue(values, getExpression(expressions, item.formula.expressionId).name);
        }
        if (item.type === 'angle') {
            if (size < 0 || size > 180) {
                throw new SketchError('invalidAngle');
            }
        } else if (size <= 0) {
            throw new SketchError(item.type === 'length' ? 'nonPositiveLength' : 'nonPositiveDimension');
        }
        sizes.set(key, size);
    }
    return { values, sizes };
}
