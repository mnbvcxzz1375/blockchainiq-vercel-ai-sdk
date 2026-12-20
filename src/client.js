// Blockchain IQ x402 v2 HTTP client with dual spend controls and settlement ledger.

import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { privateKeyToAccount } from 'viem/accounts';
import { BiqError, MissingWalletError, SpendLimitExceededError, UpstreamApiError } from './errors.js';

export const DEFAULT_BASE_URL = 'https://www.blockchainiq.co';
const USDC_DECIMALS = 1_000_000;

export function normalizePrivateKey(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hex = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new BiqError('Invalid EVM private key format (expected 32-byte hex string)', { code: 'INVALID_PRIVATE_KEY' });
  }
  return hex;
}

export function decodePaymentRequiredHeader(headerValue) {
  if (!headerValue) return null;
  try {
    const jsonText = Buffer.from(headerValue, 'base64').toString('utf8');
    return JSON.parse(jsonText);
  } catch {
    return null;
  }
}

export function extractUsdcCostFromChallenge(challenge) {
  if (!challenge || !Array.isArray(challenge.accepts) || challenge.accepts.length === 0) return null;
  const baseOption = challenge.accepts.find((a) => a.network === 'eip155:8453') ?? challenge.accepts[0];
  const atomic = Number(baseOption?.amount ?? NaN);
  if (!Number.isFinite(atomic) || atomic < 0) return null;
  return {
    atomic: String(baseOption.amount),
    usd: atomic / USDC_DECIMALS,
    network: baseOption.network,
    asset: baseOption.asset,
    payTo: baseOption.payTo,
  };
}

export function explorerUrlForReceipt(receipt) {
  const tx = receipt?.transaction || receipt?.txHash || receipt?.hash;
  if (!tx) return null;
  if (receipt?.network === 'eip155:8453') return `https://basescan.org/tx/${tx}`;
  if (receipt?.network === 'eip155:137') return `https://polygonscan.com/tx/${tx}`;
  if (String(receipt?.network || '').startsWith('solana:')) return `https://solscan.io/tx/${tx}`;
  return null;
}

export function sanitizeApiPath(path) {
  if (typeof path !== 'string' || !path.trim()) {
    throw new BiqError('Endpoint path must be a non-empty string', { code: 'INVALID_PATH' });
  }
  const clean = path.trim();
  if (/^https?:\/\//i.test(clean) || clean.includes('..')) {
    throw new BiqError(`Unsafe endpoint path rejected: "${clean}"`, { code: 'INVALID_PATH' });
  }
  const normalized = clean.startsWith('/api/x402/v1')
    ? clean
    : `/api/x402/v1/${clean.replace(/^\/+/, '')}`;
  return normalized;
}

export class BlockchainIqClient {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.maxUsdPerCall = options.maxUsdPerCall ?? 0.25;
    this.maxSessionUsd = options.maxSessionUsd ?? 1.0;
    this.maxRetries = options.maxRetries ?? 2;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.baseFetch = options.fetchImpl ?? globalThis.fetch;
    this.spentUsd = 0;
    this.receipts = [];

    const rawKey = options.privateKey ?? process.env.AGENT_PRIVATE_KEY ?? process.env.BIQ_PRIVATE_KEY ?? null;
    const normalizedKey = normalizePrivateKey(rawKey);
    this.walletAddress = null;
    this.x402 = null;
    this.payFetch = null;

