import type {
  PageNode,
  PageObservation,
  PageObservationChanges,
} from '@/types/page-operation';
import type {
  Page,
  SerializedAXNode,
} from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';

/** 仅使用可访问名称与结构；输入框的当前 value 和可编辑后代不参与摘要。 */
type OperationAXNode = SerializedAXNode;

const INPUT_ROLES = new Set(['textbox', 'searchbox', 'spinbutton', 'combobox']);
const ACTION_ROLES = new Set([
  ...INPUT_ROLES,
  'button',
  'link',
  'option',
  'radio',
  'checkbox',
  'switch',
  'tab',
  'menuitem',
  'listbox',
]);
const REGIONS = new Set([
  'region',
  'main',
  'form',
  'group',
  'dialog',
  'alertdialog',
  'tabpanel',
  'search',
  'article',
]);
const OVERLAY_ROLES = new Set(['dialog', 'alertdialog', 'listbox', 'menu']);
const MAX_SNAPSHOT_NODES = 260;
const MAX_CANDIDATE_SCAN = 1_600;
const TABLE_ROLES = new Set(['table', 'grid', 'treegrid']);
const READABLE_ROLES = new Set(['heading', 'status', 'alert', 'log', 'list']);
const TEXT_ROLES = new Set(['statictext', 'text']);
const EMPTY_TEXT =
  /^(暂无数据|暂无记录|无匹配记录|未找到匹配记录|no (data|records|results)( found)?)[.。!！]?$/i;
const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** 可执行动作的语义角色。 */
export function isActionRole(role: string): boolean {
  return ACTION_ROLES.has(role);
}

function isEditable(node: OperationAXNode): boolean {
  return INPUT_ROLES.has(node.role.toLowerCase());
}

function collectText(node: OperationAXNode, limit: number): string {
  const parts: string[] = [];
  let length = 0;
  const visit = (item: OperationAXNode) => {
    if (length >= limit || isEditable(item)) return;
    const role = item.role.toLowerCase();
    if (TEXT_ROLES.has(role) || (role === 'link' && !item.children?.length)) {
      const value = clean(item.name).slice(0, limit - length);
      if (value) {
        parts.push(value);
        length += value.length + 1;
      }
      return;
    }
    item.children?.forEach(visit);
  };
  visit(node);
  return parts.join(' ');
}

function tableData(
  root: OperationAXNode,
): Pick<PageNode, 'columns' | 'rows' | 'rowCount'> {
  const columns: string[] = [];
  const rows: string[][] = [];
  let count = 0;
  const readRows = (node: OperationAXNode) => {
    const role = node.role.toLowerCase();
    if (node !== root && (TABLE_ROLES.has(role) || isEditable(node))) return;
    if (role === 'row') {
      const cells = (node.children ?? []).filter((child) =>
        ['columnheader', 'rowheader', 'gridcell', 'cell'].includes(
          child.role.toLowerCase(),
        ),
      );
      if (!cells.length) return;
      const names = cells.map(
        (cell) =>
          collectText(cell, 180) ||
          (cell.children?.length ? '' : clean(cell.name).slice(0, 180)),
      );
      if (cells.some((cell) => cell.role.toLowerCase() === 'columnheader')) {
        if (!columns.length) columns.push(...names.slice(0, 16));
      } else if (!(names.length === 1 && EMPTY_TEXT.test(names[0]))) {
        count++;
        if (rows.length < 25) rows.push(names.slice(0, 16));
      }
      return;
    }
    node.children?.forEach(readRows);
  };
  readRows(root);
  // 空壳表格、加载占位均不提供已确认的 0 行。
  const empty =
    !count &&
    !root.busy &&
    (root.children ?? []).some(function hasEmpty(node): boolean {
      return (
        (TEXT_ROLES.has(node.role.toLowerCase()) && EMPTY_TEXT.test(clean(node.name))) ||
        (!isEditable(node) && Boolean(node.children?.some(hasEmpty)))
      );
    });
  return { columns, rows, rowCount: count || empty ? count : undefined };
}

