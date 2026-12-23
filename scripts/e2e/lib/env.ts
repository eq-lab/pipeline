// The generated env of a local stack: every variable api, worker and the apps read; see docs/e2e.md "Local stack".

import { FORDEFI, ROLE_VAULTS } from "./fordefi";
import {
  E2E_DATABASE,
  EVM_CHAIN_ID,
  STANDALONE_PASSPHRASE,
  STELLAR_CHAIN_ID,
} from "./guard";

export const PORTS = {
  postgres: 54329,
  minio: 59000,
  stellar: 58000,
  fakes: 58090,
  api: 58080,
  lp: 55173,
  trustee: 55174,
  evm: 58545,
};
export type Ports = typeof PORTS;

export const SPACES = {
  key: "e2eminio",
  secret: "e2eminiosecret",
  bucket: "pipeline-e2e",
  region: "us-east-1",
};

export interface Addresses {
  usdc: string;
  plusd: string;
  access_manager: string;
  deposit_manager: string;
  withdrawal_queue: string;
  staked_pl_usd: string;
  pocket: string;
  loan_registry: string;
  collateral_registry: string;
  deal_token_factory: string;
  minter: string;
}

export interface Accounts {
  issuer: string;
  verifierSecret: string;
  relayerSecret: string;
  depositCustodian: string;
  withdrawalCustodian: string;
  capitalWallet: string;
  browserLpSecret: string;
  /** The mock USDC's issuer on the local network; set, it configures deposit routing through the Fordefi stand-in. */
  usdcIssuer?: string;
  /** Wallet 1 on the stellar-mainnet profile; the local stack's is the withdrawal custodian. */
  cleanWallet?: string;
}

export interface StellarDeployment {
  addresses: Addresses;
  accounts: Accounts;
  /** A ledger the local RPC still holds, taken before the deploy: getEvents refuses a startLedger below its oldest ledger, and 0 always is. */
  startLedger: number;
}

/** Keys of pipeline-contracts' deployments/anvil-<tag>.json, plus the mock USDC. */
export const EVM_CONTRACTS = [
  "AccessManager",
  "WhitelistRegistry",
  "PipelineUSD",
  "StakedPipelineUSD",
  "PipelinePocket",
  "PipelineLoanRegistry",
  "PipelineLoanRegistryReader",
  "PipelineSecurityRecordNft",
  "PipelineSecurityRegistry",
  "PipelineSecurityRegistryReader",
  "PipelineDealTokenFactory",
  "PipelineMinter",
  "PipelineMinterReader",
  "PipelineDepositManager",
  "PipelineWithdrawalQueue",
] as const;
export type EvmAddresses = Record<
  (typeof EVM_CONTRACTS)[number] | "USDC",
  string
>;

/** The trustee app's EVM vaults, one per signing role as in production, with the AccessManager roles that guard the role's calls in the pinned contracts; see docs/e2e.md "EVM trustee journey". */
export const EVM_VAULTS = {
  RISK_COUNCIL: ["RISK_COUNCIL_ROLE", "LOAN_REGISTRY_MANAGER_ADMIN_ROLE", "SECURITY_RISK_COUNCIL_ROLE", "MINTER_OPS_ROLE"],
  TRUSTEE: ["LOAN_REGISTRY_MANAGER_ADMIN_ROLE", "MINTER_OPS_ROLE"],
  CASH_REPORTER: ["MINT_CALLER_ROLE"],
  SECURITY_AGENT: ["SECURITY_AGENT_ROLE"],
  INSPECTION_OPERATOR: ["SECURITY_INSPECTION_OPERATOR_ROLE"],
} as const;
export type EvmVault = keyof typeof EVM_VAULTS;
export const EVM_VAULT_NAMES = Object.keys(EVM_VAULTS) as EvmVault[];
export const byVault = <T>(of: (vault: EvmVault) => T) => Object.fromEntries(EVM_VAULT_NAMES.map((v) => [v, of(v)])) as Record<EvmVault, T>;
/** One variable per key: check.ts redacts each value of env.json from the logs. */
export const vaultKeyVar = (vault: EvmVault) => `E2E_EVM_${vault}_KEY`;

