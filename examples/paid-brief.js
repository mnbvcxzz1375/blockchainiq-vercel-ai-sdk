// Paid x402 v2 Market Brief ($0.01 Base USDC, gasless EIP-3009) + Risk Gate verdict + settlement proof.
// Usage: AGENT_PRIVATE_KEY=0x... npm run demo:paid

import { createBlockchainIqTools } from '../src/index.js';

if (!process.env.AGENT_PRIVATE_KEY && !process.env.BIQ_PRIVATE_KEY) {
  console.error('Set AGENT_PRIVATE_KEY to a dedicated wallet holding >= $0.01 USDC on Base (gasless settlement).');
  process.exit(1);
}

const { tools } = createBlockchainIqTools({
  maxUsdPerCall: Number(process.env.MAX_USDC_PER_CALL ?? '0.05'),
  maxSessionUsd: Number(process.env.MAX_SESSION_USDC ?? '0.10'),
});

const result = await tools.biq_risk_gate.execute({
  includeEventRisk: false,
  includeStablecoins: false,
  eventDays: 7,
});

console.log('=== Pre-Trade Risk Gate Verdict ===');
console.log(result.verdict.summary);
console.log(JSON.stringify(result.verdict, null, 2));

console.log('\n=== x402 Settlement Proof ===');
for (const call of result.calls) {
  console.log({
    endpoint: call.endpoint,
    costUsd: call.costUsd,
    network: call.settlement?.network,
    payer: call.settlement?.payer,
    transaction: call.settlement?.transaction,
    explorerUrl: call.settlement?.explorerUrl,
  });
}
