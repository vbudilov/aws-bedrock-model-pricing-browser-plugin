/* global BedrockPricing */
importScripts('lib/pricing.js');

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const inflight = new Map();

async function fetchOffer(offer, region) {
  const url = `${BedrockPricing.PRICE_HOST}/offers/v1.0/aws/${offer}/current/${encodeURIComponent(region)}/index.json`;
  const res = await fetch(url);
  if (res.status === 404 || res.status === 403) return null; // offer not sold in this region
  if (!res.ok) throw new Error(`${offer}: HTTP ${res.status}`);
  return res.json();
}

async function loadRegion(region, force) {
  const cacheKey = `prices:${region}`;
  if (!force) {
    const cached = (await chrome.storage.local.get(cacheKey))[cacheKey];
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;
  }

  const docs = await Promise.all(BedrockPricing.OFFERS.map((o) => fetchOffer(o, region)));
  const table = BedrockPricing.buildPriceTable(docs);
  const publicationDate = docs
    .filter(Boolean)
    .map((d) => d.publicationDate)
    .sort()
    .pop();
  const entry = { region, fetchedAt: Date.now(), publicationDate: publicationDate || null, ...table };
  await chrome.storage.local.set({ [cacheKey]: entry });
  return entry;
}

function getPrices(region, force) {
  const key = `${region}:${force ? 'force' : ''}`;
  if (!inflight.has(key)) {
    inflight.set(
      key,
      loadRegion(region, force).finally(() => inflight.delete(key)),
    );
  }
  return inflight.get(key);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'getPrices') return false;
  const region = /^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(msg.region) ? msg.region : 'us-east-1';
  getPrices(region, !!msg.force)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
  return true; // async response
});
