// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  isReadingLink,
  nativeLinkAddress,
  reachedLink,
} from '@/services/page-operation-links';

afterEach(() => document.body.replaceChildren());

describe('已观察的原生链接', () => {
  it('识别另开标签的新闻地址并忽略脚本、下载、凭据和方法覆盖', () => {
    const link = document.createElement('a');
    const news = 'https://news.example/story?id=42';
    document.body.append(link);
    link.href = news;
    link.target = '_blank';
    expect(nativeLinkAddress(link)).toBe(news);
    link.download = 'news';
    expect(nativeLinkAddress(link)).toBeNull();
    link.removeAttribute('download');
    link.dataset.method = 'DELETE';
    expect(nativeLinkAddress(link)).toBeNull();
    delete link.dataset.method;
    for (const href of [
      'https://user:secret@news.example/story',
      'javascript:void(0)',
      '',
      '#',
      'http://[',
    ]) {
      link.setAttribute('href', href);
      expect(nativeLinkAddress(link)).toBeNull();
    }
    const simulated = document.createElement('div');
    simulated.setAttribute('role', 'link');
    simulated.setAttribute('href', news);
    document.body.append(simulated);
    expect(nativeLinkAddress(simulated)).toBeNull();
  });

  it('普通新闻标题中的动词可以保留，具有明确操作语义的链接仍需确认', () => {
    expect(isReadingLink('https://example.com/link?url=abc', '央行发布最新报告')).toBe(
      true,
    );
    expect(isReadingLink('https://example.com/orders/42/delete', '管理')).toBe(false);
    expect(isReadingLink('https://example.com/admin?action=logout', '个人中心')).toBe(
      false,
    );
    expect(isReadingLink('https://example.com/action', '注销账号')).toBe(false);
  });

  it('落地结果只能来自已选 href 的主文档 GET 或同文档片段跳转', () => {
    const from = 'https://search.example/results',
      href = 'https://search.example/link?url=abc';
    const article = 'https://news.example/42';
    const initial = {
      url: () => href,
      method: () => 'GET',
      isNavigationRequest: () => true,
    };
    const final = { ...initial, url: () => article, redirectChain: () => [initial] };
    expect(reachedLink(from, href, article, final)).toBe(true);
    expect(reachedLink(from, href, 'https://other.example/', final)).toBe(false);
    expect(reachedLink(from, href, article, { ...final, redirectChain: () => [] })).toBe(
      false,
    );
    expect(reachedLink(from, href, article, { ...final, method: () => 'POST' })).toBe(
      false,
    );
    expect(reachedLink(from, href, article)).toBe(false);
    expect(reachedLink(from, from + '#/story', from + '#/story')).toBe(true);
  });
});
