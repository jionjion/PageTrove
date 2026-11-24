export interface WebClip {
  id: string;

  url: string;
  canonicalUrl?: string;
  normalizedUrl: string;
  domain: string;

  title: string;
  description?: string;
  faviconUrl?: string;

  summary?: string;
  tags: string[];

  userNote?: string;
  selectedText?: string;
  extractedText?: string;

  /** 首次阅读时间；缺省表示未读 */
  readAt?: string;
  /** 置顶时间；缺省表示未置顶 */
  pinnedAt?: string;

  createdAt: string;
  updatedAt: string;
}

/** 轻量索引项，用于列表展示和过滤，避免每次读取全部正文 */
export interface ClipIndexEntry {
  id: string;
  title: string;
  url: string;
  normalizedUrl: string;
  domain: string;
  faviconUrl?: string;
  summary?: string;
  tags: string[];
  readAt?: string;
  pinnedAt?: string;
  createdAt: string;
}

export interface ClipQuery {
  keyword?: string;
  /** 多选标签过滤，命中任一标签即保留 */
  tags?: string[];
  domain?: string;
  /** 阅读/置顶状态过滤；不传表示全部 */
  status?: 'unread' | 'pinned';
  sort?: 'createdAt_desc' | 'createdAt_asc';
}
