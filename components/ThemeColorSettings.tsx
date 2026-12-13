import type { CSSProperties } from 'react';
import { Button, Tag, Typography } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { THEME_PALETTES } from '@/theme/brand';
import { DEFAULT_THEME_COLOR, type ThemeColorId } from '@/types/settings';

interface Props {
  value: ThemeColorId;
  onChange: (next: ThemeColorId) => void;
}

const Label = ({ children }: { children: string }) => (
  <Typography.Text strong className="options-section-label">
    {children}
  </Typography.Text>
);

const Hint = ({ children }: { children: React.ReactNode }) => (
  <Typography.Paragraph type="secondary" className="options-hint">
    {children}
  </Typography.Paragraph>
);

/** 外观主题设置：东方书卷六色切换卡 + 真实组件实时预览。 */
export function ThemeColorSettings({ value, onChange }: Props) {
  return (
    <div>
      <Label>主题色</Label>
      <div className="pt-theme-grid" role="radiogroup" aria-label="选择主题色">
        {THEME_PALETTES.map((palette) => {
          const active = palette.id === value;
          const isDefault = palette.id === DEFAULT_THEME_COLOR;
          return (
            <button
              key={palette.id}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={`${palette.name}（${palette.subtitle}）`}
              className={`pt-theme-card${active ? ' is-active' : ''}`}
              style={
                {
                  '--pt-swatch-gradient': palette.gradient,
                  '--pt-swatch-primary': palette.primary,
                  '--pt-swatch-tint': palette.tint1,
                  '--pt-swatch-border': palette.tintBorder,
                } as CSSProperties
              }
              onClick={() => onChange(palette.id)}
            >
              <span className="pt-theme-swatch" aria-hidden="true">
                {active && <CheckOutlined className="pt-theme-swatch-check" />}
              </span>
              <span className="pt-theme-meta">
                <span className="pt-theme-name-row">
                  <span className="pt-theme-name">{palette.name}</span>
                  {isDefault && <span className="pt-theme-default-tag">默认</span>}
                </span>
                <span className="pt-theme-subtitle">{palette.subtitle}</span>
              </span>
            </button>
          );
        })}
      </div>
      <Hint>
        切换后自动保存，浏览器工具栏图标、侧边栏、统计图表与快捷键收录提示会实时同步变色。
      </Hint>

      <Label>界面预览</Label>
      <div className="pt-theme-preview" aria-label="当前主题色效果预览">
        <div className="pt-theme-preview-body">
          <div className="msg-group user">
            <div className="bubble user">帮我提炼这篇文章的核心架构思路</div>
          </div>
          <div className="msg-group assistant">
            <div className="bubble assistant">
              作者将本地数据拆分为详情与轻量索引两层以兼顾检索速度与离线完整度{' '}
              <span className="citation-link">[S1]</span>。
            </div>
          </div>
          <div className="pt-theme-preview-footer">
            <div className="clip-tag-row">
              <Tag>架构设计</Tag>
              <Tag>本地优先</Tag>
            </div>
            <Button size="small" type="primary" tabIndex={-1}>
              整理收藏
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
