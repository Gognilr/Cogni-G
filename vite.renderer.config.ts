import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * X1（B 档）渲染层的首个渐进编译入口。
 *
 * 输出位于 Electron 已打包的 src/renderer 下，且使用固定 IIFE 文件名；
 * index.html 始终加载该本地文件，生产运行不需要 Vite 开发服务器。
 */
export default defineConfig({
  publicDir: false,
  build: {
    target: 'es2020',
    outDir: resolve(__dirname, 'src/renderer/assets'),
    emptyOutDir: false,
    sourcemap: true,
    minify: false,
    lib: {
      entry: resolve(__dirname, 'src/renderer/ts/data-point-badges.ts'),
      name: 'CogniRendererV6',
      formats: ['iife'],
      fileName: () => 'v6-renderer.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
