import { initSiteManagement, preferencesPath } from './sites.js';

const repo = 'xuexuguang/tvbox';
const branch = 'main';
const githubRepo = `https://api.github.com/repos/${repo}`;
const sourcesPath = 'config/sources.json';
const raw = `https://raw.githubusercontent.com/${repo}/${branch}`;
const $ = id => document.getElementById(id);
const editor = $('editor');
const form = $('edit-form');
const tokenDialog = $('token-dialog');
const tokenForm = $('token-form');
const tokenStorageKey = 'tvbox.githubToken';
const statusById = new Map();
let config;
let sourceBaseline;
let localSources = [];
let token = '';
let editingId;
let writing = false;
let latencySort = 'none';
let publishFeedback = {};
let publishConflict = false;

async function readJson(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function githubHeaders(accessToken) {
  return { Accept: 'application/vnd.github+json', Authorization: `Bearer ${accessToken}` };
}

async function readGithubFile(path, accessToken, ref = branch) {
  const file = await readJson(`${githubRepo}/contents/${path}?ref=${encodeURIComponent(ref)}`, { headers: githubHeaders(accessToken) });
  const bytes = Uint8Array.from(atob(file.content), char => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function encodeFile(data) {
  const bytes = new TextEncoder().encode(`${JSON.stringify(data, null, 2)}\n`);
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}

async function readHead(accessToken) {
  const ref = await readJson(`${githubRepo}/git/ref/heads/${branch}`, { headers: githubHeaders(accessToken) });
  return ref.object.sha;
}

async function commitChanges(accessToken, head, changes) {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { ...githubHeaders(accessToken), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `mutation PublishChanges($input: CreateCommitOnBranchInput!) {
        createCommitOnBranch(input: $input) { commit { oid } }
      }`,
      variables: { input: {
        branch: { repositoryNameWithOwner: repo, branchName: branch },
        expectedHeadOid: head,
        message: { headline: '更新 TVBox 订阅设置' },
        fileChanges: { additions: changes.map(({ path, data }) => ({ path, contents: encodeFile(data) })) },
      } },
    }),
  });
  if (!response.ok) throw new Error(`GitHub 提交失败（HTTP ${response.status}）`);
  const result = await response.json();
  if (!result.data?.createCommitOnBranch?.commit?.oid) {
    throw new Error(result.errors?.[0]?.message || 'GitHub 未返回提交结果');
  }
}

function comparableJson(data) {
  return JSON.stringify(data, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
}

function sourceChanged() {
  return Boolean(sourceBaseline && JSON.stringify(config) !== JSON.stringify(sourceBaseline));
}

function pendingChanges() {
  const sources = sourceChanged() ? { path: sourcesPath, label: '配置源', baseline: sourceBaseline, data: config } : undefined;
  return [sources, siteManagement.changes()].filter(Boolean);
}

function renderPublish() {
  const changes = pendingChanges();
  $('publish').disabled = writing || publishConflict || !changes.length;
  $('reload-published').hidden = !publishConflict;
  $('reload-published').disabled = writing;
  $('publish-summary').textContent = changes.length ? `待发布 · ${changes.map(change => change.label).join('、')}` : '';
  const message = $('publish-message');
  message.dataset.state = publishFeedback.state ?? '';
  const text = publishFeedback.text ?? '';
  if (message.textContent !== text) message.textContent = text;
}

function onDraftChange() {
  if (!publishConflict) publishFeedback = {};
  renderPublish();
}

async function publishDrafts(accessToken, changes) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const head = await readHead(accessToken);
    const files = await Promise.all(changes.map(change => readGithubFile(change.path, accessToken, head)));
    const toCommit = changes.filter((change, index) => {
      const remote = comparableJson(files[index]);
      if (remote === comparableJson(change.data)) return false;
      if (remote !== comparableJson(change.baseline)) {
        publishConflict = true;
        throw new Error(`GitHub 上的${change.label}已有更新`);
      }
      return true;
    });
    if (!toCommit.length) return;
    try {
      await commitChanges(accessToken, head, toCommit);
      return;
    } catch (error) {
      if (attempt || await readHead(accessToken) === head) throw error;
    }
  }
}

function renderManagement() {
  $('auth').disabled = writing;
  render();
  siteManagement.render();
  renderPublish();
}

