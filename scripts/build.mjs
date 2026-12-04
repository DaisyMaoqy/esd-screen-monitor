import { context } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');

// 共享选项：Electron 28 = Chromium 120
const shared = {
  bundle: true,
  sourcemap: true,
  target: ['chrome120'],
  logLevel: 'info',
};

async function main() {
  // 1) 渲染层 JS：打成 IIFE 经典脚本（file:// 下不能用 ESM）
  const jsCtx = await context({
    ...shared,
    entryPoints: [path.join(root, 'src/js/app.js')],
    outfile: path.join(root, 'build/app.js'),
    format: 'iife',
    platform: 'browser',
  });

  // 2) 样式：打成单个 CSS（后续按编号拆分后仍由这里合并）
  const cssCtx = await context({
    ...shared,
    entryPoints: [path.join(root, 'src/css/app.css')],
    outfile: path.join(root, 'build/app.css'),
  });

  if (watch) {
    await Promise.all([jsCtx.watch(), cssCtx.watch()]);
    console.log('[esbuild] 监听中：修改 src/ 后自动重建 → build/');
    await new Promise(() => {}); // 保持进程
  } else {
    await Promise.all([jsCtx.rebuild(), cssCtx.rebuild()]);
    await Promise.all([jsCtx.dispose(), cssCtx.dispose()]);
    console.log('[esbuild] 构建完成 → build/app.js + build/app.css');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
