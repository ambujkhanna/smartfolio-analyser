# Tax Harvesting — Rules and Limitations

**Implementation branch:** `feature/tax-harvesting`  
**Initial tax year:** FY 2026–27 (1 April 2026–31 March 2027)  
**Status:** Initial estimate and loss-candidate screen; not a tax return or professional tax computation.

## Scope in this release

- Zerodha cash-equity tradebook/daily-trade history is replayed using the app's FIFO ledger.
- Each sale exposes the FIFO acquisition lots, acquisition date, allocated cost and net proceeds.
- Eligible Indian listed-equity ISIN lots are classified as STCG/LTCG using a more-than-12-calendar-month holding period.
- The annual taxpayer-level calculation combines Zerodha-classified gains with signed manual entries from other brokers/accounts.
- Manual external entry: positive amount means net gain; negative amount means net loss. STCG and LTCG are entered separately and tagged to a financial year.
- Unrealised loss candidates are estimated from remaining FIFO lots and the latest Zerodha holding price, when present.
- No trade execution or broker order placement is performed.

## FY 2026–27 assumptions in code

For eligible listed-equity transactions meeting the applicable STT conditions, the initial estimate uses:

- STCG: 20%.
- LTCG: 12.5%.
- Annual aggregate eligible LTCG threshold: ₹1,25,000.
- Listed equity becomes long-term after more than 12 months.

These are special-rate assumptions, not a full computation of the taxpayer's income-tax liability. The UI shows base capital-gains tax before surcharge and cess. It does not model rebate interactions, other income, DTAA rates, non-resident cases, non-equity assets, buybacks, corporate buybacks/open offers, or exemptions other than the eligible LTCG threshold.

Official references:
- Income Tax Department — capital-gain tax and special-rate FAQs: https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/itr-2-faq
- Income Tax Department — set-off and carry-forward of losses under the Income Tax Act, 2025: https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/set-offcarry-forward-losses
- Income Tax Department — notified ITR schedule showing 20% STCG and 12.5% LTCG categories: https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-04/Notification%20No.49_2026.pdf

## Loss set-off model

- Current-year STCL may be set off against STCG or LTCG.
- Current-year LTCL may be set off only against LTCG.
- The calculator applies STCL to STCG first, then any remaining STCL to LTCG; LTCL is applied only to LTCG.
- The ₹1,25,000 eligible LTCG threshold is applied once to the combined taxpayer-level eligible LTCG remaining after loss set-off.
- Carry-forward losses are **not yet included**. This is a required next phase, including origin year, remaining amount, expiry and timely-return eligibility. Pre-1 April 2026 losses require the transition/saving rules under section 536 of the Income Tax Act, 2025.

## Data-quality safeguards

- Cost-unknown lots and allocations without a reliable acquisition date are not classified.
- Instruments that do not have an Indian equity ISIN pattern are excluded from this special-rate estimate.
- The UI warns when the ledger is incomplete or sale-lot classification is unavailable.
- Zerodha holdings' latest price is only a snapshot; suggested quantities assume that price remains unchanged until execution.
- The initial loss-candidate list is not a ranking of investment quality and does not consider concentration, liquidity, price movement, market impact or transaction costs.
- The provisional sale date used to classify open lots for the March plan is 26 March 2027. The requested 28 March 2027 is a Sunday. This is only a planning assumption; the actual last exchange session, settlement and transfer date must be checked against the official NSE/BSE calendar and applicable law before a trade.

## Repurchase / anti-avoidance

Repurchase recommendations are not enabled in this release. Before modelling sell-and-rebuy scenarios, review the applicable dividend/bonus stripping provisions, transactions around corporate actions, beneficial ownership and relevant anti-avoidance rules with a qualified tax professional. The app must not assume a generic wash-sale rule or promise that a repurchase preserves a harvested loss.

## Next implementation steps

1. Add carry-forward STCL/LTCL records with FY origin, expiry and return-filing eligibility.
2. Add per-candidate combined quantity planning that avoids treating each lot's target quantity as independently additive.
3. Include brokerage, STT, exchange charges and sell-side charges in candidate net-loss estimates.
4. Add asset-specific rules for equity-oriented mutual funds and other instruments only after their acquisition, redemption and STT rules are modelled.
5. Confirm actual exchange calendar and settlement treatment for FY-end execution.
6. Add exportable year-wise tax worksheet and reconciliation against the user's consolidated tax report.