interface CandidateNode {
  order: number;
  priority: number;
  axNode: OperationAXNode;
  draft: Omit<PageNode, 'ref'>;
}

function candidatePriority(
  role: string,
  inOverlay: boolean,
  isTable: boolean,
  namedRegion: boolean,
): number {
  if (inOverlay) return 4;
  if (isTable || INPUT_ROLES.has(role) || ['status', 'alert', 'log'].includes(role)) {
    return 3;
  }
  if (namedRegion || (isActionRole(role) && role !== 'link')) return 2;
  return 1;
}

/** 提取模型可读的字段、状态和结果区域，优先保留弹窗/浮层 Portal，并让调用方在本地保存原始 AX 对象。 */
export function describeOperationTree(
  root: OperationAXNode,
  bind: (node: OperationAXNode, index: number) => string,
): { nodes: PageNode[]; text: string } {
  const candidates: CandidateNode[] = [];
  let baseTextBudget = 14_000;
  let overlayTextBudget = 4_000;
  const baseLines: string[] = [];
  const overlayLines: string[] = [];
  const write = (value: string, inOverlay: boolean) => {
    if (!value) return;
    if (inOverlay) {
      if (overlayTextBudget <= 0) return;
      const part = value.slice(0, overlayTextBudget);
      overlayLines.push(part);
      overlayTextBudget -= part.length + 1;
      return;
    }
    if (baseTextBudget <= 0) return;
    const part = value.slice(0, baseTextBudget);
    baseLines.push(part);
    baseTextBudget -= part.length + 1;
  };
  const visit = (
    node: OperationAXNode,
    ancestry: string[],
    heading: string,
    overlayAncestor: boolean,
  ) => {
    const role = node.role.toLowerCase();
    const name = clean(node.name).slice(0, 180);
    const isOverlay = overlayAncestor || OVERLAY_ROLES.has(role) || node.modal === true;
    const namedRegion = Boolean(
      (REGIONS.has(role) && name && name.length < 100) ||
      (['dialog', 'alertdialog'].includes(role) && (name || node.modal)),
    );
    const scope = [...ancestry, ...(heading ? [heading] : [])].slice(-3).join(' / ');
    const table = TABLE_ROLES.has(role);
    if (
      candidates.length < MAX_CANDIDATE_SCAN &&
      (isActionRole(role) ||
        namedRegion ||
        table ||
        READABLE_ROLES.has(role) ||
        OVERLAY_ROLES.has(role))
    ) {
      const item: Omit<PageNode, 'ref'> = { role, name, scope };
      if (node.busy !== undefined) item.busy = node.busy;
      if (node.disabled) item.disabled = true;
      if (node.expanded !== undefined) item.expanded = node.expanded;
      if (node.selected) item.selected = true;
      if (node.checked !== undefined) item.checked = node.checked;
      if (node.pressed !== undefined) item.pressed = node.pressed;
      if (node.modal) item.modal = true;
      if (table) Object.assign(item, tableData(node));
      if (
        table ||
        namedRegion ||
        OVERLAY_ROLES.has(role) ||
        ['status', 'alert', 'log', 'list'].includes(role)
      ) {
        item.text = collectText(node, table ? 1600 : 600);
      } else if (role === 'heading') {
        item.text = name;
      }
      candidates.push({
        order: candidates.length,
        priority: candidatePriority(role, isOverlay, table, namedRegion),
        axNode: node,
        draft: item,
      });
    }
    if (TEXT_ROLES.has(role)) {
      write(name, isOverlay);
      return;
    }
    if (isEditable(node)) return;
    if (name && (role === 'heading' || role === 'link') && !node.children?.length)
      write(name, isOverlay);
    const rowLabel = role === 'row' ? collectText(node, 140) : '';
    const overlayFallback =
      ['dialog', 'alertdialog'].includes(role) && !name ? '弹窗' : '';
    const group = namedRegion ? name || overlayFallback : rowLabel;
    const nextAncestors = group ? [...ancestry, group] : ancestry;
    let nextHeading = group ? '' : heading;
    for (const child of node.children ?? []) {
      visit(child, nextAncestors, nextHeading, isOverlay);
      if (child.role.toLowerCase() === 'heading')
        nextHeading = clean(child.name).slice(0, 100);
    }
  };
  visit(root, [], '', false);

  const selected =
    candidates.length <= MAX_SNAPSHOT_NODES
      ? candidates
      : [...candidates]
          .sort((a, b) => b.priority - a.priority || a.order - b.order)
          .slice(0, MAX_SNAPSHOT_NODES)
          .sort((a, b) => a.order - b.order);

  const nodes: PageNode[] = selected.map((entry, idx) => ({
    ref: bind(entry.axNode, idx + 1),
    ...entry.draft,
  }));
  const text = [...overlayLines, ...baseLines].join('\n');
  return { nodes, text };
}

