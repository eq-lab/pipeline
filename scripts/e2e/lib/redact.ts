// Secret redaction for the e2e result and log artifacts; see docs/e2e.md.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { StackState } from "./journey";
import { MAINNET_SECRET_NAMES } from "./mainnet";
import { readJson } from "./stack";

const STELLAR_SECRET = /\bS[A-Z2-7]{55}\b/g;
// A prefixed name (deployerPrivateKey, JWT_SECRET) starts only where a [\w-] run starts: from inside a run,
// [\w-]* would rescan it at every position, quadratic on a long hex or base64 blob.
const NAMED =
  /((?:(?<![\w-])[\w-]*(?:private[ _-]?key|secret(?:[ _-]?key)?|token)|(?<![A-Za-z])(?:seed|mnemonic|password|passcode|otp|verification code))["']?\s*(?:[:=]|\bis\b)\s*["']?)[^\s"'&,;}]+/gi;
// A mnemonic is several words; NAMED would stop after the first one.
const MNEMONIC = /(?<![A-Za-z])(mnemonic["']?\s*[:=]\s*["']?)[a-z]+(?:[ \t]+[a-z]+)*/gi;
const SECRET_ENV =/KEY|SECRET|SEED|MNEMONIC|PASSWORD|PASSCODE|OTP|TOKEN/i;

export function envSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env)
    .filter(([name, value]) => SECRET_ENV.test(name) && value && value.length >= 6)
    .map(([, value]) => value!);
}

/** Secret-named values of this process's env, of the stack's generated env (stacks/<tag>/env.json), which check.ts never has in its own env, and of the mainnet dotenv file (the vendor key and seeds that env.json leaves out): E2E_MAINNET_ENV_FILE, else the one up.sh recorded in state.json. Throws when a mainnet stack's secrets are out of reach. */
export function stackSecrets(dir: string): string[] {
  const generated = readJson<Record<string, string>>(join(dir, "env.json")) ?? {};
  const state = readJson<StackState>(join(dir, "state.json"));
  const file = process.env.E2E_MAINNET_ENV_FILE || state?.mainnetEnvFile;
  const mainnet: NodeJS.ProcessEnv = file ? parseEnv(readFileSync(file, "utf8")) : {};
  const missing = state?.network === "mainnet" ? MAINNET_SECRET_NAMES.filter((name) => !process.env[name] && !mainnet[name]) : [];
  if (missing.length)
    throw new Error(`mainnet stack: the logs cannot be redacted without ${missing.join(", ")}: export them or set E2E_MAINNET_ENV_FILE to a file that has them${file ? ` (read ${file})` : ""}`);
  return [...new Set([...envSecrets(), ...envSecrets(generated), ...envSecrets(mainnet)])];
}

export function redact(text: string, secrets: string[] = envSecrets()): string {
  let out = text.replace(STELLAR_SECRET, "***").replace(MNEMONIC, "$1***").replace(NAMED, "$1***");
  // Longest first: a shorter secret that is a substring of a longer one would leave the longer one's tail.
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join("***");
  return out;
}

export function redactFile(path: string, secrets: string[] = envSecrets()): void {
  const text = readFileSync(path, "utf8");
  const out = redact(text, secrets);
  if (out !== text) writeFileSync(path, out);
}
