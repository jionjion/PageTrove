import { Validator, type Schema } from '@cfworker/json-schema';
import type { PagePlan } from '@/types/page-operation';

const reference: Schema = { type: 'string', minLength: 1, maxLength: 160 };
const matchValue: Schema = { type: 'string', minLength: 1, maxLength: 512 };
const action: Schema = {
  anyOf: [
    {
      type: 'object',
      properties: { kind: { const: 'click' }, ref: reference },
      required: ['kind', 'ref'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        kind: { enum: ['fill', 'select'] },
        ref: reference,
        value: { type: 'string', maxLength: 2048 },
      },
      required: ['kind', 'ref', 'value'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        kind: { const: 'navigate' },
        direction: { enum: ['back', 'forward'] },
      },
      required: ['kind', 'direction'],
      additionalProperties: false,
    },
  ],
};
const conditionList: Schema = {
  type: 'array',
  minItems: 1,
  maxItems: 8,
  items: {
    anyOf: [
      {
        type: 'object',
        properties: { op: { const: 'pageChanged' } },
        required: ['op'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: { op: { const: 'empty' }, ref: reference },
        required: ['op', 'ref'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          op: { enum: ['textEquals', 'textContains'] },
          ref: reference,
          value: matchValue,
        },
        required: ['op', 'ref', 'value'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          op: { const: 'rowEquals' },
          ref: reference,
          column: matchValue,
          value: matchValue,
        },
        required: ['op', 'ref', 'column', 'value'],
        additionalProperties: false,
      },
    ],
  },
};

/** 模型和本地校验共用白名单；没有执行脚本、任意选择器或自由表达式入口。 */
export const PAGE_OPERATION_PARAMETERS = {
  type: 'object',
  properties: {
    snapshot: { ...reference, description: '最近一次页面观察的 snapshot。' },
    actions: { type: 'array', minItems: 1, maxItems: 8, items: action },
    wait: {
      type: 'object',
      description:
        '每个数组内为同时成立的条件。用输出区域核实结果；pageChanged 仅表示新页面可重新观察。',
      properties: { foundWhen: conditionList, emptyWhen: conditionList },
      minProperties: 1,
      additionalProperties: false,
    },
  },
  required: ['snapshot', 'actions'],
  additionalProperties: false,
} satisfies Schema;

const validator = new Validator(PAGE_OPERATION_PARAMETERS, '2020-12', true);

function isPagePlan(value: unknown): value is PagePlan {
  return validator.validate(value).valid;
}

/** 在操作发生前拒绝未知动作、无结果判据的空分支及过大的模型指令。 */
export function parsePagePlan(value: unknown): PagePlan {
  if (!isPagePlan(value)) throw new Error('网页操作参数无效，请重新观察后再试。');
  const emptyWhen = value.wait?.emptyWhen;
  if (emptyWhen && emptyWhen.every((item) => item.op === 'pageChanged')) {
    throw new Error('页面变化不能证明查询结果为空。');
  }
  return value;
}
