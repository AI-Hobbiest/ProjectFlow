# Phase 1 — Acceptance Baseline

## Shared model
- Create sample Waterfall, Agile and Hybrid projects.
- Confirm the same work item can appear in multiple views without record duplication.
- Confirm lifecycle phase, parent hierarchy and workflow status remain independent.

## Work and planning
- Create and edit Epic, Feature, Story, Task/Subtask, Bug and milestone records.
- Assign owners and dates.
- Create dependencies and reject dependency cycles.
- Validate drag-and-drop updates the underlying record and survives reload.
- Validate board, timeline, sprint and calendar views remain consistent.

## Governance
- Configure workflow statuses and allowed transitions.
- Enforce mandatory gate criteria.
- Record approval outcomes and history.
- Record change requests, decisions and activity history.
- Require a recorded authorised exception for a mandatory gate bypass.

## Risk
- Create and assess a risk using probability and impact.
- Verify score and configurable rating band.
- Track response strategy, mitigation actions, trigger and contingency.
- Link risks to work items and milestones.
- Verify mitigation completion does not automatically reduce residual score.
- Preserve assessment history.

## Data and resilience
- Verify local persistence across reloads.
- Verify JSON export and restore.
- Verify schema migration tests.
- Verify no personal data or secrets are bundled into the application build.

## Release
- Typecheck, unit tests and end-to-end smoke tests pass.
- User acceptance is obtained before deployment.
