# M5 Financial Effective-Date Timeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (- [x]) syntax for tracking.

**Goal:** Add an authenticated, tenant-scoped daily financial-movement timeline by journal effective date without changing event-date performance analytics.

**Architecture:** Extend the shared reports contract with a bounded São Paulo civil-date query and exact-decimal response. Add an independent report-service aggregation over reserve/bookmaker postings, expose it through the existing owner-authenticated reports routes, and render it as a clearly separate analytics panel. Keep the event-performance report and all financial write paths unchanged.

**Tech Stack:** TypeScript, Zod, Fastify, PostgreSQL/pg, React, TanStack Query, Vitest, Playwright, OpenAPI, pnpm.

**Spec:** docs/superpowers/specs/2026-11-28-m5-financial-effective-timeline-design.md

## Global Constraints

- Run project commands with Node >=24.20.0 <25 (supported runtime verified as v24.21.0) and pnpm@11.24.0.
- Financial amounts remain exact decimal strings; do not use JavaScript floating-point arithmetic for money.
- Use journal effective_at bucketed by America/Sao_Paulo civil date; query range is inclusive and limited to 366 dates.
- All database reads derive organization scope from OrganizationContext and current_setting('app.organization_id'); never accept an organization identifier from the client.
- Only reserve/bookmaker account postings count as liquid-cash movement; exposure/counter are not cash.
- Keep opening, reconciliation, internal transfer, settlement return, correction and reversal distinct; never label cash movement as profit.
- Preserve the existing performance report's last_event_sao_paulo date basis and all pre-existing M4/docs/PLAN.md changes.
- No schema migration, new dependency, financial write-path change, provider activation, production migration or deployment. Owner later authorized M5-only commit, push and PR preparation (m03246); do not merge.

## Review Focus

- Spring/fall DST and UTC instants around São Paulo midnight must land on the correct local civil day; pin with shared boundary tests and PostgreSQL integration.
- Same-day transfer between two cash accounts must remain visible as transfer activity but have zero net liquid cash change; pin with transfer integration fixture.
- Opening and reconciliation cannot be mistaken for operating income or profit; pin both group and daily-total assertions in integration tests.
- Settlement return can contain principal and a late effective date; pin classification/date separately from event-performance date in integration and E2E tests.
- Future journal kinds must not vanish or be misreported; pin deterministic other fallback with a synthetic aggregation row/unit test or controlled fixture.

---

## File Map

- Modify packages/shared/src/reports.ts: add financial timeline query, row/group/day/response schemas and inferred types beside existing report schemas.
- Modify packages/db/src/reports.ts: add the aggregate read method inside createReportService, reusing its tenant repeatable-read helper; leave reportPopulation and existing report methods unchanged.
- Modify packages/db/src/reports.ts service return type: expose financialTimeline(context, query) through the existing ReturnType-based ReportService export in packages/db/src/index.ts (change index only if compilation proves a new explicit export is needed).
- Modify apps/api/src/report-routes.ts: register the authenticated GET endpoint in the established owner-session/RLS route group.
- Modify docs/openapi.json: regenerate from API route schema with the existing api:spec script; never hand-edit generated output.
- Create apps/web/src/product/financial-timeline.tsx: isolated accessible UI section and exact-money formatter if a focused component boundary fits current UI patterns.
- Modify apps/web/src/product/analytics.tsx: import/render the independent panel and provide the current date range; do not change the event-performance chart query or basis.
- Modify tests/unit/reports.test.ts: query bounds, civil-date list, and exact amount contract tests.
- Modify tests/integration/reports.test.ts: tenant isolation, classification, exact aggregation, date/effective-at and zero-filled day tests; use existing disposable test database harness.
- Modify tests/e2e/product.test.ts: financial timeline and event-performance separation regression on the existing Analytics page.

## Task 1: Define bounded shared query/response contract

**Files:**

- Modify: packages/shared/src/reports.ts
- Test: tests/unit/reports.test.ts

**Interfaces:**

- Produces: FinancialTimelineQuery from financialTimelineQuerySchema; FinancialTimeline from financialTimelineSchema; stable group/day schemas exported from shared reports module.
- Query fields: from and to ISO civil-date strings; require from <= to and inclusive day count <= 366.
- Response fields: from, to, timeZone fixed to America/Sao_Paulo, generatedAt, version, days. Each day contains date, groups, netLiquidCashChange and openingBalanceChange. A group contains kind, movementCount, cashIn, cashOut and netCashChange; amounts use reportMoneySchema. Days are zero-filled for every requested local date.

