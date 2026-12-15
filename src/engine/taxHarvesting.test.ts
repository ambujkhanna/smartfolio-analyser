import { describe, expect, it } from "vitest";
import { calculateTaxHarvesting } from "./taxHarvesting";
import type { LedgerResult } from "./buildLedger";
import type { ExternalTaxEntry } from "../domain/tax";

const emptyLedger: LedgerResult = {
  instruments: [], cashFlows: { buyOutflows: 0, netSaleProceeds: 0, standaloneFees: 0, dividends: 0, knownOpeningBasis: 0, hasUnknownOpeningBasis: false, unallocatedStandaloneFees: 0, unallocatedDividends: 0 },
  warnings: [], errors: [], rejectedTransactionCount: 0, isComplete: true,
};

function entry(category: "stcg" | "ltcg", amount: number): ExternalTaxEntry {
  return { id: `entry-${category}-${amount}`, financialYear: "2026-27", category, amount, source: "Other broker", enteredAt: "2026-12-15T00:00:00.000Z" };
}

describe("calculateTaxHarvesting", () => {
  it("applies the annual LTCG exemption once and uses the special rates", () => {
    const result = calculateTaxHarvesting(emptyLedger, [], [entry("stcg", 85000), entry("ltcg", 165000)], "2026-27");
    expect(result.estimatedStcgTax).toBe(17000);
    expect(result.taxableLtcg).toBe(40000);
    expect(result.estimatedLtcgTax).toBe(5000);
    expect(result.estimatedBaseTax).toBe(22000);
  });

  it("uses STCL against STCG first and then LTCG", () => {
    const result = calculateTaxHarvesting(emptyLedger, [], [entry("stcg", 85000), entry("ltcg", 165000), entry("stcg", -85000), entry("ltcg", -30000)], "2026-27");
    expect(result.remainingStcg).toBe(0);
    expect(result.remainingLtcg).toBe(135000);
    expect(result.taxableLtcg).toBe(10000);
    expect(result.estimatedBaseTax).toBe(1250);
  });

  it("does not allow LTCL to offset STCG", () => {
    const result = calculateTaxHarvesting(emptyLedger, [], [entry("stcg", 50000), entry("ltcg", -100000)], "2026-27");
    expect(result.remainingStcg).toBe(50000);
    expect(result.estimatedStcgTax).toBe(10000);
  });

  it("shows the additional loss targets needed to reduce estimated tax to zero", () => {
    const result = calculateTaxHarvesting(emptyLedger, [], [entry("stcg", 50000), entry("ltcg", 200000)], "2026-27");
    expect(result.remainingStcgLossTarget).toBe(50000);
    expect(result.remainingLtcgLossTarget).toBe(75000);
  });
});
