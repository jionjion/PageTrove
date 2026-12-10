/* global document, chrome */
// CHROME_PATH=/path/to/chrome node scripts/test-page-operation.mjs [unpacked-extension-dir]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { URL } from 'node:url';
import puppeteer from 'puppeteer-core';

const executablePath = process.env.CHROME_PATH;
assert(executablePath, 'Set CHROME_PATH to a Chrome for Testing executable.');
const fixture = await readFile(
  new URL('./fixtures/page-operation.html', import.meta.url),
);
const stages = [];
let scenario;
let site;
let panel;
let mockError;
const goldQuery = '今日黄金价格';
const newsQuery = '今天的热点新闻';
const hotPlaceholder = '今天热议：沿河步道开放';
const resultHeadline = '周末公共图书馆延长开放时间一览';
const articleDetail = '阅览室本周六延长开放至晚上九点。';
let articleVisits = 0;
let redirectVisits = 0;

function findNode(page, role, name) {
  const matches = page.nodes.filter((node) => node.role === role && node.name === name);
  assert.equal(
    matches.length,
    1,
    `Missing unique ${role} ${name} in ${JSON.stringify(page.nodes)}`,
  );
  return matches[0].ref;
}

function tool(name, args) {
  return {
    tool_calls: [
      {
        index: 0,
        id: `call-${stages.length}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}

async function openResult(page, currentTools) {
  assert(currentTools.includes('perform_actions'), '进入搜索结果所需的网页工具已消失');
  assert.equal(page.url, origin + '/results');
  assert(!page.text.includes(articleDetail), '结果页不应提前包含目标正文');
  const ref = findNode(page, 'link', resultHeadline);
  assert.equal(page.nodes.find((node) => node.ref === ref).navigable, true);
  if (scenario.followResult && stages.at(-1) === 'observe') {
    scenario.replacedRef = ref;
    await site.$eval('h3 a[target="_blank"]', (link) =>
      link.replaceWith(link.cloneNode(true)),
    );
    stages.push('stale-link');
  } else {
    if (scenario.replacedRef) assert.notEqual(ref, scenario.replacedRef);
    stages.push('open-link');
  }
  return tool('perform_actions', {
    snapshot: page.snapshot,
    actions: [{ kind: 'click', ref }],
  });
}

async function reply(body) {
  const currentTools = body.tools?.map((entry) => entry.function.name) ?? [];
  const last = body.messages.at(-1);
  if (last.role !== 'tool') {
    assert(
      !body.messages.some((message) => message.role === 'tool'),
      '历史工具记录被带进新提问',
    );
    assert(currentTools.includes('observe_page'), '页面工具没有启用');
    if (scenario.followResult) {
      assert(
        body.messages.some(
          (message) =>
            message.role === 'assistant' &&
            message.content?.includes('模拟检索结果共 3 条'),
        ),
        '后续指令丢失搜索结果的对话历史',
      );
    }
    stages.push('observe');
    return tool('observe_page', {});
  }
  const result = JSON.parse(last.content);
  const page = result.observation;
  if (stages.at(-1) === 'stale-link') {
    assert.equal(result.status, 'observed');
    assert.equal(result.completedActions, 0);
    assert.equal(redirectVisits, 0, '已替换的链接不可导航');
    return openResult(page, currentTools);
  }
  if (stages.at(-1) === 'open-link') {
    assert.equal(result.status, 'found');
    assert.equal(page.url, articleOrigin + '/reading-room');
    assert(page.text.includes(articleDetail), '模型未读到跨站文章的新正文');
    assert(!page.text.includes('交易所测试报价'));
    stages.push('summary');
    return { content: (scenario.news ? '热点文章摘要：' : '跟进摘要：') + articleDetail };
  }
  if (stages.at(-1) === 'fill-query') {
    assert.equal(page.url, origin + '/news-search', '仅填写关键词应留在搜索首页');
    stages.push('submit');
    return tool('perform_actions', {
      snapshot: page.snapshot,
      actions: [{ kind: 'click', ref: findNode(page, 'button', '百度一下') }],
      wait: { foundWhen: [{ op: 'pageChanged' }] },
      finishAfter: 'summary',
    });
  }
  if (stages.at(-1) === 'submit') {
    assert.equal(result.status, 'found');
    return openResult(page, currentTools);
  }
  if (stages.length === 1 && result.status === 'observed') {
    if (scenario.followResult) return openResult(page, currentTools);
    if (scenario.news) {
      assert.equal(page.url, origin + '/news-search');
      stages.push('fill-query');
      // 刻意把复合指令的第一步标成“填完即确认”，后续仍应能提交并进入文章。
      return tool('perform_actions', {
        snapshot: page.snapshot,
        actions: [
          {
            kind: 'fill',
            ref: findNode(page, 'textbox', hotPlaceholder),
            value: newsQuery,
          },
        ],
        finishAfter: 'confirmation',
      });
    }
    stages.push('perform');
    if (scenario.search) {
      assert.equal(page.url, origin + '/orders');
      assert(!page.nodes.some((node) => node.role === 'article'));
      scenario.initialDocument = page.documentId;
      return tool('perform_actions', {
        snapshot: page.snapshot,
        actions: [
          {
            kind: 'fill',
            ref: findNode(page, 'searchbox', '搜索关键词'),
            value: scenario.search,
          },
          { kind: 'click', ref: findNode(page, 'button', '百度一下') },
        ],
        wait: { foundWhen: [{ op: 'pageChanged' }] },
        finishAfter: 'summary',
      });
    }
    if (scenario.city) {
      return tool('perform_actions', {
        snapshot: page.snapshot,
        actions: [
          {
            kind: 'select',
            ref: findNode(page, 'combobox', scenario.field),
            value: scenario.city,
          },
        ],
        finishAfter: 'confirmation',
      });
    }
    const table = findNode(page, 'table', '订单结果');
    if (scenario.focusMoved) {
      await site.$eval(
        '#order',
        (input, eventType) => {
          input.addEventListener(eventType, (event) => {
            if (!event.isTrusted) return;
            if (
              event.type === 'keydown' &&
              (event.ctrlKey || event.metaKey || event.key.length !== 1)
            )
              return;
            if (event.type === 'beforeinput' && event.inputType !== 'insertText') return;
            document.querySelector('#note').focus();
            input.dataset.redirectedFocus = 'true';
          });
        },
        scenario.focusMoved,
      );
    }
    if (scenario.stale) {
      // 保留同名按钮、原来的位置和角色，只更换 DOM 节点。
      await site.$eval('#search', (button) => {
        const replacement = button.cloneNode(true);
        replacement.onclick = () => {
          replacement.dataset.wrongClick = 'true';
        };
        button.replaceWith(replacement);
      });
    }
    return tool('perform_actions', {
      snapshot: page.snapshot,
      actions: [
        {
          kind: 'fill',
          ref: findNode(page, 'textbox', '订单编号'),
          value: scenario.code,
        },
        { kind: 'click', ref: findNode(page, 'button', '查询') },
      ],
      wait: {
        foundWhen: [
          { op: 'rowEquals', ref: table, column: '订单号', value: scenario.code },
        ],
        emptyWhen: [{ op: 'empty', ref: table }],
      },
      finishAfter: 'summary',
    });
  }
  stages.push('summary');
  if (scenario.search) {
    assert.equal(result.status, 'found');
    assert.notEqual(page.documentId, scenario.initialDocument);
    assert.equal(page.url, origin + '/results');
    assert(!page.nodes.some((node) => node.role === 'table'));
    const results = page.nodes.filter((node) => node.role === 'article');
    assert.equal(results.length, 3);
    assert.match(results[0].text, /交易所测试报价/);
    return { content: '模拟检索结果共 ' + results.length + ' 条' };
  }
  assert.equal(result.status, scenario.code === 'EMPTY' ? 'empty' : 'found');
  const resultTable = result.observation.nodes.find((node) => node.role === 'table');
  if (result.status === 'empty') assert.equal(resultTable.rowCount, 0);
  else assert.deepEqual(resultTable.rows, [[scenario.code, '已发货']]);
  return { content: '查询已完成，回读核验成功 ' + scenario.code };
}

const articleServer = createServer((request, response) => {
  if (request.url !== '/reading-room') return response.writeHead(404).end();
  articleVisits++;
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(
    '<!doctype html><title>图书馆公告</title><main><h1>' +
      resultHeadline +
      '</h1><p>' +
      articleDetail +
      '</p></main>',
  );
});
await new Promise((ready) => articleServer.listen(0, '127.0.0.1', ready));
const articleOrigin = 'http://127.0.0.1:' + articleServer.address().port;

const server = createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', '*');
  if (request.url === '/orders') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(fixture);
    return;
  }
  if (request.url === '/news-search') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><title>模拟搜索首页</title><form action="/results"><textarea rows="1" name="q" placeholder="' +
        hotPlaceholder +
        '">旧关键词</textarea><button>百度一下</button></form>' +
        `<script>
          const field = document.querySelector('textarea');
          let keyword = field.value;
          let editing = false;
          let trustedEdit = false;
          field.onclick = (event) => { editing = event.isTrusted && document.activeElement === field; };
          field.onbeforeinput = (event) => { trustedEdit = event.isTrusted; };
          field.oninput = (event) => {
            if (editing && trustedEdit && event.isTrusted) keyword = field.value;
            trustedEdit = false;
            queueMicrotask(() => { field.value = keyword; });
          };
          field.form.addEventListener('formdata', (event) => event.formData.set('q', keyword));
        </script>`,
    );
    return;
  }
  if (request.url === '/out/reading-room') {
    redirectVisits++;
    response.writeHead(302, { Location: articleOrigin + '/reading-room' }).end();
    return;
  }
  if (request.url.startsWith('/results?')) {
    const query = new URL(request.url, origin).searchParams.get('q');
    if (query !== goldQuery && query !== newsQuery) {
      response.writeHead(400).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><title>模拟搜索结果</title><main aria-busy="true"><h1>' +
        query +
        '</h1><p>正在加载…</p></main><template>' +
        (query === goldQuery
          ? ['交易所测试报价', '金店测试报价']
          : ['气象消息', '城市交通']
        )
          .map(
            (source) =>
              '<article aria-label="' + source + '"><p>' + source + '</p></article>',
          )
          .join('') +
        '<article aria-label="图书馆"><h3><a href="/out/reading-room" target="_blank" aria-label="' +
        resultHeadline +
        '"><span>周末公共图书馆延长开放时间</span><br><span>一览</span></a></h3></article>' +
        '</template><script>setTimeout(() => {const main = document.querySelector("main");' +
        'main.lastChild.replaceWith(document.querySelector("template").content.cloneNode(true));' +
        'main.removeAttribute("aria-busy")}, 1400)</script>',
    );
    return;
  }
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end();
    return;
  }
  try {
    const chunks = [];
    for await (const part of request) chunks.push(part);
    const delta = await reply(JSON.parse(Buffer.concat(chunks).toString()));
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    });
    const finish_reason = delta.tool_calls ? 'tool_calls' : 'stop';
    for (const choices of [
      [{ index: 0, delta, finish_reason: null }],
      [{ index: 0, delta: {}, finish_reason }],
    ]) {
      response.write('data: ' + JSON.stringify({ choices }) + '\n\n');
    }
    response.end('data: [DONE]\n\n');
  } catch (error) {
    mockError = error;
    response.writeHead(500).end(String(error));
  }
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const origin = 'http://127.0.0.1:' + server.address().port;

async function runCase(spec) {
  scenario = spec;
  stages.length = 0;
  const toggle = 'button[aria-label="操作网页"]';
  await panel.waitForFunction(
    (selector) => {
      const button = document.querySelector(selector);
      return button && !button.disabled;
    },
    { timeout: 8_000 },
    toggle,
  );
  const modeEnabled =
    (await panel.$eval(toggle, (button) => button.getAttribute('aria-pressed'))) ===
    'true';
  if (spec.followResult) assert(modeEnabled, '查询完成后应能在同一对话继续操作');
  if (!modeEnabled) await panel.click(toggle);
  await panel.type('textarea[aria-label="输入问题"]', spec.prompt);
  await panel.click('button[aria-label="发送"]');
  if (spec.focusMoved) {
    await site.waitForSelector('#order[data-redirected-focus="true"]', {
      timeout: 12_000,
    });
    const settled = await panel.waitForFunction(
      () =>
        [...document.querySelectorAll('.chat-operation-status button')].find(
          (button) => button.textContent.replace(/\s/g, '') === '取消',
        ) ?? !!document.querySelector('button[aria-label="发送"]'),
    );
    if (settled.asElement()) await settled.asElement().click();
    await panel.waitForSelector('button[aria-label="发送"]');
    const form = await site.evaluate(() => ({
      sibling: document.querySelector('#note').value,
      order: document.querySelector('#order').value,
      clicks: document.querySelector('#search').dataset.clicks,
    }));
    assert.equal(form.sibling, '保留原备注');
    assert.notEqual(form.order, spec.code);
    assert.equal(form.clicks, '0');
    assert.deepEqual(stages, ['observe', 'perform']);
    console.log('PASS', spec.prompt, '焦点转移后未输入、未查询');
    return;
  }
  if (spec.stale || spec.code === 'VERIFY') {
    const resume = await panel.waitForFunction(
      () =>
        [...document.querySelectorAll('button')].find(
          (button) => button.textContent.replace(/\s/g, '') === '继续',
        ),
      { timeout: 15_000 },
    );
    if (spec.stale) {
      assert.match(
        await panel.$eval('body', (body) => body.innerText),
        /已变化|已失效|被遮挡/,
      );
    } else {
      assert.match(await panel.$eval('body', (body) => body.innerText), /完成验证/);
      await site.click('#verify');
    }
    await resume.asElement().click();
  }
  await panel.waitForFunction(
    (ending) => {
      return (
        !!document.querySelector('button[aria-label="发送"]') &&
        document.body.innerText.includes(ending)
      );
    },
    { timeout: 18_000 },
    spec.ending,
  );
  assert.deepEqual(
    stages,
    spec.stages ??
      (spec.city || spec.stale
        ? ['observe', 'perform']
        : ['observe', 'perform', 'summary']),
  );
  if (spec.news || spec.followResult) {
    assert.equal(
      site.url(),
      articleOrigin + '/reading-room',
      '文章应在绑定的原标签页打开',
    );
    const articles = (await browser.pages()).filter((tab) => tab.url() === site.url());
    assert.equal(articles.length, 1, 'target=_blank 链接不应额外打开一个文章标签页');
  }
  if (spec.city) {
    const city =
      spec.field === '收货城市'
        ? await site.$eval('#city', (el) => el.selectedOptions[0].textContent)
        : await site.$eval('#region', (el) => el.textContent);
    assert.equal(city, spec.city);
  }
  console.log('PASS', spec.prompt);
}

let browser;
try {
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    pipe: true,
    enableExtensions: true,
  });
  const extension = await browser.installExtension(
    resolve(process.argv[2] ?? '.output/chrome-mv3'),
  );
  site = await browser.newPage();
  await site.goto(origin + '/orders');
  const target = await browser.waitForTarget(
    (target) => target.type() === 'service_worker' && target.url().includes(extension.id),
  );
  const worker = await target.worker();
  await worker.evaluate(async (url) => {
    await chrome.storage.local.set({
      settings: {
        provider: 'custom',
        apiKey: 'isolated-test',
        baseUrl: url + '/v1',
        model: 'fixture',
        modelCapabilities: { 'custom::fixture': { tools: true, vision: false } },
      },
    });
  }, origin);
  assert(
    await worker.evaluate(
      async () => (await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick,
    ),
  );
  await extension.triggerAction(site);
  const panelTarget = await browser.waitForTarget(
    (target) => target.url() === `chrome-extension://${extension.id}/sidepanel.html`,
  );
  panel = await panelTarget.asPage();
  panel.on('requestfailed', (request) => {
    console.error('请求失败', request.failure()?.errorText, request.url());
  });
  panel.on('pageerror', (error) => console.error('侧栏错误', error.message));
  panel.on('response', (response) => {
    if (response.status() >= 400)
      console.error('HTTP', response.status(), response.url());
  });
  await runCase({
    prompt: '把收货城市改成杭州',
    field: '收货城市',
    city: '杭州',
    ending: '「杭州」',
  });
  await runCase({
    prompt: '把所在地区改成宁波',
    field: '所在地区',
    city: '宁波',
    ending: '「宁波」',
  });
  await runCase({ prompt: '查订单 EMPTY', code: 'EMPTY', ending: '回读核验成功 EMPTY' });
  await runCase({ prompt: '查订单 B002', code: 'B002', ending: '回读核验成功 B002' });
  await runCase({
    prompt: '查订单 VERIFY',
    code: 'VERIFY',
    ending: '回读核验成功 VERIFY',
  });
  await runCase({
    prompt: '查订单 STALE',
    code: 'STALE',
    stale: true,
    ending: '这一步未执行',
  });
  assert.deepEqual(
    await site.$eval('#search', (el) => [
      el.dataset.clicks,
      el.hasAttribute('data-wrong-click'),
    ]),
    ['3', false],
  );
  await runCase({
    prompt: '搜索今日黄金价格，并统计第一页条数',
    search: '今日黄金价格',
    ending: '模拟检索结果共 3 条',
  });
  await runCase({
    prompt: '随便点一个进去看看',
    followResult: true,
    stages: ['observe', 'stale-link', 'open-link', 'summary'],
    ending: '跟进摘要：' + articleDetail,
  });
  await site.goto(origin + '/news-search');
  await runCase({
    prompt: '在当前页面检索今天的热点新闻，随机点选一个结果进入，然后总结看到的页面',
    news: true,
    stages: ['observe', 'fill-query', 'submit', 'open-link', 'summary'],
    ending: '热点文章摘要：' + articleDetail,
  });
  assert.equal(redirectVisits, 2, '每条指令只应发送一次结果链接导航');
  assert.equal(articleVisits, 2);
  await site.goto(origin + '/orders');
  await runCase({ prompt: '查询订单 FOCUS', code: 'FOCUS', focusMoved: 'keydown' });
  await site.goto(origin + '/orders');
  await runCase({ prompt: '查询订单 杭州', code: '杭州', focusMoved: 'beforeinput' });
} catch (error) {
  if (panel)
    console.error((await panel.$eval('body', (body) => body.innerText)).slice(-1400));
  throw mockError ?? error;
} finally {
  await browser?.close();
  await Promise.all(
    [server, articleServer].map(
      (listener) => new Promise((done) => listener.close(done)),
    ),
  );
}
