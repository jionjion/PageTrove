export type ErrorCode =
  | 'UNSUPPORTED_PAGE'
  | 'PAGE_EXTRACT_FAILED'
  | 'EMPTY_CONTENT'
  | 'MISSING_API_KEY'
  | 'NETWORK_ERROR'
  | 'REQUEST_TIMEOUT'
  | 'REQUEST_CANCELLED'
  | 'AI_UNAUTHORIZED'
  | 'AI_ANALYZE_FAILED'
  | 'INVALID_AI_RESPONSE'
  | 'DUPLICATE_CLIP'
  | 'LINK_FETCH_FAILED'
  | 'STORAGE_FULL'
  | 'SAVE_FAILED'
  | 'WRITE_CONFLICT'
  | 'DB_OPEN_FAILED'
  | 'DB_BLOCKED'
  | 'DB_VERSION_MISMATCH';

const MESSAGES: Record<ErrorCode, string> = {
  UNSUPPORTED_PAGE: '浏览器内部页面不支持采集，请在普通网页中使用',
  PAGE_EXTRACT_FAILED: '网页内容读取失败，请刷新页面后重试',
  EMPTY_CONTENT: '未能提取到页面内容，请刷新页面后重试',
  MISSING_API_KEY: '尚未配置 API Key，请先前往设置页选择供应商并填写',
  NETWORK_ERROR: '网络请求失败，请检查网络后重试',
  REQUEST_TIMEOUT: '请求超时，请稍后重试',
  REQUEST_CANCELLED: '请求已取消',
  AI_UNAUTHORIZED: 'API Key 无效或额度不足，请检查设置',
  AI_ANALYZE_FAILED: 'AI 分析失败，请稍后重试',
  INVALID_AI_RESPONSE: 'AI 返回格式异常，请重试',
  DUPLICATE_CLIP: '该网页已收藏，请勿重复保存',
  LINK_FETCH_FAILED: '目标页面抓取失败',
  STORAGE_FULL: '本地存储空间不足，请清理部分收藏',
  SAVE_FAILED: '保存失败，请重试',
  WRITE_CONFLICT: '数据已在其他窗口更新，请刷新后重试',
  DB_OPEN_FAILED: '本地数据库打开失败，请重试',
  DB_BLOCKED: '数据库升级被其他拾页页面占用，请关闭其他拾页设置页或侧边栏后重试',
  DB_VERSION_MISMATCH: '本地数据库版本不兼容，请更新扩展后重试',
};

export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message?: string) {
    super(message ?? MESSAGES[code]);
    this.name = 'AppError';
    this.code = code;
  }
}

/** 目标在输入、点击或导航发出前已变化，执行器可明确证明该动作未发送。 */
export class PageTargetChangedBeforeAction extends AppError {
  constructor(message = '目标控件已变化或被遮挡，请重新查看网页。') {
    super('PAGE_EXTRACT_FAILED', message);
    this.name = 'PageTargetChangedBeforeAction';
  }
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof AppError) {
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '发生未知错误，请重试';
}
