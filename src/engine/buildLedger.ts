import { QUANTITY_KINDS, validateTransaction, type CanonicalTransaction, type TransactionKind } from "../domain/transaction";

export interface LedgerIssue {
  code: string;
  message: string;
  transactionId?: string;
  instrumentId?: string;
}

export interface LotSnapshot {
  openedByTransactionId: string;
  remainingQuantity: number;
  remainingCostTotal: number | null;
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
  /** False when same-day date-only rows make FIFO ordering ambiguous. */
  orderReliable: boolean;
  allocations: RealizedSaleAllocation[];
}

export interface InstrumentLedger {
  instrumentId: string;
  openQuantity: number;
  /** Null when any remaining lot has unknown cost basis. */
  openCostBasisTotal: number | null;
  /** Null when any applied sale consumed a lot with unknown cost basis. */
  realizedPnl: number | null;
  realizedPnlKnownSubtotal: number;
  realizedPnlComplete: boolean;
  /** Sum of gains from sales that made a profit (known cost only). */
  realizedGains: number;
  /** Sum of losses from sales that made a loss, as a positive amount (known cost only). */
  realizedLosses: number;
  buyOutflows: number;
  netSaleProceeds: number;
  standaloneFees: number;
  dividends: number;
  knownOpeningBasis: number;
  hasUnknownOpeningBasis: boolean;
  /** Cost received from a parent company in a demerger. */
  costTransferredIn: number;
  /** Cost passed on to resulting companies in a demerger. */
  costTransferredOut: number;
  lots: LotSnapshot[];
  realizedSales: RealizedSale[];
}

/** Money still in a stock: buys + opening cost + fees + cost received − sale proceeds − dividends − cost passed on. */
export function netInvestedFor(instrument: InstrumentLedger): number {
  return (
    instrument.buyOutflows +
    instrument.knownOpeningBasis +
    instrument.standaloneFees +
    instrument.costTransferredIn -
    instrument.netSaleProceeds -
    instrument.dividends -
    instrument.costTransferredOut
  );
}

export interface LedgerCashFlows {
  buyOutflows: number;
  netSaleProceeds: number;
  standaloneFees: number;
  dividends: number;
  knownOpeningBasis: number;
  hasUnknownOpeningBasis: boolean;
  unallocatedStandaloneFees: number;
  unallocatedDividends: number;
}

export interface LedgerResult {
  instruments: InstrumentLedger[];
  cashFlows: LedgerCashFlows;
  warnings: LedgerIssue[];
  errors: LedgerIssue[];
  rejectedTransactionCount: number;
  isComplete: boolean;
}

interface MutableLot {
  openedByTransactionId: string;
  remainingQuantity: number;
  remainingCostTotal: number | null;
}

interface MutableInstrumentLedger {
  instrumentId: string;
  lots: MutableLot[];
  realizedSales: RealizedSale[];
  realizedPnlKnownSubtotal: number;
  realizedPnlComplete: boolean;
  realizedGains: number;
  realizedLosses: number;
  costTransferredIn: number;
  costTransferredOut: number;
  buyOutflows: number;
  netSaleProceeds: number;
  standaloneFees: number;
  dividends: number;
  knownOpeningBasis: number;
  hasUnknownOpeningBasis: boolean;
}

function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Fields that change accounting results; source file/row are deliberately excluded. */
function economicSignature(transaction: CanonicalTransaction): string {
  return JSON.stringify([
    transaction.kind,
    transaction.instrumentId ?? null,
    Date.parse(transaction.occurredAt),
    transaction.currency,
    transaction.quantity ?? null,
    transaction.unitPrice ?? null,
    transaction.amount ?? null,
    transaction.charges ?? null,
    transaction.ratio ?? null,
    transaction.demerger ? JSON.stringify(transaction.demerger) : null,
  ]);
}

function describeSources(group: CanonicalTransaction[]): string {
  return group.map((transaction) => `${transaction.source.fileName} row ${transaction.source.rowNumber}`).join(", ");
}

export function stableTransactionSort(a: CanonicalTransaction, b: CanonicalTransaction): number {
  const timeDifference = Date.parse(a.occurredAt) - Date.parse(b.occurredAt);
  if (timeDifference !== 0) return timeDifference;
  const fileDifference = a.source.fileName.localeCompare(b.source.fileName);
  if (fileDifference !== 0) return fileDifference;
  if (a.source.rowNumber !== b.source.rowNumber) return a.source.rowNumber - b.source.rowNumber;
  return a.transactionId.localeCompare(b.transactionId);
}

