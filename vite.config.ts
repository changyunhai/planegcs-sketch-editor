import tailwindcss from '@tailwindcss/vite';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [tailwindcss()],
    test: { exclude: [...configDefaults.exclude, 'external/**'] },
});