export interface EvmDeployment {
  addresses: EvmAddresses;
  /** Private keys of the relayer (whitelist manager), the verifier and the LP app's e2e test wallet; the capital wallet's and the custodian's (wallet 1) addresses. */
  accounts: {
    relayerKey: string;
    verifierKey: string;
    capitalWallet: string;
    custodian: string;
    browserLpKey: string;
    /** A second account of the LP app's test wallet that never holds sPLUSD: the non-holder of a default pocket. */
    bystanderKey: string;
    vaultKeys: Record<EvmVault, string>;
  };
  /** The last deploy block: from block 0 the price poller would retry a block without sPLUSD until block 300 exists. */
  pricePollerStartBlock: number;
}

/** The Stellar network the stack's components talk to; the local quickstart unless the stellar-mainnet profile passes mainnet. */
export interface StellarNetwork {
  id: string;
  passphrase: string;
  rpc: string;
  horizon: string;
}

export const localStellar = (p: Ports): StellarNetwork => ({
  id: STELLAR_CHAIN_ID,
  passphrase: STANDALONE_PASSPHRASE,
  rpc: `http://localhost:${p.stellar}/rpc`,
  horizon: `http://localhost:${p.stellar}`,
});

export interface EnvInput {
  ports: Ports;
  jwt: { privatePem: string; publicPem: string };
  stellar?: StellarDeployment;
  evm?: EvmDeployment;
  network?: StellarNetwork;
  /** The real vendor (stellar-mainnet profile); the local stand-in in fakes.ts otherwise. */
  intercepta?: { key: string; url: string };
  /** The real Fordefi and routing env (stellar-mainnet profile); the stand-in's otherwise. */
  fordefi?: Record<string, string>;
}

