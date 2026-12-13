import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  FileSearchOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  MessageOutlined,
  PlusOutlined,
  SettingOutlined,
  StarOutlined,
} from '@ant-design/icons';
import { bindingText } from '@/services/shortcuts';
import type { ShortcutAction, ShortcutMap } from '@/types/shortcuts';

export type NavView = 'chat' | 'current' | 'clips' | 'research' | 'history';
export type RadialTargetId = 'new-chat' | NavView | 'settings';

interface OuterSectorSpec {
  id: Exclude<RadialTargetId, 'new-chat'>;
  label: string;
  shortcutAction: ShortcutAction;
  icon: ReactNode;
  /** 扇区中心角（度，-90 为 12 点正上方，顺时针递增） */
  angleDeg: number;
}

const WHEEL_SIZE = 176;
const WHEEL_HALF = WHEEL_SIZE / 2;
const VIEWPORT_MARGIN = 10;

const R_INNER = 27;
const R_RING_IN = 33;
const R_RING_OUT = 82;
const R_LABEL = (R_RING_IN + R_RING_OUT) / 2;
const R_OUTER_HIT = 98;
const HALF_SEAM_PX = 1.3;

/** 按住右键滑动超过该位移后松手即直接触发（武器盘快滑手势）。 */
const FLICK_DISTANCE_PX = 14;

const OUTER_SECTORS: readonly OuterSectorSpec[] = [
  {
    id: 'chat',
    label: '对话',
    shortcutAction: 'view-chat',
    icon: <MessageOutlined />,
    angleDeg: -90,
  },
  {
    id: 'current',
    label: '收录',
    shortcutAction: 'view-current',
    icon: <StarOutlined />,
    angleDeg: -30,
  },
  {
    id: 'clips',
    label: '收藏',
    shortcutAction: 'view-clips',
    icon: <FolderOpenOutlined />,
    angleDeg: 30,
  },
  {
    id: 'settings',
    label: '设置',
    shortcutAction: 'open-settings',
    icon: <SettingOutlined />,
    angleDeg: 90,
  },
  {
    id: 'history',
    label: '历史',
    shortcutAction: 'view-history',
    icon: <HistoryOutlined />,
    angleDeg: 150,
  },
  {
    id: 'research',
    label: '探究',
    shortcutAction: 'view-research',
    icon: <FileSearchOutlined />,
    angleDeg: 210,
  },
];

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** 构造等宽平行缝隙的圆环扇瓣 SVG Path。 */
function buildAnnularSectorPath(centerAngleDeg: number): string {
  const startRad = degToRad(centerAngleDeg - 30);
  const endRad = degToRad(centerAngleDeg + 30);
  const padIn = Math.asin(HALF_SEAM_PX / R_RING_IN);
  const padOut = Math.asin(HALF_SEAM_PX / R_RING_OUT);

  const a0Out = startRad + padOut;
  const a1Out = endRad - padOut;
  const a1In = endRad - padIn;
  const a0In = startRad + padIn;

  const x1 = WHEEL_HALF + R_RING_OUT * Math.cos(a0Out);
  const y1 = WHEEL_HALF + R_RING_OUT * Math.sin(a0Out);
  const x2 = WHEEL_HALF + R_RING_OUT * Math.cos(a1Out);
  const y2 = WHEEL_HALF + R_RING_OUT * Math.sin(a1Out);
  const x3 = WHEEL_HALF + R_RING_IN * Math.cos(a1In);
  const y3 = WHEEL_HALF + R_RING_IN * Math.sin(a1In);
  const x4 = WHEEL_HALF + R_RING_IN * Math.cos(a0In);
  const y4 = WHEEL_HALF + R_RING_IN * Math.sin(a0In);

  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${R_RING_OUT} ${R_RING_OUT} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${R_RING_IN} ${R_RING_IN} 0 0 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ');
}

const SECTOR_GEOMETRICS = OUTER_SECTORS.map((sector) => {
  const rad = degToRad(sector.angleDeg);
  return {
    ...sector,
    path: buildAnnularSectorPath(sector.angleDeg),
    labelX: WHEEL_HALF + R_LABEL * Math.cos(rad),
    labelY: WHEEL_HALF + R_LABEL * Math.sin(rad),
  };
});