    if (normalizedKey) {
      const account = privateKeyToAccount(normalizedKey);
      this.walletAddress = account.address;
      this.x402 = x402Client.fromConfig({
        schemes: [{ network: 'eip155:*', client: new ExactEvmScheme(account) }],
      });
      if (typeof this.x402.setSpendControls === 'function') {
        this.x402.setSpendControls({ maxAmountPerPayment: this.maxUsdPerCall });
      }
      if (typeof this.x402.onBeforePaymentCreation === 'function') {
        this.x402.onBeforePaymentCreation(async (ctx) => {
          const rawAmt = ctx?.selectedRequirements?.amount ?? ctx?.paymentRequirements?.amount;
          const usd = rawAmt !== undefined ? Number(rawAmt) / USDC_DECIMALS : 0;
          this.#assertWithinBudget(usd, ctx?.paymentRequired?.resource?.url ?? 'x402');
        });
      }
      this.payFetch = wrapFetchWithPayment(this.baseFetch, this.x402);
    }
  }

  get hasWallet() {
    return this.payFetch !== null;
  }

  get remainingSessionUsd() {
    return Math.max(0, Number((this.maxSessionUsd - this.spentUsd).toFixed(6)));
  }

  getLedger() {
    return {
      walletAddress: this.walletAddress,
      maxUsdPerCall: this.maxUsdPerCall,
      maxSessionUsd: this.maxSessionUsd,
      spentUsd: Number(this.spentUsd.toFixed(6)),
      remainingSessionUsd: this.remainingSessionUsd,
      settledCount: this.receipts.length,
      receipts: [...this.receipts],
    };
  }

  #assertWithinBudget(usd, endpoint) {
    if (!Number.isFinite(usd) || usd <= 0) return;
    if (usd > this.maxUsdPerCall + 1e-9) {
      throw new SpendLimitExceededError(
        `Refused x402 payment of $${usd.toFixed(4)} USDC for ${endpoint}: exceeds maxUsdPerCall ($${this.maxUsdPerCall.toFixed(4)})`,
        { endpoint, requestedUsd: usd, limitUsd: this.maxUsdPerCall, spentUsd: this.spentUsd },
      );
    }
    if (this.spentUsd + usd > this.maxSessionUsd + 1e-9) {
      throw new SpendLimitExceededError(
        `Refused x402 payment of $${usd.toFixed(4)} USDC for ${endpoint}: would exceed maxSessionUsd ($${this.maxSessionUsd.toFixed(4)}, already spent $${this.spentUsd.toFixed(4)})`,
        { endpoint, requestedUsd: usd, limitUsd: this.maxSessionUsd, spentUsd: this.spentUsd },
      );
    }
  }

  async #fetchWithTimeout(fn, url, init = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fn(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async inspectPrice(path, query = {}) {
    const cleanPath = sanitizeApiPath(path);
    const url = this.#buildUrl(cleanPath, query);
    const res = await this.#fetchWithTimeout(this.baseFetch, url, { method: 'GET' });
    if (res.status === 402) {
      const challenge = decodePaymentRequiredHeader(res.headers.get('payment-required'));
      const cost = extractUsdcCostFromChallenge(challenge);
      return {
        endpoint: cleanPath,
        url,
        requiresPayment: true,
        priceUsd: cost?.usd ?? null,
        atomicUsdc: cost?.atomic ?? null,
        network: cost?.network ?? null,
        payTo: cost?.payTo ?? null,
        resource: challenge?.resource ?? null,
      };
    }
    if (res.ok) {
      return { endpoint: cleanPath, url, requiresPayment: false, priceUsd: 0, atomicUsdc: '0' };
    }
    const text = await res.text().catch(() => '');
    throw new UpstreamApiError(`Price probe failed (${res.status}) for ${cleanPath}`, {
      status: res.status,
      endpoint: cleanPath,
      body: text.slice(0, 400),
    });
  }

  async request(path, { query = {}, allowPayment = false } = {}) {
    const cleanPath = sanitizeApiPath(path);
    const url = this.#buildUrl(cleanPath, query);

    if (!allowPayment) {
      return this.#executeJsonCall(this.baseFetch, url, cleanPath, false);
    }

    // Preflight unpaid probe so we can enforce exact budget before ever signing EIP-3009
    const probe = await this.#fetchWithTimeout(this.baseFetch, url, { method: 'GET' });
    if (probe.ok) {
      const payload = await probe.json();
      return { endpoint: cleanPath, url, paid: false, costUsd: 0, settlement: null, payload };
    }
    if (probe.status !== 402) {
      const body = await probe.text().catch(() => '');
      throw new UpstreamApiError(`Endpoint ${cleanPath} returned HTTP ${probe.status} (never charged)`, {
        status: probe.status,
        endpoint: cleanPath,
        body: body.slice(0, 500),
      });
    }

    const challenge = decodePaymentRequiredHeader(probe.headers.get('payment-required'));
    const cost = extractUsdcCostFromChallenge(challenge);
    const usd = cost?.usd ?? 0;
    this.#assertWithinBudget(usd, cleanPath);

    if (!this.payFetch) {
      throw new MissingWalletError(cleanPath);
    }

    const result = await this.#executeJsonCall(this.payFetch, url, cleanPath, true, usd);
    if (result.paid) {
      this.spentUsd = Number((this.spentUsd + usd).toFixed(6));
      this.receipts.push({
        timestamp: new Date().toISOString(),
        endpoint: cleanPath,
        costUsd: usd,
        network: result.settlement?.network ?? cost?.network ?? 'eip155:8453',
        payer: result.settlement?.payer ?? this.walletAddress,
        transaction: result.settlement?.transaction ?? null,
        explorerUrl: explorerUrlForReceipt(result.settlement),
      });
    }
    return result;
  }

  async #executeJsonCall(fetchFn, url, cleanPath, paidAttempt, expectedUsd = 0) {
    let lastErr;
    const attempts = paidAttempt ? 1 : this.maxRetries + 1;
    for (let i = 0; i < attempts; i += 1) {
      try {
        const res = await this.#fetchWithTimeout(fetchFn, url, { method: 'GET' });
        if (res.status === 402 && !paidAttempt) {
          throw new MissingWalletError(cleanPath);
        }
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          if (res.status >= 500 && i + 1 < attempts) {
            await new Promise((r) => setTimeout(r, 250 * (i + 1)));
            continue;
          }
          throw new UpstreamApiError(`Blockchain IQ returned HTTP ${res.status} on ${cleanPath}`, {
            status: res.status,
            endpoint: cleanPath,
            body: text.slice(0, 500),
          });
        }
        const payload = await res.json();
        const paymentHeader = res.headers.get('payment-response');
        let settlement = null;
        if (paymentHeader) {
          try {
            settlement = decodePaymentResponseHeader(paymentHeader);
          } catch {
            settlement = { raw: paymentHeader };
          }
        }
        const actuallyPaid = Boolean(settlement) || paidAttempt;
        return {
          endpoint: cleanPath,
          url,
          paid: actuallyPaid,
          costUsd: actuallyPaid ? expectedUsd : 0,
          settlement: settlement
            ? { ...settlement, explorerUrl: explorerUrlForReceipt(settlement) }
            : null,
          payload,
        };
      } catch (err) {
        if (err instanceof BiqError) throw err;
        lastErr = err;
        if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 250 * (i + 1)));
      }
    }
    throw new BiqError(`Network failure calling ${cleanPath}: ${lastErr?.message ?? 'unknown error'}`, {
      code: 'NETWORK_ERROR',
      endpoint: cleanPath,
      cause: lastErr,
    });
  }

  #buildUrl(cleanPath, query) {
    const url = new URL(cleanPath, this.baseUrl);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  // Convenience typed methods for top free and paid endpoints
  getCatalog() { return this.request('/api/x402/v1', { allowPayment: false }); }
  getFreeDashboards() { return this.request('/api/x402/v1/free/dashboards', { allowPayment: false }); }
  getOracleKeys() { return this.request('/api/x402/v1/oracle/keys', { allowPayment: false }); }
  getAgentTrustDemo() { return this.request('/api/x402/v1/agent-trust/demo', { allowPayment: false }); }
  getSample() { return this.request('/api/x402/v1/sample', { allowPayment: false }); }

  getMarketBrief() { return this.request('/api/x402/v1/brief', { allowPayment: true }); }
  getEventRisk({ days = 7, minImportance = 1 } = {}) {
    return this.request('/api/x402/v1/event-risk', { query: { days, minImportance }, allowPayment: true });
  }
  getMacro() { return this.request('/api/x402/v1/macro', { allowPayment: true }); }
  getStablecoins() { return this.request('/api/x402/v1/stablecoins', { allowPayment: true }); }
  getOraclePrice(symbol) {
    return this.request(`/api/x402/v1/oracle/price/${encodeURIComponent(String(symbol).toUpperCase())}`, { allowPayment: true });
  }
  getNetworkActivity(chain) {
    return this.request(`/api/x402/v1/network/${encodeURIComponent(String(chain).toLowerCase())}`, { allowPayment: true });
  }
  getCoinResearch(coin) {
    return this.request(`/api/x402/v1/research/${encodeURIComponent(String(coin).toLowerCase())}`, { allowPayment: true });
  }
}
