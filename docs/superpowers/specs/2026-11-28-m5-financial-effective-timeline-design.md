# M5 Design — Financial timeline by effective movement date

**Status:** Owner approved design (m02362); implementation plan and Native execution approved (m02421); implementation complete; M5-only PR preparation in progress
**Date:** 2026-11-28
**Repository/base:** Stakeframe isolated worktree, branch audit-sync-main at d7965a1ce7b6f7e939699c135b9fc44ebff7ca8b
**Scope:** M5 analytics only. Owner authorized isolating, committing, pushing and opening a PR (m03246); no merge, production migration, activation or deployment.

## 1. Problem and evidence

The roadmap requires two distinct time bases: sports performance by event date, and financial movement by the effective date of each ledger movement (docs/PLAN.md:196–201); M5 validation explicitly asks for both (docs/PLAN.md:335). The current performance report sets dateBasis to last_event_sao_paulo (packages/db/src/reports.ts:204–213), and the UI labels its charts as event performance (apps/web/src/product/analytics.tsx:1259–1279). The journal already stores and returns effective_at, with deterministic reverse chronological ordering (packages/db/src/finance-read.ts:413–455), but there is no independent aggregated financial timeline. Consequently, a settlement entered after its event belongs on the financial timeline at the settlement's effective date, while performance remains attributed to the last event date.

The owner delegated selection of the recommended approach (m02251). This design chooses a second, clearly labeled financial view rather than a date-basis toggle: a toggle would mix metrics with different semantics and make comparisons easy to misread.

## 2. User-facing behavior

- Add a separate “Movimentação financeira” section to Analytics, visually distinct from “Desempenho por data do evento.” Existing performance charts, filters, definitions and calculations retain their current event-date basis.
- Show daily buckets for the requested inclusive date range, using civil dates in America/Sao_Paulo; every calendar day is represented, including days with no journal activity.
- Each day summarizes actual ledger movement—not bet profit—by classified journal kind. Each group carries a movement count and exact-decimal cash-account inflow/outflow totals. Avoid an unlabeled “net profit” number: internal transfers are explicitly identified, and opening/reconciliation entries remain separate from ordinary cash flow.
- Explain that date means effective_at rendered in São Paulo and this is a cash/ledger movement view, not betting P&L. A late-settled bet appears here on settlement-effective date, while realized result remains in the event-performance report's existing event-date bucket.
- Reuse the analytics date-range controls where practical. This view accepts only from/to civil dates; do not apply bookmaker, tipster, sport, freebet or bet-state filters to unlike journal categories. Validate from <= to and a maximum inclusive range of 366 days. Empty ranges return the requested dates with zero movements.
- Keep the paginated journal/history as the auditable detail source; add no journal mutation or export contract.

## 3. Data and accounting contract

### 3.1 Source, tenant and precision

- Read finance.journal and finance.posting in the existing read-only, tenant-scoped database transaction (OrganizationContext); constrain every query to current_setting('app.organization_id'). Organization ID is never client supplied.
- Bucket by journal effective_at converted to America/Sao_Paulo, not created_at, bet placement, event date, UI settlement display date or unit-assignment month.
- A journal's cash change is calculated only from postings to accounts of kind reserve or bookmaker. Exposure and counter postings are not cash and must never enter cash-flow totals. Return exact decimal strings; use SQL numeric/decimal aggregate arithmetic, never JavaScript floating-point money arithmetic.
- Keep activity visible even when liquid-cash delta is zero (e.g. bookmaker-to-bookmaker transfer or correction), via journal counts and explicit classification.

### 3.2 Daily classification

For each inclusive civil date, return one row per supported activity group with movementCount, cashIn, cashOut and netCashChange, all amounts exact decimal strings with two fractional digits. cashIn and cashOut are nonnegative gross changes on eligible liquid-account postings. netCashChange is cashIn minus cashOut; an internal transfer has matching gross in/out and therefore zero net cash change. The day-level metric is named netLiquidCashChange, excludes opening balance, and reconciles to eligible reserve/bookmaker postings for that day. Do not derive values from bet outcome or performance metrics.

| API group      | Journal kinds                                       | Treatment                                                                                                                                                 |
| -------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| opening        | opening                                             | Display initial bankroll postings separately; never include in operating cash-in/out or P&L.                                                              |
| deposit        | deposit                                             | Positive liquid-account postings are cash-in.                                                                                                             |
| withdrawal     | withdrawal                                          | Negative liquid-account postings are cash-out.                                                                                                            |
| transfer       | transfer, bet_bookmaker_change                      | Internal cash-account movement. Show equal gross in/out or one clearly labeled transferred volume; never classify as external flow or profit.             |
| reconciliation | reconcile                                           | Show signed delta separately, not as deposit/withdrawal or betting P&L.                                                                                   |
| bet_stake      | bet_stake                                           | Show actual liquid-cash outflow only; pure freebet stake creates no cash outflow.                                                                         |
| settlement     | settlement, freebet_return                          | Show actual liquid-cash flow on settlement effective date; do not label it profit. Return may contain returned principal.                                 |
| bet_adjustment | bet_stake_correction, bet_origin_change, bet_cancel | Show signed liquid-cash effect on correction/cancellation's own effective date.                                                                           |
| reversal       | reversal                                            | Show the reversing journal's signed liquid-cash effect on its own effective date. Preserve original journal on its original date; do not rewrite history. |
| other          | future/unrecognized journal kinds                   | Keep visible with exact cash delta and count; do not silently omit or falsely classify.                                                                   |

