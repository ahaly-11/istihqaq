# Changelog

Notable changes to this project. Versions follow [Semantic Versioning](https://semver.org); before 1.0, a minor version may contain breaking changes.

## 0.1.0 (December 2026)

First public release.

- Applications, completion requests, casework, committee voting, decisions, benefit approval, appeals and periodic review.
- Support programs configured in the UI, with published versions, two program styles (points, conditions), four starting templates in the program editor, and six sample programs in the trial data.
- Ten roles, separation-of-duties rules, append-only event logs and an audit center.
- A CSV file of the approved benefits for finance.
- Organization branding from one file.
- Three ways to run it: Docker trial stack with demo data, dev container, and directly on Node.js and MySQL.
- Disbursement and payments are intentionally disabled.
- What is missing is listed in [known gaps](docs/roadmap.md).

The project was developed privately before this release, so some history remains: migrations run in order even on a new database, the version 1 rules engine (`server/rules/v1/`) still reads policies written for it, and a few compatibility columns remain in the schema. New programs use version 2.
