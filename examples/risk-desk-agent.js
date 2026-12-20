// Complete Vercel AI SDK generateText() agent example using Blockchain IQ x402 v2 tools.
// Works with any Vercel AI SDK provider (OpenAI, Anthropic, Google, etc.) — swap model below.

import { generateText } from 'ai';
import { createBlockchainIqTools } from '../src/index.js';

export async function runRiskDeskAgent({ model, maxUsdPerCall = 0.05, maxSessionUsd = 0.15 } = {}) {
  const { client, tools } = createBlockchainIqTools({ maxUsdPerCall, maxSessionUsd });

  const response = await generateText({
    model,
    tools,
    maxSteps: 5,
    system: [
      'You are an autonomous Crypto Risk Desk Analyst powered by Blockchain IQ x402 v2 data.',
      'Always respect session USDC budgets. Start by calling biq_risk_gate (or biq_catalog if no wallet is configured).',
      'Report the Risk Gate regime (GREEN/AMBER/RED), recommended position size multiplier, key drivers, and Basescan tx hashes.',
    ].join(' '),
    prompt: 'Assess current crypto market risk for BTC, ETH, SOL, and XRP and return a concise risk-gate memo.',
  });

  return {
    text: response.text,
    steps: response.steps.length,
    ledger: client.getLedger(),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log('Import runRiskDeskAgent({ model }) with your preferred Vercel AI SDK model provider (e.g. @ai-sdk/openai, @ai-sdk/google, @ai-sdk/anthropic).');
  console.log('For a direct model-free paid x402 test call, run: AGENT_PRIVATE_KEY=0x... npm run demo:paid');
}
