// Refuses an e2e environment that could reach anything but this machine's stack; see docs/e2e.md "Guard".

export const STELLAR_CHAIN_ID = "99000001";
export const EVM_CHAIN_ID = "31337";
export const STANDALONE_PASSPHRASE = "Standalone Network ; February 2017";
export const MAINNET_CHAIN_ID = "99000002";
export const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";
export const E2E_DATABASE = "pipeline_e2e";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const HOST_KEYS = new Set(["PATH", "HOME"]);

/** The Stellar chain a stack may reach: the local quickstart, or (stellar-mainnet profile) mainnet through exactly these hosts. */
export interface GuardNetwork {
  chainId: string;
  passphrase: string;
  hosts: string[];
}
export const LOCAL_NETWORK: GuardNetwork = { chainId: STELLAR_CHAIN_ID, passphrase: STANDALONE_PASSPHRASE, hosts: [] };

export interface GuardInput {
  env: Record<string, string | undefined>;
  generated?: Record<string, string>;
  postgresPort: number;
  network?: GuardNetwork;
}

const passphraseName = (net: GuardNetwork) => (net.passphrase === STANDALONE_PASSPHRASE ? "the standalone passphrase" : `"${net.passphrase}"`);

export function checkValue(key: string, value: string, postgresPort: number, net: GuardNetwork = LOCAL_NETWORK): string[] {
  const out: string[] = [];
  const chains = new Set([net.chainId, EVM_CHAIN_ID]);
  const appChains: Record<string, string> = { VITE_STELLAR_CHAIN_ID: net.chainId, VITE_EVM_CHAIN_ID: EVM_CHAIN_ID };
  if (value.includes("stage.eqlab.net")) out.push(`${key}: points at stage.eqlab.net`);
  for (const raw of value.match(/[a-z][a-z0-9+.-]*:\/\/[^\s,"']+/gi) ?? []) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      out.push(`${key}: unparsable URL ${raw}`);
      continue;
    }
    if (!LOCAL_HOSTS.has(url.hostname) && !net.hosts.includes(url.hostname)) out.push(`${key}: ${url.hostname} is not localhost`);
    if (/^postgres(ql)?:$/.test(url.protocol) && (!LOCAL_HOSTS.has(url.hostname) || Number(url.port) !== postgresPort || url.pathname !== `/${E2E_DATABASE}`))
      out.push(`${key}: database must be localhost:${postgresPort}/${E2E_DATABASE}`);
  }
  if (/PASSPHRASE$/.test(key) && value !== net.passphrase) out.push(`${key}: not ${passphraseName(net)}`);
  const chainId = /^CHAIN_(\d+)_/.exec(key)?.[1];
  if (chainId && !chains.has(chainId)) out.push(`${key}: chain ${chainId} is not a local chain`);
  if (/^(CHAINS|DEFAULT_CHAIN_ID)$/.test(key))
    for (const id of chainList(value)) if (!chains.has(id)) out.push(`${key}: chain ${id} is not a local chain`);
  if (key in appChains && value !== appChains[key]) out.push(`${key}: chain ${value} is not the local chain ${appChains[key]}`);
  return out;
}

const chainList = (value: string) => value.split(",").map((s) => s.trim());

export function guard({ env, generated, postgresPort, network: net = LOCAL_NETWORK }: GuardInput): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || HOST_KEYS.has(key)) continue;
    if (generated && generated[key] !== value) out.push(`${key}: not from this tag's generated env`);
    out.push(...checkValue(key, value, postgresPort, net));
  }
  const passphrase = env[`CHAIN_${net.chainId}_STELLAR_NETWORK_PASSPHRASE`];
  if (env.CHAINS !== undefined && chainList(env.CHAINS).includes(net.chainId) && passphrase !== net.passphrase)
    out.push(`CHAIN_${net.chainId}_STELLAR_NETWORK_PASSPHRASE: must be set to ${passphraseName(net)}`);
  return out;
}
