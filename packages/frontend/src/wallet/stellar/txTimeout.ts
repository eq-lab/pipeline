/** `setTimeout` for wallet-signed Stellar txs: custodial wallets (Fordefi) sign
 * in over 30 s (#2607). The frontend sets no auth-entry
 * `signatureExpirationLedger`. */
export const WALLET_TX_TIMEOUT_SECONDS = 300;
