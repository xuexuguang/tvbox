const preferencesPath = 'config/site_preferences.json';
const pageSize = 50;
const emptyPreferences = () => ({ hidden: [], pinned: [] });
const identity = ({ source, warehouse, key }) => JSON.stringify([source, warehouse ?? null, key]);

function readPreferences(data) {
  const invalid = () => new Error('站点设置格式有误');
  const sections = ['hidden', 'pinned', 'global_hidden'];
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).some(key => !sections.includes(key))) throw invalid();
  const preferences = emptyPreferences();
  if (Object.hasOwn(data, 'global_hidden')) {
    const rules = data.global_hidden;
    if (!Array.isArray(rules)) throw invalid();
    for (const rule of rules) {
      if (!rule || Object.hasOwn(rule, 'key') === Object.hasOwn(rule, 'name')
          || Object.entries(rule).some(([field, value]) =>
            !['key', 'name', 'note', 'category'].includes(field) || typeof value !== 'string')) throw invalid();
    }
    preferences.global_hidden = rules;
  }
  for (const section of ['hidden', 'pinned']) {
    const entries = Object.hasOwn(data, section) ? data[section] : [];
    if (!Array.isArray(entries)) throw invalid();
    const unique = new Map();
    for (const entry of entries) {
      if (!entry || !Object.hasOwn(entry, 'source') || !Object.hasOwn(entry, 'key')
          || Object.entries(entry).some(([field, value]) => !['source', 'key', 'warehouse'].includes(field)
            || typeof value !== 'string' || !value.trim())) throw invalid();
      const { source, key, warehouse } = entry;
      const reference = warehouse === undefined ? { source, key } : { source, key, warehouse };
      unique.set(identity(reference), reference);
    }
    preferences[section] = [...unique.values()];
  }
  return preferences;
}

