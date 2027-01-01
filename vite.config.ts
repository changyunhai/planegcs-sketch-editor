/** 构建与测试配置：Tailwind 插件、Vitest 排除项，以及静态托管所需的相对 base。 */
import tailwindcss from '@tailwindcss/vite';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
    // 相对 base 让 HTML 中的脚本、样式以及 JS 内引用的 wasm 资源都相对于自身位置解析，
    // 产物发布到 https://<user>.github.io/<repo>/dist/ 这类子路径时才不会 404。
    base: './',
    plugins: [tailwindcss()],
    test: { exclude: [...configDefaults.exclude, 'external/**'] },
});
