// Journey registry, in run order; one module per journey: journeys/<chain>-<journey>.ts. See docs/e2e.md.

import type { Journey } from "../lib/journey";
import evmAml from "./evm-aml";
import evmLoan from "./evm-loan";
import evmLp from "./evm-lp";
import evmLpKyb from "./evm-lp-kyb";
import evmRisk from "./evm-risk";
import evmRouting from "./evm-routing";
import evmTrustee from "./evm-trustee";
import stellarAml from "./stellar-aml";
import stellarLoan from "./stellar-loan";
import stellarLp from "./stellar-lp";
import stellarMainnet from "./stellar-mainnet";
import stellarRace from "./stellar-race";
import stellarRisk from "./stellar-risk";
import stellarRouting from "./stellar-routing";

export const journeys: Journey[] = [stellarLp, stellarLoan, stellarRisk, stellarAml, stellarRouting, stellarRace, evmLp, evmLpKyb, evmLoan, evmRisk, evmTrustee, evmRouting, evmAml, stellarMainnet];