export function initSiteManagement({ readJson, readGithubFile, writeGithubFile, element, button, getSources }) {
  const $ = id => document.getElementById(id);
  const sourceTab = $('sources-tab');
  const siteTab = $('sites-tab');
  const sourcePanel = $('sources-panel');
  const sitePanel = $('sites-panel');
  const search = $('site-search');
  const sourceFilter = $('site-source');
  const stateFilter = $('site-filter');
  const saveButton = $('site-save');
  const reloadButton = $('site-reload');
  const moreButton = $('site-more');
  const rows = $('site-rows');

  let catalog;
  let catalogError = '';
  let preferencesError = '';
  let draft = emptyPreferences();
  let baseline;
  let session;
  let visibleCount = pageSize;

  function hasChanges() {
    return Boolean(baseline && JSON.stringify(draft) !== JSON.stringify(baseline));
  }

  function render(revealId) {
    if (sitePanel.hidden) return;
    const canEdit = Boolean(catalog && baseline && !session?.busy);
    const dirty = hasChanges();
    saveButton.disabled = !canEdit || !session?.sha || session.conflict || !dirty;
    reloadButton.hidden = !session?.retry;
    reloadButton.disabled = Boolean(session?.busy);
    reloadButton.textContent = session?.conflict && dirty ? '重新读取并放弃草稿' : '重新读取 GitHub';
    $('site-update-log').hidden = !session?.pending;
    const connectionMessage = session?.message || (!session && '可以先调整，连接 GitHub 后保存。');
    $('site-message').textContent = catalogError || (!baseline && preferencesError)
      || [dirty && '有未保存的站点调整。', connectionMessage].filter(Boolean).join(' ');

    const pinned = new Map(draft.pinned.map((site, index) => [identity(site), index]));
    const hidden = new Set(draft.hidden.map(identity));
    const sites = new Map(catalog);
    for (const site of [...draft.hidden, ...draft.pinned]) {
      if (!sites.has(identity(site))) sites.set(identity(site), { ...site, name: site.key, missing: true });
    }
    const sourceNames = new Map(getSources().map(source => [source.id, source.name]));
    const sourceIds = [...new Set([...sites.values()].map(site => site.source))];
    const selectedSource = sourceFilter.value;
    sourceFilter.replaceChildren(new Option('全部来源', ''), ...sourceIds.map(id => new Option(sourceNames.get(id) ?? id, id)));
    sourceFilter.value = sourceIds.includes(selectedSource) ? selectedSource : '';

    const state = stateFilter.value;
    const query = search.value.trim().toLowerCase();
    const matching = [];
    const matchingPins = [];
    for (const [id, site] of sites) {
      if (sourceFilter.value && sourceFilter.value !== site.source) continue;
      if (query && !`${site.name} ${site.key}`.toLowerCase().includes(query)) continue;
      const blocked = hidden.has(id) || site.rule_filtered;
      const subscribed = !blocked && !site.missing;
      const rank = pinned.get(id);
      if (state === 'hidden' && !blocked) continue;
      if (state === 'pinned' && rank === undefined) continue;
      if (state === 'visible' && !subscribed) continue;
      if (rank !== undefined && (state === 'pinned' || subscribed)) matchingPins.push([id, site]);
      else matching.push([id, site]);
    }
    matchingPins.sort(([left], [right]) => pinned.get(left) - pinned.get(right));
    const pinPositions = new Map(matchingPins.map(([id], index) => [id, index]));
    const visible = [...matchingPins, ...matching];
    $('site-count').textContent = catalog ? `共 ${sites.size} 个 · 匹配 ${visible.length} 个` : '';
    moreButton.hidden = visible.length <= visibleCount;

    const focused = document.activeElement;
    const focusId = focused?.closest('tr')?.dataset.site;
    const focusAction = focused?.dataset.siteAction;
    const nextRows = visible.slice(0, visibleCount).map(([id, site]) => {
      const row = element('tr');
      row.dataset.site = id;
      const name = element('td');
      name.append(element('strong', site.name));
      if (site.key !== site.name) {
        const key = element('small', site.key);
        key.className = 'site-key';
        name.append(key);
      }
      const source = element('td', sourceNames.get(site.source) ?? site.source);
      if (site.warehouse_name) source.append(element('small', site.warehouse_name));
      const rank = pinned.get(id);
      const isHidden = hidden.has(id);
      const status = element('td');
      const label = element('span', site.rule_filtered ? '规则过滤' : isHidden ? '已隐藏' : site.missing ? '本次未收录' : '订阅中');
      label.className = site.rule_filtered || isHidden || site.missing ? 'site-state muted' : 'site-state';
      status.append(label);
      if (rank !== undefined) {
        const order = element('span', `置顶 ${rank + 1}`);
        order.className = 'site-rank';
        status.append(order);
      }

      const actions = element('td');
      const addAction = (action, text, handler, disabled = false) => {
        const control = button(text, handler, !canEdit || disabled);
        control.dataset.siteAction = action;
        control.setAttribute('aria-label', `${text} ${site.name}`);
        actions.append(control);
      };
      const reference = { source: site.source, key: site.key };
      if (site.warehouse) reference.warehouse = site.warehouse;
      const position = pinPositions.get(id);
      if (position !== undefined && matchingPins.length > 1) {
        const previous = matchingPins[position - 1];
        const next = matchingPins[position + 1];
        addAction('up', '上移', () => movePin(rank, pinned.get(previous[0])), !previous);
        addAction('down', '下移', () => movePin(rank, pinned.get(next[0])), !next);
      }
      if (rank !== undefined || (!site.rule_filtered && !isHidden && !site.missing)) {
        addAction('pin', rank === undefined ? '置顶' : '取消置顶', () => changePreference('pinned', reference));
      }
      if (isHidden || (!site.rule_filtered && !site.missing)) {
        addAction('hide', isHidden ? '恢复' : '从订阅隐藏', () => changePreference('hidden', reference));
      }
      row.append(name, source, status, actions);
      return row;
    });
    rows.replaceChildren(...nextRows);
    if (!nextRows.length) {
      const cell = rows.insertRow().insertCell();
      cell.colSpan = 4;
      cell.textContent = catalog ? '没有匹配的站点。' : catalogError ? '站点清单暂不可用。' : '正在读取站点清单…';
    }
    if (focusAction) {
      const nextRow = nextRows.find(row => row.dataset.site === focusId);
      const next = nextRow?.querySelector(`[data-site-action="${focusAction}"]:not(:disabled)`)
        ?? nextRow?.querySelector('button:not(:disabled)') ?? search;
      next.focus({ preventScroll: true });
    }
    if (revealId) nextRows.find(row => row.dataset.site === revealId)?.scrollIntoView({ block: 'nearest' });
  }

  function updateDraft(next, revealId) {
    draft = next;
    if (session && !session.retry) session.message = '';
    render(revealId);
  }

  function changePreference(section, reference) {
    const id = identity(reference);
    const exists = draft[section].some(site => identity(site) === id);
    const entries = exists ? draft[section].filter(site => identity(site) !== id) : [...draft[section], reference];
    const revealId = section === 'pinned' && !exists ? id : undefined;
    updateDraft({ ...draft, [section]: entries }, revealId);
  }

  function movePin(index, target) {
    const pinned = [...draft.pinned];
    [pinned[index], pinned[target]] = [pinned[target], pinned[index]];
    updateDraft({ ...draft, pinned });
  }

  async function loadRemote(current, discardDraft = false) {
    current.busy = true;
    current.message = '正在读取 GitHub 上的站点设置…';
    render();
    try {
      const file = await readGithubFile(preferencesPath, current.token);
      if (session !== current) return;
      const remote = readPreferences(file.data);
      const dirty = hasChanges();
      if (dirty && !discardDraft && JSON.stringify(remote) !== JSON.stringify(baseline)) {
        current.conflict = current.retry = true;
        current.message = 'GitHub 站点设置已有更新。可以继续查看草稿，重新读取会放弃本页调整。';
        return;
      }
      baseline = remote;
      if (!dirty || discardDraft) draft = remote;
      current.sha = file.sha;
      current.retry = current.conflict = false;
      current.message = '';
    } catch (error) {
      current.sha = undefined;
      current.retry = true;
      current.message = error.message === 'HTTP 404'
        ? 'GitHub 上的站点设置待发布。可以先在当前页面调整，发布后重新读取即可保存。'
        : `无法读取 GitHub 上的站点设置（${error.message}）。`;
    } finally {
      current.busy = false;
      render();
    }
  }

  async function loadCatalog() {
    try {
      const data = await readJson('../output/_sites.json');
      catalog = new Map();
      for (const site of data.sites) {
        const id = identity(site);
        const previous = catalog.get(id);
        if (!previous || (previous.rule_filtered && !site.rule_filtered)) catalog.set(id, site);
      }
    } catch {
      catalog = undefined;
      catalogError = '无法读取站点清单，请在订阅生成后刷新页面。';
    }
    try {
      const data = await readJson(`../${preferencesPath}`);
      if (!baseline) baseline = draft = readPreferences(data);
    } catch {
      preferencesError = '无法读取已发布的站点设置，连接 GitHub 后可重试。';
    }
    render();
  }

  function selectTab(tab) {
    const showSites = tab === siteTab;
    for (const control of [sourceTab, siteTab]) {
      control.setAttribute('aria-selected', String(control === tab));
      control.tabIndex = control === tab ? 0 : -1;
    }
    sourcePanel.hidden = showSites;
    sitePanel.hidden = !showSites;
    if (showSites) render();
  }

  for (const tab of [sourceTab, siteTab]) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', event => {
      const other = tab === sourceTab ? siteTab : sourceTab;
      const next = { ArrowLeft: other, ArrowRight: other, Home: sourceTab, End: siteTab }[event.key];
      if (!next) return;
      event.preventDefault();
      selectTab(next);
      next.focus();
    });
  }
  const resetList = () => { visibleCount = pageSize; render(); };
  search.addEventListener('input', resetList);
  sourceFilter.addEventListener('change', resetList);
  stateFilter.addEventListener('change', resetList);
  moreButton.addEventListener('click', () => { visibleCount += pageSize; render(); });
  reloadButton.addEventListener('click', () => { if (session) void loadRemote(session, session.conflict); });
  saveButton.addEventListener('click', async () => {
    const current = session;
    if (!current?.sha || current.busy || current.conflict || !hasChanges()) return;
    current.busy = true;
    current.message = '正在保存站点设置…';
    render();
    try {
      current.sha = await writeGithubFile(preferencesPath, current.token, current.sha, draft, '更新 TVBox 站点设置');
      if (session !== current) return;
      baseline = draft;
      current.pending = true;
      current.message = '已保存，待发布。';
    } catch (error) {
      if (error.status === 409) {
        current.conflict = current.retry = true;
        current.message = '站点设置已被其他人修改，草稿已保留。请核对后重新读取。';
      } else {
        current.message = error.message;
      }
    } finally {
      current.busy = false;
      render();
    }
  });

  void loadCatalog();
  return {
    render,
    setToken(token) {
      if (session?.token === token) return;
      session = token ? { token } : undefined;
      if (session) void loadRemote(session);
      else render();
    },
  };
}
