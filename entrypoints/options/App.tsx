import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  App as AntApp,
  Button,
  Checkbox,
  Input,
  Menu,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Typography,
} from 'antd';
import {
  ApiOutlined,
  BgColorsOutlined,
  CloudDownloadOutlined,
  CloudUploadOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  KeyOutlined,
  RobotOutlined,
  UserOutlined,
} from '@ant-design/icons';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ModelCapabilities,
  type ThemeColorId,
  getModelCapabilities,
  mergeModelCapabilityHints,
  modelCapabilityKey,
  PROVIDERS,
} from '@/types/settings';
import type { ModelListEntry } from '@/services/ai/openai-compatible-provider';
import { getSettings, saveSettings } from '@/services/settings-store';
import { getClipsByIds, queryClips } from '@/services/clip-store';
import { downloadClipsArchive } from '@/services/obsidian-export';
import {
  exportBackup,
  importBackup,
  previewBackup,
  type BackupPreview,
  type ImportStrategy,
} from '@/services/backup';
import { toErrorMessage } from '@/utils/errors';
import { formatTime } from '@/utils/format';
import { BrandMark } from '@/components/BrandMark';
import { McpSettings } from '@/components/McpSettings';
import { DataStatsPanel } from '@/components/DataStatsPanel';
import { ShortcutSettings } from '@/components/ShortcutSettings';
import { ThemeColorSettings } from '@/components/ThemeColorSettings';
import { notifyLocalThemeChange } from '@/components/ThemeRoot';
import { useSettingsAutosave } from '@/hooks/useSettingsAutosave';
import { useProviderModels } from '@/hooks/useProviderModels';

const Label = ({
  children,
  style,
}: {
  children: string;
  style?: React.CSSProperties;
}) => (
  <Typography.Text strong className="options-section-label" style={style}>
    {children}
  </Typography.Text>
);

const Hint = ({ children }: { children: React.ReactNode }) => (
  <Typography.Paragraph type="secondary" className="options-hint">
    {children}
  </Typography.Paragraph>
);

