---
description: '编写或修改 Sketch Editor 的 TypeScript 源码、测试和配置时使用。'
applyTo: '**/*.ts, **/*.tsx'
---

# TypeScript 代码规范

## 适用范围

- 新增手写代码统一使用 TypeScript，React 组件使用 TSX。类型与注释规则适用于新建或修改的手写源码、测试和配置。
- 不手改生成的类型声明；修改 Schema 后用 `pnpm run schema` 重新生成。第三方代码和聊天归档不参与格式化。

## 格式

- TS、TSX 中，每条语句单独一行；需要语句终止符的地方总是写分号。函数声明、控制流代码块等不需要额外的分号。`if`、`else` 和循环的语句体使用花括号并另起一行，不写成 `if (condition) return;`。`for (...)` 的头部保持语言规定的写法。
- 源码、样式、HTML、JSON、YAML 等项目文件按层使用 4 个空格缩进，不用 Tab；JSON、YAML 等仍遵守各自语法，不添加分号。
- 使用 `pnpm format` 格式化项目文件，使用 `pnpm format:check` 检查 Prettier 格式。

## 类型

- 每个变量声明都显式标注类型，包括局部变量和解构绑定，例如 `const { x, y }: XY = point`。`for...of` 和 `for...in` 的绑定在语法上不能直接标注类型，应从已有明确类型的来源推断，不为此改写循环。
- 不新增 `any` 或 `as any`，也不让外部接口的 `any` 流入业务逻辑。优先复用现有类型；不确定的外部数据用 `unknown` 接收，通过类型收窄或已有校验后再使用，不用断言绕过校验。
- 函数声明、方法、箭头函数和回调都在签名中显式标注每个参数及返回值的类型。无返回值用 `void`，异步函数用 `Promise<T>`。构造器、setter 等语法不允许返回注解时，只标注参数。

## 注释

- 文件头用简短注释说明模块的主要职责，必要时说明边界；保留要求放在文件开头的 shebang 或许可声明。
- 类、具名函数和方法使用 JSDoc 说明用途。工具类应说明它负责什么；工具函数应解释重要参数的含义、单位或有效范围，返回值代表什么，以及适用时的错误和副作用。可用 `@param`、`@returns`、`@throws`，不要重写签名里已有的类型。
- 简单的行内回调不强制写注释，但类型不能省略；涉及不明显的业务逻辑时说明原因。

## 示例：工具类、文件头与显式类型

```ts
/** 提供模型长度与画布像素之间的换算。 */

/** 持有固定的视图比例，供同一视图内的多次换算复用。 */
export class CanvasScale {
    private readonly pixelsPerMm: number;

    /**
     * 创建固定比例的换算器。
     * @param pixelsPerMm 每毫米对应的像素数。
     * @throws 比例不是有限正数时抛出错误。
     */
    constructor(pixelsPerMm: number) {
        if (!Number.isFinite(pixelsPerMm) || pixelsPerMm <= 0) {
            throw new Error('视图比例必须是有限正数');
        }
        this.pixelsPerMm = pixelsPerMm;
    }

    /**
     * 将模型长度从毫米换算为像素。
     * @param lengthMm 模型长度，单位为毫米。
     * @returns 按此视图比例换算后的像素长度。
     */
    toPixels(lengthMm: number): number {
        const lengthPx: number = lengthMm * this.pixelsPerMm;
        return lengthPx;
    }
}
```

## 示例：用 `unknown` 接收外部输入

```ts
/** 校验从外部读到的驱动长度。 */

/**
 * 校验不可信的值能否用作驱动长度。
 * @param value 已解析的外部值，预期为毫米数值。
 * @returns 通过校验的有限正数，单位为毫米。
 * @throws 输入不是有限正数时抛出错误。
 */
export function readPositiveLength(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new Error('长度必须是有限正数');
    }
    return value;
}
```