function nodeLabel(node: PageNode): string {
  const target = [node.scope, node.name || node.role].filter(Boolean).join(' / ');
  return `[${node.ref}] ${node.role}「${target.slice(0, 80)}」`;
}

/** 对比同页操作前后的观察快照，提取新增浮层/控件及状态变化摘要供模型聚焦。 */
export function summarizeObservationChanges(
  before: PageObservation | undefined,
  after: PageObservation | undefined,
): PageObservationChanges | undefined {
  if (!before || !after || before.url !== after.url) return undefined;
  const keyOf = (node: PageNode) => `${node.role}\0${node.scope}\0${node.name}`;
  const previousMap = new Map<string, PageNode>();
  for (const node of before.nodes) {
    const key = keyOf(node);
    if (!previousMap.has(key)) previousMap.set(key, node);
  }

  const added: string[] = [];
  const updated: string[] = [];
  for (const node of after.nodes) {
    const prev = previousMap.get(keyOf(node));
    if (!prev) {
      if (added.length < 12) added.push(nodeLabel(node));
      continue;
    }
    if (updated.length >= 12) continue;
    const diffs: string[] = [];
    if (prev.expanded !== node.expanded && node.expanded !== undefined) {
      diffs.push(node.expanded ? '已展开' : '已收起');
    }
    if (Boolean(prev.selected) !== Boolean(node.selected)) {
      diffs.push(node.selected ? '已选中' : '取消选中');
    }
    if (prev.checked !== node.checked && node.checked !== undefined) {
      diffs.push(`checked=${String(node.checked)}`);
    }
    if (prev.pressed !== node.pressed && node.pressed !== undefined) {
      diffs.push(`pressed=${String(node.pressed)}`);
    }
    if (Boolean(prev.disabled) !== Boolean(node.disabled)) {
      diffs.push(node.disabled ? '已禁用' : '已启用');
    }
    if (prev.rowCount !== node.rowCount && node.rowCount !== undefined) {
      diffs.push(`行数=${node.rowCount}`);
    } else if (
      prev.text !== node.text &&
      node.text &&
      ['status', 'alert', 'dialog', 'alertdialog', 'region', 'tabpanel'].includes(
        node.role,
      )
    ) {
      diffs.push(`内容已更新`);
    }
    if (diffs.length > 0) {
      updated.push(`${nodeLabel(node)}（${diffs.join('，')}）`);
    }
  }

  if (!added.length && !updated.length) return undefined;
  return {
    ...(added.length ? { added } : {}),
    ...(updated.length ? { updated } : {}),
  };
}

