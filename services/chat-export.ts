import type { ChatMessage, ChatSession, ChatToolCall, CitationRef } from '@/types/chat';
import { chatDisplayTitle } from '@/utils/chat-title';
import { formatLocalDateTime } from '@/utils/date';
import {
  downloadBlob,
  sanitizeObsidianFilename,
  yamlString,
} from '@/services/obsidian-export';

export interface ChatExportOptions {
  /** 会话的唯一来源地址；多来源或无来源时留空。 */
  sourceUrl?: string;
}

const MAX_TOOL_GROUPS = 6;
const MAX_TOOL_NAME_LENGTH = 80;

const STATUS_LABELS: Record<ChatToolCall['status'], string> = {
  success: '成功',
  error: '失败',
  denied: '已拒绝',
  unknown: '未确认',
};

/** 将任意文本压成单行，避免标题/工具名中的换行破坏 Markdown 结构。 */
function inline(value: string): string {
  return value
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function inlineName(value: string): string {
  return inline(value).slice(0, MAX_TOOL_NAME_LENGTH) || '未知工具';
}

function toDomain(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * 把工具调用折叠成一行摘要：按「服务 · 工具」聚合次数与状态，
 * 不输出 summary、参数、操作指纹等审计细节。
 */
function summarizeToolCalls(calls: ChatToolCall[]): string | undefined {
  if (calls.length === 0) return undefined;
  const groups = new Map<string, { total: number; counts: Map<string, number> }>();
  for (const call of calls) {
    const key = `${inlineName(call.serverName)} · ${inlineName(call.toolName)}`;
    const group = groups.get(key) ?? { total: 0, counts: new Map() };
    group.total += 1;
    group.counts.set(call.status, (group.counts.get(call.status) ?? 0) + 1);
    groups.set(key, group);
  }

  const entries: string[] = [];
  for (const [key, group] of [...groups.entries()].slice(0, MAX_TOOL_GROUPS)) {
    const details = (Object.keys(STATUS_LABELS) as ChatToolCall['status'][])
      .filter((status) => group.counts.has(status))
      .map((status) => {
        const count = group.counts.get(status)!;
        const label = STATUS_LABELS[status];
        return count === group.total ? label : `${label} ${count}`;
      })
      .join('、');
    entries.push(`${key} ×${group.total}（${details}）`);
  }
  const rest = groups.size - MAX_TOOL_GROUPS;
  if (rest > 0) entries.push(`等 ${rest} 项`);

  return `> 工具：${entries.join('；')}`;
}

/** 引用映射按消息输出；同一消息内按编号去重，不跨消息合并。 */
function citationLines(refs: CitationRef[] | undefined): string[] {
  if (!refs || refs.length === 0) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const ref of refs) {
    const citation = inline(ref.citation);
    if (!citation || seen.has(citation)) continue;
    seen.add(citation);
    const title = inline(ref.title) || citation;
    const url = inline(ref.url);
    items.push(url ? `- [${citation}] ${title} — ${url}` : `- [${citation}] ${title}`);
  }
  return items.length > 0 ? ['### 参考来源', '', ...items] : [];
}

function messageSection(message: ChatMessage): string {
  const parts: string[] = [message.role === 'user' ? '## 用户' : '## 助手', ''];
  if (message.role === 'assistant') {
    const tools = summarizeToolCalls(message.toolCalls ?? []);
    if (tools) parts.push(tools, '');
  }
  const content = message.content.replace(/\r\n?/g, '\n').trim();
  if (content) parts.push(content);
  if (message.role === 'assistant') {
    const citations = citationLines(message.citationRefs);
    if (citations.length > 0) parts.push('', ...citations);
  }
  return parts.join('\n').trim();
}

/** 将单条对话转换为 Obsidian 兼容 Markdown。 */
export function chatToObsidianMarkdown(
  session: ChatSession,
  options: ChatExportOptions = {},
): string {
  const title = inline(chatDisplayTitle(session)) || '未命名对话';
  const source = inline(options.sourceUrl ?? '');
  const domain = toDomain(source);

  const frontmatter = [
    '---',
    `title: ${yamlString(title)}`,
    `type: ${yamlString('chat')}`,
    `source: ${yamlString(source)}`,
    `domain: ${yamlString(domain)}`,
    `created: ${yamlString(session.createdAt)}`,
    `updated: ${yamlString(session.updatedAt)}`,
    '---',
  ].join('\n');

  const created = formatLocalDateTime(session.createdAt);
  const updated = formatLocalDateTime(session.updatedAt);
  const meta = [
    created && `创建时间：${created}`,
    updated && `更新时间：${updated}`,
    `共 ${session.messages.length} 条消息`,
  ]
    .filter(Boolean)
    .join(' · ');

  const sections: string[] = [`# ${title}`, `> ${meta}`];
  for (const message of session.messages) {
    const section = messageSection(message);
    if (section) sections.push(section);
  }
  if (source) sections.push(`---\n\n[查看原网页](${source})`);

  return `${frontmatter}\n\n${sections.join('\n\n')}\n`;
}

/** 导出单条对话为 .md 文件。 */
export function downloadChatMarkdown(
  session: ChatSession,
  options: ChatExportOptions = {},
): void {
  downloadBlob(
    new Blob([chatToObsidianMarkdown(session, options)], {
      type: 'text/markdown;charset=utf-8',
    }),
    `${sanitizeObsidianFilename(chatDisplayTitle(session), '未命名对话')}.md`,
  );
}