async function publish() {
  const changes = pendingChanges();
  if (writing || publishConflict || !changes.length) return;
  if (!token) {
    openTokenDialog();
    return;
  }
  writing = true;
  publishFeedback = { state: 'pending', text: '发布中，正在提交到 GitHub…' };
  renderManagement();
  try {
    await publishDrafts(token, changes);
    if (sourceChanged()) sourceBaseline = config;
    if (siteManagement.changes()) siteManagement.markPublished();
    publishFeedback = { state: 'success', text: '发布成功。GitHub 上的配置已确认，订阅等待更新。' };
  } catch (error) {
    const reason = error.message === 'HTTP 404' ? 'GitHub 上的配置暂不可用，请在配置上线后重试' : error.message;
    publishFeedback = { state: 'error', text: `发布失败：${reason}。草稿已保留。` };
  } finally {
    writing = false;
    renderManagement();
  }
}

function stateOf(source) {
  if (source.enabled === false) return '已禁用';
  const status = sourceHealth(source);
  if (!status) return '待检测';
  if (status.cached) return '缓存可用';
  return status.ok ? '可用' : '失败';
}

function sourceHealth(source) {
  const status = statusById.get(source.id);
  return source.enabled === false || status?.enabled === false ? undefined : status;
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(text, action, disabled = false) {
  const node = element('button', text);
  node.type = 'button';
  node.disabled = disabled;
  node.addEventListener('click', action);
  return node;
}

function enhanceFilter(select) {
  const filter = element('div');
  filter.className = 'filter-menu';
  filter.dataset.filterFor = select.id;
  const trigger = button('', () => setOpen(menu.hidden));
  trigger.className = 'filter-trigger';
  const label = element('span');
  trigger.append(label);
  const menu = element('div');
  menu.id = `${select.id}-options`;
  menu.className = 'filter-options';
  menu.setAttribute('role', 'group');
  const name = select.getAttribute('aria-label');
  menu.setAttribute('aria-label', name);
  trigger.setAttribute('aria-controls', menu.id);
  setOpen(false);
  filter.append(trigger, menu);
  select.after(filter);
  select.hidden = true;

  function setOpen(open) {
    menu.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
  }

  function syncSelection() {
    label.textContent = select.selectedOptions[0]?.label ?? '';
    trigger.setAttribute('aria-label', `${name} · ${label.textContent}`);
    for (const option of menu.children) {
      option.setAttribute('aria-pressed', String(option.dataset.value === select.value));
    }
  }

  function syncOptions() {
    const options = Array.from(select.options, option => {
      const choice = button(option.label, () => {
        setOpen(false);
        trigger.focus({ preventScroll: true });
        if (select.value === option.value) return;
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, option.disabled);
      choice.dataset.value = option.value;
      return choice;
    });
    menu.replaceChildren(...options);
    syncSelection();
  }

  select.addEventListener('change', syncSelection);
  document.addEventListener('click', event => {
    if (!filter.contains(event.target)) setOpen(false);
  });
  filter.addEventListener('focusout', event => {
    if (event.relatedTarget && !filter.contains(event.relatedTarget)) setOpen(false);
  });
  filter.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) {
      event.preventDefault();
      setOpen(false);
      trigger.focus({ preventScroll: true });
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const options = [...menu.querySelectorAll('button:not(:disabled)')];
    if (!options.length) return;
    event.preventDefault();
    setOpen(true);
    const focused = options.indexOf(document.activeElement);
    const selected = options.findIndex(option => option.dataset.value === select.value);
    const next = {
      ArrowDown: focused < 0 ? Math.max(0, selected) : Math.min(options.length - 1, focused + 1),
      ArrowUp: focused < 0 ? Math.max(0, selected) : Math.max(0, focused - 1),
      Home: 0,
      End: options.length - 1,
    }[event.key];
    options[next].focus();
  });

  syncOptions();
  return syncOptions;
}

function sourcePinOrder(source) {
  const order = source.pin_order;
  return Number.isSafeInteger(order) && order > 0 ? order : 0;
}

function pinnedSourceIds(sources) {
  return sources.filter(sourcePinOrder)
    .sort((left, right) => sourcePinOrder(left) - sourcePinOrder(right))
    .map(source => source.id);
}

