import { describe, expect, it } from 'vitest';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { remarkBareHostPunctuation } from '@/services/markdown-links';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkBareHostPunctuation);

function firstParagraph(source: string) {
  const tree = parser.parse(source);
  parser.runSync(tree, source);
  return tree.children[0];
}

describe('聊天回答中的中文标点与链接', () => {
  it('裸域名在右括号处结束，其后正文保留在链接外', () => {
    const source = '百度首页（www.baidu.com）。页面中只有百度简介、各类备案信息。';
    const paragraph = firstParagraph(source);
    expect(paragraph.type === 'paragraph' && paragraph.children).toMatchObject([
      { type: 'text', value: '百度首页（' },
      {
        type: 'link',
        url: 'http://www.baidu.com',
        children: [{ value: 'www.baidu.com' }],
      },
      { type: 'text', value: '）。页面中只有百度简介、各类备案信息。' },
    ]);
  });

  it('保留显式链接和带中文标点的合法路径', () => {
    const source =
      '[www.example.com）](https://other.example/path) 与 https://example.com/docs/新闻，今日';
    const paragraph = firstParagraph(source);
    expect(paragraph.type === 'paragraph' && paragraph.children).toMatchObject([
      { type: 'link', url: 'https://other.example/path' },
      { type: 'text' },
      { type: 'link', url: 'https://example.com/docs/新闻，今日' },
    ]);
  });

  it('裸域名紧跟中文句号或冒号时同样正确断链', () => {
    const source = '访问 www.baidu.com。详见 https://example.com：正文说明';
    const paragraph = firstParagraph(source);
    expect(paragraph.type === 'paragraph' && paragraph.children).toMatchObject([
      { type: 'text', value: '访问 ' },
      {
        type: 'link',
        url: 'http://www.baidu.com',
        children: [{ value: 'www.baidu.com' }],
      },
      { type: 'text', value: '。详见 ' },
      {
        type: 'link',
        url: 'https://example.com',
        children: [{ value: 'https://example.com' }],
      },
      { type: 'text', value: '：正文说明' },
    ]);
  });
});
