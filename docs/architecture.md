# Architecture

[العربية](architecture.ar.md) · Read this first if you want to change the code. For using the platform, see the [user guide](user-guide.md).

Most identifiers are English. Comments, user messages and test names are mostly Arabic, because the product and its first users are. The [glossary](#9-glossary) maps the terms you will meet.

## 1. The idea in one minute

An organization defines **support programs**. Each program has published **policy versions**: the questions asked, the eligibility rules, the benefit tables and the workflow settings. A family sends an **application** to exactly one program. Staff verify it, a committee votes, the chair records a decision, and one or two other people approve the amount, as the program requires. The applicant can appeal.

Three rules shape the code:

1. **Every state change goes through one function**, the transition executor, so every change is checked, atomic and logged.
2. **Permissions come only from roles**, and the same person may not take conflicting steps on one application (separation of duties).
3. **Policy is data.** Changing a criterion means publishing a new version, not changing code. Every reading of an application records the version used. When a version is closed to new applications, the organization decides whether open ones finish on it or move to the next one.

Money is never paid by this release: the workflow ends at an approved benefit. The funding and payment states exist in the data model but only ever hold their initial value, and tests enforce that.

## 2. Map of the repository

| Path                        | What lives there                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/pages/`         | One file per screen. Routes are listed in `client/src/App.tsx`.                                                                     |
| `client/src/components/`    | Shared pieces: `workflow/` (status, action bar), `casework/`, `programEditor/`, `states.tsx` (loading, empty, error).               |
| `client/src/lib/fieldHelp/` | The help text behind the "؟" button next to setup fields.                                                                           |
| `server/_core/`             | Process start-up, environment checks, security headers, tRPC base procedures, migrations, health check.                             |
| `server/auth/`              | Applicant sign-in by one-time code, staff sign-in by password and TOTP, sessions, rate limits.                                      |
| `server/routers/`           | The API: one tRPC router per area. Input validation, permission, then a call into `domain/` and `workflow/`.                        |
| `server/domain/`            | Business rules: separation of duties, deliberation, benefits, appeals, households, policy versions.                                 |
| `server/workflow/`          | The transition executor, its entry checks, deadlines and notifications.                                                             |
| `server/rules/`             | The eligibility engine: `v1/` (older published versions) and `v2/` (current). `server/rulesEngine.ts` picks one by `schemaVersion`. |
| `server/jobs/`              | Background jobs and their scheduler.                                                                                                |
| `shared/`                   | Code used by both sides: roles and permissions, transitions, axes, labels, schemas, ready-made program templates.                   |
| `drizzle/`                  | `schema.ts` (tables) and the numbered SQL migrations.                                                                               |
| `scripts/`                  | Local trial stack, staff account creation, sample programs and demo data, operations tools.                                         |

## 3. Life of a request

```mermaid
flowchart LR
  B[Browser: React page] -->|tRPC over HTTP| M[Permission check<br>server/_core/trpc.ts]
  M --> R[Router<br>server/routers]
  R --> D[Domain rules<br>server/domain]
  R --> X[Executor<br>server/workflow/executor.ts]
  D --> X
  X --> DB[(MySQL)]
  J[Jobs<br>server/jobs] --> X
```

- A procedure is built from `publicProcedure`, `protectedProcedure` (signed in) or `permissionProcedure("...")`. The server is the authority; the client only hides what the user cannot do.
- The server accepts plain JSON bodies and refuses compressed ones. Bodies over 1 MB are read only for signed-in users on the upload procedures, at most two at a time per user (`server/_core/bodyLimits.ts`).
- `server/authorization.matrix.test.ts` calls every procedure as every role and compares the result with a fixed table. A new procedure fails this test until you add it to the table, so nobody gains access by accident.

## 4. Changing the state of an application

An application has no single status. It has eight **axes** (`shared/workflow/axes.ts`), because verification, the vote and an appeal move independently:

`request` · `verification` · `eligibility` · `deliberation` · `grant` · `funding` · `payment` · `appeal`

What the applicant sees is derived from them in `shared/workflow/applicantStatus.ts`.

A **transition** moves the axes. Each one is a card in `shared/workflow/transitions.ts` with a number, a key and a plain-language label. The number appears in comments and tests, so here is the list:

| No.            | Key                                                                                        | What happens                                                                                 | Who                                   |
| -------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------- |
| T01–T03        | `save_draft`, `submit`, `withdraw`                                                         | The applicant saves, sends or withdraws                                                      | Applicant, or proxy                   |
| T04            | `start_verification`                                                                       | A researcher picks the file up                                                               | Researcher                            |
| T05–T07        | `request_completion`, `provide_completion`, `extend_completion`                            | Missing items are requested, sent, or given more time                                        | Researcher, applicant                 |
| T08, T08x, T09 | `send_reminder`, `auto_extend_deadline`, `administrative_close`                            | Reminders, then closing when the deadline passes                                             | System                                |
| T10–T13        | `resume_closed`, `record_verification`, `apply_policy`, `refer_to_committee`               | Verified facts are recorded, the rules are applied, the file goes to the committee           | Researcher                            |
| T14–T17, T19   | `open_voting`, `cast_vote`, `close_round`, `cast_tiebreak`, `return_to_research`           | A voting round                                                                               | Committee, chair                      |
| T18            | `invalidate_package`                                                                       | Facts changed materially during a round, so its file is no longer valid                      | System                                |
| T20, T20b, T21 | `record_decision`, `record_more_information`, `record_non_presentation`                    | The chair records the outcome                                                                | Chair                                 |
| T22            | `reopen_decision`                                                                          | A decision is reopened, with a reason                                                        | Approval authority                    |
| T23–T26        | `propose_benefit`, `review_benefit`, `approve_benefit`, `return_benefit`, `reject_benefit` | The amount is proposed, reviewed, then approved, returned or rejected                        | Researcher, chair, approval authority |
| T27–T29        | `file_appeal`, `start_appeal_review`, `resolve_appeal`                                     | An appeal, reviewed by an approval authority other than the person who recorded the decision | Applicant, approval authority         |
| T30            | `reverification_due`, `entitlement_ended`                                                  | Periodic review of a running benefit                                                         | System                                |
| T31            | `move_to_successor_version`                                                                | A pending application moves to the program's new version                                     | System                                |

`T20i` (`record_decision_interim`) is an earlier form of T20, kept for old records only.

`runTransitions` in `server/workflow/executor.ts` is the only writer of application state. In one database transaction it:

1. locks the application row;
2. checks the actor, the permission and the separation-of-duties rule;
3. returns the saved result if the same idempotency key was already used (a double tap on a phone creates nothing twice);
4. checks the card's starting state and its entry checks, then runs the handler, which writes the related rows and returns the axis changes;
5. increases `stateVersion` by one, writes one event per step, updates deadlines;
6. checks the **invariants** `I1`–`I9` (`shared/workflow/axisInvariants.ts`), for example "a withdrawn application has no open voting round"; a violation cancels everything;
7. queues notifications.

Handlers are functions that the caller passes in: `step("submit", input, handler)`. Most are in `server/domain/`, others sit in the router, job or workflow file that uses them; [section 8](#change-or-add-a-workflow-transition) lists where.

## 5. Roles and separation of duties

`shared/permissions.ts` is the single source: ten roles, their permissions and their Arabic labels. Code asks for a permission, never for a role name.

Beyond permissions, `server/domain/separationOfDuties.ts` holds numbered rules about people. Comments refer to them as "القاعدة N" (rule N):

| Rule | Meaning                                                                                                                       | Exception in a small team                                                                                          |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1    | The applicant, and whoever entered the application for them, takes no part in studying or deciding it.                        | None                                                                                                               |
| 2    | Whoever studied the application does not record its decision.                                                                 | None                                                                                                               |
| 3    | Whoever recorded a decision, or voted on it, does not reopen it.                                                              | Possible                                                                                                           |
| 4    | The benefit is proposed, reviewed and approved by different people.                                                           | Never for the person who proposed it. The approver may be someone who reviewed it, recorded the decision or voted. |
| 5    | Whoever wrote a policy version does not publish it.                                                                           | Possible                                                                                                           |
| 6    | A system admin does not change their own roles, and the last active admin cannot be removed.                                  | Possible for an admin's own roles, as long as they stay admin                                                      |
| 7    | Whoever studied the application, or is a party to it, is recused from voting.                                                 | None                                                                                                               |
| 8    | An appeal is reviewed by someone who did not record the decision, vote on it or study the application.                        | Possible for someone who voted or studied it. Never for the person who recorded the decision.                      |
| 9    | Only the chair casts a tie-break, and never when recused.                                                                     | None                                                                                                               |
| 10   | Nobody grants or ends their own committee membership, and the person who granted the role does not also grant the membership. | Possible for granting. Never for ending one's own membership.                                                      |
| 11   | Delegations are limited, documented, and never circular.                                                                      | An approval authority may record a delegation issued to them, with a limit and an end date                         |
| 12   | Only a current chair of that committee manages its rounds and records its decisions.                                          | None                                                                                                               |
| 13   | The decision follows the direction of the vote.                                                                               | None                                                                                                               |

The exceptions are a closed list of eleven names (`DECLARABLE_SOD_EXCEPTIONS` in the same file), which also covers settling a decision-register entry, answering one's own escalation, and resetting a new account that was never used. An exception applies only when no independent person is available, and each use is written to the audit log (`server/domain/sodExceptions.ts`).

## 6. Programs, rules and the decision register

- A program is a row in `support_types`; its policy is in `criteria_policies` and `criteria_policy_versions`. Draft versions are editable; a published version is not.
- The rule schema is JSON stored in the version. `server/rules/v2/evaluate.ts` reads it and returns eligibility, the outcome of each condition, a proposed amount, and what still needs a human decision. Two program styles exist: **points** (a score against a threshold) and **conditions** (a checklist plus limits, decided by people). The conditions style never returns "eligible" by itself.
- Numeric ranges include their lower bound and exclude their upper bound (`[min, max)`). Version 1 schemas use closed ranges and are read by their own engine, so old results never change. `server/rules/v1/golden.v1.json` pins them.
- Questions are built from the **dictionary** (`field_definitions`), so "monthly income" means the same thing in every program.
- The **decision register** lists policy questions an organization must settle, such as the voting quorum or the rent cap. Each has a readable code, such as `rent-cap` or `deadline-extension`. Titles are in `shared/decisionTitles.ts`; defaults are in `server/domain/decisionRegister.ts`. While a question is open and marked as blocking, the platform refers the affected part to a person. The codes are for auditors and code; screens show the title.

## 7. Data

Tables are defined in `drizzle/schema.ts`. The main groups:

| Group        | Tables                                                                                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Applications | `support_applications`, `application_documents`, `application_facts`, `application_evidence`, `application_evaluations`, `completion_requests`, `application_deadlines` |
| Committee    | `committees`, `committee_memberships`, `deliberation_packages`, `deliberation_rounds`, `committee_votes`                                                                |
| Outcome      | `application_decisions`, `application_benefit_proposals`, `benefit_proposal_approvals`, `application_appeals`                                                           |
| Households   | `households`, `household_members`, `benefit_commitments`, `claim_fingerprints` (detects the same invoice used twice)                                                    |
| Policy       | `support_types`, `criteria_policies`, `criteria_policy_versions`, `field_definitions`, `institutional_decisions`                                                        |
| Trail        | `application_events`, `institutional_decision_events`, `deliberation_round_events`, `sensitive_access_log`, `system_audit_events`                                       |

The first four trail tables are append-only: no code in the project may update or delete their rows, and `server/appendOnly.contract.test.ts` checks that. The database itself does not enforce it.

`sensitive_access_log` gets a row when a staff member opens an attachment (`server/_core/storageProxy.ts`), when someone opens the committee's presentation file (`server/routers/committee.ts`), when a chair reads an application that was not referred because it is below the presentation threshold (`server/domain/nonPresentationAccess.ts`), and when an auditor opens a trace (`server/routers/audit.ts`). Reading other application pages is not logged. [Privacy](privacy.md) lists what is stored, what is encrypted and who can read it.

The server (`server/_core/processTimeZone.ts`) and every MySQL session (`server/_core/databaseTime.ts`) run in UTC. Dates shown to people, and end-of-day deadlines, use Riyadh time.

## 8. How to…

### Add a question to a program

Usually this needs no code.

1. If the piece of information is new, define it once in the dictionary (قاموس المفاهيم, `/admin/dictionary`): its name, answer type, options, purpose, source and sensitivity.
2. In المعايير (`/admin?tab=criteria`) open the program's draft and add the question in the الأسئلة step. A published version cannot be edited: copy it to a new draft first.
3. If the question should affect the result, use it in the القرار or المبلغ والجداول step. A question that no rule reads is only information for the staff.
4. An approval authority publishes the version. Applications already open stay on their version unless the organization chooses to move them.

You need code in two cases:

- **A new starter concept** (the set that تهيئة القاموس الأساسي adds): add it to `STARTER_FIELDS` in `server/routers/policyCatalog.ts`. `server/routers/policyCatalog.test.ts` checks that it matches the concept with the same key in `scripts/samples/samplePrograms.ts`.
- **A new answer type** (today: text, whole number, money, percent, date, one choice, several choices, repeating group, attachment, derived):
  1. Add it to `ANSWER_TYPES` in `shared/rules/programFields.ts`, and handle it there in the schema checks, normalization and validation of answers.
  2. Say which kind of concept it belongs to in `server/domain/fieldDictionary.ts`.
  3. `ANSWER_TYPES` is also a MySQL enum (`field_definitions.answerType` in `drizzle/schema.ts`), so run `pnpm db:generate` and commit the migration.
  4. Draw the input in `client/src/components/AnswerInput.tsx`, its settings in `client/src/components/programEditor/QuestionSheet.tsx`, and its label in `client/src/lib/programEditor.ts` and `client/src/pages/DictionaryManagement.tsx`.
  5. If rules must read it, extend `server/rules/v2/`.

### Change or add a workflow transition

1. **The card.** Edit or add it in `shared/workflow/transitions.ts` (a new key goes in `TRANSITION_KEYS`). It states who may act (`permissions`), the starting axes (`from`), the change (`to`, or `"computed"` with `mayChange`), the `entryChecks`, the separation-of-duties rules (`sod`), the `outputs` (event, notifications, deadlines) and the `stopReasons`. `shared/workflow/transitions.test.ts` checks that the cards agree with each other.
2. **Input and output types.** Declare them next to the handler by extending `TransitionInputMap` and `TransitionOutputMap` from `server/workflow/contract.ts` (`declare module`). The existing handlers show the form.
3. **Entry checks.** A new check needs its key in `transitions.ts` (`ENTRY_CHECK_KEYS`, and the stop codes it may give in `ENTRY_CHECK_STOPS`) and its function in `ENTRY_CHECKS` in `server/workflow/entryChecks.ts`. A new separation rule works the same way with `SOD_RULE_KEYS` and `SOD_CHECKS`. New stop codes get their staff and applicant wording in `shared/workflow/stopReasons.ts`.
4. **The handler.** It writes the related rows and returns the axis changes. It never touches the state columns. Handlers live next to the feature:

   | Transitions       | File                                                                                                      |
   | ----------------- | --------------------------------------------------------------------------------------------------------- |
   | T01–T07, T10, T11 | `server/domain/applicationLifecycle.ts` (a draft that follows a refusal: `server/domain/resubmission.ts`) |
   | T08, T08x         | `server/jobs/deadlineReminders.ts`                                                                        |
   | T09               | `server/jobs/completionExpiry.ts`                                                                         |
   | T12, T13          | `server/routers/casework.ts`                                                                              |
   | T14–T17, T19      | `server/routers/committee.ts`                                                                             |
   | T18               | `server/workflow/dataChanged.ts`                                                                          |
   | T20–T22           | `server/domain/decisionWorkflow.ts`                                                                       |
   | T23–T26           | `server/domain/benefitApproval.ts`                                                                        |
   | T27–T29           | `server/domain/appeals.ts`                                                                                |
   | T30               | `server/domain/periodic.ts`                                                                               |
   | T31               | `server/workflow/versionMove.ts`                                                                          |

5. **Messages.** Notification texts, and the message the applicant sees for an event, are in `shared/workflow/notificationTemplates.ts`. Who receives them is resolved in `server/workflow/recipients.ts`. If the applicant's headline changes, edit `shared/workflow/applicantStatus.ts`.
6. **The call.** Call `runTransitions` with `step("key", input, handler)` from a router procedure or a job. Never update the state columns directly; `server/appendOnly.contract.test.ts` fails if you do.
7. **New axis values** go in `shared/workflow/axes.ts`. They are MySQL enums, so they need a migration, and possibly a new invariant in `shared/workflow/axisInvariants.ts`.

### Add a permission

No migration is needed; permissions are not stored in the database.

1. Add it to `PERMISSIONS` in `shared/permissions.ts`, give it a label in `PERMISSION_LABELS_AR`, and add it to the roles that hold it in `ROLE_PERMISSIONS`.
2. If it lets someone read applications, decide, approve, publish, audit or manage accounts, add it to `SENSITIVE_PERMISSIONS`, so that granting it sends a notice.
3. Use it in `permissionProcedure("...")`, and add the procedure's row to `server/authorization.matrix.test.ts`.
4. If a menu entry depends on it, edit `menuItems` in `client/src/components/DashboardLayout.tsx`.

### Add a role

Ask first whether an existing role with a new permission would do. A new role also changes the database:

1. Add it to `STAFF_ROLES` in `shared/permissions.ts`. The compiler then asks for its label and its permissions.
2. `user_roles.role` in `drizzle/schema.ts` is a MySQL enum built from `STAFF_ROLES`, so run `pnpm db:generate`, read the SQL and commit the migration.
3. Extend the fixed table in `server/authorization.matrix.test.ts`, and `server/projections.contract.test.ts` if the role reads application data.
4. Add a demo account in `scripts/seed-local.ts`, and the role to both user guides.

### Add an API procedure

Add it to a router in `server/routers/` with `permissionProcedure(...)`. Add its row to `server/authorization.matrix.test.ts`. If a committee member, an applicant or a proxy can read from it, `server/projections.contract.test.ts` fails until you list the fields each of them receives.

### Change the database

Edit `drizzle/schema.ts`, run `pnpm db:generate`, read the generated SQL, and commit both. Never edit a migration that was already released. Apply with `pnpm db:migrate`. A migration must be newer than the last one applied: if you merge newer migrations after writing yours, regenerate yours, otherwise the server refuses to start.

### Add a screen

Create the page in `client/src/pages/`, add the route in `client/src/App.tsx` and the menu entry in `client/src/components/DashboardLayout.tsx`. Design at 390px first, use `ActionBar` and `states.tsx`, and use cards instead of tables.

### Add a ready-made program template

The templates offered when someone creates a program are in `shared/programTemplates.ts` (`PROGRAM_TEMPLATES`): four can be used, and one is listed but disabled. `buildTemplateDraft` in the same file turns the admin's choices into a draft. The six sample programs of the trial stack are something else: their rules are in `shared/fixtures/programs/` and their questions in `scripts/samples/samplePrograms.ts`. Most organizations need neither, because they build programs in the editor.

### Run the tests

Tests sit next to the code. `*.test.ts` are unit tests, `*.integration.test.ts` cover a whole procedure and mostly need MySQL (they are skipped without it), `*.ui.test.tsx` render components in jsdom, and `*.contract.test.ts` guard a project-wide rule. If a contract test fails, fix the code.

### Maintenance commands

| Command                                | Use                                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pnpm decisions:seed`                  | Adds missing decision-register entries. Run it once on a new database.                                                |
| `pnpm staff:create`                    | Creates a staff account or resets its password. On an existing account it replaces all roles with those in `--role`.  |
| `pnpm ops:axes --verify`               | Read-only check that stored application states satisfy the invariants.                                                |
| `pnpm ops:templates`                   | Prints the rules of the sample programs as JSON.                                                                      |
| `node scripts/measureMobileLayout.mjs` | Opens every screen of the running trial stack in Chrome at phone widths and reports overflow and small touch targets. |

## 9. Glossary

| Arabic               | In code                      | Meaning                                                 |
| -------------------- | ---------------------------- | ------------------------------------------------------- |
| طلب                  | application                  | A family's request to one program                       |
| برنامج / نوع دعم     | support type                 | A support program                                       |
| معيار / نسخة السياسة | policy version               | The published rules of a program                        |
| الباحث (دارس الحالة) | researcher                   | Case worker who verifies and recommends                 |
| دراسة الحالة         | casework                     | Verifying documents and recording facts                 |
| استكمال              | completion                   | Asking the applicant for missing items                  |
| إحالة                | referral                     | Sending a file to the committee                         |
| ملف العرض            | deliberation package         | The frozen copy of the file that the committee votes on |
| جولة                 | round                        | One committee vote                                      |
| نصاب                 | quorum                       | Members needed for a valid vote                         |
| ترجيح                | tie-break                    | The chair's deciding vote                               |
| تنحٍّ                  | recusal                      | A member stepping out of a vote                         |
| صاحب الاعتماد        | approval authority           | Publishes policies, approves benefits, reviews appeals  |
| مدخل الطلب بالنيابة  | proxy applicant              | Enters an application for someone else                  |
| منفعة                | benefit                      | The approved amount or item                             |
| اعتراض               | appeal                       | The applicant's objection to a decision                 |
| تصعيد                | escalation                   | A researcher's question to the policy officer           |
| حكم بشري             | human judgment               | A condition that only a person can answer               |
| بند                  | item                         | One thing requested, such as a repair or an appliance   |
| النفقة               | `nafaqa`                     | Monthly living support, one of the sample programs      |
| فصل الواجبات         | separation of duties (`sod`) | Different people for conflicting steps                  |
