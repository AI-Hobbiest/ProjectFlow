# Project Health Management — Low-Level Design

**Status:** Design proposal for review  
**Repository:** AI-Hobbiest/ProjectFlow  
**Scope:** Health definition, assessment, review, recovery and governance  
**Decision:** Design only. This does not authorise merging PR #39, changing production data or deploying.

## 1. Purpose

Project health must be an explainable management capability, not a manually assigned dashboard colour. A Project Manager must understand why a project has its current status, correct the underlying delivery facts, create and manage recovery actions, and demonstrate whether those actions improved the project.

Separate four concerns:
1. **Health definition** — what is measured and the rules/thresholds used.
2. **Health assessment** — what current evidence says.
3. **Recovery management** — what people will do about adverse signals.
4. **Health governance** — who reviews, challenges, overrides and audits the result.

A health label must always show its assessment date, evidence coverage and explanation.

## 2. Design principles

- Evidence first: derive health from linked project records; the existing Project.health field is not authoritative.
- Explainability: every non-green result identifies the indicator, measured value, threshold, source record and owner.
- Missing data is not green: unknown coverage is explicitly Not Assessed.
- Exceptions are not hidden by incomplete baselines: a confirmed red/amber signal remains visible even when other dimensions lack data.
- Correct at source: users fix the originating milestone, work item, risk, financial, resource or governance record; assessment is recalculated.
- Recovery is action-oriented: every adverse signal can have owned, dated recovery actions.
- Configurable definitions: workspace defaults; authorised, audited project overrides only.
- Methodology neutral: rules work across Waterfall, Agile and Hybrid.
- Local-first and backward compatible: use the existing ProjectFlow local store; no cloud dependency or destructive migration.
- Overall project health does not replace or alter Risk Management scoring/register behaviour.

## 3. Health model

### 3.1 Dimensions

| Dimension | What it measures | Candidate evidence | Delivery |
|---|---|---|---|
| Schedule | Are commitments and forecast dates being met? | Baseline/forecast dates, milestones, overdue work, critical path | Phase 1 |
| Execution | Is delivery work progressing and unblocked? | Work-item/milestone status, blocked items, ownership | Phase 1 |
| Risk | Is residual exposure within tolerance and managed? | Open residual risks, response plans, overdue mitigations | Phase 1 |
| Scope | Is agreed scope controlled and deliverables complete? | Approved baseline, change requests, acceptance status | Phase 2 |
| Cost | Is spend and forecast within approved funding? | Budget, actuals, commitments, estimate to complete | Phase 2 |
| Resources | Is the team sufficiently staffed and available? | Capacity, allocation conflicts, vacancies, dependencies | Phase 2 |
| Quality | Are outputs meeting quality and acceptance criteria? | Defects, test progress/pass rate, rework, acceptance | Phase 2 |
| Governance | Are required decisions and controls timely? | Gate approvals, decisions, escalations, change approvals | Phase 2 |

Phase 1 is deliberately limited to Schedule, Execution and Risk because these are the evidence sources currently visible in the health foundation. The UI must disclose dimensions not yet assessed. Execution is a supporting signal, not a substitute for Scope or Quality.

### 3.2 Dimension states

- **Green:** sufficient, current evidence exists and no warning/critical rule is breached.
- **Amber:** a warning threshold is breached; management attention is required.
- **Red:** a critical threshold is breached; recovery/escalation is required.
- **Not Assessed:** evidence is absent, stale, incomplete or not integrated.

Never convert Not Assessed to Green. Show why evidence is missing or stale.

### 3.3 Overall project health

Retain the current user-facing vocabulary:

| Overall status | Meaning |
|---|---|
| On Track | All mandatory Phase 1 dimensions are assessed; none is Amber/Red; no critical exception exists. |
| At Risk | At least one Amber signal exists and no schedule/delivery Red signal exists. |
| Delayed | At least one Red schedule/delivery signal exists. |
| Not Assessed | Evidence is insufficient for a reliable overall status and no confirmed Amber/Red signal exists. |

