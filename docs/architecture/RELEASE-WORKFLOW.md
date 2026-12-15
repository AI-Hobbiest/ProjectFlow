# Single-Repository Workflow

ProjectFlow uses one private repository.

- `main`: stable baseline.
- `feature/*`: focused implementation branches.
- Pull requests: review and validation before merge for material features.
- Deployment: separate from merge and only after explicit user approval.

For the first bootstrap, product and architecture documentation was committed directly to the empty `main` branch. The application foundation is developed on a feature branch.

No production deployment workflow is enabled at this stage.
