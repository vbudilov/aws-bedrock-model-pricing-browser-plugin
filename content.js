/* global BedrockPricing */
(() => {
  'use strict';

  const P = self.BedrockPricing;
  const PRICING_PAGE = 'https://aws.amazon.com/bedrock/pricing/';

  const TYPE_LABELS = {
    input: 'Input',
    output: 'Output',
    cacheRead: 'Cache read',
    cacheWrite: 'Cache write',
    cacheWrite30m: 'Cache write (30m TTL)',
    cacheWrite1h: 'Cache write (1h TTL)',
    inputImage: 'Image input',
    inputAudio: 'Speech / audio input',
    inputVideo: 'Video input',
    outputImage: 'Image output',
    outputAudio: 'Speech / audio output',
  };
  const TIER_LABELS = {
    standard: 'Standard',
    flex: 'Flex',
    priority: 'Priority',
    batch: 'Batch',
    ultrafast: 'Ultrafast',
    latencyOptimized: 'Latency optimized',
  };
  const SCOPE_LABELS = { regional: 'In-region', global: 'Global cross-region', geo: 'Geo cross-region' };
  const SCOPE_SHORT = { regional: 'in-region', global: 'global', geo: 'geo' };

  const state = { region: null, table: null, loading: null, error: null, scope: null };

  function currentRegion() {
    const fromQuery = new URLSearchParams(location.search).get('region');
    if (fromQuery) return fromQuery;
    const fromHost = location.hostname.match(/^([a-z]{2}(?:-gov)?-[a-z]+-\d)\./);
    return fromHost ? fromHost[1] : 'us-east-1';
  }

  function onBedrockPage() {
    return /\/bedrock/.test(location.pathname);
  }

  function ensurePrices(force) {
    const region = currentRegion();
    if (!force && state.region === region && (state.table || state.loading || state.error)) return;
    state.region = region;
    state.table = null;
    state.error = null;
    state.loading = true;
    chrome.runtime.sendMessage({ type: 'getPrices', region, force: !!force }, (resp) => {
      if (state.region !== region) return; // region changed while loading
      state.loading = null;
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        state.error = (chrome.runtime.lastError && chrome.runtime.lastError.message) || (resp && resp.error) || 'unknown error';
        console.warn('[bedrock-pricing] failed to load prices:', state.error);
      } else {
        state.table = resp.data;
      }
      clearInjected();
      schedule();
    });
  }

  // ---------- DOM helpers ----------

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function isOurs(node) {
    return !!(node && node.closest && node.closest('.bpx-root'));
  }

  function textLeaves(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(parent.tagName)) return NodeFilter.FILTER_REJECT;
        const t = node.nodeValue.trim();
        if (t.length < 2 || t.length > 120) return NodeFilter.FILTER_SKIP;
        if (isOurs(parent)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (walker.nextNode()) out.push({ text: walker.currentNode.nodeValue.trim(), el: walker.currentNode.parentElement });
    return out;
  }

  function nativeText(node) {
    let text = node.textContent || '';
    node.querySelectorAll('.bpx-root').forEach((n) => {
      text = text.replace(n.textContent, '');
    });
    return text;
  }

  function countMatches(text, re) {
    return (text.match(re) || []).length;
  }

  // Grid card spec line, e.g. "1M context", "256K context", "1.05M context".
  // Not every card has "max output" (Pegasus, Nova Sonic), so cards are found by this.
  const CARD_SPEC_RE = /\d(?:\.\d+)?\s*[KM]\s*context(?!\s*window)/gi;

  function clearInjected() {
    document.querySelectorAll('.bpx-root').forEach((n) => n.remove());
  }

  // ---------- Model detail panel ----------

  function findPanels(leaves) {
    const panels = [];
    for (const leaf of leaves) {
      if (leaf.text.includes(' ') || !P.looksLikeModelId(leaf.text)) continue;
      let root = leaf.el;
      for (let i = 0; i < 10 && root; i++) {
        root = root.parentElement;
        if (root && /context window/i.test(root.textContent)) break;
      }
      if (!root || !/context window/i.test(root.textContent)) continue;
      if (countMatches(root.textContent, CARD_SPEC_RE) > 1) continue; // matched the whole grid, not a panel
      if (panels.some((p) => p.root === root)) continue;
      panels.push({ root, idEl: leaf.el, id: leaf.text });
    }
    return panels;
  }

  function directChild(root, node) {
    while (node && node.parentElement !== root) node = node.parentElement;
    return node;
  }

  function decoratePanel(panel, table) {
    const { root, idEl, id } = panel;
    const idChild = directChild(root, idEl);
    const ctxChild = Array.from(root.children).find(
      (c) => c !== idChild && !isOurs(c) && /context window/i.test(c.textContent),
    );

    let model = P.findById(table, id);
    if (!model) {
      for (const leaf of textLeaves(root)) {
        model = P.findByName(table, leaf.text);
        if (model) break;
      }
    }

    const key = `${P.normalizeId(id)}|${model ? model.name : ''}|${state.scope || ''}|${table.region}`;
    const existing = root.querySelector(':scope > .bpx-detail');
    if (existing && existing.dataset.bpxKey === key) return;
    if (existing) existing.remove();

    const detail = model ? buildDetail(model, table) : buildMissing(id, table);
    detail.dataset.bpxKey = key;
    if (ctxChild) root.insertBefore(detail, ctxChild);
    else if (idChild) idChild.after(detail);
    else root.appendChild(detail);
  }

  function buildMissing(id, table) {
    const box = el('div', 'bpx-root bpx-detail');
    box.appendChild(el('div', 'bpx-detail-title', 'Pricing'));
    box.appendChild(
      el(
        'p',
        'bpx-muted',
        `No on-demand price for ${id} in ${table.region} is listed in the AWS Price List API yet. ` +
          'New models can take a few days to appear there.',
      ),
    );
    box.appendChild(buildFooter(table));
    return box;
  }

  function buildDetail(model, table) {
    const box = el('div', 'bpx-root bpx-detail');
    const head = el('div', 'bpx-detail-head');
    head.appendChild(el('div', 'bpx-detail-title', 'Pricing'));
    head.appendChild(el('div', 'bpx-muted', `On-demand · USD per 1M tokens · ${table.region}`));
    box.appendChild(head);

    const scopes = ['regional', 'global', 'geo'].filter((s) => model.rows.some((r) => r.scope === s));
    const scope = scopes.includes(state.scope) ? state.scope : scopes[0];

    if (scopes.length > 1) {
      const tabs = el('div', 'bpx-tabs');
      for (const s of scopes) {
        const btn = el('button', 'bpx-tab' + (s === scope ? ' bpx-tab-active' : ''), SCOPE_LABELS[s]);
        btn.type = 'button';
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          state.scope = s;
          const fresh = buildDetail(model, table);
          fresh.dataset.bpxKey = box.dataset.bpxKey.replace(/\|[^|]*\|([^|]*)$/, `|${s}|$1`);
          box.replaceWith(fresh);
        });
        tabs.appendChild(btn);
      }
      box.appendChild(tabs);
    } else if (scope) {
      box.appendChild(el('div', 'bpx-muted bpx-scope-note', SCOPE_LABELS[scope]));
    }

    if (scope) {
      for (const longContext of [false, true]) {
        const rows = model.rows.filter((r) => r.scope === scope && r.longContext === longContext);
        if (!rows.length) continue;
        if (longContext) box.appendChild(el('div', 'bpx-subtitle', 'Long context requests'));
        box.appendChild(buildTable(rows));
      }
    } else {
      box.appendChild(el('p', 'bpx-muted', 'No per-token prices listed for this model.'));
    }

    if (model.other.length) {
      const details = el('details', 'bpx-other');
      details.appendChild(el('summary', null, `Other charges (${model.other.length})`));
      const list = el('table', 'bpx-table');
      const tbody = el('tbody');
      for (const o of model.other) {
        const tr = el('tr');
        tr.appendChild(el('td', null, o.label));
        tr.appendChild(el('td', 'bpx-num', `${P.formatUsd(o.price)} / ${o.unit}`));
        tbody.appendChild(tr);
      }
      list.appendChild(tbody);
      details.appendChild(list);
      box.appendChild(details);
    }

    box.appendChild(buildFooter(table));
    return box;
  }

  function buildTable(rows) {
    const tiers = Object.keys(TIER_LABELS).filter((t) => rows.some((r) => r.tier === t));
    const types = Object.keys(TYPE_LABELS).filter((t) => rows.some((r) => r.type === t));

    const tableEl = el('table', 'bpx-table');
    const thead = el('thead');
    const hr = el('tr');
    hr.appendChild(el('th', null, ''));
    for (const t of tiers) hr.appendChild(el('th', 'bpx-num', TIER_LABELS[t]));
    thead.appendChild(hr);
    tableEl.appendChild(thead);

    const tbody = el('tbody');
    for (const type of types) {
      const tr = el('tr');
      tr.appendChild(el('td', null, TYPE_LABELS[type]));
      for (const tier of tiers) {
        const r = rows.find((x) => x.type === type && x.tier === tier);
        tr.appendChild(el('td', 'bpx-num', r ? P.formatUsd(r.price) : '—'));
      }
      tbody.appendChild(tr);
    }
    tableEl.appendChild(tbody);
    return tableEl;
  }

  function buildFooter(table) {
    const foot = el('div', 'bpx-footer bpx-muted');
    const published = table.publicationDate ? new Date(table.publicationDate).toLocaleDateString() : 'unknown date';
    foot.appendChild(document.createTextNode(`AWS Price List, published ${published}. `));
    const link = el('a', null, 'Bedrock pricing');
    link.href = PRICING_PAGE;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    foot.appendChild(link);
    foot.appendChild(document.createTextNode(' · '));
    const refresh = el('a', null, 'Refresh');
    refresh.href = '#';
    refresh.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      ensurePrices(true);
    });
    foot.appendChild(refresh);
    return foot;
  }

  // ---------- Grid cards ----------

  function modelFromCard(card, table) {
    for (const leaf of textLeaves(card)) {
      const m = P.findByName(table, leaf.text);
      if (m) return m;
    }
    for (const a of card.querySelectorAll('a[href]')) {
      let href = a.getAttribute('href') || '';
      try {
        href = decodeURIComponent(href);
      } catch (_) {
        /* keep raw */
      }
      for (const candidate of href.match(/[a-z][a-z0-9-]*\.[a-z0-9][a-z0-9.\-:]*/g) || []) {
        const m = P.findById(table, candidate);
        if (m) return m;
      }
    }
    return null;
  }

  function buildBadge(model) {
    const badge = el('div', 'bpx-root bpx-badge');
    const head = model && P.headlinePrice(model);
    if (!head) {
      badge.classList.add('bpx-muted');
      badge.textContent = 'No public price listed';
      badge.title = 'This model is not in the AWS Price List API for this region yet.';
      return badge;
    }
    if (head.other) {
      badge.appendChild(el('span', 'bpx-price', P.formatUsd(head.other.price)));
      badge.appendChild(el('span', 'bpx-unit', ` / ${head.other.unit}`));
      badge.title = head.other.label;
      return badge;
    }
    if (head.input != null && head.output != null) {
      badge.appendChild(el('span', 'bpx-price', `${P.formatUsd(head.input)} / ${P.formatUsd(head.output)}`));
      badge.appendChild(el('span', 'bpx-unit', ' per 1M tokens'));
    } else {
      // e.g. Pegasus: output tokens plus per-second video input (shown in the detail panel).
      const side = head.input != null ? 'input' : 'output';
      badge.appendChild(el('span', 'bpx-price', P.formatUsd(head[side])));
      badge.appendChild(el('span', 'bpx-unit', ` per 1M ${side} tokens`));
    }
    badge.appendChild(el('span', 'bpx-tag', SCOPE_SHORT[head.scope]));
    badge.title = `Input / output, standard tier, ${SCOPE_LABELS[head.scope].toLowerCase()}. Open the model for full pricing.`;
    return badge;
  }

  function decorateCards(leaves, panels, table) {
    const inPanel = (node) => panels.some((p) => p.root.contains(node));
    const seenCards = new Set();

    for (const leaf of leaves) {
      if (!/context/i.test(leaf.text) || /context window/i.test(leaf.text) || inPanel(leaf.el)) continue;

      // Spec row: "1M context | 64K max output" (or just "256K context").
      let row = leaf.el;
      for (let i = 0; i < 4 && row && countMatches(row.textContent, CARD_SPEC_RE) === 0; i++) row = row.parentElement;
      if (!row || countMatches(row.textContent, CARD_SPEC_RE) !== 1) continue;

      // Card: largest ancestor that still has exactly one spec row.
      let card = row;
      for (let i = 0; i < 6; i++) {
        const parent = card.parentElement;
        if (!parent || parent === document.body) break;
        const t = parent.textContent;
        if (countMatches(t, CARD_SPEC_RE) !== 1 || /context window/i.test(t)) break;
        card = parent;
      }
      if (seenCards.has(card)) continue;
      seenCards.add(card);

      if (/per 1M tokens/i.test(nativeText(card))) {
        // Console already shows a price; drop any badge we added before it rendered.
        card.querySelectorAll('.bpx-badge').forEach((n) => n.remove());
        continue;
      }

      const model = modelFromCard(card, table);
      const key = `${model ? model.name : 'none'}|${table.region}`;
      const next = row.nextElementSibling;
      if (next && next.classList.contains('bpx-badge') && next.dataset.bpxKey === key) continue;
      card.querySelectorAll('.bpx-badge').forEach((n) => n.remove());

      const badge = buildBadge(model);
      badge.dataset.bpxKey = key;
      row.after(badge);
    }
  }

  // List view: add an inline price after the model name in table rows.
  function decorateRows(leaves, table) {
    for (const leaf of leaves) {
      const tr = leaf.el.closest('tr, [role="row"]');
      if (!tr || tr.closest('thead') || tr.querySelector('.bpx-badge')) continue;
      if (countMatches(tr.textContent, CARD_SPEC_RE)) continue; // grid card, handled by decorateCards
      const model = P.findByName(table, leaf.text);
      if (!model || /per 1M tokens/i.test(nativeText(tr))) continue;
      const badge = buildBadge(model);
      badge.classList.add('bpx-inline');
      badge.dataset.bpxKey = `${model.name}|${table.region}`;
      leaf.el.after(badge);
    }
  }

  // ---------- Main loop ----------

  let timer = null;
  const observer = new MutationObserver(() => schedule());

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  }

  function run() {
    if (!onBedrockPage()) return;
    if (state.region !== currentRegion()) {
      clearInjected();
      ensurePrices(false);
      return;
    }
    const table = state.table;
    if (!table) return;

    observer.disconnect();
    try {
      const leaves = textLeaves(document.body);
      const panels = findPanels(leaves);
      panels.forEach((p) => decoratePanel(p, table));
      decorateCards(leaves, panels, table);
      decorateRows(leaves, table);
    } catch (err) {
      console.warn('[bedrock-pricing]', err);
    } finally {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  observer.observe(document.body, { childList: true, subtree: true });
  schedule();
})();
