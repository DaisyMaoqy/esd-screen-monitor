import { context } from 'esbuild';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'out');
const watch = process.argv.includes('--watch');

// 共享选项：Electron 28 = Chromium 120
const shared = {
  bundle: true,
  sourcemap: true,
  target: ['chrome120'],
  logLevel: 'info',
};

// HTML 片段装配：把 <!-- @include 相对路径 --> 递归替换为片段内容
const INCLUDE_RE = /<!--\s*@include\s+([^\s]+)\s*-->/g;
function renderHtml(file) {
  const html = fs.readFileSync(file, 'utf8');
  return html.replace(INCLUDE_RE, (_, rel) => renderHtml(path.resolve(path.dirname(file), rel)));
}

// 页面与静态资源：screen.html 由片段拼装，float 为独立 css/js
function buildHtml() {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'screen.html'), renderHtml(path.join(root, 'src/screen.html')), 'utf8');
  for (const f of ['float.html', 'float.css', 'float.js']) {
    fs.copyFileSync(path.join(root, 'src/float', f), path.join(outDir, f));
  }
  fs.cpSync(path.join(root, 'src/audio'), path.join(outDir, 'audio'), { recursive: true });
  console.log('[html] 构建完成 → out/screen.html + out/float.*');
}

// watch 模式下监听 HTML 片段与 float 源文件
function watchHtml() {
  let timer = null;
  fs.watch(path.join(root, 'src'), { recursive: true }, (_evt, file) => {
    if (!file) return;
    // src 下任意 .html（骨架 / partials/layout / partials/modals）改动都要重新拼装
    const isHtmlSource = file.endsWith('.html') || file.startsWith('float');
    if (!isHtmlSource) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        buildHtml();
      } catch (e) {
        console.error('[html] 构建失败', e);
      }
    }, 100);
  });
}

async function main() {
  buildHtml();

  // 1) 渲染层 JS：打成 IIFE 经典脚本（file:// 下不能用 ESM）
  const jsCtx = await context({
    ...shared,
    entryPoints: [path.join(root, 'src/js/app.js')],
    outfile: path.join(outDir, 'app.js'),
    format: 'iife',
    platform: 'browser',
  });

  // 2) 样式：打成单个 CSS（后续按编号拆分后仍由这里合并）
  const cssCtx = await context({
    ...shared,
    entryPoints: [path.join(root, 'src/css/app.css')],
    outfile: path.join(outDir, 'app.css'),
  });

  if (watch) {
    await Promise.all([jsCtx.watch(), cssCtx.watch()]);
    watchHtml();
    console.log('[esbuild] 监听中：修改 src/ 后自动重建 → out/');
    await new Promise(() => {}); // 保持进程
  } else {
    await Promise.all([jsCtx.rebuild(), cssCtx.rebuild()]);
    await Promise.all([jsCtx.dispose(), cssCtx.dispose()]);
    console.log('[esbuild] 构建完成 → out/app.js + out/app.css');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