/** 根据指针相对圆心的偏移量计算命中的内圆或外环扇区。 */
export function hitTestRadialTarget(dx: number, dy: number): RadialTargetId | undefined {
  const distance = Math.hypot(dx, dy);
  if (distance <= R_INNER) return 'new-chat';
  if (distance < R_RING_IN - 3 || distance > R_OUTER_HIT) return undefined;

  // 将极角平移使 [-120°, -60°) 归入第 0 扇区（12 点方向“对话”）
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const shifted = (((deg + 120) % 360) + 360) % 360;
  const index = Math.floor(shifted / 60) % OUTER_SECTORS.length;
  return OUTER_SECTORS[index]?.id;
}

/**
 * 判断右键事件是否应唤出导航轮盘：
 * 输入框粘贴、超链接菜单、已选中文本复制、浮层弹窗内或按住 Shift 时保留浏览器原生右键菜单。
 */
export function shouldHijackContextMenu(event: {
  shiftKey?: boolean;
  target: EventTarget | null;
}): boolean {
  if (event.shiftKey) return false;
  const element = event.target instanceof Element ? event.target : null;
  if (element) {
    if (
      element.closest(
        'input, textarea, [contenteditable="true"], [contenteditable=""], a[href], img, .ant-modal-root, .ant-select-dropdown, .ant-cascader-dropdown, .ant-popover',
      )
    ) {
      return false;
    }
  }
  const selection =
    typeof window !== 'undefined' ? window.getSelection()?.toString().trim() : '';
  if (selection) return false;
  return true;
}

function clampWheelCenter(clientX: number, clientY: number): { x: number; y: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth || 360 : 360;
  const vh = typeof window !== 'undefined' ? window.innerHeight || 640 : 640;
  const minX = Math.min(vw / 2, WHEEL_HALF + VIEWPORT_MARGIN);
  const maxX = Math.max(vw / 2, vw - WHEEL_HALF - VIEWPORT_MARGIN);
  const minY = Math.min(vh / 2, WHEEL_HALF + VIEWPORT_MARGIN);
  const maxY = Math.max(vh / 2, vh - WHEEL_HALF - VIEWPORT_MARGIN);
  return {
    x: Math.min(maxX, Math.max(minX, clientX)),
    y: Math.min(maxY, Math.max(minY, clientY)),
  };
}

interface Props {
  activeView: NavView;
  shortcuts: ShortcutMap;
  onSelectView: (view: NavView) => void;
  onNewChat: () => void;
  onOpenSettings: () => void;
}

interface WheelOpenState {
  centerX: number;
  centerY: number;
  originX: number;
  originY: number;
  rightButtonDown: boolean;
}

/**
 * 侧边栏右键双层同心圆武器盘导航：
 * - 内圆：＋新建对话
 * - 外环：6 等分扇区（对话 / 收录 / 收藏 / 设置 / 历史 / 探究）
 * - 同时支持「单击右键展开后点选」与「按住右键滑向目标松手即触发」
 */
