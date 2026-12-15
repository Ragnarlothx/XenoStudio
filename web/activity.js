// One activity timeline per assistant reply in the selected chat.
window.createActivityPanel = (names, agentKeys, formatTime, copyText) => {
  const panel = document.getElementById('activity');
  const headline = document.getElementById('activityHeadline');
  const models = document.getElementById('activityModels');
  const queueLine = document.getElementById('activityQueue');
  const log = document.getElementById('activityLog');
  const search = document.getElementById('activitySearch');
  const filter = document.getElementById('activityFilter');
  const latest = document.getElementById('activityLatest');
  const replies = new Map();
  const dirty = new Set();
  const kinds = { think: 'Thinking', tool: 'Tool', retry: 'Retry' };
  const seats = Object.keys(agentKeys);
  let chatId, status, active, settings = {};
  let showThinking = true, showTools = true, showTimes = true, autoScroll = true, markdown = true;
  let query = '';
  let frame = 0, timer = 0, scrollToLatest = false, refreshCached = false;

  function element(tag, className, text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  const empty = element('p', 'activity-empty', 'No assistant replies in this chat yet.');
  log.append(empty);
  const rows = seats.map(id => {
    const row = element('li', 'activity-model');
    row.dataset.model = id;
    const state = element('span', 'activity-state');
    const elapsed = element('span', 'activity-elapsed');
    row.append(element('span', 'activity-model-name', names[id]), state, elapsed);
    models.append(row);
    return { id, row, state, elapsed };
  });

  function elapsed(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(seconds / 60);
    const tail = String(seconds % 60).padStart(2, '0');
    return minutes < 60
      ? minutes + ':' + tail
      : Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + tail;
  }

  const runningModel = () => active?.msg.who || status?.running || seats.find(id => status?.agents?.[id] === 'running');
  const phase = () => active?.phase === 'think' && showThinking ? 'Thinking' :
    active?.phase === 'tool' && showTools ? 'Using tool' :
    active?.phase === 'retry' ? 'Retrying' : active?.phase === 'reply' ? 'Replying' : 'Working';
  const filtering = () => !!query || filter.value !== 'all';
  const following = () => panel.open && autoScroll && !filtering() && log.scrollHeight - log.scrollTop - log.clientHeight < 40;

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function paintTimers() {
    const running = runningModel();
    const now = Date.now();
    const since = active?.msg.ts || status?.runningSince;
    for (const model of rows) setText(model.elapsed, model.id === running && since > 0 ? elapsed(now - since) : '');
    if (active?.msg.ts > 0) setText(active.duration, elapsed(now - active.msg.ts));
  }

  function paintStatus() {
    const running = runningModel();
    const waiting = (status?.queue || seats.filter(id => status?.agents?.[id] === 'queued')).filter(id => seats.includes(id));
    const work = phase();
    for (const { id, row, state } of rows) {
      const stateName = id === running ? 'running' : waiting.includes(id) ? 'queued' : settings[agentKeys[id]] ? 'idle' : 'off';
      if (row.dataset.state !== stateName) row.dataset.state = stateName;
      setText(state, { running: work, queued: 'Queued', idle: 'Idle', off: 'Off' }[stateName]);
    }
    const caption = running ? names[running] + ' ' + work.toLowerCase() : waiting.length ? 'Queued' : 'Idle';
    setText(headline, caption);
    if (headline.dataset.running !== String(!!running)) headline.dataset.running = String(!!running);
    const next = waiting.length ? 'Next: ' + waiting.map(id => names[id]).join(' → ') : '';
    setText(queueLine, next);
    if (queueLine.hidden !== !next) queueLine.hidden = !next;
    paintTimers();
    if (running && !timer) timer = setInterval(paintTimers, 1000);
    else if (!running && timer) { clearInterval(timer); timer = 0; }
  }

  function schedule(reply) {
    if (reply) dirty.add(reply);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const stick = scrollToLatest || following();
      for (const item of dirty) {
        paintHeader(item);
        // Settings also apply to cached, collapsed cards, without rendering unopened history.
        if ((panel.open && item.details.open && !item.details.hidden) || (refreshCached && item.painted.length)) paintSteps(item);
      }
      refreshCached = false;
      dirty.clear();
      latest.disabled = !replies.size && !filtering();
      empty.hidden = filtering() ? !!log.querySelector('.activity-reply:not([hidden])') : !!replies.size;
      if (!empty.hidden) setText(empty, filtering() ? 'No matching activity.' : 'No assistant replies in this chat yet.');
      paintStatus();
      if (stick && panel.open) log.scrollTop = log.scrollHeight;
      scrollToLatest = false;
    });
  }

  // Keep original indices. Filtering must never change the interval to the next recorded step.
  function visibleSteps(reply) {
    const matchAll = !query || names[reply.msg.who].toLowerCase().includes(query);
    const kind = filter.value;
    const indices = [];
    reply.steps.forEach((step, index) => {
      if (step.kind === 'think' && !showThinking || step.kind === 'tool' && !showTools) return;
      if (kind !== 'all' && kind !== step.kind) return;
      if (matchAll || step.text.toLowerCase().includes(query)) indices.push(index);
    });
    return indices;
  }

  function copyTrace(reply) {
    const body = visibleSteps(reply).map(i => {
      const step = reply.steps[i];
      return '### ' + kinds[step.kind] + '\n' + step.text;
    }).join('\n\n');
    if (body) copyText(names[reply.msg.who] + (showTimes && reply.msg.ts > 0 ? ' · ' + formatTime(reply.msg.ts) : '') + '\n\n' + body);
  }

  function savedSteps(msg) {
    if (Array.isArray(msg.trace) && msg.trace.length) {
      return msg.trace.filter(step => step && Object.hasOwn(kinds, step.kind) && typeof step.text === 'string').map(step => ({ ...step }));
    }
    return (msg.tools || []).filter(text => typeof text === 'string').map(text => ({ kind: 'tool', text, ts: 0 }));
  }

  function paintHeader(reply) {
    const { msg, state, duration } = reply;
    reply.details.classList.toggle('running', reply === active);
    reply.details.classList.toggle('failed', !!msg.error);
    setText(state, reply === active ? phase() : msg.error ? 'Error' :
      !msg.doneTs && msg.trace?.length ? 'Interrupted' : '');
    const end = reply === active ? Date.now() : msg.doneTs;
    setText(duration, end > 0 && msg.ts > 0 ? elapsed(end - msg.ts) : '');
    const visible = reply.visible = visibleSteps(reply);
    reply.details.hidden = filtering() && !visible.length;
    reply.copy.disabled = !visible.length;
    const totals = { think: 0, tool: 0, retry: 0 };
    for (const i of visible) totals[reply.steps[i].kind]++;
    const parts = [];
    if (totals.think) parts.push(totals.think + (totals.think === 1 ? ' summary' : ' summaries'));
    if (totals.tool) parts.push(totals.tool + (totals.tool === 1 ? ' tool' : ' tools'));
    if (totals.retry) parts.push(totals.retry + (totals.retry === 1 ? ' retry' : ' retries'));
    setText(reply.counts, parts.join(' · '));
  }

  function paintSteps(reply) {
    const steps = reply.visible;
    reply.empty.hidden = steps.length > 0;
    reply.list.hidden = !steps.length;
    if (!steps.length) {
      reply.empty.textContent = reply.steps.length ? 'Activity hidden by your settings.' :
        reply === active ? 'Waiting for activity…' : 'No activity was saved for this reply.';
    }
    steps.forEach((original, index) => {
      const step = reply.steps[original];
      const end = original + 1 < reply.steps.length ? reply.steps[original + 1].ts : reply.msg.doneTs;
      const previous = reply.painted[index];
      if (previous?.kind === step.kind && previous.ts === step.ts && previous.text === step.text &&
          previous.markdown === markdown && previous.end === end) return;
      const item = element('li', 'activity-step');
      item.dataset.kind = step.kind;
      const heading = element('div', 'activity-step-heading');
      heading.append(element('span', 'activity-step-kind', kinds[step.kind]));
      const meta = element('span', 'activity-step-meta');
      if (step.ts > 0 && reply.msg.ts > 0) {
        const offset = element('span', 'when', elapsed(step.ts - reply.msg.ts));
        offset.title = 'Start time relative to this reply';
        meta.append(offset);
      }
      if (step.ts > 0 && end > step.ts) {
        const gap = element('span', 'dur', end - step.ts < 1000 ? '+<1s' : '+' + elapsed(end - step.ts));
        gap.title = 'Time until the next recorded step or the end of the reply';
        meta.append(gap);
      }
      heading.append(meta);
      const content = element('div', 'activity-step-text');
      if (step.kind === 'think' && markdown) {
        content.classList.add('txt');
        content.innerHTML = window.md(step.text);
        window.codePreview.enhance(content, content);
      } else content.textContent = step.text;
      item.append(heading, content);
      if (previous) reply.list.children[index].replaceWith(item);
      else reply.list.append(item);
      reply.painted[index] = { ...step, markdown, end };
    });
    while (reply.list.children.length > steps.length) reply.list.lastElementChild.remove();
    reply.painted.length = steps.length;
  }

  function addReply(msg) {
    const details = element('details', 'activity-reply');
    const summary = element('summary', 'activity-reply-summary');
    const label = element('strong', '', names[msg.who]);
    const state = element('span', 'activity-reply-state');
    const duration = element('span', 'activity-elapsed');
    const counts = element('span', 'activity-reply-counts');
    const copy = element('button', 'activity-copy', 'Copy');
    copy.type = 'button';
    copy.title = 'Copy visible activity as Markdown';
    const info = element('span', 'activity-reply-info');
    info.append(state, counts);
    summary.append(label, element('span', 'when', msg.ts > 0 ? formatTime(msg.ts) : ''), duration, copy, info);
    const reply = {
      msg, details, state, duration, counts, copy, steps: savedSteps(msg), painted: [], visible: [],
      empty: element('p', 'activity-empty'),
      list: element('ol', 'activity-steps')
    };
    copy.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); copyTrace(reply); });
    details.append(summary, reply.empty, reply.list);
    details.addEventListener('toggle', () => {
      if (details.open && panel.open && details.isConnected && !dirty.has(reply)) paintSteps(reply);
    });
    details.dataset.model = msg.who;
    log.append(details);
    replies.set(msg.id, reply);
    dirty.add(reply);
    return reply;
  }

  function show(chat) {
    if (chatId !== chat.id) clearFilters();
    chatId = chat.id;
    status = active = null;
    replies.clear();
    dirty.clear();
    empty.hidden = false;
    log.replaceChildren(empty);
    for (const msg of chat.messages) if (seats.includes(msg.who)) addReply(msg);
    scrollToLatest = true;
    schedule();
  }

  function start(msg) {
    if (!seats.includes(msg.who)) return;
    scrollToLatest ||= following();
    active = replies.get(msg.id) || addReply(msg);
    active.phase = active.steps.at(-1)?.kind;
    active.details.open = true;
    schedule(active);
  }

  function trace(event) {
    if (!active || active.msg.id !== event.id || !Object.hasOwn(kinds, event.kind)) return;
    const last = active.steps.at(-1);
    if (event.append && last?.kind === 'think' && event.kind === 'think') last.text += event.text;
    else active.steps.push({ kind: event.kind, text: event.text, ts: event.ts });
    active.phase = event.kind;
    schedule(active);
  }

  function replying(id) {
    if (!active || active.msg.id !== id || active.phase === 'reply') return;
    active.phase = 'reply';
    schedule(active);
  }

  function done(msg) {
    if (!seats.includes(msg.who)) return;
    const reply = replies.get(msg.id) || addReply(msg);
    if (active === reply) active = null;
    reply.msg = msg;
    reply.steps = savedSteps(msg);
    schedule(reply);
  }

  function setStatus(update) {
    if (update.chatId != null && update.chatId !== chatId) return;
    status = update;
    // A reload can receive an in-progress reply as part of the initial chat snapshot.
    if (update.running && update.replyId && !active) {
      const reply = replies.get(update.replyId);
      if (reply && !reply.msg.doneTs) start(reply.msg);
    } else if (active && !update.busy) {
      const reply = active;
      active = null;
      schedule(reply);
    }
    schedule();
  }

  function applySettings(nextSettings, ui) {
    const formatChanged = showThinking !== (nextSettings.showThinking !== false) ||
      showTools !== (ui.tools !== false) || markdown !== (ui.renderMarkdown !== false);
    settings = nextSettings;
    showThinking = settings.showThinking !== false;
    showTools = ui.tools !== false;
    showTimes = ui.timestamps !== false;
    autoScroll = ui.autoScroll !== false;
    markdown = ui.renderMarkdown !== false;
    if (formatChanged) {
      filter.querySelector('[value=think]').disabled = !showThinking;
      filter.querySelector('[value=tool]').disabled = !showTools;
      if (filter.selectedOptions[0].disabled) filter.value = 'all';
      refreshCached = true;
      for (const reply of replies.values()) dirty.add(reply);
    }
    schedule();
  }

  function clearFilters() {
    search.value = query = '';
    filter.value = 'all';
  }

  function refilter() {
    query = search.value.trim().toLowerCase();
    for (const reply of replies.values()) dirty.add(reply);
    log.scrollTop = 0;
    schedule();
  }

  search.addEventListener('input', refilter);
  filter.addEventListener('change', refilter);
  search.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation(); // Escape in this field must never stop a running assistant.
    event.preventDefault();
    search.value = '';
    refilter();
  });
  latest.addEventListener('click', () => {
    const target = active || Array.from(replies.values()).at(-1);
    if (target) target.details.open = true;
    if (filtering()) { clearFilters(); refilter(); }
    scrollToLatest = true;
    schedule(target);
  });

  panel.addEventListener('toggle', () => {
    if (!panel.open) return;
    for (const reply of replies.values()) if (reply.details.open) dirty.add(reply);
    scrollToLatest ||= autoScroll && !!active && !filtering();
    schedule();
  });
  return { show, start, trace, replying, done, setStatus, applySettings };
};