function render(revealId) {
  if (!config) return;
  const query = $('search').value.trim().toLowerCase();
  const filter = $('filter').value;
  const pins = pinnedSourceIds(config.sources);
  const pinRanks = new Map(pins.map((id, index) => [id, index]));
  const visible = config.sources.filter(source => {
    const searchable = [source.name, source.id, ...source.urls].join(' ').toLowerCase();
    const matchesFilter = filter === 'pinned' ? pinRanks.has(source.id) : filter === 'all' || stateOf(source) === filter;
    return searchable.includes(query) && matchesFilter;
  });
  const direction = latencySort === 'ascending' ? 1 : -1;
  visible.sort((left, right) => {
    const leftRank = pinRanks.get(left.id);
    const rightRank = pinRanks.get(right.id);
    if (leftRank !== undefined || rightRank !== undefined) {
      return (leftRank ?? pins.length) - (rightRank ?? pins.length);
    }
    if (latencySort === 'none') return 0;
    const leftMs = sourceHealth(left)?.request_ms;
    const rightMs = sourceHealth(right)?.request_ms;
    if (leftMs == null) return rightMs == null ? 0 : 1;
    if (rightMs == null) return -1;
    return direction * (leftMs - rightMs);
  });
  const visiblePins = visible.filter(source => pinRanks.has(source.id));
  const pinPositions = new Map(visiblePins.map((source, index) => [source.id, index]));
  $('latency-heading').setAttribute('aria-sort', visiblePins.length && latencySort !== 'none' ? 'other' : latencySort);
  $('source-count').textContent = `共 ${config.sources.length} 条 · 显示 ${visible.length} 条`;
  for (const [id, label] of [['available', '可用'], ['failed', '失败']]) {
    const badge = $(id);
    badge.hidden = !statusById.size;
    badge.textContent = `${label} ${config.sources.filter(source => stateOf(source) === label).length}`;
  }
  const focused = document.activeElement;
  const focusId = focused?.closest('tr')?.dataset.source;
  const focusAction = focused?.dataset.sourceAction;
  const rows = visible.map(source => {
    const status = sourceHealth(source);
    const row = document.createElement('tr');
    row.dataset.source = source.id;
    const name = row.insertCell();
    name.append(element('strong', source.name));
    const rank = pinRanks.get(source.id);
    if (rank !== undefined) {
      const order = element('span', `置顶 ${rank + 1}`);
      order.className = 'pin-rank';
      name.append(order);
    }
    name.append(element('small', source.id));
    const addresses = row.insertCell();
    addresses.append(element('code', source.urls[0] || '无地址'));
    addresses.append(...source.urls.slice(1).map(url => element('small', url)));
    const health = row.insertCell();
    const label = element('span', stateOf(source));
    label.dataset.state = label.textContent;
    health.append(label);
    if (status?.used_url && !status.cached) label.title = status.used_url;
    const latency = row.insertCell();
    latency.textContent = status?.request_ms != null ? `${status.request_ms} ms` : '—';
    if (status?.error) health.append(element('small', status.error));
    const actions = row.insertCell();
    const addPinAction = (action, text, handler, disabled = false) => {
      const control = button(text, handler, writing || disabled);
      control.dataset.sourceAction = action;
      control.setAttribute('aria-label', `${text} ${source.name}`);
      actions.append(control, ' ');
    };
    if (rank !== undefined && visiblePins.length > 1) {
      const position = pinPositions.get(source.id);
      const previous = visiblePins[position - 1];
      const next = visiblePins[position + 1];
      addPinAction('up', '上移', () => moveSourcePin(pins, rank, pinRanks.get(previous.id)), !previous);
      addPinAction('down', '下移', () => moveSourcePin(pins, rank, pinRanks.get(next.id)), !next);
    }
    addPinAction('pin', rank === undefined ? '置顶' : '取消置顶', () => {
      if (rank === undefined) changeSourcePins([...pins, source.id], source.id);
      else changeSourcePins(pins.filter(id => id !== source.id));
    });
    const result = element('small', '');
    result.setAttribute('role', 'status');
    actions.append(button('测试', event => probe(source, result, event.currentTarget)), ' ',
      button(source.enabled === false ? '启用' : '禁用', () => toggleSource(source), writing), ' ',
      button('编辑', () => openEditor(source), writing), ' ',
      button('删除', () => removeSource(source), writing), result);
    return row;
  });
  $('sources').replaceChildren(...rows);
  if (!visible.length) {
    const cell = $('sources').insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = '没有符合条件的源';
  }
  $('add').disabled = writing;
  if (focusAction) {
    const row = rows.find(item => item.dataset.source === focusId);
    const nextFocus = row?.querySelector(`[data-source-action="${focusAction}"]:not(:disabled)`)
      ?? row?.querySelector('[data-source-action="pin"]:not(:disabled)') ?? $('search');
    nextFocus.focus({ preventScroll: true });
  }
  if (revealId) rows.find(row => row.dataset.source === revealId)?.scrollIntoView({ block: 'nearest' });
}

