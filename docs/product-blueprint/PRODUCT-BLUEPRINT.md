# ProjectFlow — Product Blueprint

## Product identity

ProjectFlow is a **Delivery Management System**, not simply a task tracker.

## Target and rollout

- General project management, with specialist banking and IT delivery templates.
- Personal use first, extensible to teams.
- Local-first single-device experience in Phase 1.
- Cloud database and multi-device synchronisation are future activations, not Phase 1 dependencies.

## Signature differentiators

### Delivery Intelligence
Rule-based, explainable insights for project health, schedule variance, overdue work, milestone exposure, dependency impact, approval delays, workload conflicts and recovery suggestions. Each finding should identify its source data and calculation.

### Hybrid-native execution
Waterfall, Agile and Hybrid are equally important. All methodologies use the same underlying project, workstream, lifecycle, work-item and dependency records.

### Governance automation
Configurable workflows, gates, entry/exit criteria, approvals, change requests, decisions, RAID and audit/activity history.

## Functional areas

1. Executive Dashboard
2. My Delivery Cockpit
3. Projects & Portfolio
4. Lifecycle Management
5. Work Management
6. Planning & Scheduling
7. Governance Centre
8. Risk Management
9. Delivery Intelligence
10. Reports & Administration

## Project workspace

Overview, Lifecycle, Work Breakdown, Board, Timeline, Sprints, Milestones, RAID, Risks, Approvals, Documents, Activity, Reports and Settings.

Views must reuse the same records. Do not duplicate records to support different visualisations.

## Methodology model

### Waterfall
Configurable lifecycle phases. The initial suggested template is Initiation, Requirements, Solution Design, Development, SIT, UAT, Deployment, Hypercare and Closure. Each phase can carry planned/actual dates, deliverables, tasks, dependencies, entry/exit criteria, owner and approvals.

### Agile
Epic → Feature → User Story → Task/Subtask, with Bug, Spike and Technical Debt types. Support backlog, sprint planning, sprint goal, story points, board, completion, retrospective and release association.

### Hybrid
Project and workstream methodology can be configured independently. Waterfall governance can coexist with Agile sprint delivery, with cross-workstream dependencies and consolidated reporting.

Lifecycle phase, work-item hierarchy and workflow status are independent relationships. For example, a Story may belong to an Epic, be associated with the Design phase and have a workflow status of PO Approval.

## Phase 1 scope

- Application foundation and common project/methodology engine.
- Work-item hierarchy and assignment.
- Kanban, Gantt/timeline, sprint board, calendar and milestone views.
- Drag-and-drop in appropriate views.
- Planned/actual dates, dependencies and milestones.
- Governance workflows, gates, RAID, approvals, changes, decisions and activity history.
- First-class Risk Management engine.
- Basic Delivery Intelligence and reports.
- JSON backup/restore and Excel export.
- Regression and acceptance tests.

## Roadmap

- Phase 2: advanced intelligence, risk trends and automated risk detection.
- Phase 3: advanced governance/compliance and quantitative risk analysis.
- Phase 4: portfolio/resource management and Monte Carlo schedule risk.
- Phase 5: collaboration, cloud persistence and multi-user synchronisation.
- Phase 6: AI-assisted delivery.

## Product guardrails

Keep Phase 1 lean but architecturally sound. Avoid duplicated methodology-specific models, hardcoded lifecycle assumptions, direct database access from UI components, storage-specific business logic, silent overwrites and untested migrations.
