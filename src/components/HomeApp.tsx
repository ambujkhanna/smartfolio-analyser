"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { buildLedger, netInvestedFor, type LedgerResult } from "../engine/buildLedger";
import type { KiteHolding } from "../engine/reconcileHoldings";
import type { CanonicalTransaction } from "../domain/transaction";
import type { ExternalTaxEntry } from "../domain/tax";
import { KITE_TRADES_SOURCE, kiteTradesToTransactions } from "../importers/kiteTrades";
import {
  EMPTY_HISTORY,
  clearHistory,
  dateRange,
  fromBackup,
  loadHistory,
  mergeTransactions,
  needsBackup,
  removeTransactions,
  saveHistory,
  toBackup,
  type SavedHistory,
} from "../lib/tradeStore";
import ImportReview from "./ImportReview";
import CorporateActionsPanel from "./CorporateActionsPanel";
import VerificationPanel from "./VerificationPanel";
import AlertsPanel from "./AlertsPanel";
import RecoveryTracker, { type SoldPrice } from "./RecoveryTracker";
import { heldRecovery, soldAtLoss } from "../engine/recovery";
import { buildAlerts, type AlertRule, type AlertSettings } from "../engine/alerts";
import { reconcileHoldings } from "../engine/reconcileHoldings";
import { verifyPortfolio } from "../engine/verification";
import { parseZerodhaPnlCsv, parseZerodhaPnlSheets, type PnlStatement } from "../importers/zerodhaPnl";
import { readXlsx } from "../importers/xlsx";
import { analyseCorporateActions, type HoldingQuantity } from "../engine/corporateActions";
import PortfolioHome from "./PortfolioHome";
import ZerodhaPanel from "./ZerodhaPanel";
import TaxHarvestingPanel from "./TaxHarvestingPanel";

/**
 * Page shell: portfolio first (auto-loaded from the connected broker), trade
 * history as a one-time add-on, raw broker data tucked away under "Advanced".
 */