export function generateEnv({
  ports: p,
  jwt,
  stellar,
  evm,
  network,
  intercepta,
  fordefi: realFordefi,
}: EnvInput): Record<string, string> {
  if (!stellar && !evm) throw new Error("generateEnv needs at least one chain");
  const fakes = `http://localhost:${p.fakes}`;
  const db = `postgres://pipeline:pipeline@localhost:${p.postgres}/${E2E_DATABASE}`;
  const net = network ?? localStellar(p);
  const chains = [...(stellar ? [net.id] : []), ...(evm ? [EVM_CHAIN_ID] : [])];
  // `staff` and the signing roles come only from an email session plus Fordefi (#2650, #2797): through each role vault's vault group on the local Stellar chain, else through the user group.
  const roles = Object.fromEntries(
    ROLE_VAULTS.map((t) => [
      t.role,
      {
        group: t.group,
        app_roles: ["staff", t.role],
        vaults: stellar?.accounts.usdcIssuer
          ? {
              [net.id]: {
                vault_id: t.vaultId,
                vault_address: t.vault.publicKey(),
              },
            }
          : {},
      },
    ]),
  );
  roles.originator = {
    group: FORDEFI.originator.group,
    app_roles: ["staff", "originator"],
    vaults: {},
  };
  const fordefi: Record<string, string> =
    realFordefi ??
    (evm || stellar?.accounts.usdcIssuer
      ? {
          FORDEFI_API_USER_TOKEN: FORDEFI.token,
          FORDEFI_API_SIGNING_KEY: FORDEFI.signingPem,
          FORDEFI_BASE_URL: `${fakes}/fordefi`,
          FORDEFI_ROLES: JSON.stringify(roles),
          FORDEFI_ROLE_SYNC_INTERVAL_SECS: "5",
        }
      : {});
  return {
    ...fordefi,
    DATABASE_URL: db,
    POSTGRES_URL: db,
    RUST_LOG: "info",
    ...(intercepta
      ? {
          INTERCEPTA_API_KEY: intercepta.key,
          INTERCEPTA_BASE_URL: intercepta.url,
        }
      : {
          INTERCEPTA_API_KEY: "e2e-intercepta-key",
          INTERCEPTA_BASE_URL: `${fakes}/intercepta`,
          INTERCEPTA_TIMEOUT_SECS: "2",
        }),
    SUMSUB_APP_TOKEN: "e2e-app-token",
    SUMSUB_SECRET_KEY: "e2e-secret-key",
    SUMSUB_BASE_URL: `${fakes}/sumsub`,
    SUMSUB_VERIFICATION_LEVEL: "e2e-level",
    SUMSUB_WEBHOOK_SECRET_KEY: "e2e-webhook-secret",
    SUMSUB_SANDBOX: "true",
    API_PORT: String(p.api),
    IPFS_GATEWAY_URL: `${fakes}/ipfs/`,
    JOB_INDEXER_IPFS_GATEWAY_URL: `${fakes}/ipfs/`,
    // Real newlines: the env goes straight to the process, and JwtKeys::from_pem does not unescape "\n".
    JWT_ES256_PRIVATE_KEY_PEM: jwt.privatePem.trim(),
    JWT_ES256_PUBLIC_KEY_PEM: jwt.publicPem.trim(),
    EMAIL_DEV_LOG: "true",
    SENDGRID_BASE_URL: `${fakes}/sendgrid`,
    APP_BASE_URL: `http://localhost:${p.lp}`,
    CHAINS: chains.join(","),
    DEFAULT_CHAIN_ID: chains[0],
    JOB_INDEXER_ENABLED: "true",
    JOB_PRICE_POLLER_ENABLED: "true",
    JOB_RELAYER_ENABLED: "true",
    JOB_KYC_ENABLED: "false",
    JOB_ASSET_PRICE_COLLECTOR_ENABLED: "true",
    JOB_ASSET_PRICE_COLLECTOR_INTERVAL: "DAYS",
    JOB_ASSET_PRICE_COLLECTOR_RETENTION: "90",
    JOB_INDEXER_POLLING_INTERVAL_MS: "500",
    JOB_RELAYER_INTERVAL_SECS: "5",
    PRICE_PROVIDER_ALLOW_NON_MARKET: "true",
    METALPRICE_API_KEY: "e2e",
    METALPRICE_BASE_URL: `${fakes}/metalprice`,
    SPACES_ACCESS_KEY_ID: SPACES.key,
    SPACES_SECRET_ACCESS_KEY: SPACES.secret,
    SPACES_ENDPOINT: `http://localhost:${p.minio}`,
    SPACES_REGION: SPACES.region,
    SPACES_BUCKET: SPACES.bucket,
    VITE_API_BASE_URL: `http://localhost:${p.api}`,
    VITE_WALLETCONNECT_PROJECT_ID: "e2e",
    VITE_E2E_CAPTCHA: "1",
    // Without the EVM chain a dead local port, so the apps never fall back to a public EVM node.
    VITE_EVM_RPC_URL: `http://localhost:${p.evm}`,
    // Likewise without the Stellar chain: the apps would otherwise default to the public Stellar testnet.
    VITE_STELLAR_NETWORK_PASSPHRASE: net.passphrase,
    VITE_STELLAR_CHAIN_ID: net.id,
    VITE_STELLAR_HORIZON_URL: net.horizon,
    VITE_STELLAR_RPC_URL: net.rpc,
    ...(stellar && stellarEnv(net, stellar)),
    ...(evm && evmEnv(p, evm)),
  };
}

