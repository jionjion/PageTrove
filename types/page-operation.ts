/** 一次页面观察中的语义节点；ref 只在产生它的快照内有效。 */
export interface PageNode {
  ref: string;
  role: string;
  name: string;
  scope: string;
  text?: string;
  columns?: string[];
  rows?: string[][];
  /** 能明确辨认为数据行时的数量；缺省表示未能核实。 */
  rowCount?: number;
  busy?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  checked?: boolean | 'mixed';
  pressed?: boolean | 'mixed';
  modal?: true;
  /** 执行器已核实这是可在当前标签页打开的普通超链接，实际地址仅保留在本地。 */
  navigable?: true;
}

/** 一次操作前后页面的增量变化提示，帮助模型定位新弹出的浮层与状态变更。 */
export interface PageObservationChanges {
  added?: string[];
  updated?: string[];
}

/** 当前文档的限长可见内容，不携带浏览器句柄和表单草稿。 */
export interface PageObservation {
  snapshot: string;
  documentId: string;
  url: string;
  title: string;
  text: string;
  nodes: PageNode[];
  challenge?: boolean;
  /** 文档仍在解析，或文档主区域明确报告加载中。 */
  loading?: boolean;
  /** 当前可安全后退到本次任务内访问过的上一页（不越界到任务前的历史记录）。 */
  canGoBack?: true;
  /** 当前可前进到本次任务内已后退过的下一页。 */
  canGoForward?: true;
}

/** 仅允许对已观察到的节点操作，或在本次任务已访问的同标签页历史中前进/后退。 */
export type PageAction =
  | { kind: 'click'; ref: string }
  | { kind: 'fill' | 'select'; ref: string; value: string }
  | { kind: 'navigate'; direction: 'back' | 'forward' };

/** 基于输出区域的声明式条件，所有值均作为普通文本处理。 */
export type PageCondition =
  | { op: 'rowEquals'; ref: string; column: string; value: string }
  | { op: 'textContains' | 'textEquals'; ref: string; value: string }
  | { op: 'empty'; ref: string }
  | { op: 'pageChanged' };

/** 每一组内的条件必须在同一次观察中全部成立。 */
export interface PageWaitConditions {
  foundWhen?: PageCondition[];
  emptyWhen?: PageCondition[];
}

/** 单次工具调用中的操作及其预期结果。 */
export interface PagePlan {
  snapshot: string;
  actions: PageAction[];
  wait?: PageWaitConditions;
}
