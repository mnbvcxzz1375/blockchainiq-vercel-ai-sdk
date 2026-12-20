// Free zero-wallet smoke test against live Blockchain IQ x402 v2 endpoints + unpaid 402 price probe.

import { createBlockchainIqTools } from '../src/index.js';

const { tools } = createBlockchainIqTools();

const catalog = await tools.biq_catalog.execute({ maxPriceUsd: 0.05 });
const oracleKeys = await tools.biq_oracle_keys.execute({});
const briefPrice = await tools.biq_inspect_price.execute({ path: '/api/x402/v1/brief' });

console.log('=== Blockchain IQ Free Smoke Test ===');
console.log(`Catalog endpoints: ${catalog.totalAvailable} total (${catalog.returned} <= $0.05)`);
console.log(`Oracle key scheme: ${oracleKeys.data?.scheme}`);
console.log(`Unpaid 402 probe (/brief): requiresPayment=${briefPrice.requiresPayment}, price=$${briefPrice.priceUsd} USDC on ${briefPrice.network}`);