async function probe(source, result, control) {
  control.disabled = true;
  result.textContent = '正在测试…';
  const errors = [];
  try {
    const localSource = localSources.find(item => item.id === source.id);
    if (location.origin === 'http://127.0.0.1:8765' && localSource
        && comparableJson({ ...localSource, enabled: undefined }) === comparableJson({ ...source, enabled: undefined })) {
      const response = await fetch(`probe?id=${encodeURIComponent(source.id)}`, { method: 'POST' });
      if (response.ok) {
        const tested = await response.json();
        const summary = tested.count == null ? '采集接口可用' : `可用 · ${tested.count} 条`;
        result.textContent = tested.error ? `检测失败 · ${tested.error}` : `${summary} · ${tested.ms} ms · ${tested.url}`;
        return;
      }
      if (response.status !== 404) throw new Error(`本地检测服务返回 HTTP ${response.status}`);
    }
    for (const url of source.urls) {
      const started = performance.now();
      try {
        const target = new URL(url);
        if (source.type === 'cms') {
          target.searchParams.set('ac', 'list');
          target.searchParams.set('pg', '1');
        }
        const data = await readJson(target, { signal: AbortSignal.timeout(6000), credentials: 'omit' });
        const entries = source.type === 'cms' ? data?.list : (data?.sites ?? data?.urls);
        if (!Array.isArray(entries) || !entries.length) throw new Error('未找到有效条目');
        result.textContent = `${entries.length} 条 · ${Math.round(performance.now() - started)} ms · ${url}`;
        return;
      } catch (error) {
        errors.push(error instanceof TypeError ? '浏览器无法读取（网络、跨域或混合内容限制）' : error.message);
      }
    }
    result.textContent = [...new Set(errors)].join('；') || '无地址可测';
  } catch (error) {
    result.textContent = `检测失败 · ${error.message}`;
  } finally {
    control.disabled = false;
  }
}

function openEditor(source) {
  editingId = source?.id;
  $('edit-title').textContent = source ? '编辑源' : '新增源';
  $('edit-message').textContent = '';
  form.elements.name.value = source?.name ?? '';
  form.elements.id.value = source?.id ?? '';
  form.elements.id.readOnly = Boolean(source);
  form.elements.urls.value = source?.urls.join('\n') ?? '';
  editor.showModal();
}

function changeSources(sources, revealId) {
  config = { ...config, sources };
  render(revealId);
  siteManagement.render();
  onDraftChange();
}

function changeSourcePins(ids, revealId) {
  const ranks = new Map(ids.map((id, index) => [id, index + 1]));
  changeSources(config.sources.map(source => {
    const rank = ranks.get(source.id) ?? 0;
    if (rank === sourcePinOrder(source)) return source;
    const updated = { ...source };
    if (rank) updated.pin_order = rank;
    else delete updated.pin_order;
    return updated;
  }), revealId);
}

function moveSourcePin(pins, rank, target) {
  const ordered = [...pins];
  [ordered[rank], ordered[target]] = [ordered[target], ordered[rank]];
  changeSourcePins(ordered);
}

function toggleSource(source) {
  const updated = { ...source, enabled: source.enabled === false };
  const baseline = sourceBaseline?.sources.find(item => item.id === source.id);
  if (updated.enabled && baseline?.enabled === undefined) delete updated.enabled;
  changeSources(config.sources.map(item => item.id === source.id ? updated : item));
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (writing) return;
  try {
    const { name, id, urls } = Object.fromEntries(new FormData(form));
    const addresses = urls.split(/\r?\n/).map(url => url.trim()).filter(Boolean);
    if (!name.trim() || !addresses.length) throw new Error('请填写名称和至少一条地址。');
    for (const url of addresses) {
      if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) throw new Error(`请输入有效的 HTTP 或 HTTPS 地址：${url}`);
    }
    const previous = config.sources.find(source => source.id === editingId);
    if (!previous && config.sources.some(source => source.id === id)) throw new Error('这个源 ID 已存在。');
    const updated = { ...previous, id, name: name.trim(), urls: addresses };
    statusById.delete(id);
    changeSources(previous ? config.sources.map(source => source.id === id ? updated : source) : [...config.sources, updated]);
    editor.close();
  } catch (error) {
    $('edit-message').textContent = error.message;
  }
});

