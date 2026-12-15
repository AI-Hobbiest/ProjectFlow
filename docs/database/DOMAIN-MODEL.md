# ProjectFlow — Domain Model

## Core principle

One common model supports Waterfall, Agile and Hybrid. Lifecycle phase, work-item hierarchy and workflow status are independent relationships.

## Core entities

- Project
- ProjectTemplate
- ProjectWorkstream
- Person
- ProjectMember
- Methodology
- LifecyclePhase
- Workflow
- WorkflowStatus
- WorkflowTransition
- WorkItemType
- PhaseGate
- GateCriterion
- WorkItem
- WorkItemAssignment
- AcceptanceCriterion
- WorkItemComment
- WorkItemEstimate
- WorkItemDependency
- Sprint and SprintItem
- Milestone
- ProjectBaseline and BaselineItem
- Calendar
- RAIDItem
- Approval and ApprovalHistory
- ChangeRequest
- Decision
- ActivityLog
- Attachment and AttachmentBlob
- SchemaVersion

## Risk Management — first-class domain

Risk is not merely a RAID category. The consolidated RAID view may display risks, assumptions, issues and dependencies, while Risk Management provides a dedicated lifecycle and assessment history.

### Risk lifecycle

Identification → Assessment → Response Planning → Monitoring → Review → Closure.

### Risk fields

- Unique ID, title and statement in Cause → Event → Impact form.
- Category, identified date and owner.
- Probability (1–5) and impact (1–5).
- Inherent, current and residual scores.
- Response strategy: Mitigate, Avoid, Transfer or Accept.
- Mitigation actions, contingency plan, trigger and target date.
- Status and links to tasks, milestones and dependencies.
- Project risk appetite, tolerance and escalation thresholds.

### Risk entities

- Risk
- RiskAssessment (assessment history)
- RiskResponse
- RiskAction
- RiskTrigger
- RiskCategory
- RiskLink
- RiskReview

### Scoring

Use a configurable 5×5 Probability × Impact matrix; base score = probability × impact. Initial illustrative bands: Low 1–5, Medium 6–11, High 12–19, Critical 20–25. Residual score changes only after an explicit reassessment; completing a mitigation task must not silently reduce risk.

Phase 1 includes register, scoring, heatmap, mitigation tracking, residual assessment, work/milestone links and escalation alerts. Advanced trends, automated detection and quantitative analysis are later phases.

## Data rules

- Globally unique UUIDs.
- Project-owned records reference their project.
- Work items support parent-child hierarchy.
- Lifecycle phases and workflow statuses are configurable.
- Dependencies validate references and reject cycles.
- Sprint assignment validates Agile-compatible work items.
- Approvals reference the governed entity and, where relevant, a gate.
- Material changes create activity history.
- Deletion is designed to support tombstones when sync is activated.
- Schema changes require explicit versioned migrations.
