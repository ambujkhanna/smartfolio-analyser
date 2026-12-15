"use client";

import { useMemo, useState } from "react";
import type { ExternalTaxEntry } from "../domain/tax";
import type { CanonicalTransaction } from "../domain/transaction";
import type { LedgerResult } from "../engine/buildLedger";
import { calculateTaxHarvesting } from "../engine/taxHarvesting";

interface Props {
  ledger: LedgerResult | null;
  transactions: CanonicalTransaction[];
  entries: ExternalTaxEntry[];
  holdingPrices: Record<string, number>;
  holdingQuantities: Record<string, number>;
  labelOf: (instrumentId: string) => string;
  onAdd: (entry: ExternalTaxEntry) => void;
  onRemove: (id: string) => void;
}

const money = (value: number) => new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 0,
}).format(value);

function currentFinancialYear(): string {
  const now = new Date();
  const year = now.getFullYear();
  return now.getMonth() < 3 ? `${year - 1}-${String(year).slice(-2)}` : `${year}-${String(year + 1).slice(-2)}`;
}

export default function TaxHarvestingPanel({ ledger, transactions, entries, holdingPrices, holdingQuantities, labelOf, onAdd, onRemove }: Props) {
  const [financialYear, setFinancialYear] = useState(currentFinancialYear());
  const [category, setCategory] = useState<"stcg" | "ltcg">("stcg");
  const [direction, setDirection] = useState<"gain" | "loss">("gain");
  const [amount, setAmount] = useState("");
  const [source, setSource] = useState("");
  const [note, setNote] = useState("");
  const summary = useMemo(
    () => calculateTaxHarvesting(ledger, transactions, entries, financialYear),
    [ledger, transactions, entries, financialYear],
  );
  const numericAmount = Number(amount);
  const lossCandidates = useMemo(() => {
    if (!ledger) return [];
    const dateById = new Map(transactions.filter((transaction) => transaction.kind === "buy").map((transaction) => [transaction.transactionId, transaction.occurredAt.slice(0, 10)]));
    return ledger.instruments.flatMap((instrument) => {
      const price = holdingPrices[instrument.instrumentId];
      const brokerQuantity = holdingQuantities[instrument.instrumentId];
      const hasLedgerIssues = ledger.errors.some((issue) => issue.instrumentId === instrument.instrumentId) ||
        ledger.warnings.some((issue) => issue.instrumentId === instrument.instrumentId);
      if (!(price > 0) || brokerQuantity === undefined ||
          Math.abs(brokerQuantity - instrument.openQuantity) > 1e-6 || hasLedgerIssues) return [];
      return instrument.lots.flatMap((lot) => {
        if (lot.remainingQuantity <= 0 || lot.remainingCostTotal === null) return [];
        const rootId = lot.openedByTransactionId.split(">").at(-1)!;
        const acquiredAt = dateById.get(rootId);
        if (!acquiredAt || !/(?:^|:)INE[A-Z0-9]{9}$/.test(instrument.instrumentId)) return [];
        const unrealized = price * lot.remainingQuantity - lot.remainingCostTotal;
        if (unrealized >= -1) return [];
        const assumedSaleDate = "2027-03-26"; // provisional Friday before the requested Sunday cut-off
        const [year, month, day] = acquiredAt.split("-").map(Number);
        const targetMonth = month - 1 + 12;
        const targetYear = year + Math.floor(targetMonth / 12);
        const normalizedMonth = targetMonth % 12;
        const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
        const longTermDate = new Date(Date.UTC(targetYear, normalizedMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
        const category = assumedSaleDate > longTermDate ? "LTCL" : "STCL";
        const lossPerShare = Math.abs(unrealized) / lot.remainingQuantity;
        const requiredLoss = category === "STCL"
          ? (summary.remainingStcgLossTarget > 0 ? summary.remainingStcgLossTarget : summary.remainingLtcgLossTarget)
          : summary.remainingLtcgLossTarget;
        const suggestedQuantity = requiredLoss > 0 ? Math.min(lot.remainingQuantity, Math.ceil(requiredLoss / lossPerShare)) : 0;
        return [{
          key: instrument.instrumentId + "|" + lot.openedByTransactionId,
          instrumentId: instrument.instrumentId,
          acquiredAt,
          category,
          quantity: lot.remainingQuantity,
          price,
          unrealizedLoss: Math.abs(unrealized),
          lossPerShare,
          suggestedQuantity,
          estimatedLoss: suggestedQuantity * lossPerShare,
        }];
      });
    }).sort((a, b) => (a.category === b.category ? b.unrealizedLoss - a.unrealizedLoss : a.category === "STCL" ? -1 : 1));
  }, [ledger, transactions, holdingPrices, holdingQuantities, summary.remainingStcgLossTarget, summary.remainingLtcgLossTarget]);
  const canSave = source.trim().length > 0 && Number.isFinite(numericAmount) && numericAmount > 0;

  function addEntry() {
    if (!canSave) return;
    onAdd({
      id: `external-tax-${Date.now()}`,
      financialYear,
      category,
      amount: direction === "gain" ? numericAmount : -numericAmount,
      source: source.trim(),
      ...(note.trim() ? { note: note.trim() } : {}),
      enteredAt: new Date().toISOString(),
    });
    setAmount("");
    setNote("");
  }

  return (
    <section className="home-section tax-panel" aria-labelledby="tax-title">
      <div className="tax-head">
        <div>
          <p className="eyebrow">Tax planning · India</p>
          <h2 id="tax-title">Tax harvesting</h2>
          <p className="home-note">Taxpayer-level estimate combining your saved Zerodha trade history and gains/losses entered from other brokers.</p>
        </div>
        <label className="tax-fy">
          Financial year
          <select value={financialYear} onChange={(event) => setFinancialYear(event.target.value)}>
            <option value="2026-27">FY 2026–27</option>
          </select>
        </label>
      </div>

      <div className="tax-deadline">
        <strong>Planning cut-off: 28 March 2027</strong>
        <span>28 March is a Sunday. Any sale must execute on an earlier exchange trading session. Confirm the applicable NSE/BSE holiday calendar and settlement/tax date before acting.</span>
      </div>

      <div className="tax-metrics">
        <div><span>Net STCG before set-off</span><strong>{money(summary.stcgBeforeSetoff)}</strong><small>Zerodha + external</small></div>
        <div><span>Net LTCG before set-off</span><strong>{money(summary.ltcgBeforeSetoff)}</strong><small>Annual exemption applied below</small></div>
        <div><span>Taxable LTCG after set-off</span><strong>{money(summary.taxableLtcg)}</strong><small>₹1,25,000 annual threshold</small></div>
        <div><span>Unused LTCG threshold</span><strong>{money(summary.unusedLtcgExemption)}</strong><small>Potential headroom for eligible gains</small></div>
        <div><span>Estimated base capital-gains tax</span><strong>{money(summary.estimatedBaseTax)}</strong><small>Before cess and surcharge</small></div>
      </div>

      <h3>How much loss would bring this estimate to zero?</h3>
      <div className="tax-targets">
        <div><span>Additional short-term loss target</span><strong>{money(summary.remainingStcgLossTarget)}</strong><small>Offsets remaining STCG first; any excess STCL may offset LTCG.</small></div>
        <div><span>Additional loss target for LTCG</span><strong>{money(summary.remainingLtcgLossTarget)}</strong><small>STCL or LTCL may offset LTCG, after STCG is cleared.</small></div>
      </div>

      <div className="tax-breakdown">
        <h3>Calculation breakdown</h3>
        <table className="mini-table">
          <tbody>
            <tr><th>Source</th><th>STCG</th><th>LTCG</th></tr>
            <tr><td>Zerodha FIFO sale lots</td><td>{money(summary.zerodhaStcg)}</td><td>{money(summary.zerodhaLtcg)}</td></tr>
            <tr><td>Other brokers / manual entries</td><td>{money(summary.externalStcg)}</td><td>{money(summary.externalLtcg)}</td></tr>
            <tr><td><strong>Net before set-off</strong></td><td><strong>{money(summary.stcgBeforeSetoff)}</strong></td><td><strong>{money(summary.ltcgBeforeSetoff)}</strong></td></tr>
            <tr><td>STCL used against STCG / LTCG</td><td>{money(summary.stclUsedAgainstStcg)}</td><td>{money(summary.stclUsedAgainstLtcg)}</td></tr>
            <tr><td>LTCL used against LTCG</td><td>—</td><td>{money(summary.ltclUsedAgainstLtcg)}</td></tr>
            <tr><td>Remaining after losses</td><td>{money(summary.remainingStcg)}</td><td>{money(summary.remainingLtcg)}</td></tr>
            <tr><td>Estimated tax</td><td>{money(summary.estimatedStcgTax)}</td><td>{money(summary.estimatedLtcgTax)}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="tax-breakdown">
        <h3>Unrealised loss lots to review</h3>
        <p className="home-note">Potential losses are estimated from the latest Zerodha holding prices and remaining FIFO lots, and shown only when reconstructed quantity matches Zerodha with no instrument-level ledger warnings. Each row is evaluated independently; quantities are not combined or optimized, so do not add the suggested quantities together.</p>
        {lossCandidates.length > 0 ? (
          <div className="position-table-wrap">
            <table className="position-table">
              <thead><tr><th>Instrument</th><th>Acquired</th><th>Tax bucket*</th><th>Available qty</th><th>Price</th><th>Potential loss</th><th>Approx. qty to target</th></tr></thead>
              <tbody>{lossCandidates.map((candidate) => (
                <tr key={candidate.key}>
                  <td>{labelOf(candidate.instrumentId)}<small>{candidate.instrumentId}</small></td><td>{candidate.acquiredAt}</td><td>{candidate.category}</td>
                  <td>{candidate.quantity}</td><td>{money(candidate.price)}</td><td>{money(candidate.unrealizedLoss)}</td>
                  <td>{candidate.suggestedQuantity > 0 ? `${candidate.suggestedQuantity} · ~${money(candidate.estimatedLoss)} loss` : "—"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="home-note">No eligible unrealised-loss lots can be calculated yet. Connect Zerodha, reconcile quantities and resolve instrument-level ledger warnings to see candidates.</p>}
        <p className="home-note">* Tax bucket assumes a sale on 26 March 2027 as a provisional planning date. 28 March 2027 is a Sunday; the actual last eligible trading session and tax transfer date must be checked against the exchange calendar and current rules.</p>
      </div>

      <div className="tax-entry-section">
        <h3>Add gains/losses from outside Zerodha</h3>
        <p className="home-note">Enter net STCG or LTCG for this financial year from another broker or demat account. Use this special-rate section only for listed equity / equity-oriented transactions that qualify for the applicable STT conditions; other asset classes are not yet modelled. Add gains as positive amounts and losses as negative amounts using the gain/loss selector.</p>
        <div className="tax-entry-form">
          <label>Category
            <select value={category} onChange={(event) => setCategory(event.target.value as "stcg" | "ltcg")}>
              <option value="stcg">Short-term (STCG)</option>
              <option value="ltcg">Long-term (LTCG)</option>
            </select>
          </label>
          <label>Entry type
            <select value={direction} onChange={(event) => setDirection(event.target.value as "gain" | "loss")}>
              <option value="gain">Gain</option><option value="loss">Loss</option>
            </select>
          </label>
          <label>Amount (₹)
            <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="e.g. 25000" />
          </label>
          <label>Broker / source
            <input value={source} onChange={(event) => setSource(event.target.value)} placeholder="e.g. Upstox, INDmoney" />
          </label>
          <label className="tax-entry-note">Note (optional)
            <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="e.g. FY statement total" />
          </label>
          <button type="button" className="secondary-action-button" disabled={!canSave} onClick={addEntry}>Add entry</button>
        </div>
        {entries.filter((entry) => entry.financialYear === financialYear).length > 0 ? (
          <ul className="tax-entry-list">
            {entries.filter((entry) => entry.financialYear === financialYear).map((entry) => (
              <li key={entry.id}>
                <span><strong>{entry.source}</strong> · {entry.category.toUpperCase()} · {money(entry.amount)}{entry.note ? <small>{entry.note}</small> : null}</span>
                <button type="button" className="link-button" onClick={() => onRemove(entry.id)}>Remove</button>
              </li>
            ))}
          </ul>
        ) : <p className="home-note">No external entries for this financial year yet.</p>}
      </div>

      <div className="tax-caveats">
        <strong>Important limitations</strong>
        <ul>
          {summary.assumptions.map((item) => <li key={item}>{item}</li>)}
          {summary.unknownAllocationCount > 0 ? <li>{summary.unknownAllocationCount} Zerodha sale-lot allocation(s) could not be classified and are excluded from the STCG/LTCG estimate.</li> : null}
          {summary.incompleteLedger ? <li>Trade history or acquisition details are incomplete. Do not treat this as a final tax computation.</li> : null}
        </ul>
        <p>Suggested quantities are approximate and based on today’s quoted price remaining unchanged through the sale date. Review the exposure, liquidity, transaction charges and tax eligibility before deciding. Repurchase scenarios will remain disabled until the applicable anti-avoidance rules and transaction conditions are reviewed. No trades are ever executed by this app.</p>
      </div>
    </section>
  );
}