function stellarEnv(
  { id: ID, passphrase, rpc }: StellarNetwork,
  { addresses: a, accounts: k, startLedger }: StellarDeployment,
): Record<string, string> {
  if (!Number.isInteger(startLedger) || startLedger < 1)
    throw new Error(
      `startLedger must be a positive ledger, got ${startLedger}`,
    );
  const S = `CHAIN_${ID}_STELLAR`;
  const cleanWallet =
    k.cleanWallet ?? (k.usdcIssuer && k.withdrawalCustodian);
  return {
    JOB_INDEXER_STELLAR_ASSET_ID: a.usdc,
    [`CHAIN_${ID}_TYPE`]: "stellar",
    [`CHAIN_${ID}_AML_PROVIDER`]: "intercepta",
    [`CHAIN_${ID}_KYT_PROVIDER`]: "intercepta",
    [`${S}_RPC_URL`]: rpc,
    [`${S}_NETWORK_PASSPHRASE`]: passphrase,
    [`${S}_START_BLOCK`]: String(startLedger),
    [`${S}_INDEXER_DEPOSIT_MANAGER_ADDRESS`]: a.deposit_manager,
    [`${S}_INDEXER_WITHDRAWAL_QUEUE_ADDRESS`]: a.withdrawal_queue,
    [`${S}_INDEXER_WITHDRAWAL_QUEUE_WALLET_ADDRESS`]: k.withdrawalCustodian,
    [`${S}_INDEXER_STAKED_PLUSD_ADDRESS`]: a.staked_pl_usd,
    [`${S}_INDEXER_LOAN_REGISTRY_ADDRESS`]: a.loan_registry,
    [`${S}_INDEXER_MINTER_ADDRESS`]: a.minter,
    [`${S}_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS`]: a.deal_token_factory,
    [`${S}_INDEXER_POCKET_ADDRESS`]: a.pocket,
    [`${S}_INDEXER_SECURITY_REGISTRY_ADDRESS`]: a.collateral_registry,
    [`${S}_INDEXER_PLUSD_ADDRESS`]: a.plusd,
    [`${S}_INDEXER_ACCESS_MANAGER_ADDRESS`]: a.access_manager,
    [`${S}_INDEXER_POLLING_INTERVAL_MS`]: "500",
    [`${S}_PRICE_POLLER_STAKED_PLUSD_ADDRESS`]: a.staked_pl_usd,
    [`${S}_PRICE_POLLER_RPC_URL`]: rpc,
    [`${S}_PRICE_POLLER_NETWORK_PASSPHRASE`]: passphrase,
    [`${S}_PRICE_POLLER_POLL_INTERVAL_SECS`]: "10",
    [`CHAIN_${ID}_RELAYER_STELLAR_ACCESS_MANAGER_ID`]: a.access_manager,
    [`CHAIN_${ID}_RELAYER_STELLAR_PLUSD_SAC_ID`]: a.plusd,
    [`CHAIN_${ID}_RELAYER_STELLAR_SIGNER_SECRET`]: k.relayerSecret,
    [`CHAIN_${ID}_RELAYER_STELLAR_RPC_URL`]: rpc,
    [`CHAIN_${ID}_RELAYER_STELLAR_NETWORK_PASSPHRASE`]: passphrase,
    STELLAR_VERIFIER_SECRET: k.verifierSecret,
    [`CHAIN_${ID}_API_STELLAR_DM_CONTRACT_ID`]: a.deposit_manager,
    [`CHAIN_${ID}_API_STELLAR_WQ_CONTRACT_ID`]: a.withdrawal_queue,
    [`CHAIN_${ID}_API_STELLAR_NETWORK_PASSPHRASE`]: passphrase,
    [`CHAIN_${ID}_API_STELLAR_WITHDRAWAL_QUEUE_WALLET_ID`]:
      k.withdrawalCustodian,
    [`${S}_API_LOAN_REGISTRY_ADDRESS`]: a.loan_registry,
    [`${S}_API_POCKET_ADDRESS`]: a.pocket,
    [`${S}_API_SECURITY_REGISTRY_ADDRESS`]: a.collateral_registry,
    [`${S}_API_PLUSD_ADDRESS`]: a.plusd,
    [`${S}_API_MINTER_ADDRESS`]: a.minter,
    // The apps' e2e test wallet runs on the standalone network only; on mainnet the browser uses a real wallet.
    ...(k.browserLpSecret && {
      E2E_WALLET_SECRET: k.browserLpSecret,
      VITE_E2E_WALLET: "1",
    }),
    VITE_STELLAR_DEPOSIT_MANAGER_ID: a.deposit_manager,
    VITE_STELLAR_WITHDRAWAL_QUEUE_ID: a.withdrawal_queue,
    VITE_STELLAR_STAKED_PLUSD_ID: a.staked_pl_usd,
    VITE_STELLAR_PLUSD_ISSUER_ID: k.issuer,
    VITE_STELLAR_USDC_ID: a.usdc,
    VITE_STELLAR_USDC_CUSTODY_ID: k.depositCustodian,
    VITE_STELLAR_LOAN_REGISTRY_ID: a.loan_registry,
    VITE_STELLAR_LOAN_REGISTRY_EXECUTOR_ID: a.access_manager,
    VITE_STELLAR_SECURITY_REGISTRY_ID: a.collateral_registry,
    VITE_STELLAR_YIELD_MINTER_ID: a.minter,
    VITE_STELLAR_POCKET_ID: a.pocket,
    VITE_STELLAR_DEAL_TOKEN_FACTORY_ID: a.deal_token_factory,
    VITE_STELLAR_CAPITAL_WALLET_ID: k.capitalWallet,
    ...(k.usdcIssuer && {
      [`CHAIN_${ID}_FORDEFI_VAULT_ID`]: FORDEFI.stellar.vaultId,
      [`CHAIN_${ID}_FORDEFI_VAULT_ADDRESS`]: FORDEFI.stellar.vault.publicKey(),
      [`CHAIN_${ID}_FORDEFI_CHAIN`]: FORDEFI.stellar.chain,
      [`CHAIN_${ID}_DEPOSIT_ROUTING_ASSET`]: `USDC:${k.usdcIssuer}`,
      [`CHAIN_${ID}_DEPOSIT_ROUTING_CLEAN_WALLET`]: k.withdrawalCustodian,
      [`CHAIN_${ID}_DEPOSIT_ROUTING_FLAGGED_WALLET`]:
        FORDEFI.stellarFlaggedWallet.publicKey(),
      // Each backend ignores its custody list without a ramp list; stellar-mainnet has no ramp account to name.
      [`CHAIN_${ID}_API_STELLAR_RAMP_ADDRESSES`]:
        FORDEFI.stellarRampWallet.publicKey(),
      JOB_INDEXER_STELLAR_CUSTODY_ADDRESSES: k.withdrawalCustodian,
      JOB_INDEXER_STELLAR_RAMP_ADDRESSES: FORDEFI.stellarRampWallet.publicKey(),
    }),
    ...(cleanWallet && {
      [`CHAIN_${ID}_API_STELLAR_CUSTODY_ADDRESSES`]: cleanWallet,
      VITE_STELLAR_CLEAN_WALLET_ID: cleanWallet,
    }),
  };
}

