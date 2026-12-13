import { useId } from 'react';

/**
 * 拾页品牌徽标:与产品图标(public/icon)同一几何——
 * 透明底 + 品牌渐变描边圆角六边形(线条) + 内部渐变书签(色块)。
 * 渐变 id 按实例隔离，避免同页多处渲染时跨 SVG 引用冲突。
 */
export function BrandMark({ size = 22 }: { size?: number }) {
  const uid = useId();
  const ringId = `pt-brand-ring-${uid}`;
  const markId = `pt-brand-mark-${uid}`;
  return (
    <svg
      className="app-brand-mark"
      width={size}
      height={size}
      viewBox="0 0 128 128"
      role="presentation"
      focusable="false"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={ringId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--pt-primary)" />
          <stop offset="100%" stopColor="var(--pt-emerald)" />
        </linearGradient>
        <linearGradient id={markId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--pt-primary-soft)" />
          <stop offset="100%" stopColor="var(--pt-emerald)" />
        </linearGradient>
      </defs>
      <polygon
        points="64,10 111,37 111,91 64,118 17,91 17,37"
        fill="none"
        stroke={`url(#${ringId})`}
        strokeWidth="9"
        strokeLinejoin="round"
      />
      <path
        d="M43 35A5 5 0 0 1 48 30H80A5 5 0 0 1 85 35V98L64 82L43 98Z"
        fill={`url(#${markId})`}
      />
    </svg>
  );
}
