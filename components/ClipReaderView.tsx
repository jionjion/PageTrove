import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Alert, Button, Drawer, Typography } from 'antd';
import { ExportOutlined, FileTextOutlined, SyncOutlined } from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { WebClip } from '@/types/clip';
import { updateClip } from '@/services/clip-store';
import { extractFromUrl } from '@/services/page-extractor';
import { getSettings } from '@/services/settings-store';
import { toErrorMessage } from '@/utils/errors';

/** 阅读视图内的链接一律新标签页打开,避免覆盖侧边栏。 */
const readerComponents = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
};

interface Props {
  /** 要阅读的收藏;关闭后由父级保留,供退出动画期间继续展示 */
  clip: WebClip | undefined;
  open: boolean;
  onClose: () => void;
  /** 重新抓取写回成功后回调,由父级同步详情状态 */
  onUpdated: (next: WebClip) => void;
}

/**
 * 收藏阅读视图:覆盖整个侧边栏的抽屉,展示已存正文(Markdown),离线可读。
 * 无正文时给出提示并可重新抓取;仅存选中片段时降级展示片段。
 */
export function ClipReaderView({ clip, open, onClose, onUpdated }: Props) {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="100%"
      placement="right"
      rootClassName="clip-reader-drawer"
      destroyOnHidden
      title={
        clip ? (
          <div className="clip-reader-header">
            <div className="page-title-row">
              {clip.faviconUrl && <img className="favicon" src={clip.faviconUrl} alt="" />}
              <Typography.Text strong ellipsis={{ tooltip: clip.title }}>
                {clip.title}
              </Typography.Text>
            </div>
            <Typography.Text type="secondary" className="clip-reader-meta">
              {clip.domain} · 收藏于 {clip.createdAt.slice(0, 10)}
            </Typography.Text>
          </div>
        ) : undefined
      }
      extra={
        clip ? (
          <Button
            size="small"
            icon={<ExportOutlined />}
            onClick={() => window.open(clip.url, '_blank', 'noopener')}
          >
            打开原文
          </Button>
        ) : undefined
      }
    >
      {clip && <ReaderBody key={clip.id} clip={clip} onUpdated={onUpdated} />}
    </Drawer>
  );
}

/** 单条收藏的阅读正文;按 clip.id 键控,切换收藏时整体重挂载,抓取状态不串。 */
function ReaderBody({
  clip,
  onUpdated,
}: {
  clip: WebClip;
  onUpdated: (next: WebClip) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** 操作序号:卸载(切换收藏/关闭抽屉)后,迟到的抓取结果一律丢弃 */
  const operationRef = useRef(0);

  useEffect(
    () => () => {
      operationRef.current += 1;
    },
    [],
  );

  const handleRefetch = async () => {
    if (busy) return;
    const operation = ++operationRef.current;
    setBusy(true);
    setError(undefined);
    try {
      const settings = await getSettings();
      const snapshot = await extractFromUrl(clip.url, {
        maxContentLength: settings.maxContentLength,
        includeSelectedText: false,
      });
      if (operationRef.current !== operation) return;
      if (!snapshot.mainText?.trim()) {
        setError('未抓取到正文，原文可能已失效');
        return;
      }
      const next = await updateClip(clip.id, { extractedText: snapshot.mainText });
      if (operationRef.current !== operation) return;
      onUpdated(next);
    } catch (caught) {
      if (operationRef.current !== operation) return;
      setError(toErrorMessage(caught));
    } finally {
      if (operationRef.current === operation) setBusy(false);
    }
  };

  const fullText = clip.extractedText?.trim() ? clip.extractedText : undefined;
  const fragment = !fullText && clip.selectedText?.trim() ? clip.selectedText : undefined;

  return (
    <div className="clip-reader-body">
      {error && (
        <Alert
          className="clip-reader-alert"
          type="error"
          showIcon
          title={error}
          closable={{ onClose: () => setError(undefined) }}
        />
      )}
      {fullText ? (
        <article className="clip-reader">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={readerComponents}>
            {fullText}
          </ReactMarkdown>
        </article>
      ) : fragment ? (
        <article className="clip-reader">
          <div className="clip-reader-fragment-bar">
            <Typography.Text type="secondary">
              仅存选中片段，可重新抓取完整正文
            </Typography.Text>
            <Button
              size="small"
              icon={<SyncOutlined />}
              loading={busy}
              onClick={() => void handleRefetch()}
            >
              重新抓取
            </Button>
          </div>
          <div className="clip-reader-fragment">{fragment}</div>
        </article>
      ) : (
        <div className="clip-reader-empty">
          <FileTextOutlined className="clip-reader-empty-icon" aria-hidden="true" />
          <Typography.Text strong>这条收藏没有保存正文</Typography.Text>
          <Typography.Text type="secondary" className="clip-reader-empty-desc">
            收藏时未能提取到正文。可以尝试重新抓取；若原文已失效，将无法恢复。
          </Typography.Text>
          <Button
            type="primary"
            ghost
            icon={<SyncOutlined />}
            loading={busy}
            onClick={() => void handleRefetch()}
          >
            重新抓取
          </Button>
        </div>
      )}
    </div>
  );
}