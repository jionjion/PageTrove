/** 自定义对话标题的最大长度（按 Unicode 码点计）。 */
export const CHAT_CUSTOM_TITLE_MAX_LENGTH = 100;

/**
 * 将用户输入归一化为可存储的自定义标题：
 * 去除控制字符、折叠连续空白为单空格、截断到最大长度。
 * 空结果返回 undefined，用于表示“恢复自动标题”。
 */
export function normalizeChatCustomTitle(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return undefined;
  const title = Array.from(normalized)
    .slice(0, CHAT_CUSTOM_TITLE_MAX_LENGTH)
    .join('')
    .trim();
  return title || undefined;
}

/** 展示标题：自定义标题优先，否则使用自动生成的标题。 */
export function chatDisplayTitle(chat: { title: string; customTitle?: string }): string {
  return chat.customTitle ?? chat.title;
}
