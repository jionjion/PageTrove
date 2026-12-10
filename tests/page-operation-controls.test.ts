// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  controlOperation,
  fieldHasValue,
  watchClickTarget,
} from '@/services/page-operation-controls';

function visible(element: Element) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(10, 10, 100, 40),
  );
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => element,
  });
}

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'elementFromPoint');
  vi.restoreAllMocks();
});

describe('控件动作与收尾回读', () => {
  it('换行链接只需命中实际文字所在的一行', () => {
    const link = document.createElement('a');
    document.body.append(link);
    visible(link);
    vi.spyOn(link, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 44));
    Object.defineProperty(link, 'getClientRects', {
      value: () => [new DOMRect(150, 0, 90, 20), new DOMRect(0, 24, 70, 20)],
    });
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: (x: number, y: number) => (x < 70 && y > 23 ? link : document.body),
    });
    expect(controlOperation(link, { kind: 'inspect' }).usable).toBe(true);
  });

  it('已高亮的行如果被原地改为另一张订单，同一个按钮也不能点', () => {
    document.body.innerHTML =
      '<table><tr><td>B001</td><td><button>查看</button></td></tr></table>';
    const button = document.querySelector('button');
    const cell = document.querySelector('td');
    if (!button || !cell) throw new Error('缺少测试控件');
    visible(button);
    const click = vi.spyOn(button, 'click');
    const { identity } = controlOperation(button, { kind: 'inspect' });
    cell.textContent = 'B002';
    expect(controlOperation(button, { kind: 'click', identity }).applied).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });

  it('命中遮挡层时停止，不向原节点派发事件', () => {
    const button = document.createElement('button');
    const cover = document.createElement('div');
    document.body.append(button, cover);
    visible(button);
    const { identity } = controlOperation(button, { kind: 'inspect' });
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => cover,
    });
    expect(controlOperation(button, { kind: 'click', identity }).applied).toBe(false);
  });

  it('普通字段不使用日期赋值分支，敏感字段始终跳过', () => {
    const input = document.createElement('input');
    document.body.append(input);
    visible(input);
    const { identity } = controlOperation(input, { kind: 'inspect' });
    expect(
      controlOperation(input, { kind: 'setTemporal', value: 'B002', identity }).applied,
    ).toBe(false);
    expect(input.value).toBe('');
    input.type = 'password';
    expect(controlOperation(input, { kind: 'inspect' }).usable).toBe(false);
  });

  it('日期控件接受并回读标准日期', () => {
    const input = document.createElement('input');
    input.type = 'date';
    document.body.append(input);
    visible(input);
    const state = controlOperation(input, { kind: 'inspect' });
    expect(state.temporal).toBe(true);
    expect(
      controlOperation(input, {
        kind: 'setTemporal',
        value: '2026-12-09',
        identity: state.identity,
      }).applied,
    ).toBe(true);
    expect(fieldHasValue(input, '2026-12-09')).toBe(true);
  });

  it('放行页内伪链接动态触发器，拦截任意脚本载荷、下载与跨站弹窗锚点', () => {
    for (const rawHref of [
      '#',
      '#tab-detail',
      'javascript:void(0)',
      'javascript:void(0);',
      'javascript:;',
      null,
    ]) {
      const trigger = document.createElement('a');
      if (rawHref !== null) trigger.setAttribute('href', rawHref);
      trigger.textContent = '展开详情';
      document.body.append(trigger);
      visible(trigger);
      const clicked = vi.spyOn(trigger, 'click');
      const { identity } = controlOperation(trigger, { kind: 'inspect' });
      expect(controlOperation(trigger, { kind: 'click', identity }).applied).toBe(true);
      expect(clicked).toHaveBeenCalledOnce();
    }

    for (const unsafeHref of ['javascript:alert(1)', 'https://external.example/go']) {
      const blocked = document.createElement('a');
      blocked.setAttribute('href', unsafeHref);
      blocked.textContent = '危险链接';
      document.body.append(blocked);
      visible(blocked);
      const { identity } = controlOperation(blocked, { kind: 'inspect' });
      expect(controlOperation(blocked, { kind: 'click', identity }).applied).toBe(false);
    }
  });

  it('自定义样式覆盖在 label 内的 radio/checkbox 可通过关联 label 命中，但避开内嵌外链与外部遮罩', () => {
    document.body.innerHTML = `
      <label id="radioWrap">
        <span class="custom-radio">
          <input type="radio" id="r1" name="sat" value="满意" />
          <span id="radioInner"></span>
        </span>
        <span>B 满意</span>
        <a id="termsLink" href="https://example.test/terms">说明</a>
      </label>
      <div id="modalCover"></div>
    `;
    const radio = document.querySelector<HTMLInputElement>('#r1');
    const label = document.querySelector<HTMLLabelElement>('#radioWrap');
    const inner = document.querySelector<HTMLElement>('#radioInner');
    const terms = document.querySelector<HTMLAnchorElement>('#termsLink');
    const cover = document.querySelector<HTMLElement>('#modalCover');
    if (!radio || !label || !inner || !terms || !cover) {
      throw new Error('缺少测试控件');
    }

    vi.spyOn(radio, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 0, 0));
    vi.spyOn(label, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(10, 10, 140, 32),
    );
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => inner,
    });
    expect(controlOperation(radio, { kind: 'inspect' }).usable).toBe(true);

    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => terms,
    });
    expect(controlOperation(radio, { kind: 'inspect' }).usable).toBe(false);

    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => cover,
    });
    expect(controlOperation(radio, { kind: 'inspect' }).usable).toBe(false);
  });

  it('点击按下事件同步触发组件重绘或弹窗收起时，后续 mouseup/click 不会误判为被遮挡', () => {
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    option.textContent = '满意';
    document.body.append(option);
    visible(option);

    const { identity } = controlOperation(option, { kind: 'inspect' });
    const watch = watchClickTarget(option, identity);

    option.addEventListener('pointerdown', () => {
      // 模拟组件在按下瞬间更新文本并移除原浮层节点
      option.textContent = '满意（已选）';
      option.remove();
    });

    option.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, composed: true }),
    );
    document.body.dispatchEvent(
      new MouseEvent('mouseup', { bubbles: true, composed: true }),
    );
    document.body.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true }),
    );

    expect(watch.finish()).toEqual({ blocked: false, pointerDispatched: true });
  });
});
