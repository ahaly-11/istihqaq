# Privacy

[العربية](privacy.ar.md) · For whoever decides to use the platform, runs its server, or answers families about their data.

This page describes what the code does today, with the files that show it. It is not legal advice.

The organization that installs the platform runs it on its own server and is responsible for the data. The code sends nothing to the people who develop it.

## Rules of safe use

- **Test with invented data only.** Never put a real family's data in a trial, a screenshot, an issue or a pull request.
- Do not accept real applications before HTTPS, encrypted disks, encrypted backups and a tested restore are in place ([deployment guide](deployment.md)).
- Ask only for what the program needs. The questions in each program decide most of what is collected.
- Give each person the narrowest role that lets them work, and one account per person.
- Let someone outside the daily work hold the auditor role. Nobody else can read the access log.

## What is stored, and what is encrypted

| Data                                                                                             | Where                                                                                                                                              | Encrypted by the platform?                                                       |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Uploaded documents                                                                               | Files on the server or in S3 storage (`server/_core/storage/`)                                                                                     | **Yes**, AES-256-GCM with a key derived from `DATA_ENCRYPTION_KEY`               |
| Document name, type and dates                                                                    | `application_documents`                                                                                                                            | No                                                                               |
| Answers to the program's questions, for example name, national ID, income, rent, dependents      | `support_applications` (`applicantData`, `verifiedData`), and copies in `application_evaluations`, `application_facts` and `deliberation_packages` | **No**                                                                           |
| Household members: relation, birth date, health condition                                        | `household_members`, `application_household_snapshots`                                                                                             | No. A member's national ID is kept only as a keyed fingerprint                   |
| Invoice and quotation references, used to notice one used twice                                  | `claim_fingerprints`                                                                                                                               | Kept only as a keyed fingerprint                                                 |
| Researchers' notes and judgments, recommendations, decision reasons, appeal texts, notifications | Several tables in `drizzle/schema.ts`                                                                                                              | No                                                                               |
| Name and mobile number of applicants; name and email of staff                                    | `users`                                                                                                                                            | No                                                                               |
| Staff passwords                                                                                  | `users`                                                                                                                                            | Stored as a bcrypt hash                                                          |
| Staff authenticator secrets                                                                      | `users`                                                                                                                                            | **Yes**, AES-256-GCM                                                             |
| Sign-in codes                                                                                    | `auth_otp_challenges`                                                                                                                              | The code is kept as a keyed fingerprint, next to the mobile number in plain text |
| Sessions, with the browser's description                                                         | `auth_sessions`                                                                                                                                    | The session token is kept as a hash                                              |

So anyone who can read the database, or a backup of it, can read names, national IDs and incomes. Protect both with disk encryption and strict access.

## Who can see what

Roles and permissions are in `shared/permissions.ts`; the reading rules are in `server/domain/applicationAccess.ts` and `shared/workflow/projections.ts`.

| Role                       | Sees                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Applicant                  | Their own applications: answers, documents, status, the reason written for them. Not the staff's notes, the votes or the names of reviewers                                                                                                                                                                           |
| Proxy applicant            | The applications they entered, as the applicant sees them                                                                                                                                                                                                                                                             |
| Researcher                 | **All** applications, with answers, documents and household data                                                                                                                                                                                                                                                      |
| Committee member and chair | Applications referred to the committee or decided: a reduced view with the recorded facts, household counts and the researcher's recommendation. The view leaves out the applicant's name and phone and the members' health condition. They open only the documents the researcher released to a round they belong to |
| Chair, in addition         | Verified applications that were not referred because they are below the presentation threshold                                                                                                                                                                                                                        |
| Approval authority         | **All** applications, including documents                                                                                                                                                                                                                                                                             |
| Auditor                    | **All** applications, including documents, and the logs                                                                                                                                                                                                                                                               |
| Finance                    | Approved benefits only: reference, applicant's name, amount, type of recipient and approvals                                                                                                                                                                                                                          |
| Policy officer             | No applications. Totals in the reports only                                                                                                                                                                                                                                                                           |
| System admin               | No applications and no applicant accounts. Staff accounts only                                                                                                                                                                                                                                                        |

The recorded facts can include any answer the researcher verified, and a document can carry a name, so treat the committee's view as personal data. Someone who is a party to an application (the applicant, or whoever entered it) never sees the staff's view of it, whatever other roles they hold.

Whoever runs the server can reach everything, whatever their role in the platform.

## What is logged

- **Steps on an application:** who did what, and when (`application_events` and related tables).
- **Access log** (`sensitive_access_log`), whether the attempt was allowed or refused:
  - a staff member opens an attachment;
  - someone opens the committee's presentation file;
  - a chair opens an application that was not referred because it is below the presentation threshold;
  - an auditor opens a trace of an application.
- **Not logged:** opening any other application page, searching or listing applications, saving the audit log as PDF, and downloading the approved benefits as a CSV file. Such a file is outside the platform's protection once it is saved.

Only the auditor can read the logs in the platform. The platform's code only adds to them, and `server/appendOnly.contract.test.ts` checks that for four of the log tables. The database itself does not prevent changes.

## What leaves the server

- **SMS gateway:** the mobile number and the text of the message. That is the sign-in code and, if you set `NOTIFY_SMS_ENABLED=true`, case notifications. Their templates (`shared/workflow/notificationTemplates.ts`) can carry the application's reference, the names of missing items, dates, and the reason written for the applicant. So do not write health or financial details in that reason.
- **S3 storage,** if you choose it: documents, already encrypted.
- **Analytics,** only if you set both `VITE_ANALYTICS_*` variables: visits are reported to the server you name.

## What is not there yet

- **Automatic retention or deletion.** Applications, documents, logs, sessions and sign-in records stay until someone removes them. Two things are cleaned up: uploaded files that were never attached to an application, after a day (`server/jobs/cleanupOrphanUploads.ts`), and the record of background jobs, after 90 days (`server/jobs/scheduler.ts`).
- **Deleting one person's data.** Withdrawing an application does not delete it. There is no tool for this; it needs manual work in the database and the document storage, planned with someone technical, because records refer to each other.
- **Exporting one person's data** in one step.
- **Encrypting the answers inside the database,** and changing the encryption key.

See [known gaps](roadmap.md).

## Your duties as the operator

Your own law applies to you, not this page. In Saudi Arabia that is the Personal Data Protection Law (نظام حماية البيانات الشخصية). Ask a qualified adviser about your case. Questions to settle before the first real application:

- What do you tell families about the data you collect, why, and for how long? Publish the answer and put its address in `privacyUrl` in `config/organization.json`: the home page and the sign-in page then link to it.
- On what basis do you collect each item, especially health data and national IDs?
- How long do you keep approved, refused and unfinished applications, and who removes them?
- Who answers a family that asks to see, correct or delete its data, and how, given what the platform lacks?
- Where are the server, the backups and the SMS provider, and what does your contract with each say about the data?
- What do you do, and whom do you tell, if data leaks?

Found a way to read data you should not see? Report it privately, as described in [SECURITY.md](../SECURITY.md).