/** 剪掉自定义编辑器内容和敏感字段，包括开放 shadow DOM 中的字段。 */
export async function redactEditors(page: Page, root: SerializedAXNode) {
  const handles = await page.$$(
    'pierce/[contenteditable]:not([contenteditable="false" i]),input[type="password"],[autocomplete*="password" i],[autocomplete~="one-time-code" i],[autocomplete*="cc-" i]',
  );
  const editors = new Map<number, string | null>();
  try {
    for (const handle of handles) {
      const info = await handle.evaluate((el) =>
        el instanceof HTMLElement && el.isContentEditable
          ? {
              editable: true,
              label:
                el.getAttribute('aria-label') ||
                el.getAttribute('aria-placeholder') ||
                '',
            }
          : { editable: false, label: '' },
      );
      editors.set(await handle.backendNodeId(), info.editable ? info.label : null);
    }
  } finally {
    await Promise.all(handles.map((handle) => handle.dispose()));
  }
  if (!editors.size) return;
  const cleanNode = (node: SerializedAXNode) => {
    if (node.children) {
      node.children = node.children.filter((child) => {
        const label = child.backendNodeId ? editors.get(child.backendNodeId) : undefined;
        if (label === null) return false;
        if (label !== undefined) {
          child.role = 'textbox';
          child.name = label;
          delete child.children;
        }
        return true;
      });
      node.children.forEach(cleanNode);
    }
  };
  cleanNode(root);
}

export type FormSemanticPatch =
  | { kind: 'control'; role: 'radio' | 'checkbox'; name: string; checked: boolean }
  | { kind: 'group'; name: string }
  | { kind: 'inputName'; name: string };

/**
 * 在页面上下文内只读识别非标准 ARIA 问卷/表单结构（如隐藏原生 radio/checkbox 搭配自定义伪链接触发器、
 * `.field` / `.form-item` 题干分组、无 label 文本框及矩阵评分单元格），不向原网页写入任何属性。
 */
