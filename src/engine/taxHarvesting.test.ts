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
    expect(result.stclUsedAgainstStcg).toBe(85000);
    expect(result.ltclUsedAgainstLtcg).toBe(30000);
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
  it("classifies FIFO allocations using the more-than-12-month holding period", () => {
    const ledger = {
      ...emptyLedger,
      instruments: [{
        instrumentId: "NSE:INE002A01018",
        realizedSales: [{
          transactionId: "sale-1", instrumentId: "NSE:INE002A01018", soldAt: "2026-12-01", quantity: 2, netProceeds: 300, costBasis: 220, gain: 80, orderReliable: true,
          allocations: [
            { lotTransactionId: "buy-old", acquiredAt: "2025-01-01", quantity: 1, costBasis: 100, netProceeds: 150, gain: 50 },
            { lotTransactionId: "buy-new", acquiredAt: "2026-06-01", quantity: 1, costBasis: 120, netProceeds: 150, gain: 30 },
          ],
        }],
      } as unknown as LedgerResult["instruments"][number]],
    } as LedgerResult;
    const result = calculateTaxHarvesting(ledger, [{ transactionId: "sale-1", kind: "sell", instrumentId: "NSE:INE002A01018", occurredAt: "2026-12-01", currency: "INR", quantity: 2, unitPrice: 150, source: { fileName: "x", rowNumber: 1 } }], [], "2026-27");
    expect(result.zerodhaLtcg).toBe(50);
    expect(result.zerodhaStcg).toBe(30);
  });

  it("allows an unused short-term loss to offset long-term gains", () => {
    const result = calculateTaxHarvesting(emptyLedger, [], [entry("stcg", -50000), entry("ltcg", 100000)], "2026-27");
    expect(result.stclUsedAgainstLtcg).toBe(50000);
    expect(result.remainingLtcg).toBe(50000);
    expect(result.taxableLtcg).toBe(0);
  });

  it("excludes ambiguous same-day sale ordering from tax totals", () => {
    const ledger = {
      ...emptyLedger,
      instruments: [{
        instrumentId: "INE002A01018",
        realizedSales: [{
          transactionId: "sale-ambiguous", instrumentId: "INE002A01018", soldAt: "2026-12-01", quantity: 1, netProceeds: 150, costBasis: 100, gain: 50, orderReliable: false,
          allocations: [{ lotTransactionId: "buy-1", acquiredAt: "2025-01-01", quantity: 1, costBasis: 100, netProceeds: 150, gain: 50 }],
        }],
      } as unknown as LedgerResult["instruments"][number]],
    } as LedgerResult;
    const result = calculateTaxHarvesting(ledger, [], [], "2026-27");
    expect(result.zerodhaLtcg).toBe(0);
    expect(result.unknownAllocationCount).toBe(1);
  });

  it("reports unused annual LTCG threshold for eligible gains below the limit", () => {
    const result = calculateTaxHarvesting(emptyLedger, [], [entry("ltcg", 50000)], "2026-27");
    expect(result.unusedLtcgExemption).toBe(75000);
    expect(result.estimatedBaseTax).toBe(0);
  });

});
