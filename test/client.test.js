import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BlockchainIqClient,
  MissingWalletError,
  SpendLimitExceededError,
  UpstreamApiError,
  decodePaymentRequiredHeader,
  explorerUrlForReceipt,
  extractUsdcCostFromChallenge,
  normalizePrivateKey,
  sanitizeApiPath,
} from '../src/index.js';

const TEST_KEY = `0x${'11'.repeat(32)}`;

function make402Response(amountAtomic = '10000', path = '/api/x402/v1/brief') {
  const challenge = {
    x402Version: 2,
    error: 'Payment required',
    resource: { url: `https://www.blockchainiq.co${path}`, description: 'Test resource' },
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:8453',
        amount: amountAtomic,
        asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        payTo: '0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e',
        maxTimeoutSeconds: 60,
        extra: { name: 'USD Coin', version: '2' },
      },
    ],
  };
  return new Response(JSON.stringify({ error: 'Payment required' }), {
    status: 402,
    headers: {
      'content-type': 'application/json',
      'payment-required': Buffer.from(JSON.stringify(challenge)).toString('base64'),
    },
  });
}

function makePaid200Response(data, txHash = `0x${'ab'.repeat(32)}`) {
  const receipt = {
    success: true,
    transaction: txHash,
    network: 'eip155:8453',
    payer: '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A',
  };
  return new Response(JSON.stringify({ source: 'Blockchain IQ', data }), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'payment-response': Buffer.from(JSON.stringify(receipt)).toString('base64'),
    },
  });
}

test('sanitizeApiPath normalizes relative paths and blocks SSRF/traversal', () => {
  assert.equal(sanitizeApiPath('brief'), '/api/x402/v1/brief');
  assert.equal(sanitizeApiPath('/api/x402/v1/event-risk'), '/api/x402/v1/event-risk');
  assert.throws(() => sanitizeApiPath('https://evil.example/steal'), /Unsafe endpoint path/);
  assert.throws(() => sanitizeApiPath('../secret'), /Unsafe endpoint path/);
  assert.throws(() => sanitizeApiPath(''), /non-empty string/);
});

test('normalizePrivateKey validates 32-byte hex keys safely', () => {
  assert.equal(normalizePrivateKey(null), null);
  assert.equal(normalizePrivateKey(''), null);
  assert.equal(normalizePrivateKey('11'.repeat(32)), TEST_KEY);
  assert.throws(() => normalizePrivateKey('not-a-key'), /Invalid EVM private key/);
});

test('extractUsdcCostFromChallenge parses Base USDC 6-decimal atomic amounts', () => {
  const res = make402Response('50000', '/api/x402/v1/event-risk');
  const challenge = decodePaymentRequiredHeader(res.headers.get('payment-required'));
  const cost = extractUsdcCostFromChallenge(challenge);
  assert.equal(cost.usd, 0.05);
  assert.equal(cost.network, 'eip155:8453');
  assert.equal(
    explorerUrlForReceipt({ network: 'eip155:8453', transaction: '0xdeadbeef' }),
    'https://basescan.org/tx/0xdeadbeef',
  );
});

test('paid call without wallet throws MissingWalletError before attempting payment', async () => {
  const client = new BlockchainIqClient({
    privateKey: null,
    fetchImpl: async () => make402Response('10000'),
  });
  assert.equal(client.hasWallet, false);
  await assert.rejects(() => client.getMarketBrief(), MissingWalletError);
});

test('enforces maxUsdPerCall guardrail BEFORE signing EIP-3009 payment', async () => {
  let callCount = 0;
  const client = new BlockchainIqClient({
    privateKey: TEST_KEY,
    maxUsdPerCall: 0.02,
    maxSessionUsd: 1.0,
    fetchImpl: async () => {
      callCount += 1;
      return make402Response('50000', '/api/x402/v1/event-risk');
    },
  });
  await assert.rejects(
    () => client.getEventRisk(),
    (err) => err instanceof SpendLimitExceededError && err.requestedUsd === 0.05 && err.limitUsd === 0.02,
  );
  // Only the unpaid preflight probe executed — zero payment retry attempted!
  assert.equal(callCount, 1);
  assert.equal(client.getLedger().spentUsd, 0);
});

test('completes full mock x402 v2 EIP-3009 handshake, decodes receipt, and enforces maxSessionUsd', async () => {
  let paymentHeaderSeen = false;
  const mockFetch = async (input, init = {}) => {
    const hdrs = input instanceof Request ? input.headers : new Headers(init.headers ?? {});
    const sig = hdrs.get('payment-signature') || hdrs.get('x-payment');
    if (!sig) return make402Response('10000', '/api/x402/v1/brief');
    paymentHeaderSeen = true;
    return makePaid200Response({
      asOf: '2026-12-20T06:00:00Z',
      coins: [{ symbol: 'BTC', price: 95000, change24h: 1.2, change7d: 3.1 }],
      events: [],
      flags: [],
    });
  };

  const client = new BlockchainIqClient({
    privateKey: TEST_KEY,
    maxUsdPerCall: 0.05,
    maxSessionUsd: 0.015,
    fetchImpl: mockFetch,
  });

  const first = await client.getMarketBrief();
  assert.equal(paymentHeaderSeen, true);
  assert.equal(first.paid, true);
  assert.equal(first.costUsd, 0.01);
  assert.equal(first.settlement.transaction, `0x${'ab'.repeat(32)}`);
  assert.match(first.settlement.explorerUrl, /^https:\/\/basescan\.org\/tx\/0x/);
  assert.equal(client.getLedger().spentUsd, 0.01);
  assert.equal(client.getLedger().remainingSessionUsd, 0.005);

  // Second $0.01 call would reach $0.02 > $0.015 maxSessionUsd -> blocked before signing!
  await assert.rejects(() => client.getMarketBrief(), SpendLimitExceededError);
  assert.equal(client.getLedger().settledCount, 1);
});

test('upstream 404 or 503 throws UpstreamApiError and never records spend', async () => {
  const client = new BlockchainIqClient({
    privateKey: TEST_KEY,
    maxRetries: 0,
    fetchImpl: async () => new Response('not found', { status: 404 }),
  });
  await assert.rejects(() => client.getMarketBrief(), UpstreamApiError);
  assert.equal(client.getLedger().spentUsd, 0);
});

test('live free catalog and unpaid 402 price probe against blockchainiq.co', async () => {
  const client = new BlockchainIqClient({ privateKey: null });
  const cat = await client.getCatalog();
  assert.equal(cat.paid, false);
  assert.ok(Array.isArray(cat.payload?.data) && cat.payload.data.length > 20);

  const probe = await client.inspectPrice('/api/x402/v1/brief');
  assert.equal(probe.requiresPayment, true);
  assert.equal(probe.priceUsd, 0.01);
  assert.equal(probe.network, 'eip155:8453');
});
