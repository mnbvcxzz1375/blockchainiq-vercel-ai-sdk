#!/usr/bin/env node
// Standalone CLI for the Blockchain IQ x402 v2 Vercel AI SDK toolkit & Risk Gate Desk.

import { createBlockchainIqTools } from './tools.js';

const cmd = process.argv[2] ?? 'help';
const arg = process.argv[3];

const maxUsdPerCall = Number(process.env.MAX_USDC_PER_CALL ?? '0.10');
const maxSessionUsd = Number(process.env.MAX_SESSION_USDC ?? '0.50');
const { tools } = createBlockchainIqTools({ maxUsdPerCall, maxSessionUsd });

try {
  if (cmd === 'free') {
    const [catalog, dashboards, oracleKeys] = await Promise.all([
      tools.biq_catalog.execute({ maxPriceUsd: 0.05 }),
      tools.biq_free_dashboards.execute({}),
      tools.biq_oracle_keys.execute({}),
    ]);
    console.log(JSON.stringify({
      catalogTotal: catalog.totalAvailable,
      paymentRails: catalog.paymentRails.map((r) => `${r.networkName}:${r.asset}`),
      freeDashboards: dashboards.count ?? dashboards.data?.length ?? 0,
      oracleScheme: oracleKeys.data?.scheme ?? null,
    }, null, 2));
  } else if (cmd === 'inspect') {
    const target = arg ?? '/api/x402/v1/brief';
    const info = await tools.biq_inspect_price.execute({ path: target });
    console.log(JSON.stringify(info, null, 2));
  } else if (cmd === 'brief') {
    const out = await tools.biq_market_brief.execute({});
    console.log(JSON.stringify(out, null, 2));
  } else if (cmd === 'risk-gate') {
    const includeEventRisk = process.argv.includes('--event-risk');
    const includeStablecoins = process.argv.includes('--stablecoins');
    const out = await tools.biq_risk_gate.execute({ includeEventRisk, includeStablecoins, eventDays: 7 });
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log([
      'biq-desk — Blockchain IQ x402 v2 Vercel AI SDK CLI',
      '',
      'Commands:',
      '  biq-desk free                                  Run free catalog, dashboards & oracle-keys check (no wallet)',
      '  biq-desk inspect [path]                        Inspect exact x402 USDC price without paying (default: brief)',
      '  biq-desk brief                                 Execute paid $0.01 Base USDC Market Brief call + print tx proof',
      '  biq-desk risk-gate [--event-risk] [--stablecoins]  Run Pre-Trade Risk Gate & print 0-100 score + receipts',
      '',
      'Environment:',
      '  AGENT_PRIVATE_KEY     Dedicated Base wallet private key holding small USDC balance (gasless EIP-3009)',
      '  MAX_USDC_PER_CALL     Hard per-call spend cap in USD (default: 0.10)',
      '  MAX_SESSION_USDC      Hard session spend cap in USD (default: 0.50)',
    ].join('\n'));
  }
} catch (err) {
  console.error(`[${err.code ?? 'ERROR'}] ${err.message}`);
  process.exit(1);
}
