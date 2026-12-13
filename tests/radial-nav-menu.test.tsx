// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hitTestRadialTarget,
  RadialNavMenu,
  shouldHijackContextMenu,
} from '@/components/RadialNavMenu';
import { DEFAULT_SHORTCUTS } from '@/types/shortcuts';

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  cleanup();
});

describe('同心圆武器盘几何命中与右键冲突保护', () => {
  it('精确区分内心圆新建与外环 6 等分扇区', () => {
    expect(hitTestRadialTarget(0, 0)).toBe('new-chat');
    expect(hitTestRadialTarget(16, -12)).toBe('new-chat');

    // 外环 6 个方位：12点对话、2点收录、4点收藏、6点设置、8点历史、10点探究
    expect(hitTestRadialTarget(0, -58)).toBe('chat');
    expect(hitTestRadialTarget(50, -29)).toBe('current');
    expect(hitTestRadialTarget(50, 29)).toBe('clips');
    expect(hitTestRadialTarget(0, 58)).toBe('settings');
    expect(hitTestRadialTarget(-50, 29)).toBe('history');
    expect(hitTestRadialTarget(-50, -29)).toBe('research');

    // 超出轮盘外径不误触
    expect(hitTestRadialTarget(0, 120)).toBeUndefined();
  });

  it('输入框、链接、Shift+右键及选中文本时放行浏览器原生右键菜单', () => {
    const surface = document.createElement('div');
    const input = document.createElement('textarea');
    const link = document.createElement('a');
    link.href = 'https://example.com';
    const image = document.createElement('img');
    const textBlock = document.createElement('p');
    textBlock.textContent = '可复制回答文本';
    document.body.append(surface, input, link, image, textBlock);

    try {
      expect(shouldHijackContextMenu({ target: surface })).toBe(true);
      expect(shouldHijackContextMenu({ target: surface, shiftKey: true })).toBe(false);
      expect(shouldHijackContextMenu({ target: input })).toBe(false);
      expect(shouldHijackContextMenu({ target: link })).toBe(false);
      expect(shouldHijackContextMenu({ target: image })).toBe(false);

      const range = document.createRange();
      range.selectNodeContents(textBlock);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      expect(shouldHijackContextMenu({ target: textBlock })).toBe(false);
    } finally {
      surface.remove();
      input.remove();
      link.remove();
      image.remove();
      textBlock.remove();
    }
  });
});

describe('RadialNavMenu 交互手势', () => {
  it('默认完全隐藏，右键单击展开后可点选内圆新建或外环扇区并收起', () => {
    Object.defineProperty(window, 'innerWidth', { value: 360, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 640, configurable: true });

    const onSelectView = vi.fn();
    const onNewChat = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <div>
        <div data-testid="canvas">空白画布</div>
        <RadialNavMenu
          activeView="chat"
          shortcuts={DEFAULT_SHORTCUTS}
          onSelectView={onSelectView}
          onNewChat={onNewChat}
          onOpenSettings={onOpenSettings}
        />
      </div>,
    );

    // 初始零渲染
    expect(screen.queryByRole('menu', { name: '导航轮盘' })).toBeNull();

    // 右键单击展开
    const canvas = screen.getByTestId('canvas');
    fireEvent.contextMenu(canvas, { clientX: 180, clientY: 260 });
    expect(screen.getByRole('menu', { name: '导航轮盘' })).toBeTruthy();
    expect(
      screen.getByRole('menuitem', { name: '对话' }).getAttribute('aria-current'),
    ).toBe('page');

    // 点击内心圆“新建”
    fireEvent.click(screen.getByRole('menuitem', { name: '新对话（针对当前网页）' }));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '导航轮盘' })).toBeNull();

    // 再次右键展开并点击外环“收藏”与 Esc 关闭
    fireEvent.contextMenu(canvas, { clientX: 180, clientY: 260 });
    fireEvent.click(screen.getByRole('menuitem', { name: '收藏' }));
    expect(onSelectView).toHaveBeenCalledWith('clips');
    expect(screen.queryByRole('menu', { name: '导航轮盘' })).toBeNull();

    fireEvent.contextMenu(canvas, { clientX: 180, clientY: 260 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: '导航轮盘' })).toBeNull();
  });

  it('支持按住右键滑向扇区后松手直接触发的武器盘手势', () => {
    Object.defineProperty(window, 'innerWidth', { value: 360, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 640, configurable: true });

    const onSelectView = vi.fn();
    render(
      <div>
        <div data-testid="canvas">画布</div>
        <RadialNavMenu
          activeView="chat"
          shortcuts={DEFAULT_SHORTCUTS}
          onSelectView={onSelectView}
          onNewChat={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </div>,
    );

    const canvas = screen.getByTestId('canvas');
    // 在 (180, 260) 按下右键 → 滑向 2 点方向 (+50, -29)“收录” → 松开右键即触发
    fireEvent.mouseDown(canvas, { button: 2, clientX: 180, clientY: 260 });
    expect(screen.getByRole('menu', { name: '导航轮盘' })).toBeTruthy();

    fireEvent.mouseMove(window, { clientX: 230, clientY: 231 });
    fireEvent.mouseUp(window, { button: 2, clientX: 230, clientY: 231 });

    expect(onSelectView).toHaveBeenCalledWith('current');
    expect(screen.queryByRole('menu', { name: '导航轮盘' })).toBeNull();
  });

  it('跨窗口失焦中断右键后不会误吞输入框原生右键，且支持方向键循环聚焦', () => {
    render(
      <div>
        <div data-testid="canvas">画布</div>
        <textarea data-testid="editor" />
        <RadialNavMenu
          activeView="chat"
          shortcuts={DEFAULT_SHORTCUTS}
          onSelectView={vi.fn()}
          onNewChat={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </div>,
    );

    const canvas = screen.getByTestId('canvas');
    const editor = screen.getByTestId('editor');

    // 右键按下后窗口失焦（例如拖出侧边栏松手）
    fireEvent.mouseDown(canvas, { button: 2, clientX: 180, clientY: 260 });
    fireEvent.blur(window);
    expect(screen.queryByRole('menu', { name: '导航轮盘' })).toBeNull();

    // 随后在输入框右键粘贴，原生 contextmenu 不得被阻止
    fireEvent.mouseDown(editor, { button: 2, clientX: 100, clientY: 100 });
    const allowed = fireEvent.contextMenu(editor, { clientX: 100, clientY: 100 });
    expect(allowed).toBe(true);

    // 展开轮盘后按方向键可在菜单项间移动焦点
    fireEvent.contextMenu(canvas, { clientX: 180, clientY: 260 });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      '新对话（针对当前网页）',
    );
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('对话');
  });
});