export function collectFormSemantics(): {
  elements: Element[];
  patches: FormSemanticPatch[];
} {
  const MAX_PATCHES = 400;
  const elements: Element[] = [];
  const patches: FormSemanticPatch[] = [];
  const indexByElement = new Map<Element, number>();

  const normalizeText = (raw: string | null | undefined) =>
    (raw ?? '').replace(/\s+/g, ' ').trim();

  const isVisible = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (el.getClientRects().length > 0) return true;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const isInPageTrigger = (el: Element): boolean => {
    if (!(el instanceof HTMLAnchorElement)) return true;
    const rawHref = el.getAttribute('href')?.trim() ?? '';
    return !rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref);
  };

  const record = (el: Element, patch: FormSemanticPatch) => {
    const existing = indexByElement.get(el);
    if (existing !== undefined) {
      if (patch.kind === 'control') patches[existing] = patch;
      return;
    }
    if (patches.length >= MAX_PATCHES) return;
    indexByElement.set(el, patches.length);
    elements.push(el);
    patches.push(patch);
  };

  const containerSelector =
    'fieldset,[data-role="fieldcontain"],.field,.form-item,.form-group,[class*="form-item"],[class*="question-item"],[class*="field-contain"]';
  const labelSelector =
    '.topichtml,.field-label,.ant-form-item-label,.el-form-item__label,.layui-form-label,[class*="question-title"],[class*="field-title"],[class*="item-label"]';

  for (const container of document.querySelectorAll(containerSelector)) {
    if (!isVisible(container)) continue;
    if (
      container.getAttribute('aria-label') ||
      container.getAttribute('aria-labelledby')
    ) {
      continue;
    }
    let labelEl: Element | null = null;
    if (container instanceof HTMLFieldSetElement) {
      labelEl = container.querySelector('legend');
    } else {
      for (const candidate of container.querySelectorAll(labelSelector)) {
        if (candidate.closest(containerSelector) === container) {
          labelEl = candidate;
          break;
        }
      }
    }
    const title = normalizeText(labelEl?.textContent)
      .replace(/^\*\s*/, '')
      .slice(0, 96);
    if (!title) continue;
    record(container, { kind: 'group', name: title });

    const editableFields = [
      ...container.querySelectorAll(
        'textarea,select,input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([type="button"]):not([type="submit"]):not([type="reset"])',
      ),
    ].filter((el) => el.closest(containerSelector) === container && isVisible(el));
    if (editableFields.length === 1) {
      const field = editableFields[0];
      const hasNativeLabel =
        'labels' in field &&
        Boolean((field as HTMLInputElement | HTMLTextAreaElement).labels?.length);
      if (
        !hasNativeLabel &&
        !field.getAttribute('aria-label') &&
        !field.getAttribute('aria-labelledby') &&
        !field.getAttribute('placeholder')
      ) {
        record(field, { kind: 'inputName', name: title });
      }
    }
  }

  const escapeAttr = (id: string) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(id)
      : id.replace(/["\\]/g, '\\$&');

  const tableColumnHeader = (cell: HTMLTableCellElement): string => {
    const table = cell.closest('table');
    const headerRow =
      table?.querySelector('thead tr:last-child') ?? table?.querySelector('tr');
    if (!headerRow || headerRow === cell.parentElement) return '';
    const headers = [...headerRow.querySelectorAll('th,td')];
    return normalizeText(headers[cell.cellIndex]?.textContent);
  };

  for (const node of document.querySelectorAll(
    'input[type="radio"],input[type="checkbox"]',
  )) {
    if (!(node instanceof HTMLInputElement) || node.disabled || isVisible(node)) continue;
    let optionRoot: Element | null = node.parentElement;
    while (
      optionRoot &&
      optionRoot.parentElement &&
      !optionRoot.matches('td,th,li,label') &&
      !optionRoot.parentElement.matches(
        'body,form,fieldset,table,tbody,thead,tr,[role="radiogroup"],[role="group"]',
      )
    ) {
      const siblingInputs = optionRoot.parentElement.querySelectorAll(
        'input[type="radio"],input[type="checkbox"],textarea,select',
      );
      if (siblingInputs.length !== 1) break;
      optionRoot = optionRoot.parentElement;
    }
    if (!optionRoot || !isVisible(optionRoot)) continue;

    const explicitFor = node.id
      ? [
          ...(optionRoot.parentElement ?? document).querySelectorAll(
            `[for="${escapeAttr(node.id)}"]`,
          ),
        ].filter(isVisible)
      : [];
    let label = normalizeText(node.getAttribute('aria-label'));
    if (!label && explicitFor.length) {
      label = normalizeText(explicitFor.map((el) => el.textContent).join(' '));
    }
    if (!label) {
      label = normalizeText(
        optionRoot instanceof HTMLElement ? optionRoot.innerText : optionRoot.textContent,
      );
    }
    const cell = optionRoot.closest('td,th');
    if (!label && cell instanceof HTMLTableCellElement) {
      label = tableColumnHeader(cell);
    }
    label = label.slice(0, 180);
    if (!label) continue;

    const innerTrigger = [
      ...optionRoot.querySelectorAll(
        'a,button,[role="radio"],[role="checkbox"],[tabindex]:not([tabindex="-1"])',
      ),
    ].find((el) => isVisible(el) && isInPageTrigger(el));
    const targetEl = innerTrigger ?? explicitFor[0] ?? optionRoot;

    const classText = `${optionRoot.getAttribute('class') ?? ''} ${targetEl.getAttribute('class') ?? ''}`;
    const checked =
      node.checked ||
      targetEl.getAttribute('aria-checked') === 'true' ||
      /\b(?:jqchecked|checked|is-checked|selected|rate-on)\b/i.test(classText);
    const role = node.type.toLowerCase() === 'checkbox' ? 'checkbox' : 'radio';
    record(targetEl, { kind: 'control', role, name: label, checked });
  }

  for (const table of document.querySelectorAll('table')) {
    if (!isVisible(table)) continue;
    const headerRow =
      table.querySelector('thead tr:last-child') ?? table.querySelector('tr');
    if (!headerRow) continue;
    const headers = [...headerRow.querySelectorAll('th,td')].map((cell) =>
      normalizeText(cell.textContent),
    );
    if (headers.filter(Boolean).length < 2) continue;
    for (const row of table.querySelectorAll('tr')) {
      if (row === headerRow || !isVisible(row)) continue;
      for (const cell of row.querySelectorAll('td')) {
        if (normalizeText(cell.textContent) !== '') continue;
        if (cell.querySelector('textarea,select,input:not([type="hidden"])')) continue;
        const triggers = [
          ...cell.querySelectorAll('a,button,[role="radio"],[role="checkbox"]'),
        ].filter((el) => isVisible(el) && isInPageTrigger(el));
        if (triggers.length !== 1) continue;
        const trigger = triggers[0];
        if (
          indexByElement.has(trigger) ||
          normalizeText(trigger.textContent) ||
          trigger.getAttribute('aria-label')
        ) {
          continue;
        }
        const colName = (
          headers[cell.cellIndex] ||
          normalizeText(trigger.getAttribute('title')) ||
          normalizeText(trigger.getAttribute('dval'))
        ).slice(0, 180);
        if (!colName) continue;
        const classText = `${row.getAttribute('class') ?? ''} ${cell.getAttribute('class') ?? ''} ${trigger.getAttribute('class') ?? ''}`;
        const role = /check|multi/i.test(classText) ? 'checkbox' : 'radio';
        const checked =
          trigger.getAttribute('aria-checked') === 'true' ||
          /\b(?:rate-on|jqchecked|checked|is-checked|selected|active)\b/i.test(classText);
        record(trigger, { kind: 'control', role, name: colName, checked });
      }
    }
  }

  return { elements, patches };
}

/** 将识别到的表单语义补丁合并进内存中的无障碍树。 */
export function applyFormSemantics(
  root: SerializedAXNode,
  patches: Map<number, FormSemanticPatch>,
): void {
  if (!patches.size) return;
  const walk = (node: SerializedAXNode) => {
    const patch =
      node.backendNodeId !== undefined ? patches.get(node.backendNodeId) : undefined;
    if (patch && node.backendNodeId !== undefined) {
      patches.delete(node.backendNodeId);
      if (patch.kind === 'control') {
        node.role = patch.role;
        if (!clean(node.name)) node.name = patch.name;
        node.checked = patch.checked;
      } else if (patch.kind === 'group') {
        if (
          ['generic', 'none', 'presentation', 'group', 'region'].includes(
            node.role.toLowerCase(),
          ) &&
          !clean(node.name)
        ) {
          node.role = 'group';
          node.name = patch.name;
        }
      } else if (!clean(node.name)) {
        node.name = patch.name;
      }
    }
    node.children?.forEach(walk);
  };
  walk(root);
}

/** 在生成操作快照前为自定义问卷/表单补充语义角色、题干分组和选中态。 */
export async function enrichFormSemantics(
  page: Page,
  root: SerializedAXNode,
): Promise<void> {
  const bundle = await page.evaluateHandle(collectFormSemantics);
  try {
    const patches = await bundle.evaluate((result) => result.patches);
    if (!patches.length) return;
    const elementsHandle = await bundle.getProperty('elements');
    try {
      const properties = await elementsHandle.getProperties();
      const entries = [...properties.entries()];
      const patchByBackendId = new Map<number, FormSemanticPatch>();
      try {
        for (let i = 0; i < entries.length; i += 24) {
          await Promise.all(
            entries.slice(i, i + 24).map(async ([key, handle]) => {
              const index = Number(key);
              const element = handle.asElement();
              const patch = patches[index];
              if (!element || !patch || Number.isNaN(index)) return;
              const backendId = await element.backendNodeId().catch(() => undefined);
              if (backendId !== undefined) patchByBackendId.set(backendId, patch);
            }),
          );
        }
      } finally {
        await Promise.all([...properties.values()].map((handle) => handle.dispose()));
      }
      applyFormSemantics(root, patchByBackendId);
    } finally {
      await elementsHandle.dispose();
    }
  } finally {
    await bundle.dispose();
  }
}
