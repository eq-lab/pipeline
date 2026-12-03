// Journey registry, in run order; one module per journey: journeys/<chain>-<journey>.ts. See docs/e2e.md.

import type { Journey } from "../lib/journey";
import evmAml from "./evm-aml";
import evmLoan from "./evm-loan";
import evmLp from "./evm-lp";
import evmRisk from "./evm-risk";
import stellarAml from "./stellar-aml";
import stellarLoan from "./stellar-loan";
import stellarLp from "./stellar-lp";
import stellarMainnet from "./stellar-mainnet";
import stellarRisk from "./stellar-risk";

export const journeys: Journey[] = [stellarLp, stellarLoan, stellarRisk, stellarAml, evmLp, evmLoan, evmRisk, evmAml, stellarMainnet];
