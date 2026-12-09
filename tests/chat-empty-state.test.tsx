// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatEmptyState } from '@/components/chat/ChatEmptyState';

afterEach(cleanup);

describe('对话快捷问题', () => {
  it('将所选问题填入当前对话', () => {
    const onPreset = vi.fn();
    render(<ChatEmptyState hasScope={false} staticWelcome onPreset={onPreset} />);
    fireEvent.click(screen.getByRole('button', { name: '概括这篇内容' }));
    expect(onPreset).toHaveBeenCalledWith('概括这篇内容');
  });

  it('多来源会话显示适合比较的问题', () => {
    const onPreset = vi.fn();
    render(<ChatEmptyState hasScope staticWelcome={false} onPreset={onPreset} />);
    fireEvent.click(screen.getByRole('button', { name: '比较这些页面的核心差异' }));
    expect(onPreset).toHaveBeenCalledWith('比较这些页面的核心差异');
    expect(screen.queryByRole('button', { name: '概括这篇内容' })).toBeNull();
  });

  it('普通网页欢迎内容静止，探究仍使用原有动效', () => {
    const styles = readFileSync('entrypoints/sidepanel/style.css', 'utf8');
    const welcome = (page: boolean) => (
      <>
        <style>{styles}</style>
        <ChatEmptyState hasScope={!page} staticWelcome={page} onPreset={vi.fn()} />
      </>
    );
    const { container, rerender } = render(welcome(true));
    const part = (selector: string) => {
      const element = container.querySelector(selector);
      if (!element) throw new Error(`找不到欢迎页元素 ${selector}`);
      return getComputedStyle(element);
    };
    for (const selector of [
      '.chat-welcome-hero',
      '.chat-welcome-hero svg',
      '.chat-welcome-spark',
      '.chat-welcome-copy',
      '.chat-welcome-label',
      '.chat-welcome-card',
      '.chat-welcome-tip',
    ]) {
      expect(part(selector).animation, selector).toBe('none');
    }
    expect(part('.chat-welcome-scan').display).toBe('none');
    expect(part('.chat-welcome-card').transition).toContain('border-color');
    rerender(welcome(false));
    expect(part('.chat-welcome-hero svg').animation).toContain('chat-welcome-float');
    expect(part('.chat-welcome-card').animation).toContain('chat-welcome-rise');
  });
});
