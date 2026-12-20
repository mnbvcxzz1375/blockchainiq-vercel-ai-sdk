import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createBlockchainIqTools, evaluateMarketRisk } from '../src/index.js';

test('evaluateMarketRisk classifies calm markets as GREEN with 1.0x sizing', () => {
  const res = evaluateMarketRisk({
    brief: {
      data: {
        asOf: '2026-12-20T06:00:00Z',
        coins: [
          { symbol: 'BTC', price: 96500, change24h: 0.9, change7d: 2.4 },
          { symbol: 'ETH', price: 3420, change24h: -1.1, change7d: 1.5 },
          { symbol: 'SOL', price: 215, change24h: 2.1, change7d: 4.0 },
        ],
        events: [],
        flags: [],
      },
    },
  });
  assert.equal(res.regime, 'GREEN');
  assert.equal(res.positionSizeMultiplier, 1.0);
  assert.equal(res.blackoutCount, 0);
  assert.ok(res.score < 30);
});

test('evaluateMarketRisk escalates to AMBER on elevated moves + FOMC blackout', () => {
  const res = evaluateMarketRisk({
    brief: {
      data: {
        coins: [
          { symbol: 'BTC', price: 91000, change24h: -5.2, change7d: -6.0 },
          { symbol: 'SOL', price: 190, change24h: -5.8, change7d: -8.1 },
        ],
        flags: ['BTC 24h move > 5%'],
        events: [
          { date: '2026-12-21', time: '14:00', category: 'Monetary', title: 'FOMC Rate Decision', importance: 3, source: 'Federal Reserve' },
        ],
      },
    },
  });
  assert.equal(res.regime, 'AMBER');
  assert.ok(res.positionSizeMultiplier === 0.5 || res.positionSizeMultiplier === 0.25);
  assert.equal(res.blackoutCount, 1);
  assert.ok(res.drivers.length >= 3);
});

test('evaluateMarketRisk triggers RED halt on stablecoin paused=true or extreme shock', () => {
  const res = evaluateMarketRisk({
    brief: { data: { coins: [{ symbol: 'BTC', change24h: -1.0 }], events: [], flags: [] } },
    stablecoins: { data: [{ chain: 'base', token: 'USDC', paused: true, totalSupply: 1e9, supplyChange: { d7: 0 } }] },
  });
  assert.equal(res.regime, 'RED');
  assert.equal(res.action, 'HALT_NEW_RISK');
  assert.equal(res.positionSizeMultiplier, 0.0);
});

test('createBlockchainIqTools exposes valid Vercel AI SDK tools and runs biq_risk_gate end-to-end', async () => {
  const mockKey = `0x${'22'.repeat(32)}`;
  const mockFetch = async (input, init = {}) => {
    const hdrs = input instanceof Request ? input.headers : new Headers(init.headers ?? {});
    if (!hdrs.get('payment-signature') && !hdrs.get('x-payment')) {
      const challenge = {
        x402Version: 2,
        accepts: [{
          scheme: 'exact',
          network: 'eip155:8453',
          amount: '10000',
          asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          payTo: '0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e',
          maxTimeoutSeconds: 60,
          extra: { name: 'USD Coin', version: '2' },
        }],
      };
      return new Response('402', {
        status: 402,
        headers: { 'payment-required': Buffer.from(JSON.stringify(challenge)).toString('base64') },
      });
    }
    const receipt = { success: true, transaction: `0x${'cd'.repeat(32)}`, network: 'eip155:8453' };
    return new Response(JSON.stringify({
      source: 'Blockchain IQ',
      data: {
        asOf: '2026-12-20T06:00:00Z',
        coins: [{ symbol: 'BTC', price: 95000, change24h: -8.5, change7d: -13.0 }],
        events: [{ date: '2026-12-21', title: 'CPI Release', importance: 3 }],
        flags: ['Elevated volatility'],
      },
    }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'payment-response': Buffer.from(JSON.stringify(receipt)).toString('base64'),
      },
    });
  };

  const { tools } = createBlockchainIqTools({
    privateKey: mockKey,
    maxUsdPerCall: 0.05,
    maxSessionUsd: 0.10,
    fetchImpl: mockFetch,
  });

  assert.ok(tools.biq_catalog && typeof tools.biq_catalog.execute === 'function');
  assert.ok(tools.biq_risk_gate && typeof tools.biq_risk_gate.execute === 'function');
  assert.ok(tools.biq_spend_ledger && typeof tools.biq_spend_ledger.execute === 'function');

  const out = await tools.biq_risk_gate.execute({ includeEventRisk: false, includeStablecoins: false, eventDays: 7 });
  assert.equal(out.totalCostUsd, 0.01);
  assert.equal(out.verdict.regime, 'AMBER');
  assert.equal(out.calls[0].settlement.transaction, `0x${'cd'.repeat(32)}`);
  assert.equal(out.ledger.spentUsd, 0.01);
});

test('repository source files contain zero hardcoded real private keys', () => {
  const srcDir = new URL('../src/', import.meta.url).pathname;
  for (const f of readdirSync(srcDir)) {
    const content = readFileSync(join(srcDir, f), 'utf8');
    assert.equal(/0x[0-9a-fA-F]{64}/.test(content), false, `Unexpected 64-hex literal in src/${f}`);
  }
});