function evmEnv(
  p: Ports,
  { addresses: a, accounts: k, pricePollerStartBlock }: EvmDeployment,
): Record<string, string> {
  const C = `CHAIN_${EVM_CHAIN_ID}`;
  const E = `${C}_EVM`;
  return {
    [`${C}_AML_PROVIDER`]: "intercepta",
    [`${C}_KYT_PROVIDER`]: "intercepta",
    [`${E}_RPC_URL`]: `http://localhost:${p.evm}`,
    [`${E}_INDEXER_DEPOSIT_MANAGER_ADDRESS`]: a.PipelineDepositManager,
    [`${E}_INDEXER_WITHDRAWAL_QUEUE_ADDRESS`]: a.PipelineWithdrawalQueue,
    [`${E}_INDEXER_STAKED_PLUSD_ADDRESS`]: a.StakedPipelineUSD,
    [`${E}_INDEXER_LOAN_REGISTRY_ADDRESS`]: a.PipelineLoanRegistry,
    [`${E}_INDEXER_LOAN_REGISTRY_READER_ADDRESS`]: a.PipelineLoanRegistryReader,
    [`${E}_INDEXER_MINTER_ADDRESS`]: a.PipelineMinter,
    [`${E}_INDEXER_SECURITY_REGISTRY_ADDRESS`]: a.PipelineSecurityRegistry,
    [`${E}_INDEXER_SECURITY_RECORD_NFT_ADDRESS`]: a.PipelineSecurityRecordNft,
    [`${E}_INDEXER_SECURITY_REGISTRY_READER_ADDRESS`]: a.PipelineSecurityRegistryReader,
    [`${E}_INDEXER_DEAL_TOKEN_FACTORY_ADDRESS`]: a.PipelineDealTokenFactory,
    [`${E}_INDEXER_PLUSD_ADDRESS`]: a.PipelineUSD,
    [`${E}_INDEXER_ACCESS_MANAGER_ADDRESS`]: a.AccessManager,
    [`${E}_INDEXER_LOG_CONFIRMATIONS_DELAY`]: "0",
    TRUSTEE_EVM_TX_STATUS_INTERVAL_SECS: "5",
    [`${E}_PRICE_POLLER_STAKED_PLUSD_ADDRESS`]: a.StakedPipelineUSD,
    [`${E}_PRICE_POLLER_POLL_INTERVAL_SECS`]: "10",
    // The default samples every 300th block, which an anvil run never reaches, so the share price would never move.
    [`${E}_PRICE_POLLER_BLOCK_INTERVAL`]: "1",
    [`${E}_PRICE_POLLER_START_BLOCK`]: String(pricePollerStartBlock),
    [`${C}_RELAYER_SIGNER_KEY`]: k.relayerKey,
    [`${C}_RELAYER_REGISTRY_ADDRESS`]: a.WhitelistRegistry,
    [`${C}_SIGNER_KEY`]: k.verifierKey,
    [`${C}_DM_ADDRESS`]: a.PipelineDepositManager,
    [`${C}_WQ_ADDRESS`]: a.PipelineWithdrawalQueue,
    [`${E}_API_LOAN_REGISTRY_ADDRESS`]: a.PipelineLoanRegistry,
    [`${E}_API_SECURITY_REGISTRY_ADDRESS`]: a.PipelineSecurityRegistry,
    [`${E}_API_SECURITY_RECORD_NFT_ADDRESS`]: a.PipelineSecurityRecordNft,
    [`${E}_API_CUSTODY_ADDRESSES`]: k.custodian,
    [`${E}_API_RAMP_ADDRESSES`]: FORDEFI.evmRampWallet,
    // The worker tracks no transfers without the asset address.
    [`JOB_INDEXER_EVM_${EVM_CHAIN_ID}_ASSET_ADDRESS`]: a.USDC,
    [`JOB_INDEXER_EVM_${EVM_CHAIN_ID}_CUSTODY_ADDRESSES`]: k.custodian,
    [`JOB_INDEXER_EVM_${EVM_CHAIN_ID}_RAMP_ADDRESSES`]: FORDEFI.evmRampWallet,
    [`${C}_FORDEFI_VAULT_ID`]: FORDEFI.evm.vaultId,
    [`${C}_FORDEFI_VAULT_ADDRESS`]: FORDEFI.evm.vault,
    [`${C}_FORDEFI_CHAIN`]: FORDEFI.evm.chain,
    [`${C}_DEPOSIT_ROUTING_ASSET`]: a.USDC,
    [`${C}_DEPOSIT_ROUTING_CLEAN_WALLET`]: k.custodian,
    [`${C}_DEPOSIT_ROUTING_FLAGGED_WALLET`]: FORDEFI.evmFlaggedWallet,
    VITE_EVM_CLEAN_WALLET_ADDRESS: k.custodian,
    VITE_EVM_CHAIN_ID: EVM_CHAIN_ID,
    VITE_DEPOSIT_MANAGER_ADDRESS: a.PipelineDepositManager,
    VITE_WITHDRAWAL_QUEUE_ADDRESS: a.PipelineWithdrawalQueue,
    VITE_STAKED_PLUSD_ADDRESS: a.StakedPipelineUSD,
    VITE_EVM_LOAN_REGISTRY_ADDRESS: a.PipelineLoanRegistry,
    VITE_EVM_LOAN_REGISTRY_READER_ADDRESS: a.PipelineLoanRegistryReader,
    VITE_EVM_MINTER_ADDRESS: a.PipelineMinter,
    VITE_EVM_CAPITAL_WALLET_ADDRESS: k.capitalWallet,
    E2E_EVM_WALLET_KEY: k.browserLpKey,
    E2E_EVM_BYSTANDER_KEY: k.bystanderKey,
    VITE_EVM_POCKET_ADDRESS: a.PipelinePocket,
    VITE_EVM_ENABLED: "true",
    VITE_EVM_ACCESS_MANAGER_ADDRESS: a.AccessManager,
    VITE_EVM_DEAL_TOKEN_FACTORY_ADDRESS: a.PipelineDealTokenFactory,
    VITE_EVM_SECURITY_REGISTRY_ADDRESS: a.PipelineSecurityRegistry,
    VITE_EVM_SECURITY_RECORD_NFT_ADDRESS: a.PipelineSecurityRecordNft,
    VITE_EVM_USDC_ADDRESS: a.USDC,
    ...Object.fromEntries(EVM_VAULT_NAMES.map((v) => [vaultKeyVar(v), k.vaultKeys[v]])),
    E2E_EVM_MINTER_READER_ADDRESS: a.PipelineMinterReader,
    VITE_E2E_WALLET: "1",
  };
}
