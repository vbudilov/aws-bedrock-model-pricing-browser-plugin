# Bedrock Model Catalog Pricing

A Chrome extension that adds on-demand prices to the **Amazon Bedrock model catalog** in the AWS console.

The console shows prices for some models but not others. This extension fills the gaps with data from the public [AWS Price List API](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/price-changes.html). It also adds a full pricing breakdown to the model detail panel: Standard, Flex, Batch and Priority tiers; in-region vs. cross-region; cache read and write; and long-context rates.

## What you get

### Prices on catalog cards

When a card has no price, the extension adds one under the context / max output line. Added prices are shown in **bold** with an `in-region` (or `global` / `geo`) tag. Prices without a tag come from the console itself; the extension leaves those cards alone.

![Model detail panel with pricing table](docs/images/model-detail-panel.png)

In the screenshot above, Ergo 1.0, GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.1 Terra show prices added by the extension. GPT-6.1 Sol's price comes from the console. Kimi K3.1 isn't in the Price List yet, so its card says **No public price listed**.

![Catalog cards: Claude, Nova, GLM, Grok](docs/images/catalog-grid-1.png)

![Catalog cards: GPT-6, Claude Opus, GPT-5.x, Pegasus](docs/images/catalog-grid-2.png)

![Catalog cards: GPT-6 Astra, Claude Fable, Kimi, Grok, GPT-5.6](docs/images/catalog-grid-3.png)

### Full pricing in the model detail panel

Click a model card to open its detail panel. The extension adds a **Pricing** section with:

- **In-region / Global cross-region / Geo cross-region** tabs, shown only for the scopes the model is sold under
- A table with one column per tier (Standard, Flex, Batch, Priority, …) and rows for input, output, cache read, cache write (30m / 1h TTL), and image, video or speech tokens
- A separate **Long context requests** table for models that charge more above a context threshold
- **Other charges** (provisioned throughput, per-second video input, per-image, …), collapsed by default
- The Price List publication date, a link to the [Bedrock pricing page](https://aws.amazon.com/bedrock/pricing/), and a **Refresh** link that skips the cache

All prices are in USD per 1M tokens unless the row says otherwise.

## Installation

The extension isn't in the Chrome Web Store. Load it unpacked:

1. Clone the repository:
   ```sh
   git clone git@github.com:vbudilov/aws-bedrock-model-pricing-browser-plugin.git
   ```
2. Open `chrome://extensions` (in Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the cloned folder (the one with `manifest.json`).
5. Open or reload a Bedrock console tab.

To update, run `git pull`, then click the reload icon on the extension's card in `chrome://extensions`.

It works in Chrome and other Chromium browsers (Edge, Brave, Arc). Firefox isn't supported: it doesn't run Manifest V3 background service workers.

## Usage

1. Open the Bedrock model catalog in the AWS console, for example
   `https://us-east-1.console.aws.amazon.com/bedrock-runtime/projects/default/model-catalog?region=us-east-1`.
2. Prices appear on the cards after a moment. The first load in a region downloads the Price List files (a few MB); after that, prices come from a local cache.
3. Click a model to see its full pricing table.
4. Switch regions in the console and prices reload for the new region.

### Reading the prices

- **Card price** = Standard tier input / output price per 1M tokens, normal context length. The in-region price is used when available; otherwise the global cross-region price, then geo.
- **No public price listed** = the model isn't in the AWS Price List for this region yet. New models can take a few days to show up there. Check the [Bedrock pricing page](https://aws.amazon.com/bedrock/pricing/) or your bill.
- Models priced in other units (e.g. Pegasus: per output token plus per second of video) show the token price on the card; open the detail panel to see the other charges.
- These are public list prices. They don't include private pricing, Savings Plans, credits or Enterprise Discount Program discounts.

### Cache and refresh

Prices are cached per region in `chrome.storage.local` for 12 hours. To fetch fresh data right away, click **Refresh** at the bottom of any detail panel's Pricing section.

## How it works

| File | Role |
|---|---|
| `manifest.json` | Manifest V3. Runs the content script on `console.aws.amazon.com` pages; allows network access to `pricing.us-east-1.amazonaws.com` only. |
| `background.js` | Service worker. Downloads the regional offer files for `AmazonBedrock`, `AmazonBedrockFoundationModels` (third-party models billed through Marketplace: Anthropic, OpenAI, TwelveLabs, …) and `AmazonBedrockService`, builds the price table, and caches it. |
| `lib/pricing.js` | Parses Price List SKUs into token types, tiers and scopes, and matches console names and model IDs to Price List entries (e.g. `GPT 5.4` ↔ `OpenAI GPT-5.4`, `Pegasus v1.5` ↔ `TwelveLabs Pegasus 1.5`). |
| `content.js` / `content.css` | Finds catalog cards and the detail panel in the console page and injects the price elements. The script only runs on `/bedrock` paths. |

Privacy: the extension only calls the public, unauthenticated Price List endpoint. It never reads your AWS credentials, calls AWS APIs as you, or sends console data anywhere.

## Troubleshooting

- **No prices appear.** Make sure the URL path contains `/bedrock` and reload the tab. Open DevTools → Console and look for `[bedrock-pricing]` warnings.
- **Prices look stale.** Click **Refresh** in a detail panel, or remove and re-add the extension to clear its cache.
- **A model shows "No public price listed" but has a price on the pricing page.** The console name probably doesn't match the Price List name. Please open an issue with the model's name and ID as shown in the console.
- **The console layout changed and prices land in the wrong place.** The extension finds cards by their "N context" spec line. Please open an issue with a screenshot.
