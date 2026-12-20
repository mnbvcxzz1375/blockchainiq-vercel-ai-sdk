// Vercel AI SDK tool suite for the Blockchain IQ x402 v2 crypto data API.

import { tool } from 'ai';
import { z } from 'zod';
import { BlockchainIqClient } from './client.js';
import { evaluateMarketRisk } from './risk-gate.js';

export function createBlockchainIqTools(options = {}) {
  const client = options.client instanceof BlockchainIqClient ? options.client : new BlockchainIqClient(options);

  const tools = {
    biq_catalog: tool({
      description: 'Fetch the free Blockchain IQ x402 v2 API catalog listing all 70+ crypto, macro, stablecoin, and oracle resources with exact USD prices.',
      parameters: z.object({
        maxPriceUsd: z.number().min(0).optional().describe('Optional filter: only return resources priced at or below this USD amount'),
        search: z.string().optional().describe('Optional case-insensitive keyword filter across id, title, and description'),
      }),
      execute: async ({ maxPriceUsd, search }) => {
        const res = await client.getCatalog();
        let items = Array.isArray(res.payload?.data) ? res.payload.data : [];
        if (search) {
          const needle = search.toLowerCase();
          items = items.filter((r) => `${r.id} ${r.title} ${r.description}`.toLowerCase().includes(needle));
        }
        if (maxPriceUsd !== undefined) {
          items = items.filter((r) => {
            if (r.price === 'free') return true;
            const n = Number(String(r.price || '').replace(/[^0-9.]/g, ''));
            return Number.isFinite(n) && n <= maxPriceUsd;
          });
        }
        return {
          totalAvailable: res.payload?.data?.length ?? items.length,
          returned: items.length,
          paymentRails: res.payload?.paymentRails ?? [],
          resources: items.slice(0, 30).map((r) => ({ id: r.id, price: r.price, path: r.path, title: r.title })),
        };
      },
    }),

    biq_free_dashboards: tool({
      description: 'Fetch free Blockchain IQ public dashboards metadata (no wallet or payment needed).',
      parameters: z.object({}),
      execute: async () => (await client.getFreeDashboards()).payload,
    }),

    biq_oracle_keys: tool({
      description: 'Fetch free Blockchain IQ Signed Oracle public verification keys on Base.',
      parameters: z.object({}),
      execute: async () => (await client.getOracleKeys()).payload,
    }),

    biq_agent_trust_demo: tool({
      description: 'Fetch free Blockchain IQ Agent Trust Score demo payload.',
      parameters: z.object({}),
      execute: async () => (await client.getAgentTrustDemo()).payload,
    }),

    biq_inspect_price: tool({
      description: 'Probe any Blockchain IQ x402 endpoint without paying to discover its exact Base USDC price and payment rail from the HTTP 402 header.',
      parameters: z.object({
        path: z.string().describe('API path such as "/api/x402/v1/brief" or "event-risk"'),
      }),
      execute: async ({ path }) => client.inspectPrice(path),
    }),

    biq_market_brief: tool({
      description: 'Paid x402 call ($0.01 Base USDC, gasless): fetch BTC, ETH, SOL, XRP BIQ prices, 24h/7d/30d moves, next-48h scheduled events, and risk flags.',
      parameters: z.object({}),
      execute: async () => {
        const res = await client.getMarketBrief();
        return { costUsd: res.costUsd, settlement: res.settlement, data: res.payload?.data ?? res.payload };
      },
    }),

    biq_event_risk: tool({
      description: 'Paid x402 call ($0.05 Base USDC, gasless): fetch scheduled market-moving macro, central bank, Treasury, regulatory, and crypto events.',
      parameters: z.object({
        days: z.number().int().min(1).max(90).default(7).describe('Lookahead window in days (1-90)'),
        minImportance: z.number().int().min(1).max(3).default(1).describe('Minimum importance tier (1=all, 2=medium+, 3=high only)'),
      }),
      execute: async ({ days, minImportance }) => {
        const res = await client.getEventRisk({ days, minImportance });
        return { costUsd: res.costUsd, settlement: res.settlement, data: res.payload?.data ?? res.payload };
      },
    }),

    biq_macro_indicators: tool({
      description: 'Paid x402 call ($0.05 Base USDC, gasless): fetch US macro indicators (CPI, GDP, rates, employment) plus oil, gold, silver.',
      parameters: z.object({}),
      execute: async () => {
        const res = await client.getMacro();
        return { costUsd: res.costUsd, settlement: res.settlement, data: res.payload?.data ?? res.payload };
      },
    }),

    biq_stablecoins: tool({
      description: 'Paid x402 call ($0.02 Base USDC, gasless): fetch Circle USDC & EURC on-chain supply changes, 7d CCTP/Gateway net issuance, pause & blacklist events.',
      parameters: z.object({}),
      execute: async () => {
        const res = await client.getStablecoins();
        return { costUsd: res.costUsd, settlement: res.settlement, data: res.payload?.data ?? res.payload };
      },
    }),

    biq_oracle_price: tool({
      description: 'Paid x402 call ($0.03 Base USDC, gasless): fetch an EIP-712 signed Blockchain IQ oracle price report verifiable on Base.',
      parameters: z.object({
        symbol: z.string().min(2).max(12).describe('Ticker symbol such as BTC, ETH, SOL, or XRP'),
      }),
      execute: async ({ symbol }) => {
        const res = await client.getOraclePrice(symbol);
        return { costUsd: res.costUsd, settlement: res.settlement, data: res.payload?.data ?? res.payload };
      },
    }),

    biq_risk_gate: tool({
      description: 'Composite Pre-Trade Risk Gate: executes paid Blockchain IQ x402 calls (brief $0.01 + optional event-risk $0.05 + optional stablecoins $0.02) under strict USDC budget caps and returns a deterministic 0-100 GREEN/AMBER/RED risk score, blackout windows, position-sizing multiplier, and Basescan settlement receipts.',
      parameters: z.object({
        includeEventRisk: z.boolean().default(false).describe('Include 7-day event-risk calendar (+$0.05 USDC)'),
        includeStablecoins: z.boolean().default(false).describe('Include Circle USDC/EURC on-chain control & supply health (+$0.02 USDC)'),
        eventDays: z.number().int().min(1).max(30).default(7),
      }),
      execute: async ({ includeEventRisk, includeStablecoins, eventDays }) => {
        const calls = [];
        const briefRes = await client.getMarketBrief();
        calls.push({ endpoint: briefRes.endpoint, costUsd: briefRes.costUsd, settlement: briefRes.settlement });

        let eventRes = null;
        if (includeEventRisk) {
          eventRes = await client.getEventRisk({ days: eventDays, minImportance: 2 });
          calls.push({ endpoint: eventRes.endpoint, costUsd: eventRes.costUsd, settlement: eventRes.settlement });
        }

        let stableRes = null;
        if (includeStablecoins) {
          stableRes = await client.getStablecoins();
          calls.push({ endpoint: stableRes.endpoint, costUsd: stableRes.costUsd, settlement: stableRes.settlement });
        }

        const verdict = evaluateMarketRisk({
          brief: briefRes.payload,
          eventRisk: eventRes?.payload ?? null,
          stablecoins: stableRes?.payload ?? null,
        });
        return {
          verdict,
          totalCostUsd: Number(calls.reduce((s, c) => s + c.costUsd, 0).toFixed(6)),
          calls,
          ledger: client.getLedger(),
        };
      },
    }),

    biq_spend_ledger: tool({
      description: 'Inspect the current session x402 USDC spend ledger, remaining budget caps, and on-chain settlement receipts.',
      parameters: z.object({}),
      execute: async () => client.getLedger(),
    }),
  };

  return { client, tools };
}
