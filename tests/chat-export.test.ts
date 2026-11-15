import { describe, expect, it } from 'vitest';
import { chatToObsidianMarkdown } from '@/services/chat-export';
import { sanitizeObsidianFilename } from '@/services/obsidian-export';
import type { ChatSession, ChatToolCall } from '@/types/chat';

const created = '2026-11-14T08:30:00.000Z';
const updated = '2026-11-15T02:10:00.000Z';

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'chat-1',
    title: '首条提问标题',
    messages: [
      { id: 'u1', role: 'user', content: '请解释 MCP', createdAt: created },
      { id: 'a1', role: 'assistant', content: '这是解释。', createdAt: updated },
    ],
    createdAt: created,
    updatedAt: updated,
    ...overrides,
  };
}

function makeCall(overrides: Partial<ChatToolCall> = {}): ChatToolCall {
  return {
    id: crypto.randomUUID(),
    serverName: 'GitHub',
    toolName: 'create_issue',
    status: 'success',
    ...overrides,
  };
}

describe('chatToObsidianMarkdown', () => {
  it('输出与收藏导出风格一致的 frontmatter、标题、时间与完整问答', () => {
    const session = makeSession({
      customTitle: '自定义标题',
      messages: [
        { id: 'u1', role: 'user', content: '请解释 MCP', createdAt: created },
        {
          id: 'a1',
          role: 'assistant',
          content: '这是解释。',
          createdAt: updated,
          citationRefs: [
            {
              citation: 'S1',
              sourceId: 'source-1',
              title: 'MCP 文档',
              url: 'https://example.com/docs',
            },
          ],
        },
      ],
    });

    const markdown = chatToObsidianMarkdown(session, {
      sourceUrl: 'https://example.com/docs/mcp',
    });

    expect(markdown).toContain(
      [
        '---',
        'title: "自定义标题"',
        'type: "chat"',
        'source: "https://example.com/docs/mcp"',
        'domain: "example.com"',
      ].join('\n'),
    );
    expect(markdown).toContain('# 自定义标题');
    expect(markdown).toContain('> 创建时间：');
    expect(markdown).toContain('共 2 条消息');
    expect(markdown).toContain('## 用户\n\n请解释 MCP');
    expect(markdown).toContain('## 助手\n\n这是解释。');
    expect(markdown).toContain('### 参考来源');
    expect(markdown).toContain('- [S1] MCP 文档 — https://example.com/docs');
    expect(markdown.endsWith('---\n\n[查看原网页](https://example.com/docs/mcp)\n')).toBe(
      true,
    );
  });

  it('工具调用折叠为一行摘要，不泄露 summary 与参数', () => {
    const session = makeSession({
      messages: [
        { id: 'u1', role: 'user', content: '查一下', createdAt: created },
        {
          id: 'a1',
          role: 'assistant',
          content: '完成。',
          createdAt: updated,
          toolCalls: [
            makeCall({ status: 'success', summary: '{"secret":"token"}' }),
            makeCall({ status: 'error', summary: '失败详情\n第二行' }),
            makeCall({ serverName: 'Notion', toolName: 'search', status: 'unknown' }),
          ],
        },
      ],
    });

    const markdown = chatToObsidianMarkdown(session);
    expect(markdown).toContain(
      '> 工具：GitHub · create_issue ×2（成功 1、失败 1）；Notion · search ×1（未确认）',
    );
    expect(
      markdown.split('\n').filter((line) => line.startsWith('> 工具：')),
    ).toHaveLength(1);
    expect(markdown).not.toContain('secret');
    expect(markdown).not.toContain('失败详情');
  });

  it('工具名中的换行会被压成单行', () => {
    const session = makeSession({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          content: '完成。',
          createdAt: updated,
          toolCalls: [makeCall({ serverName: 'Git\nHub', toolName: 'do\nit' })],
        },
      ],
    });

    expect(chatToObsidianMarkdown(session)).toContain(
      '> 工具：Git Hub · do it ×1（成功）',
    );
  });

  it('引用来源按消息输出，同消息内按编号去重', () => {
    const session = makeSession({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          content: '第一段。',
          createdAt: created,
          citationRefs: [
            {
              citation: 'S1',
              sourceId: 's1',
              title: '来源一',
              url: 'https://a.example.com',
            },
            {
              citation: 'S1',
              sourceId: 's1',
              title: '重复来源',
              url: 'https://dup.example.com',
            },
          ],
        },
        {
          id: 'a2',
          role: 'assistant',
          content: '第二段。',
          createdAt: updated,
          citationRefs: [
            {
              citation: 'S1',
              sourceId: 's2',
              title: '来源二',
              url: 'https://b.example.com',
            },
          ],
        },
      ],
    });

    const markdown = chatToObsidianMarkdown(session);
    expect(markdown.match(/- \[S1\] 来源一/g)).toHaveLength(1);
    expect(markdown).not.toContain('重复来源');
    expect(markdown).toContain('- [S1] 来源二 — https://b.example.com');
  });

  it('没有来源时 source/domain 为空且不输出原网页页脚', () => {
    const markdown = chatToObsidianMarkdown(makeSession());
    expect(markdown).toContain('source: ""');
    expect(markdown).toContain('domain: ""');
    expect(markdown).not.toContain('查看原网页');
  });

  it('标题中的换行被归一化，不破坏 Markdown 结构', () => {
    const markdown = chatToObsidianMarkdown(makeSession({ title: '第一行\n第二行' }));
    expect(markdown).toContain('title: "第一行 第二行"');
    expect(markdown).toContain('# 第一行 第二行');
  });

  it('非法时间不崩溃，仍输出消息数', () => {
    const markdown = chatToObsidianMarkdown(
      makeSession({ createdAt: 'bad', updatedAt: 'bad' }),
    );
    expect(markdown).toContain('> 共 2 条消息');
  });
});

describe('sanitizeObsidianFilename', () => {
  it('对话使用独立的中文 fallback', () => {
    expect(sanitizeObsidianFilename('', '未命名对话')).toBe('未命名对话');
    expect(sanitizeObsidianFilename('')).toBe('未命名收藏');
  });

  it('清洗非法文件名字符', () => {
    expect(sanitizeObsidianFilename('a/b:c', '未命名对话')).toBe('a b c');
  });
});