- [x] **Step 1: Add failing shared-schema tests**
  - Test valid one-day and 366-day ranges.
  - Test rejection of malformed, reversed and 367-day ranges.
  - Test response parsing with all daily/group fields as exact decimal strings and zero-count days.
  - Test rejection of floating-point JSON numbers for monetary values.
- [x] **Step 2: Run the focused unit test and confirm failure**
  - Run: pnpm exec vitest run tests/unit/reports.test.ts
  - Expected: FAIL because the new schemas/types do not exist.
- [x] **Step 3: Implement the schemas and inferred types**
  - Add the date-range bound refinement and stable groups: opening, deposit, withdrawal, transfer, reconciliation, bet_stake, settlement, bet_adjustment, reversal, other.
  - Keep unknown/future kinds represented by other at aggregation time; response group kind remains the stable enum.
- [x] **Step 4: Run focused unit tests and confirm pass**
  - Run: pnpm exec vitest run tests/unit/reports.test.ts
  - Expected: PASS for old and new report contract tests.

## Task 2: Aggregate tenant-scoped effective-date movements

**Files:**

- Modify: packages/db/src/reports.ts
- Test: tests/integration/reports.test.ts

**Interfaces:**

- Consumes: FinancialTimelineQuery and FinancialTimeline from Task 1; OrganizationContext; existing createReportService read helper and finance.settings.version.
- Produces: report-service method financialTimeline(context: OrganizationContext, query: FinancialTimelineQuery): Promise<FinancialTimeline>.

- [x] **Step 1: Add failing PostgreSQL integration tests**
  - Create controlled journals through existing finance commands: opening, deposit, withdrawal, transfer, reconcile, bet_stake, late-effective settlement, adjustment and reversal where supported by public commands.
  - Assert local-day boundaries, all inclusive zero-filled days, separate kind buckets, exact signs/totals, and no opening in netLiquidCashChange.
  - Assert internal transfer gross sides are visible while its net change is zero; reconciliation is shown separately and included only once in daily total.
  - Assert pure freebet stake contributes no cash movement, and settlement return including principal is not exposed as profit.
  - Assert a late settlement is bucketed on its journal effective_at date, not the selection event date.
  - Create a second tenant with activity in the queried period and assert no amount or count leaks into the first tenant response.
  - If unknown journal kind cannot be inserted under existing constraints, cover its fallback classifier in a unit test rather than weakening schema constraints.
- [x] **Step 2: Run focused integration test and confirm failure**
  - Run: pnpm exec vitest run --config vitest.integration.config.ts tests/integration/reports.test.ts
  - Expected: FAIL because financialTimeline is not implemented.
- [x] **Step 3: Implement financialTimeline aggregation**
  - Validate via the shared schema; run in existing repeatable-read organization transaction.
  - Compute local-day SQL bounds from from at local midnight inclusive to day-after-to local midnight exclusive; group by effective_at at America/Sao_Paulo local date and journal kind.
  - Sum only reserve/bookmaker posting amounts using PostgreSQL numeric and exact text serialization. Do not include exposure/counter postings. Preserve journal count for zero-cash activity.
  - Classify supported kinds exactly as the approved design; map unrecognized kinds to other. Compute cashIn/cashOut from signed liquid postings; ensure internal transfers net to zero. Derive daily netLiquidCashChange from all non-opening liquid postings, reconciliation included once; expose openingBalanceChange separately.
  - Zero-fill the bounded date range in application code using civil-date arithmetic; return current finance version read within the same repeatable-read snapshot. Do not add cache until correctness tests establish safe version invalidation; cache is optional in approved design.
- [x] **Step 4: Run focused integration tests and confirm pass**
  - Run: pnpm exec vitest run --config vitest.integration.config.ts tests/integration/reports.test.ts
  - Expected: PASS including tenant isolation and all classification/date assertions.

## Task 3: Expose authenticated read-only API and OpenAPI operation

**Files:**

- Modify: apps/api/src/report-routes.ts
- Modify/generated: docs/openapi.json
- Test: tests/integration/reports.test.ts

**Interfaces:**

- Consumes: ReportService.financialTimeline(context, query): Promise<FinancialTimeline> from Task 2.
- Produces: GET /api/v1/analytics/financial-timeline with query from/to and FinancialTimeline response; operationId getFinancialTimeline.

- [x] **Step 1: Add failing route tests**
  - In existing createApp route integration tests, assert unauthenticated request returns 401, consent-required behavior matches sibling reports, valid owner response matches shared schema, malformed/reversed/over-limit date input returns 400, and client-supplied organization IDs cannot change tenant scope.
