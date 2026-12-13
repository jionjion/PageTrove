// 生成拾页产品图标:
// - 默认墨青: public/icon/{16,32,48,96,128}.png (manifest 静态图标与默认工具栏图标)
// - 其余五套东方书卷主题色: public/icon/<theme>/{16,32,48,128}.png (供 browser.action.setIcon 与页面 favicon 动态切换)
// 设计:透明底 + 线条与色块组合——品牌渐变描边的圆角六边形 + 内部渐变书签。
// 运行:pnpm icons
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'public', 'icon');

/**
 * 单一几何母版:六边形描边(线条) + 书签(渐变色块),所有尺寸与主题色共用。
 * 书签比例符合黄金比:宽 42 × 高 68 (68/42≈1.619≈φ),缺口深 = 宽/φ² ≈ 16。
 */
function buildIconSvg({ ringStart, ringEnd, markStart, markEnd }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${ringStart}"/>
      <stop offset="100%" stop-color="${ringEnd}"/>
    </linearGradient>
    <linearGradient id="mark" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${markStart}"/>
      <stop offset="100%" stop-color="${markEnd}"/>
    </linearGradient>
  </defs>
  <polygon points="64,10 111,37 111,91 64,118 17,91 17,37"
    fill="none" stroke="url(#ring)" stroke-width="9" stroke-linejoin="round"/>
  <path d="M43 35A5 5 0 0 1 48 30H80A5 5 0 0 1 85 35V98L64 82L43 98Z" fill="url(#mark)"/>
</svg>`;
}

const THEME_ICON_VARIANTS = [
  {
    id: 'teal',
    dir: outDir,
    sizes: [16, 32, 48, 96, 128],
    colors: {
      ringStart: '#06b6d4',
      ringEnd: '#059669',
      markStart: '#2dd4bf',
      markEnd: '#059669',
    },
  },
  {
    id: 'blue',
    dir: path.join(outDir, 'blue'),
    sizes: [16, 32, 48, 128],
    colors: {
      ringStart: '#2b6cb0',
      ringEnd: '#1e4e8c',
      markStart: '#63b3ed',
      markEnd: '#2c5282',
    },
  },
  {
    id: 'bamboo',
    dir: path.join(outDir, 'bamboo'),
    sizes: [16, 32, 48, 128],
    colors: {
      ringStart: '#3d7a5a',
      ringEnd: '#2d5e45',
      markStart: '#68a885',
      markEnd: '#4d7c3f',
    },
  },
  {
    id: 'amber',
    dir: path.join(outDir, 'amber'),
    sizes: [16, 32, 48, 128],
    colors: {
      ringStart: '#b4621b',
      ringEnd: '#8f4b12',
      markStart: '#de9248',
      markEnd: '#9c5118',
    },
  },
  {
    id: 'crimson',
    dir: path.join(outDir, 'crimson'),
    sizes: [16, 32, 48, 128],
    colors: {
      ringStart: '#a83b3b',
      ringEnd: '#872b2b',
      markStart: '#d67676',
      markEnd: '#963242',
    },
  },
  {
    id: 'ink',
    dir: path.join(outDir, 'ink'),
    sizes: [16, 32, 48, 128],
    colors: {
      ringStart: '#5a6372',
      ringEnd: '#272c35',
      markStart: '#7b8494',
      markEnd: '#323842',
    },
  },
];

for (const variant of THEME_ICON_VARIANTS) {
  const svgBuffer = Buffer.from(buildIconSvg(variant.colors));
  await mkdir(variant.dir, { recursive: true });
  for (const size of variant.sizes) {
    // 4 倍超采样再降采样,边缘平滑。
    const png = await sharp(svgBuffer)
      .resize(size, size, { kernel: 'lanczos3' })
      .png()
      .toBuffer();
    const file = path.join(variant.dir, `${size}.png`);
    await sharp(png).toFile(file);
    console.log(`saved ${path.relative(root, file)}`);
  }
}
console.log('done.');