**Precedence:** schedule/delivery Red, then Amber, then evidence-completeness gate, then Green. Evaluate exception signals before the completeness gate. A blocked item, overdue commitment or high residual risk must not disappear behind an incomplete baseline. If both Red and Amber exist, overall status is Delayed and all signals remain visible.

A Red risk-only condition is a critical risk escalation and makes overall health At Risk, not Delayed, unless a schedule/delivery Red rule also applies. This keeps risk exposure distinct from schedule slippage.

Do not introduce a weighted composite score in Phase 1. A percentage can create false precision when dimensions are Not Assessed. If a future score is introduced, show coverage and never allow a high score to conceal a Red dimension.

## 4. Initial indicator catalogue

These are proposed defaults, not immutable policy. Store them as versioned definitions.

### 4.1 Schedule

| Indicator | Green | Amber | Red | Evidence |
|---|---|---|---|---|
| Open commitment overdue | None | 1–2 non-critical items, up to 5 calendar days late | Critical milestone overdue; any item >5 days late; or 3+ overdue items | Work item/milestone due date, status, priority, owner |
| Milestone forecast variance | Within baseline | Forecast 1–5 days later | Forecast >5 days later or committed end date passed | Baseline and forecast dates |
| Project target forecast | On/before target | 1–5 days after target | >5 days after target | Project target and forecast completion |

Only the overdue commitment rule is currently computable from the known record fields. Forecast variance and critical-path logic remain Not Assessed until source fields exist. Do not infer criticality from a free-text priority without a configured mapping.

### 4.2 Execution

| Indicator | Green | Amber | Red | Evidence |
|---|---|---|---|---|
| Blocked open delivery items | None | Any blocked item | 2+ blocked items or one explicitly marked critical | Status, priority, owner and blocked reason |

The current PR #39 treats any blocked item as At Risk. The revised design makes the threshold explicit and configurable. Until criticality is reliably modelled, a blocked item is at least Amber; do not call it Red from an arbitrary priority string.

### 4.3 Risk

Use **residual** exposure, not inherent exposure. Closed risks do not contribute.

| Indicator | Green | Amber | Red | Evidence |
|---|---|---|---|---|
| Highest open residual risk score (1–25) | 1–8 | 9–14 | 15–25 | Residual likelihood × residual impact or stored residual score |
| Overdue risk response | None | Mitigation overdue 1–5 days | >5 days late or explicitly critical response overdue | Risk action due date/status/owner |

PR #39 currently uses residual score >=15 as a warning. This LLD proposes Red at the dimension level for 15–25, with overall At Risk plus a critical escalation unless schedule/delivery is also Red. This is a policy change requiring approval before implementation. Missing residual values mean Not Assessed; never silently substitute inherent values.

### 4.4 Future dimensions

Scope, Cost, Resources, Quality and Governance require proper source records and completeness rules before thresholds are enabled. Do not fabricate values from free-text notes or unrelated fields. Every future indicator must define source entity/fields, formula/unit, threshold boundaries, evidence freshness, owner, whether mandatory for On Track, and recovery guidance.

## 5. Assessment engine

### 5.1 Responsibilities

A pure domain service receives the project, linked evidence grouped by dimension, active definition version, assessment timestamp and workspace timezone. It returns an immutable assessment result. It must not read/write Dexie directly, mutate source records or make UI decisions.

### 5.2 Processing sequence

1. Load active definition version.
2. Load project and linked source records.
3. Validate source data and timestamps.
4. Evaluate each enabled indicator independently.
5. Produce Green/Amber/Red/Not Assessed per indicator.
6. Aggregate indicators to dimension state using configured severity precedence.
7. Aggregate dimensions to overall health using §3.3.
8. Record evidence coverage, missing/stale sources and exclusions.
9. Persist an assessment snapshot and update the current-assessment pointer.
10. Refresh signal references; do not silently close recovery actions.

