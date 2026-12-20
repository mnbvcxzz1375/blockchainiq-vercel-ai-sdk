// Typed error classes for Blockchain IQ x402 v2 Vercel AI SDK integration.

export class BiqError extends Error {
  constructor(message, { code = 'BIQ_ERROR', status = null, endpoint = null, cause = undefined } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'BiqError';
    this.code = code;
    this.status = status;
    this.endpoint = endpoint;
  }
}

export class MissingWalletError extends BiqError {
  constructor(endpoint) {
    super(
      `Paid endpoint "${endpoint}" requires AGENT_PRIVATE_KEY (or privateKey option) holding Base USDC. Settlement is gasless via EIP-3009.`,
      { code: 'MISSING_WALLET', status: 402, endpoint },
    );
    this.name = 'MissingWalletError';
  }
}

export class SpendLimitExceededError extends BiqError {
  constructor(message, { endpoint = null, requestedUsd = null, limitUsd = null, spentUsd = null } = {}) {
    super(message, { code: 'SPEND_LIMIT_EXCEEDED', status: 402, endpoint });
    this.name = 'SpendLimitExceededError';
    this.requestedUsd = requestedUsd;
    this.limitUsd = limitUsd;
    this.spentUsd = spentUsd;
  }
}

export class UpstreamApiError extends BiqError {
  constructor(message, { status, endpoint, body = null } = {}) {
    super(message, { code: 'UPSTREAM_API_ERROR', status, endpoint });
    this.name = 'UpstreamApiError';
    this.body = body;
  }
}
