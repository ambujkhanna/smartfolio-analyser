export type CapitalGainCategory = "stcg" | "ltcg";

/**
 * A signed, taxpayer-level aggregate from a source outside the Zerodha trade ledger.
 * Positive amount = net gain; negative amount = net loss for this category and FY.
 */
export interface ExternalTaxEntry {
  id: string;
  financialYear: string;
  category: CapitalGainCategory;
  amount: number;
  source: string;
  note?: string;
  enteredAt: string;
}

export interface RealizedSaleAllocation {
  lotTransactionId: string;
  acquiredAt: string | null;
  quantity: number;
  costBasis: number | null;
  netProceeds: number;
  gain: number | null;
}

export interface RealizedSale {
  transactionId: string;
  instrumentId: string;
  soldAt: string;
  quantity: number;
  netProceeds: number;
  costBasis: number | null;
  gain: number | null;
  allocations: RealizedSaleAllocation[];
}