For transfer, aggregate postings by individual reserve/bookmaker account before classifying sides. For reconciliation and multi-account correction, preserve signed account changes; do not net accounts first so both sides disappear. A group with no liquid-account postings retains count and zero amounts. Schema must define zero versus nullable explicitly: measured no movement is zero, never null as a synonym for zero/missing data.

### 3.3 Proposed response contract

Proposed shared contract in packages/shared/src/reports.ts (names subject to technical-plan review): from, to, timeZone fixed to America/Sao_Paulo, generatedAt, finance version, and days. Each day has civil date, groups, netLiquidCashChange (the sum of signed reserve/bookmaker postings across all journals except opening; internal transfers net to zero), plus separately displayed openingBalanceChange and reconciliation group. Do not add reconciliation twice: it is included in netLiquidCashChange and separately visible for explanation. Each group has stable kind, movementCount, cashIn, cashOut and netCashChange. Use reportMoneySchema-style exact decimal strings supporting aggregates larger than a single command. Return all dates including empty ones. Reject malformed, reversed or over-limit queries via existing API error conventions.

## 4. Proposed implementation boundaries

1. Extend shared reports contracts with date-only query/response schemas and inferred types. Add unit tests for query bounds, São Paulo civil-date boundaries, exact decimals, known/unknown classification and zero-day shape.
2. Add an independent reports-service method. Use one repeatable-read, organization-scoped snapshot and a bounded aggregate query. Read finance.settings.version consistently; only cache if existing conventions can be followed safely, keyed by organization, version and date range. Do not modify reportPopulation, metrics, event-date calculations or financial commands.
3. Add authenticated GET /api/v1/analytics/financial-timeline in the reports API route module, documented in OpenAPI. Derive organization context from authenticated owner, matching existing report routes.
4. Add a separate query/render section in apps/web/src/product/analytics.tsx with loading/error/empty states, responsive and accessible labeling, and clear cash-movement-not-profit definitions. Reuse date controls without coupling result state to event-performance charts. Existing chart remains unchanged.
5. No schema migration, new dependency, journal write, provider, activation, product-scope expansion, or changes to CSV/JSON exports.

## 5. Test and acceptance matrix

- Unit/shared: date-range bounds (reversed and >366 days), zero-filled inclusive dates, São Paulo midnight/UTC boundary, exact decimal serialization, every known kind, and visible fallback for unknown kind.
- PostgreSQL integration: tenant isolation; deposit, withdrawal, transfer, reconciliation and opening classification; bet_stake reflects only liquid cash and pure freebet invents none; late-entered settlement is bucketed by journal effective_at; partial settlement return includes principal but is not mislabeled profit; reversal appears on its own effective date and original remains on its original date; corrections/bookmaker changes do not become external income; empty range/date boundaries; aggregates beyond single-command limits remain exact; coherent read snapshot/version where supported by current DB architecture.
- API: owner authentication, server-derived tenant, invalid ranges rejected, OpenAPI current, no mutation.
- E2E: seed a bet/event and a settlement on different dates; verify event-performance chart remains on event date while financial timeline shows settlement on effective date; confirm distinct headings/definitions, date range, desktop/mobile layout.
- Regression: existing report unit/integration/E2E suites pass unchanged; preserve all prior M4 and docs/PLAN.md work.
- Verification: focused tests, full unit/PostgreSQL integration/E2E where feasible, OpenAPI check, type/build, lint, scoped formatting and diff check under supported Node v24.21.0. Report unrelated repo-wide formatting failures; do not mass-format pre-existing support files.

## 6. Risks and exclusions

- Amounts describe liquid-account ledger movement, not profit, bankroll performance or necessarily external bank-account cash flow. UI/API descriptions must say so. Accounting classification requires tests, especially transfers, opening balances, reconciliation and settlement return.
- Gross inflow/outflow across multiple cash accounts may count both sides of internal transfers. Keep those in transfer/correction category; never include them in external flow. No misleading net-profit aggregate.
- Append-only reversals are later movements; retain both original and reversal dates. This is a movement history, not a rewritten as-of snapshot or current-balance reconstruction.
- Unknown kinds remain visible as other. Introducing a journal kind requires classification/tests, and existing unknown records may not be hidden.
- Do not reuse performance dimensions unavailable for non-bet journals. Any later bookmaker/account filter requires an explicit separate design.
- Local implementation/test evidence does not establish that production/VPS is current or live. No production migration/deploy is included.

## 7. Approval record

Approval record: the owner approved this design (m02362), then approved the detailed plan and Native execution (m02421). The implementation is complete in the isolated worktree and has passed the full validation listed above. The owner later authorized the full PR-preparation sequence (m03246): scope M5 separately, commit, push and open a PR. This does not authorize merge, release, production migration, deployment or runtime activation; those remain subject to OpenClaude review and authorization.