### 5.3 Rules

- Evaluate known exception signals before checking evidence completeness.
- Missing dates are not overdue; surface them as coverage gaps.
- Validate dates as calendar dates and compare in the project/workspace timezone. Avoid UTC date slicing for local business dates.
- A source record must belong to the assessed project.
- Ignore completed/cancelled records only where the indicator definition says so.
- Risk calculations use residual likelihood/impact or residual score only.
- Avoid double counting one source issue in dimension summaries; retain each indicator signal and identify shared source records.
- Store definition version and assessment timestamp for reproducibility.

### 5.4 Triggers

- On project health view, show latest snapshot and refresh if evidence changed.
- On create/update/close of a participating source record, mark that project's assessment dirty.
- Project baseline/date changes and definition activation also mark assessments dirty.
- No background scheduler is assumed in the local-first release. Reassess on app activity or explicit PM action; show last assessed timestamp.
- Provide an explicit **Reassess health** action for authorised users.

## 6. Health Definition Management

### 6.1 Configuration levels

- **System defaults:** shipped baseline definitions and version.
- **Workspace definition:** Administrator/PMO can clone and configure the baseline.
- **Project override:** disabled by default; Administrator/authorised PMO only, with mandatory reason and audit entry. PM cannot silently weaken thresholds.

### 6.2 Definition version

Each version contains id, name, version, Draft/Active/Retired status, effective date, dimensions, enabled/mandatory flags, indicator key/description/source mapping/formula/unit, Green/Amber/Red boundaries, evidence freshness, aggregation rule, recovery guidance and approval metadata.

Activation validates boundaries (no gaps/overlaps), source mappings and mandatory dimensions. Active versions are immutable; changes create a new version. Historical assessments retain the definition version used.

## 7. Recovery Management

### 7.1 Action lifecycle

**Proposed → Approved (where required) → In Progress → Completed / Cancelled**

Overdue is a derived flag. Reopened actions retain history.

Each action contains id, projectId, linked assessment and signal/indicator, title, corrective action, root cause/problem statement, required owner, required target date, priority, status, expected outcome, completion evidence/date, created/updated metadata and optional approver details.

### 7.2 Behaviour

- Every Amber/Red signal offers **Create recovery action**.
- Require owner, target date and concrete outcome.
- PM/Backup PM update actions within existing project permissions.
- On completion, request closure evidence; do not automatically mark health green.
- Reassess after underlying source records change. Completing an action alone does not improve health.
- If signal remains, keep it open and show completed actions alongside unresolved evidence.
- If signal clears, retain linked actions and assessment history.
- Escalate overdue critical recovery actions in the attention queue.

Show open signals, actions by status/owner, overdue actions, signals without actions, last review date and before/after assessment history. Do not claim causality unless the evidence supports it.

## 8. Review and governance

### 8.1 Cadence

Suggested default: PM reviews Active projects weekly and immediately after Red; Backup PM can maintain evidence/actions and review when delegated; PMO reviews Red and repeated Amber projects; Delivery Partner has portfolio oversight. Cadence is configurable. Opening the page does not count as a review.

### 8.2 Review record

Capture project, assessment snapshot, reviewer/role, date, acknowledgement (Accepted / Challenge Raised), comments/decisions, linked recovery actions and next review date.

### 8.3 Override and challenge

- Default: no manual override of calculated health.
- PMO/Administrator may create a governance override with reason, expiry/review date and evidence.
- Preserve calculated health and governed/displayed health separately. Never overwrite the calculated result.
- Show an **Overridden** marker, original result, override result, reason, approver and expiry.
- Override cannot erase Red signals or remove them from portfolio attention.
- Expired overrides revert to calculated health on next assessment/view refresh.
- PM/Backup PM may challenge; a challenge creates a review/audit record, not a direct status change.

### 8.4 Role permissions

