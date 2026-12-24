<img src="docs/header.svg" alt="By Two. The report was expected by two. Who checks, and who calls?" width="100%">

# By Two

**A follow-up desk for a diagnostic lab.** When a test must be repeated, someone in the lab knows the report will be late. By Two makes sure that warning survives the shift change and reaches the patient in time to help.

*SwaVid product engineering challenge, Scenario B.*

[**Try the live demo**](https://by-two-alpha.vercel.app) · [**Watch the walkthrough (5 min)**](https://www.loom.com/share/156450f60fc14bbebd4cb16f77839e40) · [Run it](#run-it) · [Design](#system-design) · [Schema](#schema) · [Findings](#findings) · [Limitations](#limitations)

<a href="https://www.loom.com/share/156450f60fc14bbebd4cb16f77839e40"><img src="https://cdn.loom.com/sessions/thumbnails/156450f60fc14bbebd4cb16f77839e40-58a88fdf958d3623.gif" alt="Watch the By Two walkthrough on Loom" width="480"></a>

## The idea

A tracker for every sample would need gloved technicians to keep it updated. By Two asks for one entry, at the desk, only when something goes wrong. That warning becomes two tasks, each with an owner and a deadline.

<img src="docs/flow.svg" alt="A lab warning opens a lab check and a patient call. The case closes only when the release is confirmed and the patient has been told." width="100%">

Two rules shape everything:

1. **Never say a report is available without proof.** A wrong release is worse than a late one.
2. **Never lose a promise to a patient.** A colleague taking over inherits the original deadlines.

<img src="docs/desk.jpg" alt="The desk at 14:10. Every test is verified, yet the release is still unconfirmed." width="100%">

At 14:10 every test is verified, yet the desk still can't say "available". The doctor's review and the lab's release record are missing.

## System design

<img src="docs/architecture.svg" alt="The React desk sends actions to an Express server. Each action is one Postgres transaction. Reads work out what is overdue and what is safe to say." width="100%">

| Decision | Why |
|---|---|
| The server decides, the browser asks | No screen can declare a report ready |
| One transaction per action | The change and its history are saved together, or not at all |
| Version check on every save | An old tab can't overwrite a colleague who took over |
| Same request ID on a retry | A save whose reply got lost is recorded once |
| Key rules repeated in Postgres | A bug in the server still can't store an unproven release |
| Urgency worked out on every read | No background job to fail silently |

**Why Postgres?** SQLite could run this demo, and the first schema used it. Postgres can lock one report while others keep saving, and the same schema runs hosted on Supabase or [inside the app](https://pglite.dev) with no setup.

## Schema

There is no "ready" column. A stored flag can drift from the facts, so the server works it out from the tests, the review and the release record.

```mermaid
erDiagram
    reports ||--|{ test_items : covers
    reports ||--o| cases : "may need follow-up"
    cases ||--o{ lab_checks : "lab owes an answer"
    cases ||--o{ outreach : "desk owes a call"
    cases ||--o| release_receipts : "proof of release"
    reports ||--o{ history : "every change"
    reports {
        text report_id PK
        text order_ref UK
        text sample_ref UK
        int edition
        text review
        int edit_version
    }
    test_items {
        text report_id PK, FK
        text code PK
        text state
        text verifier
    }
    cases {
        text report_id PK, FK
        text desk_owner
        bigint decision_at
        text dispute
    }
    lab_checks {
        text check_id PK
        text question
        bigint due_at
        text outcome
    }
    outreach {
        text outreach_id PK
        text kind
        bigint promised_for
        text outcome
    }
    release_receipts {
        text report_id PK, FK
        text source_ref UK
        text_array codes
        bigint released_at
    }
    history {
        text request_id PK
        text actor
        text action
        jsonb request
    }
```

The database itself refuses a second open check or call, a changed promise, edited history, and a release that doesn't match the order, sample, edition and every verified test. See [schema.sql](server/schema.sql). An eighth table, `demo_run`, holds the demo clock.

## Run it

Needs Node 24 or newer. No account or password.

```bash
npm ci
npm run build
npm start        # http://localhost:3000
npm test         # 117 tests
```

Play **Normal day**, then **Lab goes quiet**. Press **Do it for me** to watch, or fill in the forms yourself. To use a hosted Postgres instead, copy `.env.example` to `.env`.

| Folder | What's inside |
|---|---|
| [`server/`](server) | Routes, [commands](server/commands.ts), [read rules](server/rules.ts), schema and tests |
| [`web/`](web/src) | The desk and the demo story |
| [`shared/`](shared) | Input checks and types used by both |
| [`api/`](api) | Entry point for Vercel |

## Findings

**From research.** A [New Delhi lab](https://doi.org/10.1136/bmjoq-2018-000547) found that 16% of its reports missed the promised time. Its desk started phoning patients before they travelled. The authors say the calls did not make reports faster, so this project doesn't claim that either.

**From building it**

- **A false "not saved".** Dropping a server reply on purpose showed the form claiming failure after a successful save. It now says so only when the server refuses.
- **Passing tests that proved too little.** The AI-written release tests all passed. Breaking the code on purpose showed they missed a release claimed without proof, so that test was added.
- **A truthful call that couldn't be recorded.** If a release was disputed before the patient heard, the desk had no honest option. It now becomes an ordinary update call.

**What I left out, and why.** Predicted times, billing, automated messages and a patient portal each need data or integrations this lab may not have.

## Limitations

- **Everything is synthetic.** The orders, people and times are made up. Stakeholder views came from AI role-play. No lab staff or patients were interviewed.
- **The main assumption is untested.** If warnings reach the desk too late, this won't help. Better estimates at registration would come first.
- **Logins are for the demo.** Anyone can act as D1 or D2. A pilot needs real logins, recipient checks and a trusted release feed.
- **One shared shift.** Everyone on the live demo shares it, and **Start over** resets it for all of them.
- **Narrow scope.** One lab, one repeat per case and one combined report per order. A disputed case is settled outside the app.

**With five more hours:** watch a real desk handover, time the extra entry work, and compare missed callbacks with a paper register.