function removeSource(source) {
  if (!confirm(`将删除「${source.name}」的操作加入草稿？`)) return;
  changeSources(config.sources.filter(item => item.id !== source.id));
}

function rememberedToken() {
  try {
    return localStorage.getItem(tokenStorageKey) ?? '';
  } catch {
    return '';
  }
}

function storeToken(value) {
  try {
    if (value) localStorage.setItem(tokenStorageKey, value);
    else localStorage.removeItem(tokenStorageKey);
    return true;
  } catch {
    return false;
  }
}

async function connectToken(value, remember, restoring = false) {
  writing = true;
  renderManagement();
  try {
    const [sources, sites] = await Promise.allSettled([
      readGithubFile(sourcesPath, value), readGithubFile(preferencesPath, value),
    ]);
    if (sources.status === 'rejected') throw sources.reason;
    if (!sourceChanged()) sourceBaseline = config = sources.value;
    if (sites.status === 'fulfilled') siteManagement.usePublished(sites.value);
    token = value;
    const stored = restoring || storeToken(remember ? token : '');
    $('auth').textContent = '管理 GitHub 令牌';
    if (!publishConflict) publishFeedback = { text: stored ? '' : '已连接 GitHub，浏览器无法保存令牌。' };
  } catch (error) {
    if (restoring && error.message === 'HTTP 401') storeToken('');
    publishFeedback = { state: 'error', text: `GitHub 读取失败（${error.message}），请检查令牌或网络。` };
  } finally {
    writing = false;
    renderManagement();
  }
}

function openTokenDialog() {
  tokenForm.elements.remember.checked = Boolean(rememberedToken());
  tokenDialog.showModal();
}

$('auth').addEventListener('click', openTokenDialog);
$('clear-token').addEventListener('click', () => {
  token = '';
  const cleared = storeToken('');
  $('auth').textContent = '设置 GitHub 令牌';
  publishFeedback = { text: cleared ? '已清除令牌。' : '无法清除浏览器保存的令牌，请清除此网站的数据。' };
  tokenForm.reset();
  tokenDialog.close();
  renderPublish();
});
tokenForm.addEventListener('submit', event => {
  event.preventDefault();
  const value = tokenForm.elements.token.value.trim();
  if (!value) {
    tokenForm.elements.token.value = '';
    tokenForm.elements.token.reportValidity();
    return;
  }
  const remember = tokenForm.elements.remember.checked;
  tokenForm.reset();
  tokenDialog.close();
  void connectToken(value, remember);
});
$('publish').addEventListener('click', publish);
$('reload-published').addEventListener('click', async () => {
  if (!token) {
    openTokenDialog();
    return;
  }
  writing = true;
  renderManagement();
  try {
    const head = await readHead(token);
    const [sources, sites] = await Promise.all([
      readGithubFile(sourcesPath, token, head), readGithubFile(preferencesPath, token, head),
    ]);
    siteManagement.usePublished(sites, true);
    sourceBaseline = config = sources;
    publishConflict = false;
    publishFeedback = { text: '已读取 GitHub 上的配置。' };
  } catch (error) {
    publishFeedback = { state: 'error', text: `GitHub 读取失败（${error.message}）。草稿已保留。` };
  } finally {
    writing = false;
    renderManagement();
  }
});
window.addEventListener('beforeunload', event => {
  if (!pendingChanges().length) return;
  event.preventDefault();
  event.returnValue = true;
});
for (const control of document.querySelectorAll('[data-close]')) {
  control.addEventListener('click', () => $(control.dataset.close).close());
}

function selectAddress(field) {
  field.focus({ preventScroll: true });
  field.select();
  field.setSelectionRange(0, field.value.length);
}