| Role | View | Maintain source evidence | Recovery actions | Review | Configure definitions | Override |
|---|---|---|---|---|---|---|
| Administrator | All permitted projects | Existing project permissions | All permitted projects | Yes | Yes | Yes |
| Delivery Partner | Portfolio scope | No implicit write access | View/follow up | Portfolio review | No | No |
| Client Partner | Assigned scope | Existing permissions only | View/comment | If assigned | No | No |
| PMO | Workspace/project scope | Existing permissions only | Create/assign/monitor | Yes | Yes | Yes, reason required |
| Project Manager | Assigned project | Via source modules | Create/update/close | Yes | No | No |
| Backup PM | Delegated project | Within delegated scope | Create/update/close | When delegated | No | No |
| Team Member | Assigned scope | Own assigned records per existing permissions | Assigned actions | No | No | No |
| Viewer | Permitted scope | No | View only | No | No | No |

These permissions layer on current ProjectFlow access checks; they must never widen project visibility or write privileges. The narrower existing permission wins.

## 9. Audit and history

Audit definition create/edit/activate/retire, override changes/expiry, assessment generation and coverage, review acknowledgement/challenge, recovery action lifecycle, cadence and delegation changes.

Audit entries are append-only from this feature's perspective and include actor, role, timestamp, project, entity, event, before/after summary and reason where required. Do not store credentials or unnecessary personal data.

## 10. Data model proposal

Logical entities, independent of Dexie implementation:

**HealthDefinitionVersion**
- id, scopeType, scopeId, version, status, effectiveFrom
- dimensions[]: key, enabled, mandatoryForOnTrack, indicators[]
- createdAt/By, activatedAt/By

**HealthAssessment**
- id, projectId, definitionVersionId, assessedAt, assessedBy
- calculatedHealth, governedHealth (nullable override projection)
- dimensionResults[], indicatorResults[], coverage[]
- source fingerprint/version references, explanation, isCurrent

**HealthRecoveryAction**
- id, projectId, assessmentId, linkedSignalIds[]
- title, description, rootCause, ownerId, targetDate, priority, status
- expectedOutcome, closureEvidence, completedAt, createdAt/By, updatedAt/By

**HealthReview**
- id, projectId, assessmentId, reviewerId/role, reviewedAt
- outcome, comments, linkedActionIds[], nextReviewAt

**HealthGovernanceOverride**
- id, projectId, assessmentId, fromHealth, toHealth, reason
- createdBy/At, expiresAt, status, approvedBy

**HealthAuditEvent**
- id, projectId, entityType/id, eventType, actorId/role
- occurredAt, reason, changeSummary

These are logical contracts, not a directive to implement all tables in one migration. Inspect the current Dexie schema/versioning and audit conventions first. Store stable source identifiers and measured values in snapshots; do not duplicate entire source records.

## 11. UI design

### Project Health Overview
Show overall calculated and governed status, last assessment, next review due, dimension cards/coverage, ordered signals, evidence/source/owner/value/threshold, recovery summary and role-appropriate Reassess, Record review and Open source record actions.

### Signal detail
Show exact rule, measured value, threshold, evidence timestamp, source, owner and why the signal is Amber/Red/Not Assessed. Navigation must open the exact source record. If deep links are not supported, open a filtered list and identify the record.

### Definition workspace
Draft → Validate → Preview impact → Activate. Preview which projects change status. Confirm and audit activation.

### Recovery workspace
Filter by project, dimension, status, owner, priority and overdue state. Provide project and PMO portfolio views subject to permissions.

### Portfolio view
Show status counts, dimension heatmap, trends, Red attention queue, stale assessments, overdue reviews and overdue recovery actions. Exclude Not Assessed projects from the On Track denominator.

## 12. Module integration

| Module | Health integration |
|---|---|
| Projects & Portfolio | Baseline dates, owner, status, health summary |
| Boards & Work Items | Status, due date, owner, priority, blocked reason |
| Timeline & Planning | Baseline/forecast milestones, dependencies, variance |
| Risk Management | Residual risk, owner, response plan, mitigation dates; do not alter risk scoring |
| Governance | Decisions, approvals, gates, change control, escalations |
| Resource Management | Capacity, allocation and availability (Phase 2) |
| Reports | Snapshots, trends, recovery and audit exports |