export default function App() {
  const { message } = AntApp.useApp();
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [section, setSection] = useState('profile');
  const [hydrated, setHydrated] = useState(false);
  const [hydrationError, setHydrationError] = useState<string>();
  const autosave = useSettingsAutosave({ settings, hydrated });
  const { flush, adoptStoredSettings } = autosave;

  useEffect(() => {
    let cancelled = false;
    void getSettings()
      .then((loaded) => {
        if (cancelled) return;
        adoptStoredSettings(loaded);
        setSettings(loaded);
        setHydrated(true);
      })
      .catch((error) => {
        if (cancelled) return;
        setHydrationError(toErrorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [adoptStoredSettings]);

  const preset = PROVIDERS.find((p) => p.id === settings.provider);

  // 在线列表带回的能力提示只补全已配置且尚无用户配置/内置基线的模型。
  const applyLoadedModels = useCallback(
    (entries: ModelListEntry[], hintProvider: string) => {
      const hints = Object.fromEntries(
        entries.map((entry) => [entry.id, entry.capabilities]),
      ) as Record<string, ModelCapabilities>;
      setSettings((prev) => {
        if (prev.provider !== hintProvider) return prev;
        const merged = mergeModelCapabilityHints(prev, hints);
        return merged ? { ...prev, modelCapabilities: merged } : prev;
      });
    },
    [],
  );

  const providerModels = useProviderModels({
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    apiKey: settings.apiKey,
    onModelsLoaded: applyLoadedModels,
  });
  const capabilities = getModelCapabilities(settings);

  // 设置变化时顺带补全新出现模型的能力（例如刚从下拉列表加入模型池）。
  const update = (patch: Partial<ExtensionSettings>) =>
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if (providerModels.capabilityProvider !== next.provider) return next;
      const merged = mergeModelCapabilityHints(next, providerModels.capabilityHints);
      return merged ? { ...next, modelCapabilities: merged } : next;
    });

  // 下拉选项 = 已配置模型 + 在线获取的最新模型 + 内置预设，去重后展示。
  const modelOptions = [
    ...new Set([
      ...(settings.modelPool[settings.provider] ?? []),
      ...providerModels.models,
      ...(preset?.models ?? []),
    ]),
  ].map((value) => ({ value }));

  const updateCurrentModelCapabilities = (patch: Partial<typeof capabilities>) => {
    const key = modelCapabilityKey(settings.provider, settings.model);
    update({
      modelCapabilities: {
        ...settings.modelCapabilities,
        [key]: { ...capabilities, ...patch },
      },
    });
  };

  const handleProviderChange = (id: string) => {
    const next = PROVIDERS.find((p) => p.id === id);
    if (!next) return;
    // 先把当前供应商的凭据存入 providerCredentials，再载入目标供应商的凭据。
    const credentials = {
      ...settings.providerCredentials,
      [settings.provider]: { apiKey: settings.apiKey, baseUrl: settings.baseUrl },
    };
    const saved = credentials[id];
    update({
      provider: id,
      baseUrl: saved?.baseUrl || next.baseUrl,
      model: settings.modelPool[id]?.[0] ?? next.models[0] ?? '',
      apiKey: saved?.apiKey ?? '',
      providerCredentials: credentials,
    });
  };

  const [obsidianIncludeContent, setObsidianIncludeContent] = useState(true);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [backupPreview, setBackupPreview] = useState<BackupPreview | null>(null);
  const [backupFile, setBackupFile] = useState<ArrayBuffer | null>(null);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupEndpointConfirmed, setBackupEndpointConfirmed] = useState(false);
  const requiresCustomEndpointConfirmation =
    backupPreview?.settingsStatus === 'ready' &&
    backupPreview.settings?.provider === 'custom' &&
    backupPreview.settings.endpointWillChange;

  const closeBackupPreview = () => {
    setBackupPreview(null);
    setBackupFile(null);
    setBackupEndpointConfirmed(false);
  };

  const handleObsidianExport = async () => {
    try {
      const index = await queryClips();
      if (index.length === 0) {
        message.warning('没有可导出的收藏');
        return;
      }
      const clips = await getClipsByIds(index.map((entry) => entry.id));
      downloadClipsArchive(clips, { includeContent: obsidianIncludeContent });
    } catch (e) {
      message.error(toErrorMessage(e) || '生成 Obsidian 文件失败');
    }
  };

  const handleBackupExport = async () => {
    try {
      if (!(await flush())) {
        message.warning('设置尚未保存成功，请检查后重试');
        return;
      }
      await exportBackup();
      message.success('备份文件已下载');
    } catch (e) {
      message.error(toErrorMessage(e));
    }
  };

  const handleBackupFileSelect = async (file: File) => {
    try {
      setBackupLoading(true);
      setBackupEndpointConfirmed(false);
      const buffer = await file.arrayBuffer();
      const preview = await previewBackup(buffer);
      setBackupFile(buffer);
      setBackupPreview(preview);
    } catch (e) {
      message.error(toErrorMessage(e));
    } finally {
      setBackupLoading(false);
    }
  };

  const handleBackupImport = async (strategy: ImportStrategy) => {
    if (!backupFile) return;
    if (requiresCustomEndpointConfirmation && !backupEndpointConfirmed) {
      message.warning('请先确认并信任备份中的自定义 API 地址');
      return;
    }
    let importRan = false;
    try {
      setBackupLoading(true);
      if (!(await flush())) {
        message.warning('设置尚未保存成功，请检查后重试');
        return;
      }
      const result = await importBackup(backupFile, strategy, {
        confirmCustomEndpoint: backupEndpointConfirmed,
      });
      importRan = true;
      const parts: string[] = [];
      if (result.clips.imported > 0) parts.push(`收藏 ${result.clips.imported} 条`);
      if (result.chats.imported > 0) parts.push(`会话 ${result.chats.imported} 条`);
      if (result.clips.invalid > 0) parts.push(`跳过无效收藏 ${result.clips.invalid} 条`);
      if (result.chats.invalid > 0) parts.push(`跳过无效会话 ${result.chats.invalid} 条`);
      if (result.settings.status === 'failed') {
        message.warning(
          `核心数据恢复已完成${parts.length > 0 ? `：${parts.join('，')}` : ''}；${result.settings.error ?? '设置未能恢复，请手动检查'}`,
        );
      } else if (result.settings.status === 'restored') {
        parts.push('设置已恢复');
        message.success(
          parts.length > 0 ? `恢复成功：${parts.join('，')}` : '设置已恢复',
        );
      } else if (parts.length > 0) {
        message.success(`恢复成功：${parts.join('，')}`);
      } else {
        message.info('没有需要恢复的新数据');
      }
    } catch (e) {
      message.error(toErrorMessage(e));
    } finally {
      setBackupLoading(false);
      closeBackupPreview();
      if (importRan) {
        // 恢复可能改写了 storage 中的设置；重新读取，避免后续自动保存写回旧 state。
        try {
          const latest = await getSettings();
          adoptStoredSettings(latest);
          setSettings(latest);
        } catch (error) {
          message.error(`重新读取设置失败：${toErrorMessage(error)}`);
        }
      }
    }
  };

  const menuItems = [
    { key: 'profile', icon: <UserOutlined />, label: '个人中心' },
    { key: 'appearance', icon: <BgColorsOutlined />, label: '外观主题' },
    { key: 'model', icon: <RobotOutlined />, label: '模型配置' },
    { key: 'shortcuts', icon: <KeyOutlined />, label: '快捷键' },
    { key: 'mcp', icon: <ApiOutlined />, label: 'MCP 工具' },
    { key: 'data', icon: <DatabaseOutlined />, label: '数据管理' },
  ];

  const handleThemeColorChange = (themeColor: ThemeColorId) => {
    notifyLocalThemeChange(themeColor);
    update({ themeColor });
    // 离散色卡切换立即落盘并广播给侧边栏，避免用户在 500ms 防抖期内关页丢失
    void saveSettings({ themeColor }).catch(() => {});
  };

  const appearanceSection = (
    <>
      <Typography.Title level={5} className="options-section-title">
        外观主题
      </Typography.Title>
      <ThemeColorSettings value={settings.themeColor} onChange={handleThemeColorChange} />
    </>
  );

  const profileSection = (
    <>
      <Typography.Title level={5} className="options-section-title">
        个人中心
      </Typography.Title>
      <DataStatsPanel />
      <Hint>所有收藏数据只保存在本机浏览器中，建议前往“数据管理”定期导出备份。</Hint>
    </>
  );

  const modelSection = (
    <>
      <Typography.Title level={5} className="options-section-title">
        模型配置
      </Typography.Title>
      <Label>供应商</Label>
      <Select
        style={{ width: '100%' }}
        value={settings.provider}
        onChange={handleProviderChange}
        options={PROVIDERS.map((p) => ({ value: p.id, label: p.label }))}
      />
      <Hint>先选择供应商，Base URL 和模型会自动填好，再填入对应的 API Key。</Hint>

      <Label>Base URL</Label>
      <Input
        placeholder="https://…（OpenAI 兼容接口地址）"
        disabled={settings.provider !== 'custom'}
        value={settings.baseUrl}
        onChange={(e) => update({ baseUrl: e.target.value })}
      />
      {settings.provider !== 'custom' && (
        <Hint>
          内置供应商的接口地址由预设固定；如需自定义地址，请选择“自定义”供应商。
        </Hint>
      )}

      <Label>API Key</Label>
      <Input.Password
        placeholder="sk-…"
        autoComplete="off"
        value={settings.apiKey}
        onChange={(e) => update({ apiKey: e.target.value })}
        onBlur={() => void providerModels.refresh()}
      />
      <Hint>
        Key 只保存在本机浏览器（browser.storage.local）中，仅用于本插件调用你选择的 AI
        接口，不会同步到云端，也不会出现在导出数据里。建议使用独立的、设置了额度上限的
        Key。
        <br />
        {preset?.keySite && (
          <>
            申请地址：
            <a
              href={`https://${preset.keySite}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {preset.keySite}
            </a>
          </>
        )}
      </Hint>

      <Label>模型</Label>
      <Select
        mode="tags"
        style={{ width: '100%' }}
        placeholder="输入模型名称后回车，可添加多个"
        loading={providerModels.loading}
        onOpenChange={(open) => {
          if (open) void providerModels.refresh();
        }}
        value={settings.modelPool[settings.provider] ?? []}
        onChange={(models: string[]) => {
          const cleaned = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
          const patch: Partial<ExtensionSettings> = {
            modelPool: { ...settings.modelPool, [settings.provider]: cleaned },
          };
          // 当前模型被移除或尚未选择时，回退到池中第一个。
          if (!cleaned.includes(settings.model)) {
            patch.model = cleaned[0] ?? '';
          }
          update(patch);
        }}
        options={modelOptions}
      />
      {providerModels.error ? (
        <Hint>
          未能获取在线模型列表：{providerModels.error}
          。仍可手动输入模型名称，或在检查 Key 后重新打开下拉框重试。
        </Hint>
      ) : (
        <Hint>
          可配置多个模型，在聊天输入框中随时切换。填完 API Key
          或打开下拉框时会自动获取最新模型列表。
        </Hint>
      )}

      <Label>当前模型</Label>
      <Select
        style={{ width: '100%' }}
        placeholder="从上方已配置的模型中选择"
        value={settings.model || undefined}
        onChange={(value: string) => update({ model: value })}
        options={(settings.modelPool[settings.provider] ?? []).map((m) => ({
          value: m,
          label: m,
        }))}
      />

      <Label>模型能力</Label>
      <Space direction="vertical" size={8} style={{ display: 'flex' }}>
        <Checkbox
          checked={capabilities.vision}
          disabled={!settings.model.trim()}
          onChange={(e) => updateCurrentModelCapabilities({ vision: e.target.checked })}
        >
          当前模型支持图片输入
        </Checkbox>
        <Checkbox
          checked={capabilities.tools}
          disabled={!settings.model.trim()}
          onChange={(e) => updateCurrentModelCapabilities({ tools: e.target.checked })}
        >
          当前模型支持工具调用
        </Checkbox>
      </Space>
      <Hint>
        当前能力配置对应“{preset?.label ?? settings.provider} /{' '}
        {settings.model || '未选择模型'}”；切换模型后会分别记忆。
        <br />
        首次获取到在线模型列表时，会根据供应商返回的信息或模型名自动勾选；推断可能有误，可手动修正。
        <br />
        图片只在你主动截图或选取视觉元素时发送。
      </Hint>

      <Label>网页采集</Label>
      <Checkbox
        checked={settings.includeSelectedText}
        onChange={(e) => update({ includeSelectedText: e.target.checked })}
      >
        包含当前选中文字
      </Checkbox>
      <Hint>页面内容不会读取密码、Cookie 或本地存储。</Hint>

      <Label>一键收录</Label>
      <Checkbox
        checked={settings.shortcutAutoAnalyze}
        onChange={(e) => update({ shortcutAutoAnalyze: e.target.checked })}
      >
        快捷键收录后自动 AI 整理
      </Checkbox>
      <Hint>收录成功后自动生成摘要与标签；未配置 API Key 时自动跳过。</Hint>
    </>
  );

  const shortcutsSection = (
    <>
      <Typography.Title level={5} className="options-section-title">
        快捷键
      </Typography.Title>
      <ShortcutSettings
        value={settings.shortcuts}
        onChange={(shortcuts) => update({ shortcuts })}
      />
    </>
  );

  const mcpSection = (
    <>
      <Typography.Title level={5} className="options-section-title">
        MCP 工具
      </Typography.Title>
      <Label>执行日志</Label>
      <Space style={{ marginBottom: 8 }}>
        <Typography.Text>
          {settings.mcpVerboseLog ? '详细日志' : '简要日志'}
        </Typography.Text>
        <Switch
          checked={settings.mcpVerboseLog}
          onChange={(checked) => update({ mcpVerboseLog: checked })}
        />
      </Space>
      <Hint>
        开启后可展开查看工具名称和状态摘要；完整参数、返回内容与详细错误不会显示或写入聊天记录。关闭后只显示调用数量。
      </Hint>
      <Label>MCP 服务</Label>
      <McpSettings
        value={settings.mcpServers}
        onChange={(mcpServers) => update({ mcpServers })}
      />
      <Hint>
        仅启用的服务和工具会提供给支持工具调用的当前模型。
        <br />
        Token 与请求头只保存在本机，不包含在收藏导出中。
      </Hint>
    </>
  );

  const dataSection = (
    <>
      <Typography.Title level={5} className="options-section-title">
        数据管理
      </Typography.Title>
      <Label>备份与恢复</Label>
      <Space style={{ marginTop: 4 }}>
        <Button
          icon={<CloudDownloadOutlined />}
          onClick={() => void handleBackupExport()}
        >
          导出备份
        </Button>
        <Button
          icon={<CloudUploadOutlined />}
          loading={backupLoading}
          onClick={() => backupInputRef.current?.click()}
        >
          从备份恢复
        </Button>
      </Space>
      <input
        ref={backupInputRef}
        type="file"
        accept=".zip,application/zip"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleBackupFileSelect(file);
          e.target.value = '';
        }}
      />
      <Hint>
        所有数据只保存在本机浏览器中，建议定期备份。
        <br />
        备份包含全部收藏、聊天记录和可安全恢复的基本设置；不包含 API Key、MCP Token
        或自定义请求头。
      </Hint>

      <Label style={{ marginTop: 20 }}>导出为 Obsidian</Label>
      <Space direction="vertical" size={8} style={{ display: 'flex' }}>
        <Checkbox
          checked={obsidianIncludeContent}
          onChange={(e) => setObsidianIncludeContent(e.target.checked)}
        >
          包含采集正文
        </Checkbox>
        <div>
          <Button icon={<DownloadOutlined />} onClick={() => void handleObsidianExport()}>
            导出为 Obsidian ZIP
          </Button>
        </div>
      </Space>
      <Hint>生成 Obsidian 兼容的 Markdown 文件（含索引），完全在本机生成。</Hint>

      <Modal
        title="确认恢复备份"
        open={backupPreview !== null}
        onCancel={closeBackupPreview}
        footer={[
          <Button key="cancel" onClick={closeBackupPreview}>
            取消
          </Button>,
          <Button
            key="merge"
            type="primary"
            loading={backupLoading}
            disabled={requiresCustomEndpointConfirmation && !backupEndpointConfirmed}
            onClick={() => void handleBackupImport('merge')}
          >
            合并导入
          </Button>,
          <Button
            key="overwrite"
            danger
            loading={backupLoading}
            disabled={requiresCustomEndpointConfirmation && !backupEndpointConfirmed}
            onClick={() => void handleBackupImport('overwrite')}
          >
            覆盖恢复
          </Button>,
        ]}
      >
        {backupPreview && (
          <Space direction="vertical" size={4}>
            <Typography.Text>
              备份时间：{new Date(backupPreview.manifest.exportedAt).toLocaleString()}
            </Typography.Text>
            <Typography.Text>
              收藏：{backupPreview.clipCount} 条（冲突 {backupPreview.clipConflicts}{' '}
              条，无效 {backupPreview.clipInvalid} 条）
            </Typography.Text>
            <Typography.Text>
              会话：{backupPreview.chatCount} 条（冲突 {backupPreview.chatConflicts}{' '}
              条，无效 {backupPreview.chatInvalid} 条）
            </Typography.Text>
            {backupPreview.settingsStatus === 'ready' && backupPreview.settings && (
              <>
                <Typography.Text>
                  恢复设置：{backupPreview.settings.provider}
                </Typography.Text>
                <Typography.Text style={{ wordBreak: 'break-all' }}>
                  API 地址：{backupPreview.settings.baseUrl}
                </Typography.Text>
                {backupPreview.settings.endpointWillChange && (
                  <Alert
                    type="warning"
                    showIcon
                    title={
                      backupPreview.settings.clearsApiKey
                        ? '恢复后将切换 API 地址并清空当前 API Key'
                        : '恢复后将切换当前 API 地址'
                    }
                  />
                )}
                {requiresCustomEndpointConfirmation && (
                  <Checkbox
                    checked={backupEndpointConfirmed}
                    onChange={(event) => setBackupEndpointConfirmed(event.target.checked)}
                  >
                    我已核对并信任上述自定义 API 地址
                  </Checkbox>
                )}
              </>
            )}
            {backupPreview.settingsStatus === 'invalid' && (
              <Alert
                type="warning"
                showIcon
                title="备份中的设置无法安全恢复；核心数据仍可导入"
              />
            )}
            <Typography.Text type="secondary" style={{ marginTop: 8 }}>
              合并：保留现有数据，跳过冲突或无效内容；覆盖：仅在所有核心记录有效时，原子替换现有收藏和会话。
            </Typography.Text>
          </Space>
        )}
      </Modal>
    </>
  );

  const sections: Record<string, React.ReactNode> = {
    profile: profileSection,
    appearance: appearanceSection,
    model: modelSection,
    shortcuts: shortcutsSection,
    mcp: mcpSection,
    data: dataSection,
  };
  const mcpIssueNames = [...new Set(autosave.mcpIssues.map((issue) => issue.name))];

  return (
    <div className="options-page">
      <header className="options-header">
        <BrandMark size={28} />
        <Typography.Title level={4} style={{ margin: 0 }}>
          拾页 设置
        </Typography.Title>
      </header>

      <div className="options-body">
        <Menu
          className="options-menu"
          mode="inline"
          style={{ borderInlineEnd: 'none', background: 'transparent' }}
          selectedKeys={[section]}
          onClick={({ key }) => setSection(key)}
          items={menuItems}
        />
        <div className="options-content">
          <div className="options-content-card" onBlur={() => void autosave.flush()}>
            {hydrationError ? (
              <Alert type="error" showIcon title={`设置读取失败：${hydrationError}`} />
            ) : !hydrated ? (
              <div className="options-loading">
                <Spin />
              </div>
            ) : (
              sections[section]
            )}
          </div>
          {(autosave.status.state !== 'idle' || mcpIssueNames.length > 0) && (
            <div className="options-actions" aria-live="polite">
              {autosave.status.state === 'saving' && (
                <Typography.Text type="secondary">保存中…</Typography.Text>
              )}
              {autosave.status.state === 'saved' && (
                <Typography.Text type="secondary">
                  已自动保存 {formatTime(autosave.status.at.toISOString())}
                </Typography.Text>
              )}
              {autosave.status.state === 'error' && (
                <Typography.Text type="danger">
                  保存失败：{autosave.status.message}
                </Typography.Text>
              )}
              {mcpIssueNames.length > 0 && (
                <Typography.Text type="warning">
                  MCP 配置未保存：{mcpIssueNames.join('、')}
                  （请补全名称、地址和请求头）
                </Typography.Text>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