async function copySubscriptionAddress(url) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
    // The host browser can reject Async Clipboard while still allowing selection-based copying.
  }

  if (typeof document.execCommand !== 'function') return false;
  const previousFocus = document.activeElement;
  const field = element('textarea');
  field.className = 'clipboard-buffer';
  field.value = url;
  field.readOnly = true;
  field.tabIndex = -1;
  document.body.append(field);
  try {
    selectAddress(field);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

const copyDialog = $('copy-dialog');
const copyAddress = $('copy-address');
let copyTrigger;
let copyFeedback;
let copyingSubscription = false;
$('select-copy-address').addEventListener('click', () => selectAddress(copyAddress));
copyDialog.addEventListener('close', () => copyTrigger?.focus({ preventScroll: true }));

function subscriptionCacheExpiry(headers, requestedAt, receivedAt) {
  const directives = new Map((headers.get('Cache-Control') ?? '').toLowerCase().split(',').map(directive => {
    const [name, value] = directive.split('=').map(part => part.trim());
    return [name, value];
  }));
  if (directives.has('no-cache') || directives.has('no-store')) return receivedAt;

  const maxAge = directives.get('s-maxage') ?? directives.get('max-age');
  const age = headers.get('Age');
  const date = Date.parse(headers.get('Date'));
  if (/^\d+$/.test(maxAge) && /^\d+$/.test(age)) {
    const apparentAge = Number.isFinite(date) ? receivedAt - date : 0;
    const currentAge = Math.max(apparentAge, Number(age) * 1000 + receivedAt - requestedAt);
    return receivedAt + Number(maxAge) * 1000 - currentAge;
  }
  return Date.parse(headers.get('Expires'));
}

async function readSubscriptionRoute(url, options) {
  const requestedAt = Date.now();
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const expiresAt = subscriptionCacheExpiry(response.headers, requestedAt, Date.now());
  const data = await response.json().catch(() => undefined);
  return { data, expiresAt };
}

async function checkSubscriptionCache(url, path, listField) {
  const referenceUrl = `${githubRepo}/contents/${path}?ref=${branch}&check=${crypto.randomUUID()}`;
  const options = { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) };
  const [route, reference] = await Promise.allSettled([
    readSubscriptionRoute(url, options),
    readJson(referenceUrl, { ...options, headers: { Accept: 'application/vnd.github.raw+json' } }),
  ]);
  const { data, expiresAt } = route.value ?? {};
  if (!Array.isArray(data?.[listField]) || !Array.isArray(reference.value?.[listField])) {
    return { text: '暂无法确认版本，请稍后重试。', expiresAt };
  }
  const matches = comparableJson(data) === comparableJson(reference.value);
  return {
    state: matches ? 'current' : 'different',
    text: matches ? '已同步，与 GitHub 当前生成版一致。' : '版本不一致，请稍后重查。',
    expiresAt,
  };
}