Each source module remains the system of record. Health Management consumes evidence and links back to it.

## 13. Migration and compatibility

- No destructive migration.
- Existing Project.health remains readable during transition but is not current calculated evidence.
- Never bulk-convert existing projects to On Track; insufficient evidence becomes Not Assessed.
- Ship an initial system-default definition version.
- Add assessment/recovery tables using the existing Dexie versioned migration pattern after schema inspection.
- Preserve all existing project, work-item, milestone, risk, user, membership and audit data.
- Include backup/restore compatibility checks.
- Sample data must not manufacture a positive health status.

## 14. Delivery plan

**Phase 0 — Design closure**
- Approve default thresholds, roles and override policy.
- Resolve PR #39 review finding and decide whether to retain it as a foundation or supersede it.
- Inspect Dexie schema, source fields, access-control helpers and deep-link conventions.

**Phase 1 — Reliable core**
- Versioned system-default definitions.
- Pure assessment engine and comprehensive unit tests.
- Schedule, Execution and residual-risk indicators only.
- Exception precedence and missing/stale evidence handling.
- Assessment snapshots and project health overview.
- Exact source navigation, source-change invalidation and explicit refresh.
- No manual override unless governance policy is approved for this phase.

**Phase 2 — Recovery and governance**
- Recovery action register and ownership.
- Review records, cadence, challenge and audit.
- PMO override with expiry and visibility.
- Portfolio attention queue and trends.

**Phase 3 — Full dimensions**
- Scope, Cost, Resources, Quality and Governance indicators.
- Definition preview/configuration UI.
- Portfolio heatmap and trend reporting.

## 15. Acceptance criteria

1. A confirmed overdue open commitment is not hidden as Not Assessed because another baseline field is missing.
2. No adverse signal plus insufficient evidence is Not Assessed, never On Track.
3. On Track requires complete evidence for mandatory enabled Phase 1 dimensions.
4. Residual risk is used; inherent risk cannot silently substitute for missing residual data.
5. Every Amber/Red indicator shows value, rule, threshold, source, owner and timestamp.
6. Users can navigate to the exact source record and correct it.
7. Reassessment reflects source changes and preserves prior snapshots.
8. Recovery actions require owner, target date and measurable outcome.
9. Completing a recovery action alone does not clear a health signal.
10. Overrides preserve calculated health, require reason, expire and cannot suppress attention signals.
11. Role checks never widen existing access.
12. Definition changes are versioned, validated, previewable and audited.
13. Existing data survives migration and backup/restore.
14. Dashboard denominators exclude Not Assessed from On Track percentage.
15. Tests cover threshold boundaries, missing/stale evidence, timezone boundaries, severity precedence, closed records, residual vs inherent risk, override expiry and historical reproducibility.

## 16. Decisions required before implementation

Proposed defaults requiring approval:

1. **Risk band:** residual score 15–25 is Red at dimension level; overall At Risk plus critical escalation unless schedule/delivery is also Red.
2. **Schedule severity:** critical milestone overdue or >5 calendar days late is Red; 1–2 non-critical items up to 5 days late is Amber; 3+ overdue items is Red.
3. **Blocked work:** any blocked item is Amber; Red only when explicitly critical or configured count threshold is met.
4. **On Track gate:** all mandatory enabled Phase 1 dimensions must be assessed and Green.
5. **Override:** calculated status remains visible; PMO/Administrator override requires reason and expiry; PM can challenge but not override.
6. **Review cadence:** weekly for Active projects, immediate review on Red; workspace configurable.

---

**Implementation guardrail:** This is a design baseline only. Do not merge PR #39, alter production data, activate new rules for existing projects, or deploy until decisions are approved and implementation passes review and CI.