- [x] **Step 2: Run focused route integration tests and confirm failure**
  - Run: pnpm exec vitest run --config vitest.integration.config.ts tests/integration/reports.test.ts
  - Expected: FAIL because endpoint is not registered.
- [x] **Step 3: Register GET route and regenerate OpenAPI**
  - Use existing authorize/execute helpers; derive organization only from authenticated owner context. Add shared query/response schemas to route metadata; do not add a write handler.
  - Run: pnpm api:spec
- [x] **Step 4: Verify route and generated contract**
  - Run: pnpm exec vitest run --config vitest.integration.config.ts tests/integration/reports.test.ts
  - Run: pnpm api:spec:check
  - Expected: PASS; generated OpenAPI contains getFinancialTimeline and GET path, no mutating operation.

## Task 4: Render independent financial timeline in Analytics

**Files:**

- Create: apps/web/src/product/financial-timeline.tsx
- Modify: apps/web/src/product/analytics.tsx
- Test: tests/e2e/product.test.ts

**Interfaces:**

- Consumes: FinancialTimeline response and date bounds from the existing Analytics page.
- Produces: FinancialTimelinePanel({ from, to }: { from: string; to: string }) rendering a separately headed movement view; query key includes endpoint and both date values.

- [x] **Step 1: Add failing desktop and mobile E2E scenario**
  - Mock GET /api/v1/analytics/financial-timeline with a known settlement day and other zero days, keeping existing performance-report fixture on a different event day.
  - Assert separate headings and definitions, settlement displayed on effective date, event-performance remains on event date, and exact formatted amounts/counts are accessible.
  - Verify responsive mobile layout and empty/error/loading states without changing the performance section.
- [x] **Step 2: Run the targeted E2E and confirm failure**
  - Run: pnpm exec playwright test tests/e2e/product.test.ts -g "financial timeline"
  - Expected: FAIL because the view is absent.
- [x] **Step 3: Implement the independent accessible panel**
  - Use TanStack Query with the shared schema and existing request helper. Keep panel state/key separate from performance report. Format currency from decimal strings without Number coercion; label local effective date and state clearly “movimentação, não lucro”. Render loading, error, empty, day total and kind details responsively with semantic headings and accessible labels.
- [x] **Step 4: Run targeted and existing Analytics E2E tests**
  - Run: pnpm exec playwright test tests/e2e/product.test.ts -g "financial timeline|analytics"
  - Expected: PASS on desktop and mobile configured projects; existing performance chart assertions unchanged.

## Task 5: Full verification and preservation check

**Files:**

- Test: tests/unit/reports.test.ts, tests/integration/reports.test.ts, tests/e2e/product.test.ts
- Verify: shared, DB, API, web and generated OpenAPI changes

**Interfaces:**

- Consumes: all Task 1–4 outputs; no new product interface.
- Produces: validated M5 effective-date timeline and evidence report, ready for a separately scoped PR; commit/push/PR authorized by m03246, no merge.

- [x] **Step 1: Run focused unit/integration/API/E2E suites**
  - Run under supported Node v24.21.0: pnpm exec vitest run tests/unit/reports.test.ts; pnpm exec vitest run --config vitest.integration.config.ts tests/integration/reports.test.ts; targeted Playwright tests from Task 4.
  - Expected: PASS with disposable PostgreSQL only; never point TEST_DATABASE_URL at production or persistent user data.
- [x] **Step 2: Run repository verification**
  - Run: pnpm build:types; pnpm exec vitest run --config vitest.config.ts; pnpm exec vitest run --config vitest.integration.config.ts; pnpm exec playwright test; pnpm lint; pnpm api:spec:check; pnpm exec prettier --check <changed product/test/OpenAPI files>; git diff --check.
  - Expected: PASS, documenting environment-gated skips and any unrelated existing formatting failure separately.
- [x] **Step 3: Confirm preservation and boundaries**
  - Inspect status/diff to confirm existing M4 calendar summary changes and docs/PLAN.md rewrite remain intact, only expected M5 files are added/modified, and no migration, secret, credential, deployment or production configuration was changed.
  - Commit, push and open the M5-only PR as authorized in m03246; do not merge, deploy or mark production active.

## Approval and execution record

The owner approved the design (m02362) and this plan with Native execution (m02421). Implementation and full validation are complete in the isolated worktree. The owner subsequently authorized separate M5 scope, commit, push and PR creation (m03246). Merge, deployment, production migration and activation remain unauthorized and are excluded.