export function RadialNavMenu({
  activeView,
  shortcuts,
  onSelectView,
  onNewChat,
  onOpenSettings,
}: Props) {
  const [wheel, setWheel] = useState<WheelOpenState>();
  const [hovered, setHovered] = useState<RadialTargetId>();
  const wheelRef = useRef<WheelOpenState>();
  const hoveredRef = useRef<RadialTargetId>();
  /** 仅抑制当次右键手势紧随其后的原生 contextmenu，避免跨窗口松手后标志位残留。 */
  const suppressContextMenuUntilRef = useRef(0);
  const wheelDomRef = useRef<HTMLDivElement>(null);

  const updateHovered = useCallback((next: RadialTargetId | undefined) => {
    hoveredRef.current = next;
    setHovered(next);
  }, []);

  const closeWheel = useCallback(() => {
    wheelRef.current = undefined;
    hoveredRef.current = undefined;
    setWheel(undefined);
    setHovered(undefined);
  }, []);

  const triggerTarget = useCallback(
    (target: RadialTargetId) => {
      closeWheel();
      if (target === 'new-chat') {
        onNewChat();
      } else if (target === 'settings') {
        onOpenSettings();
      } else {
        onSelectView(target);
      }
    },
    [closeWheel, onNewChat, onOpenSettings, onSelectView],
  );

  const openAt = useCallback((rawX: number, rawY: number, rightButtonDown: boolean) => {
    const fallbackX =
      typeof window !== 'undefined' ? (window.innerWidth || 360) / 2 : 180;
    const fallbackY =
      typeof window !== 'undefined' ? (window.innerHeight || 640) / 2 : 280;
    const originX = rawX > 0 ? rawX : fallbackX;
    const originY = rawY > 0 ? rawY : fallbackY;
    const center = clampWheelCenter(originX, originY);
    const nextState: WheelOpenState = {
      centerX: center.x,
      centerY: center.y,
      originX,
      originY,
      rightButtonDown,
    };
    wheelRef.current = nextState;
    hoveredRef.current = undefined;
    setWheel(nextState);
    setHovered(undefined);
  }, []);

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 2) {
        const current = wheelRef.current;
        if (current) {
          // 轮盘已打开时再次在盘外右键：移到新位置重新展开；在盘内扇区右键则直接触发
          const hit = hitTestRadialTarget(
            event.clientX - current.centerX,
            event.clientY - current.centerY,
          );
          suppressContextMenuUntilRef.current = Date.now() + 500;
          if (hit) {
            event.preventDefault();
            triggerTarget(hit);
            return;
          }
          event.preventDefault();
          openAt(event.clientX, event.clientY, true);
          return;
        }
        if (!shouldHijackContextMenu(event)) {
          suppressContextMenuUntilRef.current = 0;
          return;
        }
        suppressContextMenuUntilRef.current = Date.now() + 1_500;
        openAt(event.clientX, event.clientY, true);
        return;
      }

      // 左键点在轮盘外部空白处时关闭轮盘
      const current = wheelRef.current;
      if (current && event.button === 0) {
        const target = event.target instanceof Element ? event.target : null;
        if (!target?.closest('.pt-radial-wheel')) {
          closeWheel();
        }
      }
    };

    const onMouseMove = (event: MouseEvent) => {
      const current = wheelRef.current;
      if (!current) return;
      const hit = hitTestRadialTarget(
        event.clientX - current.centerX,
        event.clientY - current.centerY,
      );
      if (hit !== hoveredRef.current) {
        hoveredRef.current = hit;
        setHovered(hit);
      }
    };

    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 2) return;
      const current = wheelRef.current;
      if (!current || !current.rightButtonDown) return;

      const dragDist = Math.hypot(
        event.clientX - current.originX,
        event.clientY - current.originY,
      );
      const hit = hitTestRadialTarget(
        event.clientX - current.centerX,
        event.clientY - current.centerY,
      );

      if (hit && dragDist >= FLICK_DISTANCE_PX) {
        suppressContextMenuUntilRef.current = Date.now() + 400;
        triggerTarget(hit);
        return;
      }

      // 快速单击右键：松手后保持轮盘展开，等待用户点选
      suppressContextMenuUntilRef.current = Date.now() + 400;
      const settled = { ...current, rightButtonDown: false };
      wheelRef.current = settled;
      setWheel(settled);
    };

    const onContextMenu = (event: MouseEvent) => {
      if (Date.now() < suppressContextMenuUntilRef.current) {
        suppressContextMenuUntilRef.current = 0;
        event.preventDefault();
        return;
      }
      if (wheelRef.current) {
        event.preventDefault();
        return;
      }
      if (!shouldHijackContextMenu(event)) return;
      event.preventDefault();
      openAt(event.clientX, event.clientY, false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!wheelRef.current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeWheel();
        return;
      }
      if (
        event.key === 'ArrowRight' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowUp'
      ) {
        const items = wheelDomRef.current
          ? [
              ...wheelDomRef.current.querySelectorAll<HTMLButtonElement>(
                'button[role="menuitem"]',
              ),
            ]
          : [];
        if (items.length === 0) return;
        event.preventDefault();
        const activeIndex = items.findIndex((item) => item === document.activeElement);
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex =
          activeIndex < 0 ? 0 : (activeIndex + step + items.length) % items.length;
        items[nextIndex]?.focus({ preventScroll: true });
      }
    };

    const onWindowBlur = () => {
      if (wheelRef.current) closeWheel();
    };

    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mousemove', onMouseMove, true);
    window.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('contextmenu', onContextMenu, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mousemove', onMouseMove, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [closeWheel, openAt, triggerTarget]);

  if (!wheel) return null;

  const newChatHint = `新对话（针对当前网页） · ${bindingText(shortcuts['new-chat'])}`;
  const innerHighlighted = hovered === 'new-chat';

  return (
    <div className="pt-radial-backdrop">
      <div
        ref={wheelDomRef}
        className="pt-radial-wheel"
        role="menu"
        aria-label="导航轮盘"
        style={{
          left: `${wheel.centerX - WHEEL_HALF}px`,
          top: `${wheel.centerY - WHEEL_HALF}px`,
          width: `${WHEEL_SIZE}px`,
          height: `${WHEEL_SIZE}px`,
        }}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const dx = event.clientX - (rect.left + WHEEL_HALF);
          const dy = event.clientY - (rect.top + WHEEL_HALF);
          const hit = hitTestRadialTarget(dx, dy);
          if (hit) triggerTarget(hit);
          else closeWheel();
        }}
      >
        <svg
          className="pt-radial-svg"
          viewBox={`0 0 ${WHEEL_SIZE} ${WHEEL_SIZE}`}
          aria-hidden="true"
        >
          {/* 磨砂暖纸外托盘 */}
          <circle
            cx={WHEEL_HALF}
            cy={WHEEL_HALF}
            r={R_RING_OUT + 5}
            className="pt-radial-plate"
          />

          {/* 外同心圆环：6 等分扇区（默认统一素白，仅悬停高亮） */}
          {SECTOR_GEOMETRICS.map((sector) => {
            const isHot = hovered === sector.id;
            return (
              <path
                key={sector.id}
                d={sector.path}
                className={`pt-radial-sector${isHot ? ' is-hovered' : ''}`}
              />
            );
          })}

          {/* 内同心圆：＋新建 */}
          <circle
            cx={WHEEL_HALF}
            cy={WHEEL_HALF}
            r={R_INNER}
            className={`pt-radial-core${innerHighlighted ? ' is-hovered' : ''}`}
          />
        </svg>

        {/* 内心圆语义按钮：＋新建 */}
        <button
          type="button"
          role="menuitem"
          aria-label="新对话（针对当前网页）"
          title={newChatHint}
          className={`pt-radial-core-btn${innerHighlighted ? ' is-hovered' : ''}`}
          onFocus={() => updateHovered('new-chat')}
          onClick={(event) => {
            event.stopPropagation();
            triggerTarget('new-chat');
          }}
        >
          <PlusOutlined className="pt-radial-core-icon" />
          <span className="pt-radial-core-text">新建</span>
        </button>

        {/* 外环 6 个扇区语义按钮 */}
        {SECTOR_GEOMETRICS.map((sector) => {
          const isCurrent = sector.id === activeView;
          const isHot = hovered === sector.id;
          const hint = `${sector.label} · ${bindingText(shortcuts[sector.shortcutAction])}`;
          return (
            <button
              key={sector.id}
              type="button"
              role="menuitem"
              aria-label={sector.label}
              aria-current={isCurrent ? 'page' : undefined}
              title={hint}
              className={`pt-radial-item-btn${isHot ? ' is-hovered' : ''}`}
              style={{
                left: `${sector.labelX}px`,
                top: `${sector.labelY}px`,
              }}
              onFocus={() => updateHovered(sector.id)}
              onClick={(event) => {
                event.stopPropagation();
                triggerTarget(sector.id);
              }}
            >
              <span className="pt-radial-item-icon" aria-hidden="true">
                {sector.icon}
              </span>
              <span className="pt-radial-item-label">{sector.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