for (const [label, filename, listField, accelerated] of [
  ['多仓聚合', '多仓订阅.json', 'urls', false],
  ['单仓聚合', '单仓聚合.json', 'sites', false],
  ['多仓 · 加速', '多仓订阅.json', 'urls', true],
  ['单仓 · 加速', '单仓聚合.json', 'sites', true],
]) {
  const path = `output/${encodeURIComponent(filename)}`;
  const url = `${accelerated ? 'https://gh-proxy.org/' : ''}${raw}/${path}`;
  const row = element('div', '');
  row.className = 'subscription-row';
  const badge = element('span', label);
  badge.className = accelerated ? 'route accelerated' : 'route';
  const address = element('code', url);
  address.title = url;
  const feedback = element('p');
  feedback.className = 'subscription-feedback';
  feedback.setAttribute('role', 'status');
  const copy = button('复制', async () => {
    if (copyingSubscription) return;
    copyingSubscription = true;
    if (copyFeedback) copyFeedback.textContent = '';
    copyFeedback = feedback;
    feedback.dataset.copied = 'false';
    feedback.textContent = '正在复制…';
    const copied = await copySubscriptionAddress(url);
    copyingSubscription = false;
    feedback.dataset.copied = String(copied);
    feedback.textContent = copied ? '已复制订阅地址。' : '自动复制未成功，请手动复制。';
    if (copied) return;

    copyTrigger = copy;
    $('copy-label').textContent = `${label}订阅地址`;
    copyAddress.value = url;
    if (!copyDialog.open) copyDialog.showModal();
    selectAddress(copyAddress);
  });
  copy.setAttribute('aria-label', `复制${label}`);
  const actions = element('div');
  actions.className = 'subscription-actions';
  const cacheStatus = element('p');
  cacheStatus.className = 'subscription-feedback';
  cacheStatus.hidden = true;
  const cacheMessage = element('span');
  cacheMessage.setAttribute('role', 'status');
  const cacheTime = element('span');
  cacheStatus.append(cacheMessage, cacheTime);
  let countdown;
  const check = button('检查缓存', async () => {
    check.disabled = true;
    window.clearInterval(countdown);
    cacheStatus.hidden = false;
    cacheStatus.dataset.cache = '';
    cacheMessage.textContent = '正在检查…';
    cacheTime.textContent = '';
    try {
      const result = await checkSubscriptionCache(url, path, listField);
      cacheStatus.dataset.cache = result.state ?? '';
      cacheMessage.textContent = result.text;
      if (!Number.isFinite(result.expiresAt)) {
        cacheTime.textContent = ' 暂无法确定缓存剩余时间。';
        return;
      }
      const showRemaining = () => {
        const seconds = Math.ceil((result.expiresAt - Date.now()) / 1000);
        if (seconds <= 0) {
          cacheTime.textContent = ' 缓存预计已到期，可重新检查。';
          window.clearInterval(countdown);
          return;
        }
        const minutes = Math.floor(seconds / 60);
        const remaining = minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
        cacheTime.textContent = ` 缓存预计还剩 ${remaining}。`;
      };
      countdown = window.setInterval(showRemaining, 1000);
      showRemaining();
    } catch {
      cacheMessage.textContent = '暂无法检测，请稍后重试。';
    } finally {
      check.disabled = false;
    }
  });
  check.setAttribute('aria-label', `检查缓存 · ${label}`);
  actions.append(check, copy);
  row.append(badge, address, actions, feedback, cacheStatus);
  $('subscriptions').append(row);
}
$('search').addEventListener('input', () => render());
enhanceFilter($('filter'));
$('filter').addEventListener('change', () => render());
const latencySortButtons = document.querySelectorAll('[data-latency-sort]');
for (const control of latencySortButtons) {
  control.addEventListener('click', () => {
    const descending = latencySort === 'ascending';
    latencySort = descending ? 'descending' : 'ascending';
    for (const sortButton of latencySortButtons) {
      sortButton.textContent = descending ? '延迟 ↓' : '延迟 ↑';
      sortButton.setAttribute('aria-label', descending ? '延迟降序，点击切换升序' : '延迟升序，点击切换降序');
    }
    render();
  });
}
$('add').addEventListener('click', () => openEditor());

function showUpdated(timestamp) {
  const badge = $('updated');
  const absolute = `${timestamp}（北京时间）`;
  const instant = Date.parse(`${timestamp.replace(' ', 'T')}+08:00`);
  const refresh = () => {
    const minutes = Math.floor((Date.now() - instant) / 60000);
    let label = absolute;
    if (minutes >= 0 && minutes < 1440) {
      label = minutes === 0 ? '刚刚' : minutes < 60 ? `${minutes} 分钟前` : `${Math.floor(minutes / 60)} 小时前`;
    }
    badge.textContent = `上次更新 ${label}`;
  };
  badge.title = absolute;
  refresh();
  window.setInterval(refresh, 60000);
}

async function start() {
  const [sources, status] = await Promise.allSettled([
    readJson('../config/sources.json'), readJson('../output/status.json'),
  ]);
  if (status.status === 'fulfilled') {
    for (const entry of status.value.sources) statusById.set(entry.id, entry);
    showUpdated(status.value.updated_at);
  } else {
    $('updated').textContent = '暂时无法读取更新状态';
  }
  if (sources.status === 'fulfilled') {
    localSources = sources.value.sources;
    if (!config) sourceBaseline = config = sources.value;
    render();
  } else if (!config) {
    $('message').textContent = '无法读取配置源，请刷新后重试。';
  }
  siteManagement.render();
}

const siteManagement = initSiteManagement({
  readJson, element, button, enhanceFilter,
  getSources: () => config?.sources ?? [],
  pinnedSourceIds,
  isWriting: () => writing,
  onDraftChange,
});
start();
const savedToken = rememberedToken();
if (savedToken) void connectToken(savedToken, true, true);
