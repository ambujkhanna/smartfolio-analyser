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

export default function TaxHarvestingPanel({ ledger, transactions, entries, onAdd, onRemove }: Props) {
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
        <div><span>Estimated base capital-gains tax</span><strong>{money(summary.estimatedBaseTax)}</strong><small>Before cess and surcharge</small></div>
      </div>

      <h3>How much loss would bring this estimate to zero?</h3>
      <div className="tax-targets">
        <div><span>Additional short-term loss target</span><strong>{money(summary.remainingStcgLossTarget)}</strong><small>Offsets remaining STCG first; any excess STCL may offset LTCG.</small></div>
        <div><span>Additional long-term loss target</span><strong>{money(summary.remainingLtcgLossTarget)}</strong><small>Only needed above the remaining annual LTCG exemption.</small></div>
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

      <div className="tax-entry-section">
        <h3>Add gains/losses from outside Zerodha</h3>
        <p className="home-note">Enter the net STCG or LTCG for this financial year from another broker, demat account or eligible equity fund. Add gains as positive amounts and losses as negative amounts using the gain/loss selector.</p>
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
        <p>Current release calculates a tax estimate and loss targets; it does not yet generate a lot-by-lot sell quantity or repurchase instruction. Repurchase scenarios will remain disabled until the applicable anti-avoidance rules and transaction conditions are reviewed. No trades are ever executed by this app.</p>
      </div>
    </section>
  );
}
