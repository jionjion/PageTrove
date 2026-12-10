// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SerializedAXNode } from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';
import {
  applyFormSemantics,
  collectFormSemantics,
  describeOperationTree,
  summarizeObservationChanges,
} from '@/services/page-operation-snapshot';
import { matchingOption } from '@/services/page-operation-controls';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function ax(role: string, name: string, children?: SerializedAXNode[]): SerializedAXNode {
  return { role, name, children, loaderId: 'document', elementHandle: async () => null };
}
const txt = (value: string) => ax('StaticText', value);
const describePage = (root: SerializedAXNode) =>
  describeOperationTree(root, (_, i) => 'e' + i);

describe('页面操作的无障碍摘要', () => {
  it('保留余下字段的标签和结果，不泄露表格内嵌表单草稿', () => {
    const input = { ...ax('textbox', '备注', [txt('保密草稿')]), value: '保密草稿' };
    const table = ax('table', '订单结果', [
      ax('row', '', [ax('columnheader', '编号'), ax('columnheader', '备注')]),
      ax('row', '', [ax('cell', 'B002', [txt('B002')]), ax('cell', '保密草稿', [input])]),
    ]);
    const page = describePage(ax('RootWebArea', '订单', [table]));
    expect(page.nodes.find((n) => n.role === 'table')).toMatchObject({
      columns: ['编号', '备注'],
      rows: [['B002', '']],
      rowCount: 1,
    });
    expect(page.nodes.some((n) => n.role === 'textbox' && n.name === '备注')).toBe(true);
    expect(JSON.stringify(page)).not.toContain('保密草稿');
  });

  it('只有可见空状态才能给出零行，空壳表格和加载状态保持未知', () => {
    const placeholder = ax('row', '', [ax('cell', '暂无数据', [txt('暂无数据')])]);
    expect(describePage(ax('table', '订单', [placeholder])).nodes[0].rowCount).toBe(0);
    expect(describePage(ax('table', '订单', [])).nodes[0].rowCount).toBeUndefined();
    expect(
      describePage({ ...ax('table', '订单', [placeholder]), busy: true }).nodes[0]
        .rowCount,
    ).toBeUndefined();
  });

  it('采用行文本区分不同订单下的同名按钮', () => {
    const row = (order: string) =>
      ax('row', '', [
        ax('cell', order, [txt(order)]),
        ax('cell', '', [ax('button', '查看')]),
      ]);
    const buttons = describePage(
      ax('table', '订单', [row('B001'), row('B002')]),
    ).nodes.filter((n) => n.role === 'button');
    expect(buttons.map((n) => n.scope)).toEqual(['B001', 'B002']);
  });

  it('优先精确匹配，行政后缀只能匹配唯一候选', () => {
    const label = (value: string) => value;
    expect(matchingOption(['杭州市', '杭州'], '杭州', label)).toBe('杭州');
    expect(matchingOption(['宁波市', '杭州市'], '杭州', label)).toBe('杭州市');
    expect(() => matchingOption(['杭州市', '杭州市'], '杭州', label)).toThrow('多个同名');
    expect(matchingOption(['杭州湾'], '杭州', label)).toBeUndefined();
  });

  it('大量头部链接不会挤掉页面末尾新弹出的 Modal 浮层，并保留控件状态与增量变化', () => {
    const navLinks = Array.from({ length: 300 }, (_, idx) =>
      ax('link', `导航链接 ${idx + 1}`),
    );
    const tabA = { ...ax('tab', '进行中'), selected: true };
    const tabB = { ...ax('tab', '已完成'), selected: false };
    const collapseBtn = { ...ax('button', '高级筛选'), expanded: false };
    const beforeTree = describePage(
      ax('RootWebArea', '工作台', [...navLinks, tabA, tabB, collapseBtn]),
    );

    const modal = {
      ...ax('dialog', '订单详情抽屉', [txt('收件人：张三'), ax('button', '复制单号')]),
      modal: true,
    };
    const afterTree = describePage(
      ax('RootWebArea', '工作台', [
        ...navLinks,
        { ...tabA, selected: false },
        { ...tabB, selected: true },
        { ...collapseBtn, expanded: true },
        modal,
      ]),
    );

    expect(
      afterTree.nodes.some((n) => n.role === 'dialog' && n.name === '订单详情抽屉'),
    ).toBe(true);
    expect(
      afterTree.nodes.some(
        (n) =>
          n.role === 'button' &&
          n.name === '复制单号' &&
          n.scope.includes('订单详情抽屉'),
      ),
    ).toBe(true);
    expect(afterTree.text).toContain('收件人：张三');
    expect(afterTree.nodes.find((n) => n.name === '已完成')?.selected).toBe(true);
    expect(afterTree.nodes.find((n) => n.name === '高级筛选')?.expanded).toBe(true);

    const diff = summarizeObservationChanges(
      {
        snapshot: 's1',
        documentId: 'd1',
        url: 'https://example.test/workbench',
        title: '工作台',
        ...beforeTree,
      },
      {
        snapshot: 's2',
        documentId: 'd1',
        url: 'https://example.test/workbench',
        title: '工作台',
        ...afterTree,
      },
    );
    expect(diff?.added?.some((line) => line.includes('订单详情抽屉'))).toBe(true);
    expect(
      diff?.updated?.some((line) => line.includes('已完成') && line.includes('已选中')),
    ).toBe(true);
    expect(
      diff?.updated?.some((line) => line.includes('高级筛选') && line.includes('已展开')),
    ).toBe(true);
  });

  it('为非标准 ARIA 问卷补全自定义单选角色、题干 scope、无标签文本框与矩阵评分项，并跳过隐藏关联题', () => {
    document.body.innerHTML = `
      <div class="field ui-field-contain" id="div9" data-role="fieldcontain">
        <div class="field-label"><span class="req">*</span><div class="topichtml">1、您对本人的工作岗位是否感到满意？</div></div>
        <div class="ui-controlgroup">
          <div class="ui-radio" id="optA">
            <span class="jqradiowrapper">
              <a class="jqradio" id="trigA" href="javascript:;"></a>
              <input type="radio" id="q9_1" name="q9" style="display: none;" />
            </span>
            <div class="label" for="q9_1">A 很满意</div>
          </div>
          <div class="ui-radio checked" id="optB">
            <span class="jqradiowrapper">
              <a class="jqradio jqchecked" id="trigB" href="javascript:;"></a>
              <input type="radio" id="q9_2" name="q9" checked style="display: none;" />
            </span>
            <div class="label" for="q9_2">B 满意</div>
          </div>
        </div>
      </div>
      <div class="field ui-field-contain" id="divHidden" style="display: none;">
        <div class="field-label"><div class="topichtml">2、隐藏关联题</div></div>
        <div class="ui-radio" id="optHidden">
          <a class="jqradio" id="trigHidden" href="javascript:;"></a>
          <input type="radio" id="q2_1" style="display: none;" />
          <div class="label" for="q2_1">一年内</div>
        </div>
      </div>
      <div class="field ui-field-contain" id="div20">
        <div class="field-label"><div class="topichtml">2、您对公司目前还有哪些建议和意见：</div></div>
        <textarea id="q20" name="q20"></textarea>
      </div>
      <table id="matrix">
        <thead><tr><th>项目</th><th>满意</th><th>不满意</th></tr></thead>
        <tbody>
          <tr id="row1">
            <td>工作环境</td>
            <td><a class="rate-off rate-on" id="m1" href="javascript:;"></a></td>
            <td><a class="rate-off" id="m2" href="javascript:;"></a></td>
          </tr>
        </tbody>
      </table>
    `;

    for (const selector of [
      '#div9',
      '#optA',
      '#trigA',
      '[for="q9_1"]',
      '#optB',
      '#trigB',
      '[for="q9_2"]',
      '#div20',
      '#q20',
      '#matrix',
      '#row1',
      '#m1',
      '#m2',
    ]) {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Missing ${selector}`);
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 120, 28));
    }

    const mustEl = (selector: string): Element => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Missing ${selector}`);
      return el;
    };
    const { elements, patches } = collectFormSemantics();
    const idByEl = new Map<Element, number>([
      [mustEl('#div9'), 101],
      [mustEl('#trigA'), 102],
      [mustEl('#trigB'), 103],
      [mustEl('#divHidden'), 104],
      [mustEl('#trigHidden'), 105],
      [mustEl('#div20'), 106],
      [mustEl('#q20'), 107],
      [mustEl('#m1'), 108],
      [mustEl('#m2'), 109],
    ]);
    const patchMap = new Map(
      elements
        .map((el, idx) => [idByEl.get(el), patches[idx]] as const)
        .filter((entry): entry is [number, (typeof patches)[number]] =>
          Boolean(entry[0]),
        ),
    );
    expect(patchMap.has(104)).toBe(false);
    expect(patchMap.has(105)).toBe(false);

    const axTree = ax('RootWebArea', '员工满意度调查', [
      {
        ...ax('generic', '', [
          { ...ax('link', ''), backendNodeId: 102 },
          txt('A 很满意'),
          { ...ax('link', ''), backendNodeId: 103 },
          txt('B 满意'),
        ]),
        backendNodeId: 101,
      },
      {
        ...ax('generic', '', [{ ...ax('textbox', ''), backendNodeId: 107 }]),
        backendNodeId: 106,
      },
      ax('table', '', [
        ax('row', '', [
          ax('columnheader', '项目'),
          ax('columnheader', '满意'),
          ax('columnheader', '不满意'),
        ]),
        ax('row', '', [
          ax('cell', '工作环境', [txt('工作环境')]),
          ax('cell', '', [{ ...ax('link', ''), backendNodeId: 108 }]),
          ax('cell', '', [{ ...ax('link', ''), backendNodeId: 109 }]),
        ]),
      ]),
    ]);

    applyFormSemantics(axTree, patchMap);
    const snapshot = describePage(axTree);

    expect(snapshot.nodes).toContainEqual(
      expect.objectContaining({
        role: 'radio',
        name: 'A 很满意',
        scope: '1、您对本人的工作岗位是否感到满意？',
        checked: false,
      }),
    );
    expect(snapshot.nodes).toContainEqual(
      expect.objectContaining({
        role: 'radio',
        name: 'B 满意',
        scope: '1、您对本人的工作岗位是否感到满意？',
        checked: true,
      }),
    );
    expect(snapshot.nodes).toContainEqual(
      expect.objectContaining({
        role: 'textbox',
        name: '2、您对公司目前还有哪些建议和意见：',
        scope: '2、您对公司目前还有哪些建议和意见：',
      }),
    );
    expect(snapshot.nodes).toContainEqual(
      expect.objectContaining({
        role: 'radio',
        name: '满意',
        scope: '工作环境',
        checked: true,
      }),
    );
    expect(snapshot.nodes).toContainEqual(
      expect.objectContaining({
        role: 'radio',
        name: '不满意',
        scope: '工作环境',
        checked: false,
      }),
    );
  });
});
