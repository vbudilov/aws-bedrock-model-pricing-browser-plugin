// Shared pricing helpers. Loaded by the background service worker (importScripts),
// by the content script, and by Node for local checks.
(function (root) {
  'use strict';

  const OFFERS = ['AmazonBedrock', 'AmazonBedrockFoundationModels', 'AmazonBedrockService'];
  const PRICE_HOST = 'https://pricing.us-east-1.amazonaws.com';

  const PROVIDER_PREFIXES = [
    'openai', 'amazon', 'aws', 'meta', 'google', 'nvidia', 'xai', 'writer', 'twelvelabs', 'cohere',
  ];

  // Turns a display name into a lookup key, e.g. "OpenAI GPT-6.2 Astra" -> "gpt62astra".
  function normalizeName(name) {
    let s = String(name || '').toLowerCase().trim();
    s = s.replace(/\(amazon bedrock edition\)/g, '').trim();
    for (const p of PROVIDER_PREFIXES) {
      if (s.startsWith(p + ' ')) {
        s = s.slice(p.length + 1);
        break;
      }
    }
    s = s.replace(/(\d)\.0(?!\d)/g, '$1'); // "Nova 2.0 Lite" == "Nova 2 Lite"
    s = s.replace(/\bv(?=\d)/g, ''); // "Pegasus v1.5" == "Pegasus 1.5"
    return s.replace(/[^a-z0-9]/g, '');
  }

  // Model IDs as shown in the console, e.g. "moonshotai.kimi-k3.1".
  const MODEL_ID_RE = /^(?:(?:us|eu|apac|global|jp|au|ca|us-gov)\.)?[a-z][a-z0-9-]*\.[a-z0-9][a-z0-9.\-:]*$/;

  function normalizeId(id) {
    return String(id || '')
      .toLowerCase()
      .trim()
      .replace(/^(?:us|eu|apac|global|jp|au|ca|us-gov)\.(?=[a-z][a-z0-9-]*\.)/, '');
  }

  function idCandidates(id) {
    const base = normalizeId(id);
    const out = [base];
    const noRev = base.replace(/:\d+$/, '');
    out.push(noRev);
    out.push(noRev.replace(/-v\d+$/, ''));
    return [...new Set(out)];
  }

  function looksLikeModelId(text) {
    return MODEL_ID_RE.test(String(text || '').trim());
  }

  // Keys are lowercase: the price list uses both "1K tokens" and "1k tokens".
  const TOKEN_UNITS = { '1k tokens': 1000, '1m tokens': 1 };

  // Classifies one price list SKU into a token price row, or an "other" charge.
  function classify(attrs, dim) {
    const usage = String(attrs.usagetype || '').replace(/^[A-Z0-9]+-(MP:[A-Z0-9]+_)?/, '');
    const u = usage.toLowerCase();
    const it = String(attrs.inferenceType || '').toLowerCase();
    const feature = String(attrs.feature || '').toLowerCase();
    const both = u + ' ' + it;
    const price = parseFloat(dim.pricePerUnit && dim.pricePerUnit.USD);
    if (!Number.isFinite(price)) return null;

    const multiplier = TOKEN_UNITS[String(dim.unit || '').trim().toLowerCase()];
    const isReserved = /reserved|provisioned|tpm|model unit/.test(both + ' ' + feature);

    let scope = 'regional';
    if (/global/.test(u)) scope = 'global';
    else if (/geo|cross-region/.test(u)) scope = 'geo';

    if (!multiplier || isReserved) {
      let label = [attrs.inferenceType, attrs.feature].filter(Boolean).join(' · ') || usage;
      if (isReserved && /input/.test(u) && !/input/i.test(label)) label = 'Input · ' + label;
      if (isReserved && /output/.test(u) && !/output/i.test(label)) label = 'Output · ' + label;
      if (scope !== 'regional') label += scope === 'global' ? ' (global)' : ' (geo)';
      return { kind: 'other', label, unit: dim.unit, price };
    }

    let type;
    if (/cache.?read/.test(both)) type = 'cacheRead';
    else if (/cache.?write/.test(both)) {
      if (/1h/.test(u)) type = 'cacheWrite1h';
      else if (/30m/.test(u)) type = 'cacheWrite30m';
      else type = 'cacheWrite';
    } else if (/output/.test(both)) {
      // Speech models (Nova Sonic) price speech and text tokens separately.
      if (/speech|audio/.test(both)) type = 'outputAudio';
      else type = /image/.test(it) ? 'outputImage' : 'output';
    } else if (/input/.test(both)) {
      if (/speech|audio/.test(both)) type = 'inputAudio';
      else if (/video/.test(it)) type = 'inputVideo';
      else if (/image/.test(it)) type = 'inputImage';
      else type = 'input';
    } else return { kind: 'other', label: attrs.inferenceType || usage, unit: dim.unit, price };

    let tier = 'standard';
    if (/ultrafast/.test(both)) tier = 'ultrafast';
    else if (/priority/.test(both)) tier = 'priority';
    else if (/flex/.test(both)) tier = 'flex';
    else if (/batch/.test(both) || feature === 'batch inference') tier = 'batch';
    else if (/latency.?optimized/.test(both)) tier = 'latencyOptimized';

    const longContext = /long.?ctx|long.?context/.test(both);

    return { kind: 'token', type, tier, scope, longContext, price: +(price * multiplier).toPrecision(10) };
  }

  function extractModelId(usagetype) {
    const usage = String(usagetype || '').replace(/^[A-Z0-9]+-/, '');
    const m = usage.match(/^([a-z][a-z0-9-]*\.[a-z0-9.\-]+?)-(?:mantle-)?(?:input|output|cache)/);
    return m ? m[1] : null;
  }

  // Builds { models: { key: model }, nameIndex, idIndex } from raw price list documents.
  function buildPriceTable(offerDocs) {
    const models = {};
    const byName = {};

    for (const doc of offerDocs) {
      if (!doc || !doc.products) continue;
      const onDemand = (doc.terms && doc.terms.OnDemand) || {};
      for (const [sku, product] of Object.entries(doc.products)) {
        const a = product.attributes || {};
        if (!a.model) continue;
        const terms = onDemand[sku];
        if (!terms) continue;

        const nameKey = normalizeName(a.model);
        let model = byName[nameKey];
        if (!model) {
          model = { name: a.model, provider: a.provider || '', ids: [], rows: [], other: [] };
          byName[nameKey] = model;
          models[nameKey] = model;
        }
        const id = extractModelId(a.usagetype);
        if (id && !model.ids.includes(id)) model.ids.push(id);

        for (const term of Object.values(terms)) {
          for (const dim of Object.values(term.priceDimensions || {})) {
            const row = classify(a, dim);
            if (!row) continue;
            if (row.kind === 'token') {
              const dup = model.rows.some(
                (r) => r.type === row.type && r.tier === row.tier && r.scope === row.scope && r.longContext === row.longContext,
              );
              if (!dup) model.rows.push({ type: row.type, tier: row.tier, scope: row.scope, longContext: row.longContext, price: row.price });
            } else if (!model.other.some((o) => o.label === row.label && o.unit === row.unit)) {
              model.other.push({ label: row.label, unit: row.unit, price: row.price });
            }
          }
        }
      }
    }

    const nameIndex = {};
    const idIndex = {};
    for (const [key, model] of Object.entries(models)) {
      nameIndex[key] = key;
      // Some price list entries use the model ID as the name ("google.gemma-4-31b").
      if (looksLikeModelId(model.name)) {
        const id = normalizeId(model.name);
        if (!model.ids.includes(id)) model.ids.push(id);
        const tail = normalizeName(id.split('.').slice(1).join('.'));
        if (tail && !nameIndex[tail]) nameIndex[tail] = key;
      }
      for (const id of model.ids) idIndex[normalizeId(id)] = key;
    }
    return { models, nameIndex, idIndex };
  }

  function findByName(table, name) {
    const key = table.nameIndex[normalizeName(name)];
    return key ? table.models[key] : null;
  }

  function findById(table, id) {
    for (const c of idCandidates(id)) {
      const key = table.idIndex[c];
      if (key) return table.models[key];
    }
    return null;
  }

  // Price shown on the grid card: standard tier, normal context, in-region first.
  function headlinePrice(model) {
    for (const scope of ['regional', 'global', 'geo']) {
      const pick = (type) =>
        model.rows.find((r) => r.type === type && r.tier === 'standard' && r.scope === scope && !r.longContext);
      const input = pick('input');
      const output = pick('output');
      if (input || output) return { scope, input: input && input.price, output: output && output.price };
    }
    if (model.other.length) return { other: model.other[0] };
    return null;
  }

  function formatUsd(value) {
    if (value === undefined || value === null) return '—';
    if (value === 0) return '$0';
    let s = value.toFixed(4).replace(/0+$/, '');
    const decimals = (s.split('.')[1] || '').length;
    if (decimals < 2) s = value.toFixed(2);
    if (value < 0.01) s = String(+value.toPrecision(3));
    return '$' + s;
  }

  const api = {
    OFFERS,
    PRICE_HOST,
    normalizeName,
    normalizeId,
    looksLikeModelId,
    classify,
    buildPriceTable,
    findByName,
    findById,
    headlinePrice,
    formatUsd,
  };

  root.BedrockPricing = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
