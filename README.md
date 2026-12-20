# blockchainiq-vercel-ai-sdk

A production **Vercel AI SDK** toolset, **x402 v2** Base USDC client, and deterministic **Pre-Trade Crypto & Macro Risk Gate** for the [Blockchain IQ x402 API](https://www.blockchainiq.co/api/x402/v1).

No API keys, no accounts, no subscriptions: agents inspect endpoint prices over HTTP 402, enforce strict per-call and per-session USDC spend guardrails *before* signing gasless EIP-3009 authorizations on Base, verify settlement receipts, and turn live market + event-risk + stablecoin control signals into an actionable **0–100 GREEN / AMBER / RED Risk Gate**.

---

## Features

- **12 Typed Vercel AI SDK (`ai` + `zod`) Tools**:
  - **Free (zero wallet required)**: `biq_catalog`, `biq_free_dashboards`, `biq_oracle_keys`, `biq_agent_trust_demo`, `biq_inspect_price`, `biq_spend_ledger`
  - **Paid x402 v2 (gasless Base USDC via `@x402/fetch` + `@x402/evm`)**: `biq_market_brief` (\$0.01), `biq_event_risk` (\$0.05), `biq_macro_indicators` (\$0.05), `biq_stablecoins` (\$0.02), `biq_oracle_price` (\$0.03)
  - **Creative Composite Engine**: `biq_risk_gate` — fetches live Blockchain IQ data under strict budget caps and outputs a deterministic **0–100 Risk Score**, **Regime (`GREEN` / `AMBER` / `RED`)**, **Position Size Multiplier (`1.0x / 0.5x / 0.25x / 0.0x`)**, **Tier-3 Event Blackout Windows**, and full **Basescan settlement receipts**.
- **Dual Spend Guardrails**:
  - Preflight unpaid HTTP 402 probe + `onBeforePaymentCreation` hook refuse any call exceeding `maxUsdPerCall` or cumulative `maxSessionUsd` *before* signing EIP-3009.
  - Native `@x402/fetch` `setSpendControls` wired as defense-in-depth.
  - 404/503 upstream errors never charge and never pollute the spend ledger.
- **Zero-Secret Hygiene & Full Automated Test Suite**:
  - `npm test` runs cleanly in any fresh clone with zero private keys (unit tests + full mock x402 v2 EIP-3009 handshake + spend-cap enforcement + live free catalog & 402 probe).

---

## Quick Start (Clean Clone -> Live Paid Call in 30 Seconds)

```bash
git clone https://github.com/mnbvcxzz1375/blockchainiq-vercel-ai-sdk.git
cd blockchainiq-vercel-ai-sdk
npm install

# 1. Run full test suite (no wallet required)
npm test

# 2. Run free live smoke test against blockchainiq.co (no wallet required)
npm run demo:free

# 3. Run a real $0.01 Base USDC paid x402 call + Risk Gate + Basescan receipt
AGENT_PRIVATE_KEY=0xYOUR_DEDICATED_BASE_WALLET_KEY npm run demo:paid
```

> **Wallet Safety:** Always use a dedicated low-balance wallet on Base holding a small USDC amount (e.g., \$0.10–\$1.00). x402 settlement on Base is **gasless** for the payer via EIP-3009 `transferWithAuthorization` (0 ETH required).

---

## Using with Vercel AI SDK (`generateText` / `streamText`)

```js
import { generateText } from 'ai';
import { openai } from '@ai-sdk/openai'; // or @ai-sdk/google, @ai-sdk/anthropic
import { createBlockchainIqTools } from 'blockchainiq-vercel-ai-sdk';

const { client, tools } = createBlockchainIqTools({
  privateKey: process.env.AGENT_PRIVATE_KEY, // omit for free-only tools
  maxUsdPerCall: 0.05,
  maxSessionUsd: 0.15,
});

const { text } = await generateText({
  model: openai('gpt-4.1-mini'),
  tools,
  maxSteps: 5,
  prompt: 'Run biq_risk_gate and give me a pre-trade risk memo with our USDC settlement proof.',
});

console.log(text);
console.log(client.getLedger());
```

---

## Standalone CLI (`biq-desk`)

```bash
node src/cli.js free                                 # Free catalog, dashboards, oracle keys
node src/cli.js inspect /api/x402/v1/brief           # Unpaid HTTP 402 price probe ($0.01 Base USDC)
AGENT_PRIVATE_KEY=0x... node src/cli.js brief        # Paid $0.01 Market Brief + tx receipt
AGENT_PRIVATE_KEY=0x... node src/cli.js risk-gate    # Paid $0.01 Risk Gate (add --event-risk / --stablecoins)
```

---

## Risk Gate Scoring Logic (`src/risk-gate.js`)

| Component | Signal | Max Weight |
|---|---|---|
| Spot Volatility & Breadth | BTC/ETH/SOL/XRP 24h shock moves (`>=4.5%`, `>=8%`), cross-major breadth, 7d drawdown (`<=-12%`) | 45 pts |
| Event Risk & Blackouts | Scheduled Macro, Monetary (FOMC/ECB/BoJ), Treasury, Regulatory & Crypto catalysts (Tier 2 & Tier 3) | 30 pts |
| BIQ Native Flags | Blockchain IQ's built-in brief risk flags | 20 pts |
| Stablecoin Control & Liquidity | Circle USDC/EURC `paused=true` emergency halt (+35 pts) or 7d supply contraction (`<=-2%`) | 35 pts |

- **GREEN (`0–29`)**: `NORMAL_EXECUTION` (`1.0x` sizing)
- **AMBER (`30–64` or `>=2` Tier-3 blackouts)**: `REDUCE_SIZE_AND_TIGHTEN_STOPS` (`0.5x` or `0.25x` sizing)
- **RED (`65–100` or `paused=true`)**: `HALT_NEW_RISK` (`0.0x` sizing)

---

## License

MIT — see [LICENSE](./LICENSE).
