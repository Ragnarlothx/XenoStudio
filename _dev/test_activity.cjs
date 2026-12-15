// Run with Node, Playwright and Edge installed. Uses only synthetic chats and an in-memory clipboard.
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function test() {
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 820 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const listeners = [];
      window.commands = [];
      window.chrome.webview = {
        postMessage: command => window.commands.push(command),
        addEventListener: (name, fn) => { if (name === 'message') listeners.push(fn); }
      };
      window.emit = data => listeners.forEach(fn => fn({ data }));
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(text) {
          if (window.denyCopy) throw Error('Permission denied');
          window.copied = text;
        }
      } });
    });
    const root = process.argv[2] || join(__dirname, '..');
    await page.goto(pathToFileURL(join(root, 'web', 'index.html')).href);
    const send = (...events) => page.evaluate(async events => {
      events.forEach(window.emit);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, events);
    const settings = { theme: 'dark', claudeEnabled: true, codexEnabled: true, ui: {} };
    const chat = { id: 'demo', messages: [] };
    const ts = Date.now() - 56000;
    const msg = { id: 'r1', who: 'codex', ts };
    const status = { type: 'status', running: msg.who, replyId: msg.id, busy: true, chatId: chat.id, queue: ['claude'] };
    const trace = [
      { kind: 'tool', text: 'Read app.js', ts: ts + 1000 },
      { kind: 'tool', text: 'Read sidebar.css', ts: ts + 6000 },
      { kind: 'think', text: 'Saved summary', ts: ts + 10000 },
      { kind: 'retry', text: 'Retry after timeout', ts: ts + 24000 }
    ];
    const reply = page.locator('#activityLog .activity-reply').last();
    const counts = reply.locator('.activity-reply-counts');
    const sendStep = (index) => send({ type: 'trace', id: msg.id, ...trace[index] });
    await send({ type: 'init', chat, chats: [], settings }, status, { type: 'start', msg, chatId: chat.id });
    await sendStep(0);
    await sendStep(1);
    assert.match(await counts.innerText(), /2 tools/);
    assert.equal(await reply.locator('.activity-step').first().locator('.dur').innerText(), '+0:05');
    await sendStep(2);
    await sendStep(3);
    assert.match(await counts.innerText(), /1 summary/);
    assert.match(await counts.innerText(), /1 retry/);
    const completed = { ...msg, trace, text: 'Done', doneTs: ts + 41000 };
    await send({ type: 'done', msg: completed, chatId: chat.id }, { type: 'status', busy: false });
    const gaps = () => reply.locator('.dur').allInnerTexts();
    assert.deepEqual(await gaps(), ['+0:05', '+0:04', '+0:14', '+0:17']);
    await send({ type: 'settings', settings: { ...settings, showThinking: false } });
    assert.doesNotMatch(await reply.innerText(), /summary|thinking/i);
    assert.deepEqual(await gaps(), ['+0:05', '+0:04', '+0:17']);
    const copy = reply.locator('.activity-copy');
    await copy.click();
    const clipboard = () => page.evaluate(() => window.copied);
    assert.match(await clipboard(), /Read sidebar\.css/);
    assert.doesNotMatch(await clipboard(), /Saved summary/);
    assert.equal(await reply.getAttribute('open'), '');
    await page.evaluate(() => { window.denyCopy = true; });
    await copy.click();
    await page.getByText('Copy failed.', { exact: true }).waitFor({ timeout: 2000 });
    await page.evaluate(() => { window.denyCopy = false; });

    const search = page.locator('#activitySearch');
    const filter = page.locator('#activityFilter');
    await search.fill('saved summary');
    await send();
    assert.equal(await page.locator('.activity-reply:visible').count(), 0);
    await search.fill('SIDEBAR');
    await send();
    assert.equal(await reply.locator('.activity-step').count(), 1);
    await copy.click();
    assert.match(await clipboard(), /Read sidebar\.css/);
    assert.doesNotMatch(await clipboard(), /app\.js|timeout/);
    await search.press('Escape');
    await filter.selectOption('retry');
    await send();
    assert.deepEqual(await reply.locator('.activity-step-text').allInnerTexts(), ['Retry after timeout']);
    await page.locator('#activityLatest').click();
    await send();
    assert.equal(await filter.inputValue(), 'all');
    assert.equal(await reply.locator('.activity-step').count(), 3);
    await send({ type: 'settings', settings: { ...settings, ui: { tools: false } } });
    assert.doesNotMatch(await reply.innerText(), /app\.js|sidebar\.css|2 tools/);
    await copy.click();
    assert.match(await clipboard(), /Saved summary/);
    assert.doesNotMatch(await clipboard(), /sidebar\.css/);

    await send({ type: 'settings', settings }, { type: 'chat', chat: { ...chat, messages: [{ ...msg, trace }] }, chats: [] },
      status, { type: 'delta', id: msg.id, text: 'Live answer' });
    assert.equal(await page.locator('#activityHeadline').innerText(), 'Codex replying');
    assert.match(await page.locator('#m-r1 .txt').innerText(), /Live answer/);
    await send({ type: 'tool', id: msg.id, text: 'Read demo.js' });
    await page.evaluate(() => {
      window.firstTool = document.querySelector('#m-r1 .tools').firstElementChild;
      const md = window.md;
      window.renders = 0;
      window.md = text => { window.renders++; return md(text); };
    });
    await send(...Array.from({ length: 100 }, () => ({ type: 'delta', id: msg.id, text: 'a' })));
    assert.equal(await page.evaluate(() => window.renders), 1);
    assert.equal(await page.locator('#m-r1 .txt').innerText(), 'Live answer' + 'a'.repeat(100));
    assert.equal(await page.evaluate(() => window.firstTool?.isConnected), true);
    await send({ type: 'reset', id: msg.id }, { type: 'tool', id: msg.id, text: 'Retry build' });
    assert.equal(await page.locator('#m-r1 .tools').innerText(), 'Retry build');
    await search.fill('missing');
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    assert.equal(await page.evaluate(() => window.commands.some(command => command.cmd === 'stop')), false);
    await send({ type: 'trace', id: msg.id, kind: 'tool', text: 'Read another.js', ts: ts + 46000 });
    assert.match(await counts.innerText(), /3 tools/);
    await send({ type: 'modelCatalog', rid: 'catalog-1', ok: true, data: {
      claude: { models: [{ id: '', name: 'Assistant with a long display name', defaultEffort: 'medium' }] },
      codex: { models: [{ id: '', name: 'Advanced coding (default)', defaultEffort: 'high' }] }
    } });
    const controlsFit = () => page.locator('#targets').evaluate(el => el.scrollWidth <= el.clientWidth);
    assert.ok(await controlsFit());
    await page.setViewportSize({ width: 640, height: 445 });
    for (const theme of ['dark', 'light', 'hacker', 'cyberpunk']) {
      await send({ type: 'settings', settings: { ...settings, ui: { showBackup: true }, theme } });
      assert.ok(await controlsFit());
      assert.ok(await page.locator('#activity').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1));
      assert.ok(await page.locator('#activityLog').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await filter.selectOption('tool');
    await search.fill('another');
    await send({ type: 'chat', chat: { id: 'next', messages: [] }, chats: [] });
    assert.equal(await search.inputValue(), '');
    assert.equal(await filter.inputValue(), 'all');
    assert.equal(await page.locator('#activityLog .activity-reply').count(), 0);
    assert.deepEqual(errors, []);
    console.log('Activity checks passed for live counts, timing, privacy, copy, search, filters, reload, stream batching, compact themes and chat isolation.');
  } finally {
    await browser.close();
  }
}

test().catch(error => { console.error(error); process.exitCode = 1; });
