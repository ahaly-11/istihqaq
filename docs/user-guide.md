# User guide

[العربية](user-guide.ar.md) · For people who run the platform, work in it, or want to try it. Developers: see [architecture](architecture.md).

The screens are in Arabic. This guide gives the Arabic menu names next to their meaning.

## 1. Try it in ten minutes

Start the trial stack as described in the [README](../README.md#en-docker), then open two windows: the platform at `http://localhost:3000` and the helper at `http://localhost:4999`. The helper shows the one-time code sent to any phone number and the current authenticator code of every staff account.

**A tour through the roles** (every name and number is invented):

1. **An applicant follows a request.** Sign in with `0500000005` (Hind). Her amount is below the program's minimum, so she sees the reason in plain words and can appeal.
2. **The researcher studies a case.** Sign out, go to the sign-in page, choose موظف (staff), and use `researcher@local.test`. Open دراسة الحالة (casework), then the جديدة (new) tab. Noura's is application number 1.
3. **A committee member votes.** Sign in as `member2@local.test` and open طلبات اللجنة (committee requests). A vote is pending on Khalid's application. You do not see how the others voted, or how many votes each option has.
4. **The chair decides.** Sign in as `chair@local.test`. Open طلبات اللجنة, then the منتهية (closed) tab. Fahad's is application number 6: its round closed with a majority and waits for a decision.
5. **The auditor reviews.** Sign in as `auditor@local.test` and open سجل التدقيق والحوكمة (audit and governance log) to see who did what, and when. The سجل الوصول (access log) tab shows who opened attachments.

Passwords are in the `STAFF` array near the top of [seed-local.ts](../scripts/seed-local.ts), and on the helper page. They are for local trials only.

### Demo staff accounts

| Email                                                           | Role                                                                     |
| --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `policy@local.test`                                             | Policy officer: writes programs, cannot publish them                     |
| `authority1@local.test`, `authority2@local.test`                | Approval authorities: publish programs, approve benefits, review appeals |
| `researcher@local.test`                                         | Researcher (case worker)                                                 |
| `chair@local.test`                                              | Committee chair                                                          |
| `member@local.test`, `member2@local.test`, `member3@local.test` | Committee members                                                        |
| `proxy@local.test`                                              | Enters applications for other people                                     |
| `finance@local.test`                                            | Finance: sees approved benefits only                                     |
| `auditor@local.test`                                            | Auditor: reads applications and logs, changes nothing                    |
| `sysadmin@local.test`                                           | System admin: accounts only, sees no applications                        |

### Demo families

| Phone                        | Family                | Program                     | What to try                                                                      |
| ---------------------------- | --------------------- | --------------------------- | -------------------------------------------------------------------------------- |
| `0500000001`                 | Noura                 | Living support              | New request: casework from the start                                             |
| `0500000002`                 | Khalid                | Living support              | Open voting round, two votes missing                                             |
| `0500000003`                 | Maryam                | Living support              | Approved, with a monthly amount approved by two people                           |
| `0500000004`                 | Salem                 | Rent                        | The chair asked for more information after the vote                              |
| `0500000005`                 | Hind                  | Living support              | Not presented because the amount is below the minimum; the appeal window is open |
| `0500000006`                 | Fahad                 | Living support              | Closed round waiting for the chair                                               |
| `0500000007`                 | Reem                  | Living support              | Entered by her son on her behalf                                                 |
| `0500000008`                 | Majed                 | Living support              | Decision reopened after an income change                                         |
| `0500000009`                 | Lama                  | Rent                        | Missing items requested, with a deadline                                         |
| `0500000012`                 | Badr                  | Living support              | Unfinished draft                                                                 |
| `0500000013`                 | Turki                 | Living support              | Rejected, then appealed                                                          |
| `0500000014`                 | Suad                  | Emergency aid               | Human judgment and two questions for the policy officer                          |
| `0500000015`, `0500000016`   | Hamad, Sarah          | Living support, home repair | One household with two requests, and a quotation used twice                      |
| `0500000017` to `0500000022` | Drafts                | All six programs            | A fully answered draft per program                                               |
| `0500000023` to `0500000025` | Nawal, Mansour, Aisha | Rent, debts, medical care   | Approved benefits payable to a third party (landlord, creditor, hospital)        |

## 2. The path of an application

```
submit → verify and study → refer → committee vote → chair decides → propose amount → review → approve
              ↓                                           ↓
     missing items, with a deadline              appeal, within a window
```

- If the deadline for missing items passes, the application is closed after two reminders. A researcher can resume it.
- When the amount is approved, the family reads «وافقنا على طلبك، وستتواصل معك الجهة لتسليم الدعم» (we approved your application, and the organization will contact you to deliver the support).
- The platform does not pay money. Its work ends with an approved benefit that finance can read; the organization pays through its usual channel.
- An appeal is reviewed by an approval authority other than the person who recorded the decision.

## 3. What each role does

| Role               | Does                                                                                                  | Where (menu name and meaning)                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Applicant          | Applies, follows up, completes, withdraws, appeals                                                    | `/apply`, `/my-applications`                                                                    |
| Proxy applicant    | Applies for someone else, with proof of capacity                                                      | التقديم بالنيابة (apply on behalf)                                                              |
| Researcher         | Checks documents, records facts, requests missing items, refers, proposes the amount                  | دراسة الحالة (casework)                                                                         |
| Committee member   | Reads the file, declares conflicts, votes                                                             | طلبات اللجنة (committee requests)                                                               |
| Committee chair    | Opens and closes rounds, records the decision, reviews the amount                                     | طلبات اللجنة (committee requests)                                                               |
| Approval authority | Publishes programs, grants committee membership, approves amounts, reviews appeals, reopens decisions | لوحة السياسات (policy board), عضويات اللجنة (committee memberships), الاعتراضات (appeals)       |
| Policy officer     | Writes programs and the dictionary, answers researchers' questions                                    | المعايير (criteria), قاموس المفاهيم (concept dictionary), تصعيدات الأحكام (escalated judgments) |
| Finance            | Reads approved benefits and downloads the list as a CSV file for a spreadsheet                        | المنافع المعتمدة (approved benefits)                                                            |
| Auditor            | Reads all applications and logs                                                                       | سجل التدقيق والحوكمة (audit and governance log)                                                 |
| System admin       | Creates accounts and grants roles                                                                     | المستخدمون والصلاحيات (users and permissions)                                                   |

One person may hold several roles, except the auditor, who holds that role alone. The platform still stops the same person from taking conflicting steps on one application. These three rules have no exception:

- Whoever proposed an amount does not approve it.
- Whoever studied an application does not vote on it.
- Whoever recorded a decision does not review its appeal.

Some other rules give way in a small team. For example, someone who voted may approve the amount, and someone who studied the case or voted may review the appeal. The platform allows this only when nobody independent is available for that step, and it records the exception in the audit log.

### What is logged, and who sees it

- **Steps on an application** are logged with who took them and when. The researcher, the approval authority and the auditor see them on the application. Committee members see only the committee's steps, without votes. The family sees only the messages written for it, under ما جرى على طلبك (what happened with your application).
- **The access log** (سجل الوصول) has an entry each time a staff member opens an attachment, someone opens the committee's presentation file, a chair opens an application that was not referred because it did not reach the presentation threshold, or the auditor opens a trace. Opening any other application page is **not** logged.
- **Only the auditor** can open the audit screen and the access log. If nobody holds that role, nobody reviews them.
- The platform's code only adds to these logs and an automated test guards that. The database itself does not prevent changes, so limit who can reach it directly.

[Privacy](privacy.md) says what is stored about families and who can read it.

## 4. Set it up for your organization

1. **Branding.** Edit `config/organization.json` and put logos in `client/public/brand/`. Name, logos and colors come from this file only. On a server, edit it before you build ([deployment guide](deployment.md#4-brand-your-organization)). The organization settings screen (إعدادات الجهة) changes role labels and the committee's name.
2. **First account.** Create the system admin from the command line: locally as in the [README](../README.md#en-native), on a server as in the [deployment guide](deployment.md#5-first-start-decision-register-and-first-admin).
3. **Decision register.** Fill it once on a new database: `pnpm decisions:seed` in development, or the command in the [deployment guide](deployment.md#5-first-start-decision-register-and-first-admin) on a server (the trial stack does it for you). Then review the default answers in سجل القرارات (decision register) before you take real applications.
4. **Team.** Create accounts in المستخدمون والصلاحيات. How many people do you need?
   - **Two** can take an application to its approved amount, but only if you turn off dual approval (اعتماد مزدوج) in every program. With it on, two approvers are needed besides the person who proposed the amount.
   - **Three** if you want to handle appeals, and you should. The person who recorded the decision can never review its appeal, so someone else must hold the approval authority role. In a two-person team this works only if the person who studied the case also holds that role, and the platform then records an exception.
   - **An auditor** is always a separate person.
5. **Open ابدأ هنا** (`/admin/start`, "start here"): a checklist that ticks off finished steps and suggests how to share roles for your team size.
6. **Dictionary.** In قاموس المفاهيم choose تهيئة القاموس الأساسي (set up the basic dictionary) if it is empty. Program questions are built from it.
7. **Program.** In المعايير create a program from one of the four starting templates. The editor has six steps: program and template, questions, decision, amount and tables, documents and stages, review. The "؟" button next to each field explains it. To remove a preset support type you do not need, press إزالة النوع (remove type) on its card. The button is there as long as no program was created for that type.
8. **Publish.** An approval authority publishes the version; until then the program takes no applications. To change a published program, copy it to a new draft and publish that.
9. **Trial application.** Submit one with a test number and follow it to approval before you announce the program.

## 5. Common questions

**Why is there no publish or approve button?** Either your role lacks the permission, or you took part in an earlier step that conflicts with it. The screen says which.

**Why was an application sent to manual study?** Something is missing or contradictory, or that part depends on a question in the decision register that nobody has settled.

**A staff member forgot a password or lost the authenticator.** A system admin resets the password in the platform. For every role except the proxy applicant, the authenticator is reset by the server operator with `staff:create`, so that a system admin cannot sign in as someone else.

> **Running `staff:create` on an existing account replaces all of its roles** with what is passed in `--role`. List every role the person holds, separated by commas, or they lose the rest. On a server the command is `node dist/create-staff-user.js` inside the container ([details](deployment.md#staff-commands-inside-the-container)).

**Codes do not arrive.** In development they are in the server log or on the helper page. In production check the SMS gateway settings in the [deployment guide](deployment.md).