const TABS = ["portfolio", "alerts", "recovery", "tax", "checks", "data"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = "smartfolio-tab";
const ANCHOR_TAB: Record<string, Tab> = {
  "needs-confirmation": "checks",
  verification: "checks",
  alerts: "alerts",
  recovery: "recovery",
  tax: "tax",
  "trade-history": "data",
  portfolio: "portfolio",
};

/** Adds statements, replacing any with the same period. */
function mergeStatements(existing: PnlStatement[], incoming: PnlStatement[]): PnlStatement[] {
  const key = (statement: PnlStatement) => `${statement.from}|${statement.to}`;
  const map = new Map(existing.map((statement) => [key(statement), statement]));
  for (const statement of incoming) map.set(key(statement), statement);
  return [...map.values()].sort((a, b) => String(a.from).localeCompare(String(b.from)));
}

export default function HomeApp() {
  const [saved, setSaved] = useState<SavedHistory>(EMPTY_HISTORY);
  const [storeStatus, setStoreStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const [storeMessage, setStoreMessage] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyRef = useRef<HTMLDetailsElement>(null);
  const portfolioRef = useRef<HTMLDivElement>(null);
  const connectedRef = useRef(false);
  const savedRef = useRef<SavedHistory>(EMPTY_HISTORY);
  const syncedHoldingsRef = useRef<unknown>(null);
  const [holdingQuantities, setHoldingQuantities] = useState<HoldingQuantity[] | null>(null);

  const persist = useCallback(async (next: SavedHistory) => {
    savedRef.current = next;
    setSaved(next);
    try {
      await saveHistory(next);
    } catch {
      setStoreMessage("Could not save in this browser (storage blocked or full). Download a backup.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadHistory()
      .then((history) => {
        if (cancelled) return;
        savedRef.current = history;
        setSaved(history);
        setStoreStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStoreStatus("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Adds trades to the saved history (duplicates ignored) and persists it in this browser. */
  const addTrades = useCallback(async (incoming: CanonicalTransaction[], extra: Partial<SavedHistory> = {}) => {
    const { merged, added } = mergeTransactions(savedRef.current.transactions, incoming);
    const next: SavedHistory = {
      ...savedRef.current,
      ...extra,
      dismissed: savedRef.current.dismissed,
      names: savedRef.current.names,
      lastBackupAt: savedRef.current.lastBackupAt,
      statements: savedRef.current.statements,
      alertRules: savedRef.current.alertRules,
      alertSettings: savedRef.current.alertSettings,
      seenAlerts: savedRef.current.seenAlerts,
      snapshots: savedRef.current.snapshots,
      transactions: merged,
      updatedAt: added > 0 ? new Date().toISOString() : savedRef.current.updatedAt,
    };
    savedRef.current = next;
    setSaved(next);
    try {
      await saveHistory(next);
    } catch {
      setStoreMessage("Could not save in this browser (storage blocked or full). Results stay until you close the page; download a backup.");
    }
    return added;
  }, []);

  const handleConnectedChange = useCallback((connected: boolean) => {
    connectedRef.current = connected;
  }, []);

  const handleTransactionsImported = useCallback(
    async (transactions: CanonicalTransaction[]) => {
      if (transactions.length === 0) return;
      const added = await addTrades(transactions);
      setStoreMessage(
        added > 0
          ? `Saved ${added} new trade${added === 1 ? "" : "s"} in this browser. You won't need to upload these again.`
          : "All trades in this file were already saved.",
      );
      // The useful result is the portfolio table (real cost, booked, to recover).
      if (connectedRef.current) {
        setHistoryOpen(false);
        setTab("portfolio");
        requestAnimationFrame(() => portfolioRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
      }
    },
    [addTrades],
  );

  /** After Zerodha holdings load: fetch today's trades and save them. */
  const handleHoldingsLoaded = useCallback(
    async (holdings: KiteHolding[]) => {
      if (syncedHoldingsRef.current === holdings) return;
      syncedHoldingsRef.current = holdings;
      setHoldingQuantities(
        holdings.flatMap((holding) =>
          typeof holding.isin === "string"
            ? [{
                isin: holding.isin.toUpperCase(),
                symbol: typeof holding.tradingsymbol === "string" ? holding.tradingsymbol : undefined,
                quantity: (typeof holding.quantity === "number" ? holding.quantity : 0) + (typeof holding.t1_quantity === "number" ? holding.t1_quantity : 0),
                ...(typeof holding.last_price === "number" && holding.last_price > 0 ? { lastPrice: holding.last_price } : {}),
                ...(typeof holding.average_price === "number" && holding.average_price > 0 ? { averagePrice: holding.average_price } : {}),
              }]
            : [],
        ),
      );
      try {
        const response = await fetch("/api/zerodha/data?type=trades", { cache: "no-store" });
        if (!response.ok) return;
        const payload = (await response.json()) as { data?: { data?: unknown } };
        const trades = Array.isArray(payload.data?.data) ? (payload.data?.data as unknown[]) : [];

        const isinBySymbol = new Map<string, string>();
        for (const holding of holdings) {
          if (typeof holding.tradingsymbol === "string" && typeof holding.isin === "string") {
            isinBySymbol.set(holding.tradingsymbol.toUpperCase(), holding.isin.toUpperCase());
          }
        }
        // Symbols not in holdings (e.g. fully sold today) are matched against the public instrument master.
        let conversion = kiteTradesToTransactions(trades, isinBySymbol);
        if (conversion.unknownSymbols.length > 0) {
          const resolveResponse = await fetch("/api/instruments/resolve", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              references: conversion.unknownSymbols.slice(0, 100).map((item) => ({ symbol: item.symbol, exchange: item.exchange })),
            }),
          }).catch(() => null);
          if (resolveResponse?.ok) {
            const resolved = (await resolveResponse.json()) as {
              results?: Array<{ index: number; resolution: { status: string; instrument?: { isin?: string } } }>;
            };
            for (const item of resolved.results ?? []) {
              const symbol = conversion.unknownSymbols[item.index]?.symbol;
              const isin = item.resolution.status === "resolved" ? item.resolution.instrument?.isin : undefined;
              if (symbol && isin) isinBySymbol.set(symbol, isin.toUpperCase());
            }
            conversion = kiteTradesToTransactions(trades, isinBySymbol);
          }
        }
        const added = await addTrades(conversion.transactions, { lastZerodhaSyncAt: new Date().toISOString() });
        if (added > 0) setStoreMessage(`Added ${added} trade${added === 1 ? "" : "s"} from today's Zerodha activity.`);
        if (conversion.unknownSymbols.length > 0) {
          setStoreMessage(
            `Couldn't identify ${conversion.unknownSymbols.map((item) => item.symbol).join(", ")} from today's trades; upload this month's tradebook to include them.`,
          );
        }
      } catch {
        // Daily sync is best-effort; the quantity check shows any gap.
      }
    },
    [addTrades],
  );

  async function downloadBackup() {
    const blob = new Blob([toBackup(savedRef.current)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `smartfolio-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    await persist({ ...savedRef.current, lastBackupAt: new Date().toISOString() });
    setStoreMessage("Backup downloaded. Keep the file somewhere safe (e.g. a cloud drive).");
  }

  async function restoreBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const parsed = fromBackup(await file.text());
    if (typeof parsed === "string") {
      setStoreMessage(parsed);
      return;
    }
    const added = await addTrades(parsed.transactions, {
      lastZerodhaSyncAt: savedRef.current.lastZerodhaSyncAt ?? parsed.lastZerodhaSyncAt,
    });
    await persist({
      ...savedRef.current,
      dismissed: [...new Set([...savedRef.current.dismissed, ...parsed.dismissed])],
      names: { ...parsed.names, ...savedRef.current.names },
      statements: mergeStatements(savedRef.current.statements, parsed.statements),
      taxEntries: [...savedRef.current.taxEntries, ...parsed.taxEntries.filter((entry) => !savedRef.current.taxEntries.some((existing) => existing.id === entry.id))],
      alertRules: savedRef.current.alertRules.length > 0 ? savedRef.current.alertRules : parsed.alertRules,
      alertSettings: parsed.alertSettings ?? savedRef.current.alertSettings,
    });
    setStoreMessage(`Restored backup: ${added} trade${added === 1 ? "" : "s"} added (${parsed.transactions.length - added} already saved).`);
  }

  async function deleteSaved() {
    if (!window.confirm("Delete all portfolio and tax data saved in this browser? Download a backup first if you may need them. This cannot be undone.")) return;
    try {
      await clearHistory();
    } catch {
      // Fall through: the in-memory copy is cleared either way.
    }
    savedRef.current = EMPTY_HISTORY;
    setSaved(EMPTY_HISTORY);
    setStoreMessage("Saved portfolio and tax data deleted from this browser.");
  }

  const ledger: LedgerResult | null = useMemo(
    () => (saved.transactions.length > 0 ? buildLedger(saved.transactions) : null),
    [saved.transactions],
  );
  const namesMap = useMemo(() => new Map(Object.entries(saved.names)), [saved.names]);
  const suggestions = useMemo(
    () =>
      saved.transactions.length > 0 || holdingQuantities
        ? analyseCorporateActions(saved.transactions, holdingQuantities, new Set(saved.dismissed), namesMap)
        : [],
    [saved.transactions, saved.dismissed, holdingQuantities, namesMap],
  );
  const adjustments = saved.transactions.filter((transaction) => transaction.source.fileName === "Your confirmation");
  const symbolOf = useMemo(() => {
    const map = new Map<string, string>(namesMap);
    for (const transaction of saved.transactions) {
      if (transaction.instrumentId && transaction.symbol) map.set(transaction.instrumentId, transaction.symbol);
      for (const child of transaction.demerger?.children ?? []) if (child.symbol && !map.has(child.instrumentId)) map.set(child.instrumentId, child.symbol);
    }
    for (const holding of holdingQuantities ?? []) if (holding.symbol) map.set(holding.isin, holding.symbol);
    return map;
  }, [saved.transactions, holdingQuantities, namesMap]);
  const labelOf = useCallback(
    (id: string) => {
      const known = symbolOf.get(id);
      if (known) return known;
      // No public name: rights entitlements / partly-paid shares (…20… ISINs), funds (INF…), others.
      if (/^INE[A-Z0-9]{9}$/.test(id) && id.slice(7, 9) === "20") return `Rights/partly-paid · ${id}`;
      if (id.startsWith("INF")) return `Fund/ETF · ${id}`;
      if (/^IN[A-Z0-9]{9}[0-9]$/.test(id)) return `Unnamed stock · ${id}`;
      return id;
    },
    [symbolOf],
  );
  const unbacked = storeStatus === "ready" && needsBackup(saved);
  useEffect(() => {
    if (!unbacked) return;
    // Browsers show their own standard "Leave site?" text; custom messages aren't allowed.
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unbacked]);

  // Stocks saved without a symbol and not in current holdings: look up the symbol by ISIN
  // (only the ISIN is sent) and remember it, so nothing is shown as a bare INE… code.
  const lookedUpRef = useRef(new Set<string>());
  useEffect(() => {
    if (storeStatus !== "ready") return;
    const missing = [...new Set(saved.transactions.map((transaction) => transaction.instrumentId ?? ""))].filter(
      (id) => /^IN[A-Z0-9]{9}[0-9]$/.test(id) && !symbolOf.has(id) && !lookedUpRef.current.has(id),
    );
    if (missing.length === 0) return;
    missing.forEach((id) => lookedUpRef.current.add(id));
    void (async () => {
      const found: Record<string, string> = {};
      for (let offset = 0; offset < missing.length; offset += 100) {
        const batch = missing.slice(offset, offset + 100);
        const response = await fetch("/api/instruments/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ references: batch.map((isin) => ({ isin })) }),
        }).catch(() => null);
        if (!response?.ok) continue;
        const payload = (await response.json().catch(() => null)) as {
          results?: Array<{ index: number; resolution: { status: string; instrument?: { symbol?: string; displayName?: string }; candidates?: Array<{ symbol?: string }> } }>;
        } | null;
        for (const item of payload?.results ?? []) {
          const isin = batch[item.index];
          const instrument = item.resolution.instrument ?? item.resolution.candidates?.[0];
          const name = instrument?.symbol ?? (item.resolution.instrument?.displayName);
          if (isin && name) found[isin] = name.toUpperCase();
        }
      }
      if (Object.keys(found).length > 0) {
        await persist({ ...savedRef.current, names: { ...savedRef.current.names, ...found } });
      }
    })();
  }, [storeStatus, saved.transactions, symbolOf, persist]);

  async function applyAdjustment(transaction: CanonicalTransaction) {
    const added = await addTrades([transaction]);
    setStoreMessage(added > 0 ? "Adjustment saved. Figures updated." : "That adjustment was already saved.");
  }
  async function applyAnswers(entries: CanonicalTransaction[]) {
    const added = await addTrades(entries);
    const name = entries[0]?.symbol ?? labelOf(entries[0]?.instrumentId ?? "");
    setStoreMessage(added > 0 ? `Saved your answer for ${name} (${added} entr${added === 1 ? "y" : "ies"}). It's kept in this browser and in backups.` : "Those answers were already saved.");
  }
  async function undoAdjustment(transactionId: string) {
    await persist({ ...savedRef.current, transactions: removeTransactions(savedRef.current.transactions, new Set([transactionId])), updatedAt: new Date().toISOString() });
    setStoreMessage("Adjustment removed.");
  }
  async function dismissSuggestion(id: string) {
    await persist({ ...savedRef.current, dismissed: [...new Set([...savedRef.current.dismissed, id])], updatedAt: new Date().toISOString() });
  }

  const [statementMessage, setStatementMessage] = useState<string | null>(null);
  async function uploadStatements(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    const found: PnlStatement[] = [];
    const problems: string[] = [];
    for (const file of files) {
      try {
        const statement = file.name.toLowerCase().endsWith(".xlsx")
          ? parseZerodhaPnlSheets(readXlsx(new Uint8Array(await file.arrayBuffer())), file.name)
          : parseZerodhaPnlCsv(await file.text(), file.name);
        if (statement && statement.from && statement.to) found.push(statement);
        else problems.push(`${file.name}: not a Zerodha P&L statement (expected columns Symbol, ISIN, Realized P&L)`);
      } catch {
        problems.push(`${file.name}: could not be read`);
      }
    }
    if (found.length > 0) {
      await persist({ ...savedRef.current, statements: mergeStatements(savedRef.current.statements, found), updatedAt: new Date().toISOString() });
    }
    setStatementMessage(
      [found.length > 0 ? `Added ${found.length} statement${found.length === 1 ? "" : "s"}: ${found.map((item) => `${item.from} to ${item.to}`).join(", ")}.` : "", ...problems]
        .filter(Boolean)
        .join(" "),
    );
  }
  async function removeStatement(index: number) {
    await persist({ ...savedRef.current, statements: savedRef.current.statements.filter((_, position) => position !== index), updatedAt: new Date().toISOString() });
  }
  const verification = useMemo(
    () =>
      verifyPortfolio({
        transactions: saved.transactions,
        holdings: holdingQuantities,
        statements: saved.statements,
        pendingIds: new Set(
          suggestions.flatMap((suggestion) =>
            suggestion.type === "known-demerger"
              ? [suggestion.parentId, ...suggestion.children.map((child) => child.preselected ?? "")]
              : [suggestion.instrumentId],
          ),
        ),
        labelOf,
      }),
    [saved.transactions, saved.statements, holdingQuantities, suggestions, labelOf],
  );

  const range = dateRange(saved.transactions);
  const fromZerodha = saved.transactions.filter((transaction) => transaction.source.fileName === KITE_TRADES_SOURCE).length;

  const instrumentsMissingHistory = useMemo(
    () => [...new Set((ledger?.errors ?? []).filter((issue) => issue.code === "OVERSELL" && issue.instrumentId).map((issue) => issue.instrumentId as string))],
    [ledger],
  );
  const { positions, booked } = useMemo(() => {
    const missing = new Set(instrumentsMissingHistory);
    let bookedTotal = 0;
    let bookedStocks = 0;
    let bookedSkipped = 0;
    let closedBooked = 0;
    const bookedItems: Array<{ instrumentId: string; label: string; booked: number; gains: number; losses: number; held: boolean }> = [];
    const list = (ledger?.instruments ?? []).map((instrument) => {
      // Lifecycle figures are only trustworthy when this stock's history is complete.
      const complete =
        !missing.has(instrument.instrumentId) &&
        instrument.realizedPnlComplete &&
        instrument.realizedPnl !== null &&
        !instrument.hasUnknownOpeningBasis;
      if (complete && instrument.realizedPnl !== null) {
        if (instrument.netSaleProceeds > 0) {
          bookedTotal += instrument.realizedPnl;
          bookedItems.push({
            instrumentId: instrument.instrumentId,
            label: labelOf(instrument.instrumentId),
            booked: instrument.realizedPnl,
            gains: instrument.realizedGains,
            losses: instrument.realizedLosses,
            held: instrument.openQuantity > 1e-9,
          });
          bookedStocks += 1;
          if (instrument.openQuantity <= 1e-9) closedBooked += instrument.realizedPnl;
        }
      } else if (instrument.netSaleProceeds > 0 || missing.has(instrument.instrumentId)) {
        bookedSkipped += 1;
      }
      return {
        instrumentId: instrument.instrumentId,
        openQuantity: instrument.openQuantity,
        openCostBasisTotal: instrument.openCostBasisTotal,
        lifecycle:
          complete && instrument.openCostBasisTotal !== null && instrument.realizedPnl !== null
            ? {
                realizedPnl: instrument.realizedPnl,
                realizedGains: instrument.realizedGains,
                realizedLosses: instrument.realizedLosses,
                netInvested: netInvestedFor(instrument),
              }
            : null,
      };
    });
    return { positions: list, booked: { total: bookedTotal, stocks: bookedStocks, skipped: bookedSkipped, closedTotal: closedBooked, items: bookedItems } };
  }, [ledger, instrumentsMissingHistory, labelOf]);

  // ---- Alerts (facts from own data and rules; never advice)
  const todayIst = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const alertRows = useMemo(
    () =>
      holdingQuantities
        ? reconcileHoldings(
            holdingQuantities.map((holding) => ({
              isin: holding.isin,
              tradingsymbol: holding.symbol,
              quantity: holding.quantity,
              average_price: holding.averagePrice,
              last_price: holding.lastPrice,
            })),
            positions,
          ).rows
        : [],
    [holdingQuantities, positions],
  );
  // ---- Recovery tracker (goal: every underperforming stock back to at least zero loss)
  const heldLosers = useMemo(() => heldRecovery(alertRows), [alertRows]);
  const soldLosers = useMemo(() => soldAtLoss(ledger, saved.transactions, labelOf), [ledger, saved.transactions, labelOf]);
  const [soldPrices, setSoldPrices] = useState<Record<string, SoldPrice | null>>({});
  const [loadingPrices, setLoadingPrices] = useState(false);
  const requestedPricesRef = useRef(new Set<string>());
  const fetchSoldPrices = useCallback(async (ids: string[]) => {
    const wanted = ids.filter((id) => !requestedPricesRef.current.has(id));
    if (wanted.length === 0) return;
    wanted.forEach((id) => requestedPricesRef.current.add(id));
    setLoadingPrices(true);
    const found: Record<string, SoldPrice | null> = {};
    try {
      for (let offset = 0; offset < wanted.length; offset += 50) {
        const batch = wanted.slice(offset, offset + 50);
        const response = await fetch("/api/quotes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ references: batch.map((isin) => ({ isin })) }),
        }).catch(() => null);
        const payload = response?.ok
          ? ((await response.json().catch(() => null)) as { quotes?: Array<{ index: number; result: { status: string; quote?: { price: number } } }> } | null)
          : null;
        for (const id of batch) found[id] = null;
        for (const item of payload?.quotes ?? []) {
          const id = batch[item.index];
          if (id && (item.result.status === "available" || item.result.status === "stale") && item.result.quote) {
            found[id] = { price: item.result.quote.price, stale: item.result.status === "stale" };
          }
        }
      }
    } finally {
      setSoldPrices((current) => ({ ...current, ...found }));
      setLoadingPrices(false);
    }
  }, []);
  // Prices for sold stocks that have an alert rule, so those alerts can fire without opening the tracker.
  useEffect(() => {
    const ids = saved.alertRules.filter((rule) => rule.kind === "below-sale-price" || rule.kind === "above-original-cost").map((rule) => rule.instrumentId);
    if (ids.length > 0) void fetchSoldPrices(ids);
  }, [saved.alertRules, fetchSoldPrices]);

  const alerts = useMemo(
    () =>
      storeStatus === "ready"
        ? buildAlerts({
            today: todayIst,
            rows: alertRows,
            ledger,
            transactions: saved.transactions,
            rules: saved.alertRules,
            settings: saved.alertSettings,
            snapshots: saved.snapshots,
            sold: soldLosers.map((item) => ({ ...item, price: soldPrices[item.instrumentId]?.price ?? null })),
            health: {
              mismatches: verification.counts.mismatch,
              needsAnswer: suggestions.length,
              lastZerodhaSyncAt: saved.lastZerodhaSyncAt,
              lastBackupAt: saved.lastBackupAt,
              hasSavedData: saved.transactions.length > 0,
              connected: holdingQuantities !== null,
            },
          })
        : [],
    [storeStatus, todayIst, alertRows, ledger, saved, verification.counts.mismatch, suggestions.length, holdingQuantities, soldLosers, soldPrices],
  );
  // One "still to recover" snapshot per day (derived data: does not count as an unsaved change).
  useEffect(() => {
    if (storeStatus !== "ready" || alertRows.length === 0) return;
    if (savedRef.current.snapshots.some((snapshot) => snapshot.date === todayIst)) return;
    const values: Record<string, number> = {};
    for (const row of alertRows) if (row.lifecycle) values[row.isin] = Math.round(row.lifecycle.toRecover * 100) / 100;
    if (Object.keys(values).length === 0) return;
    const snapshots = [...savedRef.current.snapshots, { date: todayIst, values }].slice(-120);
    void persist({ ...savedRef.current, snapshots });
  }, [storeStatus, alertRows, todayIst, persist]);
  const newAlertCount = alerts.filter((alert) => !saved.seenAlerts.includes(alert.id)).length;
  async function markAlertsSeen() {
    await persist({ ...savedRef.current, seenAlerts: [...new Set([...savedRef.current.seenAlerts, ...alerts.map((alert) => alert.id)])].slice(-2000) });
  }
  async function addAlertRule(rule: AlertRule) {
    await persist({ ...savedRef.current, alertRules: [...savedRef.current.alertRules, rule], updatedAt: new Date().toISOString() });
  }
  async function addTaxEntry(entry: ExternalTaxEntry) {
    await persist({ ...savedRef.current, taxEntries: [...savedRef.current.taxEntries, entry], updatedAt: new Date().toISOString() });
    setStoreMessage("External capital-gain entry saved in this browser and included in backups.");
  }
  async function removeTaxEntry(id: string) {
    await persist({ ...savedRef.current, taxEntries: savedRef.current.taxEntries.filter((entry) => entry.id !== id), updatedAt: new Date().toISOString() });
    setStoreMessage("External capital-gain entry removed.");
  }
  async function removeAlertRule(id: string) {
    await persist({ ...savedRef.current, alertRules: savedRef.current.alertRules.filter((rule) => rule.id !== id), updatedAt: new Date().toISOString() });
  }
  async function saveAlertSettings(settings: AlertSettings) {
    await persist({ ...savedRef.current, alertSettings: settings, updatedAt: new Date().toISOString() });
  }


  // ---- Tabs (portfolio, alerts, recovery, checks, data); last tab remembered in this browser
  const [tab, setTab] = useState<Tab>("portfolio");
  const goTo = useCallback((next: Tab, anchor?: string) => {
    setTab(next);
    try {
      window.localStorage.setItem(TAB_KEY, next);
    } catch {
      // storage blocked: the tab simply isn't remembered
    }
    requestAnimationFrame(() => {
      const target = anchor ? document.getElementById(anchor) : document.getElementById("app-tabs");
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, []);
  useEffect(() => {
    try {
      const remembered = window.localStorage.getItem(TAB_KEY);
      if (remembered && (TABS as readonly string[]).includes(remembered)) setTab(remembered as Tab);
    } catch {
      // ignore
    }
    // Links such as "#needs-confirmation" open the tab that holds that section.
    const onHash = () => {
      const anchor = window.location.hash.slice(1);
      const owner = ANCHOR_TAB[anchor];
      if (owner) goTo(owner, anchor);
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [goTo]);
  useEffect(() => {
    if (tab === "recovery") void fetchSoldPrices(soldLosers.map((item) => item.instrumentId));
  }, [tab, soldLosers, fetchSoldPrices]);

  function openHistory() {
    setHistoryOpen(true);
    goTo("data", "trade-history");
  }

  return (
    <>
      {unbacked ? (
        <div className="backup-banner" role="status">
          <span>
            <b>New changes aren&rsquo;t in a backup yet.</b> They are saved in this browser, but clearing browser data or
            switching computer would lose them.
          </span>
          <button type="button" className="secondary-action-button" onClick={() => void downloadBackup()}>
            Download backup
          </button>
        </div>
      ) : null}
      <nav className="tab-bar" id="app-tabs" role="tablist" aria-label="Sections">
        {TABS.map((key) => {
          const label = { portfolio: "Portfolio", alerts: "Alerts", recovery: "Recovery", tax: "Tax Harvesting", checks: "Checks", data: "Data" }[key];
          const badge =
            key === "alerts"
              ? newAlertCount > 0
                ? { text: `${newAlertCount} new`, tone: "info" }
                : null
              : key === "checks"
                ? suggestions.length + verification.counts.mismatch > 0
                  ? { text: String(suggestions.length + verification.counts.mismatch), tone: "warn" }
                  : null
                : key === "recovery"
                  ? heldLosers.length + soldLosers.length > 0
                    ? { text: String(heldLosers.length + soldLosers.length), tone: "muted" }
                    : null
                  : null;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={"tab-button" + (tab === key ? " is-active" : "")}
              onClick={() => goTo(key)}
            >
              {label}
              {badge ? <span className={"tab-badge is-" + badge.tone}>{badge.text}</span> : null}
            </button>
          );
        })}
      </nav>

      <div role="tabpanel" hidden={tab !== "portfolio"}>
        <div ref={portfolioRef}>
          <PortfolioHome
            positions={positions}
            hasHistory={Boolean(ledger)}
            instrumentsMissingHistory={instrumentsMissingHistory}
            booked={booked}
            onAddHistory={openHistory}
            onConnectedChange={handleConnectedChange}
            onHoldingsLoaded={handleHoldingsLoaded}
            confirmCount={suggestions.length}
            verification={verification}
          />
        </div>
      </div>

      <div role="tabpanel" hidden={tab !== "alerts"} id="alerts">
        {storeStatus === "ready" ? (
          <AlertsPanel
            alerts={alerts}
            seen={new Set(saved.seenAlerts)}
            rules={saved.alertRules}
            settings={saved.alertSettings}
            stocks={(holdingQuantities ?? []).map((holding) => ({ instrumentId: holding.isin, label: holding.symbol ?? labelOf(holding.isin) }))}
            soldStocks={soldLosers.map((item) => ({ instrumentId: item.instrumentId, label: item.label }))}
            labelOf={labelOf}
            onMarkSeen={() => void markAlertsSeen()}
            onAddRule={(rule) => void addAlertRule(rule)}
            onRemoveRule={(id) => void removeAlertRule(id)}
            onSettings={(settings) => void saveAlertSettings(settings)}
          />
        ) : null}
      </div>

      <div role="tabpanel" hidden={tab !== "recovery"} id="recovery">
        <RecoveryTracker held={heldLosers} sold={soldLosers} prices={soldPrices} loadingPrices={loadingPrices} />
      </div>

      <div role="tabpanel" hidden={tab !== "tax"} id="tax-harvesting">
        <TaxHarvestingPanel
          ledger={ledger}
          transactions={saved.transactions}
          entries={saved.taxEntries}
          holdingPrices={Object.fromEntries((holdingQuantities ?? []).filter((holding) => typeof holding.lastPrice === "number" && holding.lastPrice > 0).map((holding) => [holding.isin, holding.lastPrice as number] as const))}
          holdingQuantities={Object.fromEntries((holdingQuantities ?? []).map((holding) => [holding.isin, holding.quantity] as const))}
          labelOf={labelOf}
          onAdd={(entry) => void addTaxEntry(entry)}
          onRemove={(id) => void removeTaxEntry(id)}
        />
      </div>

      <div role="tabpanel" hidden={tab !== "checks"}>
        {suggestions.length === 0 && adjustments.length === 0 && !(saved.transactions.length > 0 || holdingQuantities) ? (
          <p className="home-note tab-empty">Nothing to check yet — connect Zerodha and add your tradebook files.</p>
        ) : null}
        <CorporateActionsPanel
          suggestions={suggestions}
          adjustments={adjustments}
          instruments={(ledger?.instruments ?? []).map((instrument) => ({ instrumentId: instrument.instrumentId, label: labelOf(instrument.instrumentId) }))}
          labelOf={labelOf}
          onApply={(transaction) => void applyAdjustment(transaction)}
          onApplyMany={(entries) => void applyAnswers(entries)}
          transactions={saved.transactions}
          onDismiss={(id) => void dismissSuggestion(id)}
          onUndo={(id) => void undoAdjustment(id)}
        />
        {saved.transactions.length > 0 || holdingQuantities ? (
          <VerificationPanel
            result={verification}
            statements={saved.statements}
            onUpload={(event) => void uploadStatements(event)}
            onRemoveStatement={(index) => void removeStatement(index)}
            message={statementMessage}
          />
        ) : null}
      </div>

      <div role="tabpanel" hidden={tab !== "data"}>
      <section className="home-section saved-history" aria-label="Saved trade history">
        <div>
          <strong>Saved in this browser</strong>
          <span>
            {storeStatus === "loading"
              ? "Loading…"
              : storeStatus === "unavailable"
                ? "This browser can't save data (private window or storage blocked). Upload your tradebook each visit, or use a normal window."
                : (saved.transactions.length === 0 && saved.taxEntries.length === 0)
                  ? "Nothing saved yet. Upload your tradebook files or enter external tax gains; they are kept only on this computer."
                  : `${saved.transactions.length} trades${range ? ` · ${range.from} to ${range.to}` : ""}${saved.taxEntries.length ? ` · ${saved.taxEntries.length} external tax entries` : ""}${fromZerodha ? ` · ${fromZerodha} added automatically from Zerodha` : ""}${saved.lastZerodhaSyncAt ? ` · last Zerodha check ${new Date(saved.lastZerodhaSyncAt).toLocaleString()}` : ""}`}
          </span>
          {storeMessage ? <small role="status">{storeMessage}</small> : null}
        </div>
        <div className="saved-history-actions">
          <button type="button" className="secondary-action-button" onClick={() => void downloadBackup()} disabled={saved.transactions.length === 0 && saved.taxEntries.length === 0}>
            Download backup
          </button>
          <label className="secondary-action-button" htmlFor="restore-backup">
            Restore backup
            <input id="restore-backup" type="file" accept=".json,application/json" hidden onChange={(event) => void restoreBackup(event)} />
          </label>
          <button type="button" className="link-button" onClick={() => void deleteSaved()} disabled={saved.transactions.length === 0 && saved.taxEntries.length === 0}>
            Delete saved data
          </button>
        </div>
      </section>

      <details
        ref={historyRef}
        id="trade-history"
        className="home-section"
        open={historyOpen}
        onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
      >
        <summary>
          <strong>Trade history</strong>
          <span>{ledger ? "Saved — results are in the Portfolio tab. Open to add more files or see calculation details" : "Upload your tradebook once to calculate your real average cost"}</span>
        </summary>
        <ImportReview onTransactionsImported={handleTransactionsImported} />
      </details>

      <details className="home-section">
        <summary>
          <strong>Advanced</strong>
          <span>Raw Zerodha data (holdings, positions, today&rsquo;s orders and trades)</span>
        </summary>
        <ZerodhaPanel />
      </details>
      </div>
    </>
  );
}
