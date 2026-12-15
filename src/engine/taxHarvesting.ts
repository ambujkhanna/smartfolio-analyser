import type { ExternalTaxEntry } from "../domain/tax";
import type { CanonicalTransaction } from "../domain/transaction";
import type { LedgerResult, RealizedSale } from "./buildLedger";

export interface TaxRuleSet {
  financialYear: string;
  effectiveFrom: string;
  effectiveTo: string;
  listedEquityStcgRate: number;
  listedEquityLtcgRate: number;
  listedEquityLtcgExemption: number;
  holdingPeriodMonths: number;
}

export const TAX_RULES: Record<string, TaxRuleSet> = {
  "2026-27": {
    financialYear: "2026-27",
    effectiveFrom: "2026-04-01",
    effectiveTo: "2027-03-31",
    listedEquityStcgRate: 0.20,
    listedEquityLtcgRate: 0.125,
    listedEquityLtcgExemption: 125000,
    holdingPeriodMonths: 12,
  },
};

export interface TaxHarvestingSummary {
  financialYear: string;
  zerodhaStcg: number;
  zerodhaLtcg: number;
  externalStcg: number;
  externalLtcg: number;
  stcgBeforeSetoff: number;
  ltcgBeforeSetoff: number;
  stclAvailable: number;
  ltclAvailable: number;
  stclUsedAgainstStcg: number;
  stclUsedAgainstLtcg: number;
  ltclUsedAgainstLtcg: number;
  remainingStcg: number;
  remainingLtcg: number;
  taxableLtcg: number;
  remainingStcgLossTarget: number;
  remainingLtcgLossTarget: number;
  estimatedStcgTax: number;
  estimatedLtcgTax: number;
  estimatedBaseTax: number;
  unknownAllocationCount: number;
  incompleteLedger: boolean;
  assumptions: string[];
}

function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const targetMonth = month - 1 + months;
  const targetYear = year + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, normalizedMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function isInFinancialYear(date: string, rules: TaxRuleSet): boolean {
  return date >= rules.effectiveFrom && date <= rules.effectiveTo;
}

/** A listed share is long-term only after more than 12 calendar months have elapsed. */
function isLongTerm(acquiredAt: string, soldAt: string, months: number): boolean {
  return soldAt > addMonths(acquiredAt, months);
}

function sumExternal(entries: ExternalTaxEntry[], fy: string, category: "stcg" | "ltcg"): number {
  return entries
    .filter((entry) => entry.financialYear === fy && entry.category === category)
    .reduce((sum, entry) => sum + entry.amount, 0);
}

function classifySales(
  sales: RealizedSale[],
  rules: TaxRuleSet,
): { stcg: number; ltcg: number; unknown: number } {
  let stcg = 0;
  let ltcg = 0;
  let unknown = 0;
  for (const sale of sales) {
    if (!isInFinancialYear(sale.soldAt, rules)) continue;
    // Only Indian listed-equity ISINs are assigned the special-rate categories here.
    // Mutual funds, unlisted securities and other assets need their own rule set.
    if (!/(?:^|:)INE[A-Z0-9]{9}$/.test(sale.instrumentId)) {
      unknown += sale.allocations.length || 1;
      continue;
    }
    for (const allocation of sale.allocations) {
      if (!allocation.acquiredAt || allocation.gain === null) {
        unknown += 1;
        continue;
      }
      if (isLongTerm(allocation.acquiredAt, sale.soldAt, rules.holdingPeriodMonths)) ltcg += allocation.gain;
      else stcg += allocation.gain;
    }
  }
  return { stcg, ltcg, unknown };
}

export function calculateTaxHarvesting(
  ledger: LedgerResult | null,
  transactions: CanonicalTransaction[],
  externalEntries: ExternalTaxEntry[],
  financialYear: string,
): TaxHarvestingSummary {
  const rules = TAX_RULES[financialYear] ?? TAX_RULES["2026-27"]!;
  const classified = classifySales(
    ledger?.instruments.flatMap((instrument) => instrument.realizedSales) ?? [],
    rules,
  );
  const externalStcg = sumExternal(externalEntries, financialYear, "stcg");
  const externalLtcg = sumExternal(externalEntries, financialYear, "ltcg");
  const stcgBeforeSetoff = classified.stcg + externalStcg;
  const ltcgBeforeSetoff = classified.ltcg + externalLtcg;

  // Capital-loss set-off: STCL can offset either category; LTCL can offset only LTCG.
  const stclAvailable = Math.max(0, -stcgBeforeSetoff);
  const ltclAvailable = Math.max(0, -ltcgBeforeSetoff);
  const positiveStcg = Math.max(0, stcgBeforeSetoff);
  const positiveLtcg = Math.max(0, ltcgBeforeSetoff);
  const stclUsedAgainstStcg = Math.min(stclAvailable, positiveStcg);
  const stcgAfterStcl = positiveStcg - stclUsedAgainstStcg;
  const stclUsedAgainstLtcg = Math.min(stclAvailable - stclUsedAgainstStcg, positiveLtcg);
  const ltclUsedAgainstLtcg = Math.min(ltclAvailable, positiveLtcg - stclUsedAgainstLtcg);
  const remainingStcg = Math.max(0, stcgAfterStcl);
  const remainingLtcg = Math.max(0, positiveLtcg - stclUsedAgainstLtcg - ltclUsedAgainstLtcg);
  const taxableLtcg = Math.max(0, remainingLtcg - rules.listedEquityLtcgExemption);
  const remainingStcgLossTarget = remainingStcg;
  const remainingLtcgLossTarget = Math.max(0, remainingLtcg - rules.listedEquityLtcgExemption);
  const estimatedStcgTax = remainingStcg * rules.listedEquityStcgRate;
  const estimatedLtcgTax = taxableLtcg * rules.listedEquityLtcgRate;
  const assumptions = [
    "Assumes the listed-equity special-rate and STT conditions are satisfied for the Zerodha trades classified here.",
    "External entries are treated as already classified net STCG/LTCG amounts; enter gains as positive and losses as negative.",
    "The ₹1,25,000 LTCG threshold is applied once to the combined taxpayer-level eligible LTCG for this financial year.",
    "Estimate excludes surcharge, cess, other income, rebate interactions and tax on non-equity assets.",
    "Incomplete acquisition history, unknown cost basis and unsupported instrument types are excluded from the classified Zerodha totals.",
    "Brought-forward STCL/LTCL from earlier financial years are not yet included in this release.",
  ];
  if (transactions.length === 0) assumptions.push("No Zerodha transaction history is loaded.");
  return {
    financialYear,
    zerodhaStcg: classified.stcg,
    zerodhaLtcg: classified.ltcg,
    externalStcg,
    externalLtcg,
    stcgBeforeSetoff,
    ltcgBeforeSetoff,
    stclAvailable,
    ltclAvailable,
    stclUsedAgainstStcg,
    stclUsedAgainstLtcg,
    ltclUsedAgainstLtcg,
    remainingStcg,
    remainingLtcg,
    taxableLtcg,
    remainingStcgLossTarget,
    remainingLtcgLossTarget,
    estimatedStcgTax,
    estimatedLtcgTax,
    estimatedBaseTax: estimatedStcgTax + estimatedLtcgTax,
    unknownAllocationCount: classified.unknown,
    incompleteLedger: Boolean(ledger && (!ledger.isComplete || classified.unknown > 0)),
    assumptions,
  };
}