function instrumentOf(kind: TransactionKind, instrumentId: string | undefined): string | undefined {
  if (kind === "buy" || kind === "sell" || kind === "opening-balance") return instrumentId;
  return instrumentId;
}

/**
 * Builds a deterministic FIFO ledger from canonical transaction rows.
 * Invalid/duplicate rows and oversells are reported; they are never silently applied.
 * This function performs no quote fetching and makes no market-price assumptions.
 */
export function buildLedger(input: unknown[]): LedgerResult {
  const warnings: LedgerIssue[] = [];
  const errors: LedgerIssue[] = [];
  let rejectedTransactionCount = 0;

  const validTransactions: CanonicalTransaction[] = [];
  input.forEach((row, index) => {
    const validation = validateTransaction(row);
    if (validation.status === "invalid") {
      rejectedTransactionCount += 1;
      errors.push({
        code: "INVALID_TRANSACTION",
        message: `Input row ${index + 1} was rejected: ${validation.issues.map((issue) => issue.field + ": " + issue.message).join(" ")}`,
      });
      return;
    }
    validTransactions.push(validation.transaction);
  });

  const ids = new Map<string, CanonicalTransaction[]>();
  for (const transaction of validTransactions) {
    const group = ids.get(transaction.transactionId) ?? [];
    group.push(transaction);
    ids.set(transaction.transactionId, group);
  }

  // Re-importing the same or an overlapping file yields rows with the same ID
  // and identical economic content: keep exactly one and report the merge.
  // Same ID with different content is a genuine conflict: exclude all copies.
  const duplicateIds = new Set<string>();
  const mergedDuplicates = new Set<CanonicalTransaction>();
  for (const [id, group] of ids) {
    if (group.length < 2) continue;
    const signature = economicSignature(group[0]);
    if (group.every((transaction) => economicSignature(transaction) === signature)) {
      group.slice(1).forEach((transaction) => mergedDuplicates.add(transaction));
      warnings.push({
        code: "DUPLICATE_TRANSACTION_MERGED",
        transactionId: id,
        message: `Transaction ID "${id}" appears ${group.length} times with identical details (${describeSources(group)}); it was counted once.`,
      });
      continue;
    }
    duplicateIds.add(id);
    rejectedTransactionCount += group.length;
    errors.push({
      code: "DUPLICATE_TRANSACTION_ID",
      transactionId: id,
      message: `Transaction ID "${id}" occurs ${group.length} times with conflicting details (${describeSources(group)}); all rows with this ID were excluded to avoid double counting.`,
    });
  }

  const transactions = validTransactions
    .filter((transaction) => !duplicateIds.has(transaction.transactionId) && !mergedDuplicates.has(transaction))
    .sort(stableTransactionSort);

  const transactionById = new Map(transactions.map((transaction) => [transaction.transactionId, transaction]));
  const byInstrument = new Map<string, MutableInstrumentLedger>();
  const getLedger = (instrumentId: string): MutableInstrumentLedger => {
    let ledger = byInstrument.get(instrumentId);
    if (!ledger) {
      ledger = {
        instrumentId,
        lots: [],
        realizedSales: [],
        realizedPnlKnownSubtotal: 0,
        realizedPnlComplete: true,
        realizedGains: 0,
        realizedLosses: 0,
        costTransferredIn: 0,
        costTransferredOut: 0,
        buyOutflows: 0,
        netSaleProceeds: 0,
        standaloneFees: 0,
        dividends: 0,
        knownOpeningBasis: 0,
        hasUnknownOpeningBasis: false,
      };
      byInstrument.set(instrumentId, ledger);
    }
    return ledger;
  };

  // Date-only rows or exact timestamp ties can make same-instrument order ambiguous.
  const datedInstrumentRows = new Map<string, CanonicalTransaction[]>();
  for (const transaction of transactions) {
    const instrumentId = instrumentOf(transaction.kind, transaction.instrumentId);
    if (!instrumentId) continue;
    const date = transaction.occurredAt.slice(0, 10);
    const key = instrumentId + "|" + date;
    const rows = datedInstrumentRows.get(key) ?? [];
    rows.push(transaction);
    datedInstrumentRows.set(key, rows);
  }
  const ambiguousKeys = new Set<string>();
  for (const [key, rows] of datedInstrumentRows) {
    if (
      rows.length > 1 &&
      rows.some((row) => isDateOnly(row.occurredAt)) &&
      rows.some((row) => QUANTITY_KINDS.includes(row.kind))
    ) {
      ambiguousKeys.add(key);
      warnings.push({
        code: "AMBIGUOUS_ORDER",
        instrumentId: rows[0].instrumentId,
        message: `Multiple same-day transactions for ${rows[0].instrumentId} lack time precision; ledger order follows source filename/row and results may be incomplete.`,
      });
    }
  }

  const cashFlows: LedgerCashFlows = {
    buyOutflows: 0,
    netSaleProceeds: 0,
    standaloneFees: 0,
    dividends: 0,
    knownOpeningBasis: 0,
    hasUnknownOpeningBasis: false,
    unallocatedStandaloneFees: 0,
    unallocatedDividends: 0,
  };

  for (const transaction of transactions) {
    const instrumentId = transaction.instrumentId;
    if (transaction.kind === "buy") {
      const ledger = getLedger(instrumentId as string);
      const quantity = transaction.quantity as number;
      const costTotal = quantity * (transaction.unitPrice as number) + (transaction.charges ?? 0);
      if (!Number.isFinite(costTotal)) {
        rejectedTransactionCount += 1;
        errors.push({ code: "NUMERIC_OVERFLOW", transactionId: transaction.transactionId, instrumentId, message: "Buy cost is outside the supported numeric range." });
        continue;
      }
      ledger.lots.push({
        openedByTransactionId: transaction.transactionId,
        remainingQuantity: quantity,
        remainingCostTotal: costTotal,
      });
      ledger.buyOutflows += costTotal;
      cashFlows.buyOutflows += costTotal;
      continue;
    }

    if (transaction.kind === "opening-balance") {
      const ledger = getLedger(instrumentId as string);
      const quantity = transaction.quantity as number;
      if (transaction.unitPrice === undefined) {
        ledger.lots.push({
          openedByTransactionId: transaction.transactionId,
          remainingQuantity: quantity,
          remainingCostTotal: null,
        });
        cashFlows.hasUnknownOpeningBasis = true;
        ledger.hasUnknownOpeningBasis = true;
        warnings.push({
          code: "UNKNOWN_OPENING_BASIS",
          transactionId: transaction.transactionId,
          instrumentId,
          message: `Opening quantity for ${instrumentId} has no known acquisition cost; cost-dependent metrics will be incomplete.`,
        });
      } else {
        const costTotal = quantity * transaction.unitPrice + (transaction.charges ?? 0);
        if (!Number.isFinite(costTotal)) {
          rejectedTransactionCount += 1;
          errors.push({ code: "NUMERIC_OVERFLOW", transactionId: transaction.transactionId, instrumentId, message: "Opening cost is outside the supported numeric range." });
          continue;
        }
        ledger.lots.push({
          openedByTransactionId: transaction.transactionId,
          remainingQuantity: quantity,
          remainingCostTotal: costTotal,
        });
        ledger.knownOpeningBasis += costTotal;
        cashFlows.knownOpeningBasis += costTotal;
      }
      continue;
    }

    if (transaction.kind === "transfer-out") {
      // Shares leave the account without a sale (transfer to another account, gift given):
      // their FIFO cost leaves with them; no proceeds and no profit/loss.
      const ledger = getLedger(instrumentId as string);
      const quantity = transaction.quantity as number;
      const openQuantity = ledger.lots.reduce((sum, lot) => sum + lot.remainingQuantity, 0);
      if (quantity > openQuantity + 1e-9) {
        rejectedTransactionCount += 1;
        errors.push({
          code: "OVERSELL",
          transactionId: transaction.transactionId,
          instrumentId,
          message: `Transfer out of ${quantity} exceeds the ${openQuantity} shares held for ${instrumentId}; it was not applied.`,
        });
        continue;
      }
      let remaining = quantity;
      for (const lot of ledger.lots) {
        if (remaining <= 1e-9) break;
        if (lot.remainingQuantity <= 1e-9) continue;
        const used = Math.min(lot.remainingQuantity, remaining);
        if (lot.remainingCostTotal !== null) {
          const cost = lot.remainingCostTotal * (used / lot.remainingQuantity);
          lot.remainingCostTotal -= cost;
          ledger.costTransferredOut += cost;
        }
        lot.remainingQuantity -= used;
        remaining -= used;
      }
      ledger.lots = ledger.lots.filter((lot) => lot.remainingQuantity > 1e-9);
      continue;
    }

    if (transaction.kind === "sell") {
      const ledger = getLedger(instrumentId as string);
      const quantity = transaction.quantity as number;
      const openQuantity = ledger.lots.reduce((sum, lot) => sum + lot.remainingQuantity, 0);
      if (quantity > openQuantity + 1e-9) {
        rejectedTransactionCount += 1;
        errors.push({
          code: "OVERSELL",
          transactionId: transaction.transactionId,
          instrumentId,
          message: `Sale quantity ${quantity} exceeds reconstructed open quantity ${openQuantity} for ${instrumentId}; sale was not applied.`,
        });
        continue;
      }

      const netProceeds = quantity * (transaction.unitPrice as number) - (transaction.charges ?? 0);
      if (!Number.isFinite(netProceeds)) {
        rejectedTransactionCount += 1;
        errors.push({ code: "NUMERIC_OVERFLOW", transactionId: transaction.transactionId, instrumentId, message: "Sale proceeds are outside the supported numeric range." });
        continue;
      }

      let remainingToSell = quantity;
      let allocatedCost = 0;
      let allocatedCostKnown = true;
      const allocations: RealizedSaleAllocation[] = [];
      for (const lot of ledger.lots) {
        if (remainingToSell <= 1e-9) break;
        if (lot.remainingQuantity <= 1e-9) continue;

        const consumedQuantity = Math.min(lot.remainingQuantity, remainingToSell);
        const netProceedsForLot = netProceeds * (consumedQuantity / quantity);
        const rootLotId = lot.openedByTransactionId.split(">").at(-1)!;
        const rootTransaction = transactionById.get(rootLotId);
        const acquiredAt = rootTransaction && rootTransaction.kind !== "opening-balance" ? rootTransaction.occurredAt.slice(0, 10) : null;
        let consumedCost: number | null = null;
        if (lot.remainingCostTotal === null) {
          allocatedCostKnown = false;
        } else {
          const fraction = consumedQuantity / lot.remainingQuantity;
          consumedCost = lot.remainingCostTotal * fraction;
          allocatedCost += consumedCost;
          lot.remainingCostTotal -= consumedCost;
        }
        allocations.push({
          lotTransactionId: rootLotId,
          acquiredAt,
          quantity: consumedQuantity,
          costBasis: consumedCost,
          netProceeds: netProceedsForLot,
          gain: consumedCost === null ? null : netProceedsForLot - consumedCost,
        });

        lot.remainingQuantity -= consumedQuantity;
        remainingToSell -= consumedQuantity;
      }

      ledger.lots = ledger.lots.filter((lot) => lot.remainingQuantity > 1e-9);
      ledger.netSaleProceeds += netProceeds;
      cashFlows.netSaleProceeds += netProceeds;
      const saleResult = allocatedCostKnown ? netProceeds - allocatedCost : null;
      ledger.realizedSales.push({
        transactionId: transaction.transactionId,
        instrumentId: instrumentId as string,
        soldAt: transaction.occurredAt.slice(0, 10),
        quantity,
        netProceeds,
        costBasis: allocatedCostKnown ? allocatedCost : null,
        gain: saleResult,
        orderReliable: !ambiguousKeys.has(`${instrumentId}|${transaction.occurredAt.slice(0, 10)}`),
        allocations,
      });
      if (allocatedCostKnown) {
        ledger.realizedPnlKnownSubtotal += saleResult!;
        if (saleResult! >= 0) ledger.realizedGains += saleResult!;
        else ledger.realizedLosses -= saleResult!;
      } else {
        ledger.realizedPnlComplete = false;
        warnings.push({
          code: "UNKNOWN_SOLD_COST_BASIS",
          transactionId: transaction.transactionId,
          instrumentId,
          message: `Sale for ${instrumentId} consumed units with unknown cost basis; realized P&L is incomplete.`,
        });
      }
      continue;
    }

    if (transaction.kind === "split" || transaction.kind === "bonus") {
      // Quantity changes by the ratio; total cost is unchanged, so per-unit
      // cost falls and no cash flow or realized P&L is recorded.
      const ledger = byInstrument.get(instrumentId as string);
      const ratio = transaction.ratio as number;
      const heldBefore = ledger ? ledger.lots.reduce((sum, lot) => sum + lot.remainingQuantity, 0) : 0;
      if (!ledger || heldBefore <= 1e-9) {
        warnings.push({
          code: "CORPORATE_ACTION_WITHOUT_POSITION",
          transactionId: transaction.transactionId,
          instrumentId,
          message: `${transaction.kind === "split" ? "Split" : "Bonus"} for ${instrumentId} on ${transaction.occurredAt.slice(0, 10)} found no open quantity to adjust; check that earlier purchases are imported.`,
        });
        continue;
      }
      for (const lot of ledger.lots) {
        lot.remainingQuantity *= ratio;
      }
      continue;
    }

    if (transaction.kind === "demerger") {
      const terms = transaction.demerger as NonNullable<CanonicalTransaction["demerger"]>;
      const parent = byInstrument.get(instrumentId as string);
      const heldBefore = parent ? parent.lots.reduce((sum, lot) => sum + lot.remainingQuantity, 0) : 0;
      if (!parent || heldBefore <= 1e-9) {
        warnings.push({
          code: "CORPORATE_ACTION_WITHOUT_POSITION",
          transactionId: transaction.transactionId,
          instrumentId,
          message: `Demerger of ${instrumentId} on ${transaction.occurredAt.slice(0, 10)} found no shares held; nothing was moved.`,
        });
        continue;
      }
      for (const child of terms.children) {
        const childLedger = getLedger(child.instrumentId);
        for (const lot of parent.lots) {
          if (lot.remainingQuantity <= 1e-9) continue;
          const movedCost = lot.remainingCostTotal === null ? null : lot.remainingCostTotal * child.costFraction;
          childLedger.lots.push({
            openedByTransactionId: `${transaction.transactionId}>${lot.openedByTransactionId}`,
            remainingQuantity: lot.remainingQuantity * child.ratio,
            remainingCostTotal: movedCost,
          });
          if (movedCost === null) {
            childLedger.hasUnknownOpeningBasis = true;
          } else {
            childLedger.costTransferredIn += movedCost;
            parent.costTransferredOut += movedCost;
          }
        }
      }
      for (const lot of parent.lots) {
        if (lot.remainingCostTotal !== null) lot.remainingCostTotal *= terms.parentCostFraction;
      }
      continue;
    }

    if (transaction.kind === "fee") {
      const amount = transaction.amount as number;
      cashFlows.standaloneFees += amount;
      if (instrumentId) {
        getLedger(instrumentId).standaloneFees += amount;
      } else {
        cashFlows.unallocatedStandaloneFees += amount;
      }
      continue;
    }

    if (transaction.kind === "dividend") {
      const amount = transaction.amount as number;
      cashFlows.dividends += amount;
      if (instrumentId) {
        getLedger(instrumentId).dividends += amount;
      } else {
        cashFlows.unallocatedDividends += amount;
      }
    }
  }

  const instruments: InstrumentLedger[] = [...byInstrument.values()]
    .sort((a, b) => a.instrumentId.localeCompare(b.instrumentId))
    .map((ledger) => {
      const openQuantity = ledger.lots.reduce((sum, lot) => sum + lot.remainingQuantity, 0);
      const hasUnknownOpenCost = ledger.lots.some((lot) => lot.remainingCostTotal === null);
      const openCostBasisTotal = hasUnknownOpenCost
        ? null
        : ledger.lots.reduce((sum, lot) => sum + (lot.remainingCostTotal ?? 0), 0);
      const isAmbiguous = [...ambiguousKeys].some((key) => key.startsWith(ledger.instrumentId + "|"));
      const realizedPnlComplete = ledger.realizedPnlComplete && !isAmbiguous;
      return {
        instrumentId: ledger.instrumentId,
        openQuantity,
        openCostBasisTotal,
        realizedPnl: realizedPnlComplete ? ledger.realizedPnlKnownSubtotal : null,
        realizedPnlKnownSubtotal: ledger.realizedPnlKnownSubtotal,
        realizedPnlComplete,
        realizedGains: ledger.realizedGains,
        realizedLosses: ledger.realizedLosses,
        costTransferredIn: ledger.costTransferredIn,
        costTransferredOut: ledger.costTransferredOut,
        buyOutflows: ledger.buyOutflows,
        netSaleProceeds: ledger.netSaleProceeds,
        standaloneFees: ledger.standaloneFees,
        dividends: ledger.dividends,
        knownOpeningBasis: ledger.knownOpeningBasis,
        hasUnknownOpeningBasis: ledger.hasUnknownOpeningBasis,
        lots: ledger.lots.map((lot) => ({ ...lot })),
        realizedSales: ledger.realizedSales.map((sale) => ({ ...sale, allocations: sale.allocations.map((allocation) => ({ ...allocation })) })),
      };
    });

  const isComplete =
    errors.length === 0 &&
    // A merged identical re-import is informational and does not reduce completeness.
    warnings.every((issue) => issue.code === "DUPLICATE_TRANSACTION_MERGED") &&
    !cashFlows.hasUnknownOpeningBasis &&
    instruments.every((instrument) => instrument.realizedPnlComplete && instrument.openCostBasisTotal !== null);

  return {
    instruments,
    cashFlows,
    warnings,
    errors,
    rejectedTransactionCount,
    isComplete,
  };
}
