<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="extension/icons/scalepad-logo-white.svg">
    <img src="extension/icons/scalepad-logo.svg" alt="ScalePad" width="260">
  </picture>
</p>

<h1 align="center">ScalePad Migration Utility</h1>

<p align="center">
  A Chrome side panel that moves your data into ScalePad CS, ControlMap and Quoter, from other platforms or between tenants, with no exports and no spreadsheets.
</p>

<p align="center">
  <img src="docs/images/home.png" alt="The Migration Utility side panel" width="320">
</p>

---

## Contents

- [What it does](#what-it-does)
- [Finding your way](#finding-your-way)
- [Download and install](#download-and-install)
- [First-time setup](#first-time-setup)
- [How every migration works](#how-every-migration-works)
- [How-to guides by source](#how-to-guides-by-source)
  - [Propel Your MSP](#propel-your-msp)
  - [MyITProcess](#myitprocess)
  - [Strategy Overview](#strategy-overview)
  - [Lifecycle Insights comparison report](#lifecycle-insights-comparison-report)
  - [Vanta → ControlMap](#vanta--controlmap)
  - [Drata → ControlMap](#drata--controlmap)
  - [ConnectWise CPQ → Quoter and ScalePad CS](#connectwise-cpq--quoter-and-scalepad-cs)
  - [Coming soon: vCIO Toolbox](#coming-soon)
- [ScalePad utilities](#scalepad-utilities)
- [Checking results and fixing issues](#checking-results-and-fixing-issues)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [For developers](#for-developers)

---

## What it does

The Migration Utility is a workspace in Chrome's side panel. Sign in to the tool you use today, open the panel, and it copies your data straight into ScalePad: templates, assessments, roadmaps, meetings, agreements, compliance programs and more. It also moves data between ScalePad tenants and has a set of client tools for tidying up and connecting your stack.

**Migrate from another platform**

| Migrate from | Moves into | What comes across | Status |
| --- | --- | --- | --- |
| **Propel Your MSP** | ScalePad CS | Questionnaires, project templates, audits, roadmaps | ✅ Available |
| **MyITProcess** | ScalePad CS | Review templates, Alignment reviews, Strategy recommendations | ✅ Available |
| **Strategy Overview** | ScalePad CS | Strategy templates, report assessments, IT Plan, Initiatives | ✅ Available |
| **Lifecycle Insights** | ScalePad CS | Business reviews with notes, recommendations, contracts, asset lifecycle, assessments with their templates, Report Builder reports as deliverables, and recommendation templates as initiative templates. A comparison report shows what reached ScalePad CS. | ✅ Available |
| **Vanta** | ControlMap | Controls, evidence and files, policies, risks, vendors | 🧪 In progress |
| **Drata** | ControlMap | Controls with readiness, policies with text, evidence and files, risks, vendors | 🧪 In progress |
| **vCIO Toolbox** | ScalePad CS | Planning and client strategy | 🕒 Coming soon |
| **ConnectWise CPQ** | Quoter and ScalePad CS | Open quotes and templates as Quoter draft quotes, products as Quoter items, past quotes as ScalePad CS initiatives | 🧪 In progress |

**Move between tenants**

| Tool | What it does |
| --- | --- |
| **ScalePad CS tenant migration** | Copies account setup (tags, statuses, templates and more) and client data (initiatives, goals, notes, assessments, meetings, tasks, agreements, deliverables, client tags and team) from one tenant to another, with client and owner matching, a review step and plain-language results. |
| **ControlMap tenant migration** | Copies a client's controls, policies, procedures, governance and assessment answers into another ControlMap tenant. |

**Client tools**

| Tool | Works in | What it does |
| --- | --- | --- |
| **Client clean up** | ScalePad CS | Removes client data by record type, or your own templates and tags, with a preview first. |
| **Template response types** | ScalePad CS | Adds a response type to an assessment template without losing its content or history. |
| **Executive Report Studio** | ScalePad CS | Turns a client's deliverable into a short, branded Word business review for non-technical readers: agenda, last meeting's recap, a scorecard, decisions, one-to-two page chapters and next steps. |
| **Send to Account Manager** | ScalePad CS | Sets up a PSA ticket button (Halo, Autotask or ConnectWise) that turns a ticket into a task for the client's account team. |
| **Workstream sync** | ControlMap | Turns ControlMap risks and action items into initiatives on the client's ScalePad CS roadmap. |

Every tool has an in-app guide at the top of its page and a **Help** button that opens all of its guides: setup steps, what to expect, warnings and fixes.

**Why it's different**

- **Nothing to export.** It reads your data through the app you're already signed in to, or through that app's API, right in the browser.
- **Safe to run again.** It remembers what it already moved, so a second run fixes gaps instead of creating duplicates. (Some tools remember this only in the browser that ran them: see [Running from more than one computer](#checking-results-and-fixing-issues).)
- **Try it first.** Most migrations have a **Dry run** that reads everything and writes nothing.
- **Clear results.** Every run ends with a plain-language summary of what moved and what needs a look, and **Copy details** gives support the exact responses.

---

## Finding your way

<img src="docs/images/apps.png" alt="All apps, grouped by ScalePad product" width="300" align="right">

- **Migration workspace** (the welcome screen) shows whether ScalePad CS is connected, three ways to **Start a task** (*Migrate from another platform*, *Move between tenants*, *Manage client tools*), **Your shortcuts** (click **Edit** to choose up to six), and **Migration issues** when something needs a look.
- **Apps** lists every tool by the ScalePad product it works in. Open **ScalePad CS**, **ControlMap** or **Quoter** to see its tools as *Migrate from*, *Move between tenants* and *Client tools*, or use **Browse by source platform**. **Search by tool, source or task** covers the whole catalogue: type *Vanta* to find *Vanta → ControlMap*.
- **Help** opens the guides for the screen you're on. **Settings** (the gear) opens from anywhere, and its back link returns you to where you were, with your filters and scroll kept.
- **Report a problem** is available from Help, failed or partial runs, and Migration issues. Add a short description, review the sanitized diagnostic snapshot—including migration notes and source-site permission status—and send it in a few clicks; identifiable record names are opt-in, and a download remains available if delivery fails.
- **The bottom bar** holds the current screen's actions. While a migration runs, its progress and **Details** stay there on every screen, and a second start of the same run is refused.

<br clear="right">

---

## Download and install

You need **Google Chrome** (or Microsoft Edge) on a computer. Installing takes about two minutes.

### 1. Download

On this GitHub page, click the green **Code** button, then **Download ZIP**. Unzip it somewhere you'll keep it, such as your Documents folder.

> Prefer Git? Run `git clone https://github.com/tulsie-narine/ScalePad-Migration-Utility.git`.

### 2. Load it into Chrome

1. Open a new tab and go to `chrome://extensions` (in Edge: `edge://extensions`).
2. Turn on **Developer mode** (top-right switch).
3. Click **Load unpacked**.
4. Select the **`extension`** folder inside the folder you unzipped. Select the `extension` folder itself, not the folder above it.

The **ScalePad Migration Utility** now appears in your extensions list.

### 3. Pin it and open it

1. Click the puzzle-piece icon in Chrome's toolbar and pin **ScalePad Migration Utility**.
2. Click the ScalePad icon. The utility opens in the side panel on the right.

> **Updating:** download the newest ZIP, replace your folder, then click the circular **Reload** arrow on the extension in `chrome://extensions`.

---

## First-time setup

<img src="docs/images/settings.png" alt="Settings" width="300" align="right">

Click the **Settings** gear (top right of the panel, beside **Help**). It opens from any screen, and its **Back** link returns you to where you were, with filters and scroll kept. On **Migration workspace** (the welcome screen), **Connect ScalePad CS** opens it at the API key.

1. **Connect ScalePad CS.** Paste your ScalePad API key and click **Save & Test**. A green tick confirms the connection.
   - Don't have a key? An account admin can create one in ScalePad. It needs read and write access to Lifecycle Manager (ScalePad CS).
   - The key is stored only in this browser and is sent only to `api.scalepad.com`.
2. **Choose the default assigned user.** Each migrated item keeps its owner when a matching ScalePad user exists (page migrations match by full name; tenant migrations by email, then name). This user is used only when there is no match.
3. **Allow source access.** The first time you open a source, Chrome asks before the utility can read that site. Nothing in the source app is ever changed.
4. **Arrange the sources (optional).** Open **Apps › Browse by source platform** (or **Migrate from another platform** on the welcome screen), click **Reorder**, then use the arrows. The order is saved in this browser, applies everywhere sources are listed, and is included in backups. **Reset** restores the default order.
5. **Show only your tools (optional).** The first time the panel opens, **Make it yours** asks what you work with and shows just those migrations and utilities. **Skip, show everything** keeps every tool. Change it any time in **Settings › Personalize**; **Show all** under any list brings everything back for the session, and the site you're on always shows. Your picks are saved in backups.
6. **Pick your shortcuts (optional).** **Your shortcuts** on the welcome screen starts with the tools you picked in *Make it yours* (or those you opened recently). Click **Edit** to choose up to six and set their order.

<br clear="right">

---

## How every migration works

Every source uses the same two steps.

<img src="docs/images/step1-templates.png" alt="Step 1: create templates" width="300" align="right">

### Step 1: Create templates

The utility reads the templates from your current tool and shows them in a list. Tick the ones you want and click **Create Templates**.

- Each one becomes an **assessment template** in ScalePad CS, with the same categories and questions.
- Weights carry across where the source has them.
- Templates that already exist in ScalePad CS are marked **In ScalePad CS** and skipped.
- Missing a template later? Step 2 builds it automatically from the assessment it needs.

<br clear="right">

<img src="docs/images/step2-clients.png" alt="Step 2: match clients and migrate" width="300" align="right">

### Step 2: Migrate client data

1. Your clients and ScalePad CS clients load by themselves and are **matched automatically** by name (Propel tries the ConnectWise ID first).
2. For any client marked **Needs match**, type in its **Search ScalePad CS clients…** box and click the right one, or choose **Skip — don't migrate**. Use **Change** to correct an automatic match.
3. Use **Filters** to narrow the list:
   - **Ready to migrate:** active clients assessed in the last 12 months that have a roadmap. It only shows clients whose roadmap has been counted, so click **Count roadmap items** first (MyITProcess always needs this).
   - **Last audit / review:** any time, the last 3, 6 or 12 months, the last 2 years, not in 12+ months, or never.
   - **Roadmap:** has items or empty. Click **Count roadmap items** for exact counts.
   - **Strategic Advisor:** show only one vCIO's clients.
   - **Include incomplete** audits or reviews. These come across with the answers so far and stay open in ScalePad CS.
4. Tick **Assessments** and/or **Roadmap** for each client (or **Select all**).
5. Click **Dry run** first if you want to see what would happen. It makes the same reads as a real run but writes nothing, then shows per client how many items would be **created**, **updated** or **skipped** as already migrated, along with any initiative templates that would be created and any client with no match or no audits in range. Export it as CSV to check before committing. Your selection is kept, so **Migrate** follows straight on.
6. Click **Migrate**.

<br clear="right">

**What comes across**

| From your current tool | Becomes in ScalePad CS |
| --- | --- |
| Audit, review or report | An **assessment** with every answer, its comments, and a summary of who did it and when |
| Roadmap project, recommendation or plan item | An **initiative** with status, priority, budget, recurring costs (Propel and MyITProcess) and schedule |
| A finding linked to roadmap work (Propel and MyITProcess) | The assessment question **linked** to that initiative |
| Strategic Advisor / vCIO | The initiative **owner**, when a matching ScalePad user exists (otherwise the default assigned user from Settings) |

**Good to know**

- Re-running skips items already migrated, so later edits in the source don't come across. Only problem items and still-open audits are redone.
- If this browser has no record of a migration, an initiative with the same name on the client is updated instead of duplicated, including one someone created by hand.
- Long text is trimmed: titles to 200 characters, comments and summaries to 1,000, scoring instructions to 2,500. Dates older than ScalePad accepts move to the earliest quarter it allows.

---

## How-to guides by source

<a id="propel-your-msp"></a>
### Propel Your MSP

1. Open the utility and click **Propel Your MSP**, then **Allow Page Access**.
2. Click **Open Propel** and sign in at `app.propelyourmsp.com` in this tab.
3. **Step 1:** the Questionnaires tab lists your Production questionnaires first. Tick and create. The Project templates tab turns project templates into **initiative templates**, including costs, recurring agreements and business value.
4. **Step 2:** load companies, match them, filter and migrate.

**Good to know**

- Pass / Fail / N/A answers map to Satisfactory / At risk / Not applicable.
- Question weights follow Propel's points.
- Choose the audit range per client: latest per questionnaire, the last 1 to 12 months, or all.
- Any answer tied to a Propel project is linked to that project's migrated initiative, so tick **Roadmap** too.
- Answers recorded per site merge into one (the worst wins). Critical priority becomes High.
- Projects are scheduled by month from their expected start; ones with no start date stay unscheduled.

<a id="myitprocess"></a>
### MyITProcess

<img src="docs/images/source-myitprocess.png" alt="MyITProcess" width="300" align="right">

1. Sign in to MyITProcess at `new.live.myitprocess.com`. Any page works.
2. Open the utility and click **MyITProcess**.
3. **Step 1:** your **review templates** are found automatically (a template is the set of standards sections a review uses). Tick and create.
4. **Step 2:** match, filter and migrate. Reviews become assessments (questions weighted equally); Strategy **recommendations** become initiatives owned by the client's vCIO. **Latest review** brings only the client's newest review; pick a month range for more.

**Answer mapping**

| MyITProcess vCIO rating | ScalePad CS answer |
| --- | --- |
| Aligned | Satisfactory |
| Marginal | Needs attention |
| Vulnerable | At risk |
| N/A | Not applicable |
| No vCIO rating: engineer Yes / No / N/A | Satisfactory / At risk / Not applicable |

Engineer and vCIO comments are kept as internal notes. A recommendation's budget becomes a one-time or recurring cost and its budget month sets the schedule; archived recommendations are skipped. Recommendations linked to review findings are linked to the migrated initiatives. Reviews that were never started don't come across.

<br clear="right">

<a id="strategy-overview"></a>
### Strategy Overview

1. Sign in to Strategy Overview at `app.us.strategyoverview.com`.
2. Open the utility, click **Strategy Overview** and allow access. The panel retries by itself if the session isn't ready; if no data appears, reload the Strategy Overview tab once.
3. **Step 1:** your **strategy templates** are built from the newest report that uses each one. Health weights carry across.
4. **Step 2:** match and migrate. The newest report per template becomes an assessment (choose a range for older ones). The roadmap includes the latest report's **IT Plan** items and your **Initiatives**.

**Grade mapping**

| Strategy Overview grade | ScalePad CS answer |
| --- | --- |
| Healthy | Satisfactory |
| Warning | Needs attention |
| Danger | At risk |
| Not Applicable | Not applicable |
| In Progress | Satisfactory when green, otherwise Needs attention |
| Question / Hidden | Left unanswered |

IT Plan items are scheduled from their dates, budget month, or Year › Quarter position. Placeholder years like "202X" stay unscheduled. Initiatives-module items get a budget but no schedule. Every initiative is owned by whoever prepared the latest report. Every report comes across as a completed assessment, so **Active only** and **Include incomplete** have no effect here.

### Lifecycle Insights comparison report

Lifecycle Insights (LCI) has its own **Migrate Data to Lifecycle Manager** tool. This report checks, client by client, what it actually brought across. The report is **read-only**: nothing is created, changed or deleted in either app. To copy data across, see *Migrating Lifecycle Insights clients* below.

1. Sign in to Lifecycle Insights at `app.lifecycleinsights.io`. For ScalePad CS, either add an API key in **Settings**, or open `lm.scalepad.com` and sign in (reload that tab once if it was open before this version was installed). Keep the tabs open.
2. Click **Lifecycle Insights** and **Allow Page Access**.
3. Click **Load clients**. The panel reads LCI's own client mapping (LCI company → ScalePad CS client), LCI's migration run history, and both accounts' templates.
4. Pick clients (all mapped clients are picked) and data types, then **Compare**. Two clients are read at a time; **Pause**, **Resume** and **Stop** are in the bar at the bottom.
5. Read the report: totals, a table by data type with LCI's own migration result next to each, and **Needs attention** (clients with missing records, differences or errors). Open a client for record-by-record detail. **Export CSV** gives one row per record and per differing field; **Printable summary** opens a one-page report to print or save as PDF.

| LCI | ScalePad CS | Paired by | Compared |
| --- | --- | --- | --- |
| Business reviews | Meetings | Date, then type | Date, type, status, attendee count, client contact, notes |
| Recommendations | Initiatives | Name, then quarter | Name, quarter, priority, status, one-time, labor, materials and monthly recurring cost |
| Contracts | Agreements | Vendor or description, then end date | Name, cost, billing cycle, end date, auto-renew |
| Asset types | Hardware types (the client's effective settings) | Name | Default life, replacement cost |
| Assessment events | Assessments | Template and date | Template, date, score, items answered, item count |
| Recommendation templates | Initiative templates | Name (account-wide) | One-time cost |
| Assessment templates | Assessment templates | Name (account-wide) | Item count |

Each record is **Matched**, **Matched with differences** (fields and both values listed), **Missing in ScalePad CS**, or **Only in ScalePad CS**. Names ignore capitals, punctuation and the "Migrated from LCI" suffix LCI adds. Only in ScalePad CS is normal for records from elsewhere, such as PSA-synced agreements and built-in hardware types. Scores are calculated differently in the two apps, so compare items answered first. The last report is kept in this browser.

#### Migrating Lifecycle Insights clients

Choose **Migrate** on the Lifecycle Insights screen to create a client's Lifecycle Insights data in ScalePad CS. It writes with the **API key in Settings**, into whichever account that key belongs to (a sandbox works for testing), and never writes to Lifecycle Insights. Each Lifecycle Insights client is paired by hand with a ScalePad CS client (same-name clients are matched for you, and picks are remembered).

| Lifecycle Insights | ScalePad CS | Notes |
|---|---|---|
| Recommendations | Initiatives | Name, description, schedule (month range), priority, status, labor / materials / replacement cost lines, recurring cost (monthly). Owner: the default assigned user. |
| Business reviews + notes | Meetings + notes | Title is the meeting type and date; contact, account manager and score go in the agenda. Notes keep their formatting and are linked to the meeting, as are linked recommendations. Type is matched by name; calendar sync is off. |
| Contracts | Agreements (manual) | Name, vendor, cost, billing cycle, start / end, auto-renew. |
| Asset type lifecycle | Client hardware settings | Matched by type name. Months become whole years (1–9); replacement cost carried. |
| Assessment events | Assessments | The template is created from the event (one criterion per LCI choice, same labels), then answers, public / private comments and a summary with the LCI score. Weights are spread evenly. Dated the day it was performed in LCI, and performed by the same person when ScalePad CS has them as an active user (email, then a unique full name); otherwise the default assigned user. |
| Report Builder | Deliverables | For each Report Builder template picked in Migration settings that the client uses: the client's written sections (e.g. the agenda) become Custom rich-text sections; assessment, contracts, roadmap, assets, M365, tickets and SmileBack become ScalePad CS data sections when the client has them. |

Every record is written to a ledger (`lciMigrationLedger`, included in **Settings › Backup**) right after it is created, so a re-run skips it. After wiping a client in ScalePad CS, click **Forget migrated records** for that client before migrating it again.

### Vanta → ControlMap

**In progress:** built from Vanta's API documentation and not yet run against a live Vanta account. Always use **Dry run** first.

Unlike the other sources, Vanta is read through its API rather than its web pages, into one ControlMap client.

1. **Create a Vanta app.** In Vanta, open **Settings → Developer Console** (you need to be a Vanta admin). Create an application for this migration only, with the read-only scope `vanta-api.all:read`.
2. **Connect.** On the Vanta page in the panel, choose the region, paste the client ID and secret, and click **Connect Vanta**. Chrome asks for access to `api.vanta.com` (or `api.vanta-gov.com`). The secret is kept in memory for this browser session only. Vanta allows one active login per app, so don't reuse an app another tool depends on, and delete it in Vanta when you're done.
3. **Choose.** Pick the ControlMap client, the Vanta frameworks, and what to bring: controls, policies, evidence & files, risks, vendors. New controls need a control set and family, which must already exist in ControlMap.
4. **Check readiness, Dry run, then Migrate.** Vanta allows about 50 requests a minute, so a large account takes several minutes.

| Vanta | Becomes in ControlMap | Notes |
|---|---|---|
| Controls: all custom controls, plus Vanta's library controls in the chosen frameworks (on by default) | Controls linked to the framework's requirements | Matched to existing controls by code or name first. Owner by email. Type defaults to Preventive. |
| Documents and their files | Evidence, linked to its controls, with the files attached | Files up to 10 MB upload directly; larger ones use an upload link. Deleted uploads are skipped. |
| Policies | Policy outline with the last approval date and a link back to Vanta | Vanta's API has no policy text or approval history; new policies start In Review. |
| Risk scenarios | Risks with category and owner, linked to controls; likelihood and impact when they're 1–5 | Treatment and residual scores go into the description: ControlMap can't set them by API. |
| Vendors | Vendors with description and website link; risk level when ControlMap has a matching option; contact when name and email are 45 characters or fewer | Names over 45 characters are shortened; the full name is kept in the description. |
| *(optional)* Test and document results | Estimated control status | Off by default, and labelled as an estimate. |

Evidence and risks link to their controls only when Controls are migrated in the same run. Evidence and risks are remembered only in this browser, so import a backup before re-running on another computer.

Not migrated: frameworks (enable them on the ControlMap client first), people, assets, Vanta's automated tests and integrations, audits, Trust Center and questionnaires.

### Drata → ControlMap

**In progress:** built from Drata's API documentation (Public API v2) and not yet run against a live Drata account. Always use **Dry run** first.

Like Vanta, Drata is read through its API into one ControlMap client, using the same steps. Drata's API carries more than Vanta's: real control readiness, full policy text, and risk treatment.

1. **Create a Drata API key.** In Drata, open **Settings → API Keys → Create API Key**. Choose the **All read** access level and a short expiry. The key is shown once.
2. **Connect.** On the Drata page in the panel, choose the region (North America, Europe or Asia Pacific), paste the key and click **Connect Drata**. Chrome asks for access to Drata's API and to the storage links Drata uses for file downloads. The key is kept in memory for this browser session only. Revoke it in Drata when you're done.
3. **Choose.** Pick the ControlMap client and the Drata **workspace** (frameworks, controls and evidence belong to a workspace; policies, risks and vendors are account-wide), then the frameworks and what to bring. New controls need a control set and family, which must already exist in ControlMap.
4. **Check readiness, Dry run, then Migrate.** Drata allows about 500 requests a minute.

| Drata | Becomes in ControlMap | Notes |
|---|---|---|
| Controls in the chosen frameworks (or every active control, if you include them) | Controls linked to the framework's requirements | Matched to existing controls by code or name first. Owner by email. Activity, question and rationale go into the implementation notes. |
| Control readiness | Control status | On by default: ready → Implemented; some passing tests or valid evidence → Partially Implemented; otherwise Not Implemented. Set on Migrate; Dry run doesn't preview it. |
| Policies | Policies with their text (split into sections at headings), owner and linked controls | New policies start In Review; Drata's approval history stays in Drata. |
| Evidence and its artifacts (whole workspace) | Evidence linked to its controls, with files attached and link artifacts added as links | Automated test results have no file and are skipped. |
| Risks | Risks with impact, likelihood, category and owner, linked to controls | Treatment and residual scores go into the description. Scores above 5 (larger risk matrices) go into the description too. |
| Vendors | Vendors with description, contact, risk level and website link | Names over 45 characters are shortened; the full name is kept in the description. |

Policies, evidence and risks link to their controls only when Controls are migrated in the same run. Evidence and risks are remembered only in this browser, so import a backup before re-running on another computer.

Not migrated: frameworks (enable them on the ControlMap client first), personnel and compliance checks, devices, assets, monitoring test logic, audits, vendor documents.

### ConnectWise CPQ → Quoter and ScalePad CS

**In progress:** built from the ConnectWise CPQ migrator and tested on sample data, not yet run against a live CPQ account. Start with the **test run** (on by default).

CPQ is read through your **signed-in CPQ tab**, the same way the CPQ web app reads itself, so no CPQ password or API key is needed and nothing in CPQ is changed. Everything is written with the **ScalePad API key in Settings**, which needs access to Quoter as well as ScalePad CS. Quoter's clients are your ScalePad clients, so one client match covers both.

1. **Connect.** Open ConnectWise CPQ (`*.quosalsell.com`) in this browser and sign in. In the panel, click **ConnectWise CPQ**, **Allow Page Access**, then **Read from CPQ**. Open quotes and templates are read in full; tick **Read line items for past quotes too** to give past quotes' initiatives their amounts (slower).
2. **Choose what to migrate.** Pick the record types, the **default Quoter template**, and a Quoter template for each CPQ print layout (a template with the same name is picked for you). Template drafts need a client and contact email (usually your own company). For past quotes, pick the statuses and an optional start date.
3. **Match clients.** Each CPQ customer is matched to the ScalePad client with the same name (legal suffixes and punctuation ignored; a close match needs a clear winner). Pick a client, or **Don't migrate this customer**.
4. **Review.** A dry run shows what will be created, each draft's sections, lines and totals, and what is skipped and why. Nothing is written yet.
5. **Migrate.** Records go a few at a time. If ScalePad gets busy the run waits (30 s, 1 min, 3 min) and then pauses itself; **Resume** carries on. Keep the panel open: closing or reloading it mid-run asks first, and if it does close, reopening it says the run stopped partway and offers **Resume**. Nothing is created twice.
6. **Results.** What was created, plain-language notes on anything that needs a look, **Retry** for failed or partial records, **Download report** (CSV), and after a test run **Migrate the rest**.

| ConnectWise CPQ | Becomes | Notes |
|---|---|---|
| Open (Active) quotes | Quoter **draft quotes** with one section per CPQ tab and its line items | Created from the Quoter template for the quote's CPQ print layout. A CPQ cover letter becomes the draft's intro. Quoter's API has no optional or pick-one flag yet, so optional tabs and lines get "(Optional)" and alternatives "(Option A)" in their names, and count toward the total. Quantity 0 lines go in as quantity 1. Bundles stay one line with their contents in its description. Discounts become an amount off the largest line. Quotes with no contact email are skipped. |
| Quote templates | Quoter draft quotes named "TEMPLATE: …" | Quoter's API can't create templates yet. Copy the draft to start a quote, or save it as a template in Quoter. |
| Products on quotes and templates | Quoter catalog items | Items already in Quoter with the same part number, SKU or name are reused. Missing categories are created; the fallback is "Migrated from CPQ". |
| Won, lost and expired quotes | ScalePad CS **initiatives** | Internal (your team only) unless you untick it. Won → Completed, lost and expired → Declined. Roadmap quarter from the close date. Optional and unpicked lines are left out. A link back to the CPQ quote is added. |

Anything Quoter refuses is retried in simpler forms (plain section names; then each line on its own, without extras, then as a no-charge placeholder with its CPQ details), so one bad line never stops a quote. The ledger of what was created is kept in this browser and in **Settings › Backup**, so a stopped or repeated run never creates a record twice.

Not yet: **quote PDFs**. The CPQ call that downloads a quote's PDF hasn't been captured, so past quotes come without one, and are left out unless you tick **Include quotes without a PDF**.

<a id="coming-soon"></a>
### Coming soon: vCIO Toolbox

It appears in the panel with a **Coming soon** badge: planning and client strategy into ScalePad CS. Its page shows how the migration will work.

---

## ScalePad utilities

<img src="docs/images/utilities.png" alt="ScalePad utilities" width="300" align="right">

Open them from **Start a task** on the welcome screen (*Move between tenants* or *Manage client tools*), or from **Apps** at the top of the panel, where every tool is grouped by the ScalePad product it works in: open a product to see its tools as *Migrate from*, *Move between tenants* and *Client tools*. **Search by tool, source or task** at the top of Apps searches the whole catalogue, so typing *Vanta* finds *Vanta → ControlMap* straight away.

> **Adding one:** add it to `extension/src/sources.js` with a `product` (an id in `SCALEPAD_PRODUCTS`) and a `task` (an id in `CATALOG_TASKS`: `migrate`, `tenant` or `client-tools`). It then shows on the product's page, in its task list on the welcome screen, and in search. A product with no tools is left out of Apps.

### ScalePad CS tenant migration

<img src="docs/images/tenant-migration.png" alt="ScalePad CS tenant migration" width="300" align="right">

Copies a ScalePad CS tenant's setup and client data into another tenant. If the key belongs to the same tenant, client data is cloned within it and account setup is skipped.

<br clear="right">

| Copied | What comes with it |
|---|---|
| **Account setup** (once per run) | Tags, custom initiative statuses and labels, goal outcomes, meeting types, and your own meeting, task, initiative, goal, roadmap, agreement and deliverable templates. Anything that already exists with the same name is reused. |
| **Assessment templates** | Pick templates from a list. They are copied at the start of the run, and you can run with templates only (no clients): categories, questions, responses (with default comments), weights, remediation tips and **question tags**, matched by tag name (missing tags are created). A template the destination already has (same title) is skipped, or, if you choose **Update**, brought in line with the source in place: answers on existing assessments stay attached, nothing only the destination has is deleted, and a backup of the old version is offered for download. Templates a client's assessment uses also come across automatically during client migration. A question whose responses don't fit its response type (Multi Response, Yes/No, Yes/No/Partial) is corrected where it can be; if ScalePad still refuses a question, the template is copied without it and the results name it so you can add it by hand. Response follow-ups (**Create initiative / task on assessment completion**) come across too: each is matched to the destination's initiative or task template by name, and a missing one is copied first. Ticket follow-ups can't be copied (ScalePad has no API for ticket templates) and are listed so you can set them by hand. To add follow-ups to a template copied earlier, copy it again with **Update**. |
| **Client data** | Initiatives (budget, schedule, status, owner), goals, notes, assessments, meetings (attendees, completion), tasks (assignees, completion, pin), manual agreements and their line items, deliverables rebuilt from their template, client tags, client team members and their roles |
| **Links** | Goal → initiative; meeting → initiative, goal and note; task → initiative, goal and meeting; initiative tags, external links, files and linked assessment findings; hardware on initiatives (matched by serial number), the initiative's PSA opportunity (matched by title) and its PSA tickets (matched by ticket number) |

Not copied: clients, contacts, users, hardware, PSA-synced agreements, tickets and quotes. These come from each tenant's own integrations, and the utility matches against them instead. Also left behind: deliverables with no matching template, devices on agreements, and meeting contacts the destination doesn't have. Assessment comments are trimmed to 1,000 characters. A ticket linked to an assessment question can't be relinked (ScalePad can only create a new ticket for a question), so the results list each one.

**Assessment answers** are matched to the destination response with the same text, never by rating alone, because two responses can share a rating and a template edit can move a response to another rating. An answer with no response of the same text is left unanswered and named in the results, so you can answer it by hand. To correct assessments copied before 1.27.2, turn on **Re-apply assessment answers to assessments already copied** in Migration settings and run again (answers changed by hand in the destination are overwritten).

1. Paste the **source tenant's API key** and click **Connect source**. It's kept only for this browser session. The main screen shows both tenants by name, three settings rows and the client list.
2. **Migration settings** picks the account setup and client data types. **Assessment templates** picks templates to copy (for example, to keep one tenant's templates in step with another's, select templates and no clients).
3. **Owner matching** shows how many source owners will use the fallback. Owners, assignees, creators and evaluators are matched to active destination users by email, then by full name (only when exactly one user has it). Click a user to choose their destination user by hand, and set the **fallback owner** for anyone left unmatched.
4. Tick the clients to copy. A matched client reads *Source → Destination* on one line; filter the list with **All / Matched / Unmatched**, and **Select matched** ticks every client that has a destination. Click a row to change its destination, or pick **Don't migrate**. A client with no match asks for a destination when you tick it.
5. Click **Review migration**, check the summary, then **Migrate N clients**. There's no dry run, so start with one client.

While it runs, the bar at the bottom of the panel shows the client and step. You can open other apps: the run keeps going, **Details** brings you back to its results, and a second start is refused until it finishes. Clients that fail stay ticked, so **Retry failed** runs just those again. Each data type is copied as its own step, so one large client can't hit Chrome's five-minute limit, and a type the source licence doesn't include is skipped with a note instead of failing the client. Notes are written in plain language; **Copy details** copies the exact ScalePad responses for support.

Items already copied are remembered **in this browser** and skipped next time. Import a backup before re-running on another computer, or records are created again.

<br clear="right">

### Client clean up

<img src="docs/images/client-cleanup.png" alt="Client clean up" width="300" align="right">

Removes data you no longer want. Handy after a test migration.

- **Client data:** choose record types (action items, notes, assessments, deliverables, meetings, contracts, goals, initiatives) and clients, then **Preview Counts** to see exactly what would be removed. A run can be paused and its results exported as CSV.
- **Templates & tags:** click **Load Items**, select your own assessment, initiative, roadmap, goal, task, deliverable or agreement templates and tags, then **Review**. ScalePad's built-in templates are never listed. ScalePad may refuse to delete a template that's in use.
- ⚠️ **Deletion is permanent.** You must tick the acknowledgement, type `DELETE` and click **Delete Permanently**.

<br clear="right">

### Send to Account Manager (PSA ticket → ScalePad CS task)

Sets up a button in your PSA. A technician clicks **Send to Account Manager** on a ticket, writes a note and picks a role, and the ticket becomes a ScalePad CS task on the **matching client**, assigned to the person in that role on the client's account team. The client is matched by name every time (the ticket's PSA client → the ScalePad CS client with the same name): Halo needs the exact name; Autotask and ConnectWise try the exact name, then ignore capitals. Each task lands on its own client; nothing is tied to one fixed client.

**Halo PSA** (available). Everything runs inside Halo.

1. In Halo, create an API application: **Configuration › Integrations › Halo API › View Applications › New**, authentication **Client ID and Secret (Services)**, an admin agent, permission **all**.
2. In the utility, pick **Halo PSA**, enter your Halo address and the client ID and secret, and click **Connect Halo** (kept for this browser session only).
3. Check **Readiness**: how many Halo clients match a ScalePad CS client by name, names that differ only in capitals or spacing (rename one side so they pair), what's already set up in Halo (reused, never duplicated), the roles for the dropdown (your ScalePad CS account-team roles, spelled exactly), and which ticket types and workflows get the button.
4. **Preview**, then **Set up**. The utility creates the role field, adds it to the chosen ticket types, creates the button and allows it on the chosen workflows, adds the ScalePad API integration (with the key from Settings) and its three methods, the runbook, and the trigger that starts the runbook when the button is used. Ticket types and workflows are saved before they're changed.
5. Test on one ticket, then check the runbook's **Log** in Halo and the client's **Tasks** in ScalePad CS. If the log shows a 401 at the client lookup, paste the ScalePad API key into the ScalePad API integration in Halo once.
6. **Uninstall** (in the browser that ran setup) removes what the utility created, and takes the field and button back off the ticket types and workflows it changed. Anything that existed before, including roles added to an existing dropdown, is left in place.

**Autotask PSA** (available). Autotask can't call ScalePad itself, so the utility deploys a small Cloudflare Worker to your Cloudflare account that receives the ticket webhook and creates the task.

1. In Autotask, create a security level from **API User (system)** with **Can create webhooks** allowed, then an **API user** on it (Admin › Resources › New › New API User). Generate the key and secret, and set the tracking identifier to **Custom (Internal Integration)**.
2. In Cloudflare, create an API token from the **Edit Cloudflare Workers** template (My Profile › API Tokens), and note your account ID.
3. In the utility, pick **Autotask PSA**, enter the API username, secret, tracking identifier, your Autotask web address, the Cloudflare account ID and token, and a Worker name, then **Connect** (kept for this browser session only).
4. Check **Readiness**: how many Autotask companies match a ScalePad CS client by name, which fields already exist (reused; Autotask can't delete fields), the roles for the dropdown, and whether the Worker already exists.
5. **Preview**, then **Set up**. The utility creates the ticket fields **Send to ScalePad CS**, **Assign ScalePad CS task to** and **Note for Account Manager** (or adds missing roles to the existing ones), deploys the Worker with its settings, checks it can reach Autotask and ScalePad, and registers the signed ticket webhook.
6. In Autotask, show the three fields on each ticket category that should have them. Then set **Send to ScalePad CS** to **Send** on a ticket and save: the Worker creates the task, clears the field and adds an internal note to the ticket saying which task it made.
7. **Uninstall** (in the browser that ran setup) deletes the webhook and the Worker and switches off the fields the utility created. A ticket sent with no role picked goes to the Account Manager.

**ConnectWise PSA** (available). ConnectWise callbacks can't call ScalePad themselves, so, as for Autotask, the utility deploys a small Cloudflare Worker that receives the ticket callback and creates the task.

1. In ConnectWise, create an **API member** (System › Members › API Members, for example Member ID **ScalePadCSTask**) on a security role that can read and edit Service Tickets, read Companies, and add and edit API Callbacks. Open its **API Keys** tab and create a key; copy the public and private keys (the private key is shown once).
2. Register at **developer.connectwise.com** and create a **Private** integration for Manage to get a **Client ID**. Every ConnectWise API call needs one.
3. In Cloudflare, create an API token from the **Edit Cloudflare Workers** template, and note your account ID.
4. In the utility, pick **ConnectWise PSA**, enter your ConnectWise site (for example na.myconnectwise.net), company ID, public and private keys, Client ID, the Cloudflare account ID and token, and a Worker name, then **Connect** (kept for this browser session only).
5. Check **Readiness**: how many ConnectWise companies match a ScalePad CS client by name, which ticket fields already exist, the roles for the dropdown, and whether the Worker already exists.
6. In ConnectWise, create the three ticket custom fields by hand (ConnectWise's API can't add fields to the Service Ticket screen): System › Setup Tables › Custom Fields › Ticket, including every location, department and board that should use them. **Assign ScalePad CS task to** is a Text drop-down of your ScalePad CS roles, **Note for Account Manager** a Text Area, **Send to ScalePad CS** a Checkbox.
7. **Preview**, then **Set up**. The utility checks the three fields are on your tickets, deploys the Worker with its settings, checks it can reach ConnectWise and ScalePad, and registers the ticket callback.
8. Tick **Send to ScalePad CS** on a ticket and save: the Worker creates the task, unticks the box, clears the note and adds an internal note to the ticket saying which task it made.
9. **Uninstall** (in the browser that ran setup) deletes the Worker and the callback (or switches the callback off when the API member may not delete callbacks); the fields stay. A ticket sent with no role picked goes to the Account Manager.

The ScalePad API key in Settings must belong to the ScalePad account that holds these clients.

### Template response types

Adds a response type (for example **Needs attention**) to an assessment template that is already in use, without rebuilding it.

The template is read from ScalePad CS and written back with its own content: every category, question and response keeps its identifier, so remediation tips, scoring instructions, default comments, weights, scope, tags and custom wording are unchanged, and answers already recorded against each response stay attached to it. Only the new response is added, and only to questions that don't already have it.

1. Pick the template. The panel shows its size and the responses already in use.
2. **Download a backup** of the template as JSON (optional; restoring from it is manual).
3. Pick the **response to add** from the list, and write a description plus optional default comments.
4. **Preview** to see how many questions would change, then **Add response type**.

> **Responses are a fixed set, not free text.** ScalePad defines the available responses per label type, and a template can only use responses from its own type. The **Multi Response** set is Satisfactory, Needs Attention, At Risk, Acceptable Risk, Unknown and Not Applicable; **Yes/No/Partial** and **Yes/No** templates have their own. The picker shows the set your template allows and marks the ones it already uses as **in use**; adding one of those again, with a different description, creates a second option on those questions. You can word the response however you like in the description — the label itself is ScalePad's.

Run it again any time: questions that already have the same response and description are left alone.

### Executive Report Studio

Turns a ScalePad CS deliverable into a short, branded Word (.docx) report for a business review, written for a non-technical reader such as an owner or office manager. It only reads ScalePad CS; the file is built inside the panel and downloaded.

1. **Brand kit** (saved on this computer): logo (PNG, JPG or SVG), company name, primary and accent colours, heading and body fonts (Georgia headings with Calibri text by default), plus optional header, footer, confidentiality and closing text.
2. **Choose a deliverable:** search for the client, pick a deliverable, and untick any sections to leave out. Parts that did not refresh last time are flagged.
3. **Report options:** US Letter or A4, cover label and date, the At a glance page, and an optional appendix with the full detail.
4. **Meeting:** this meeting (defaults to the next one) and the previous meeting (the last completed one). The agenda and attendees come from this meeting; the recap (its note) and "actions from last time" (its tasks) from the previous one.
5. **Create Word report**, then edit the wording in Word. The meeting pages are part of the template: decisions are suggested from the deliverable, and anything without data (next steps, the next meeting date, a missing recap or agenda) is a grey placeholder or the standard agenda.

What the report contains:

- A full-bleed cover in the brand colours, then the meeting's agenda with "since we last met" and the actions from last time.
- **At a glance:** a scorecard with one card per chapter (headline figure, one plain sentence, Good / Watch / Act) and up to five **decisions we need from you** (at most three of one kind).
- One chapter per section, each one or two pages: a numbered opener with a standfirst, a band of key numbers, one feature (goal cards, a roadmap timeline by quarter, a chart, progress bars, quotes or working / needs-attention lists), a "What this means for you" box, and only the top items in a short table. Sections with many tools (security, documentation) become a checklist with one plain line and a status per area.
- **Next steps** with owners and dates, the next meeting and a closing note; then, if chosen, an appendix with the full tables and **native Word charts** (Chart Design › Edit Data).

Code: `extension/src/report-docx.js` (a dependency-free .docx writer: styles, header and footer, tables, images, charts, page-anchored colour panels), `extension/src/report-editorial.js` (the plain-language chapters, scorecard and meeting pages) and `extension/src/report-build.js` (the detailed layouts used by the appendix).

### ControlMap tenant migration

Copies a client's compliance content from one ControlMap tenant into another. Paste the source tenant's API key, pair a source client with a destination client, pick what to copy, and run.

**Copied today:** controls, policies, procedures, governance and assessment answers.

1. Paste the **source tenant API key** and click **Save & Test**. It is kept for this browser session only; the destination is the tenant whose key is in Settings.
2. Pair the **source client** with the **destination client** and tick what to copy. Every ControlMap record belongs to a client, so a run copies one client into one.
3. **Check readiness.** This checks that the destination has the frameworks, control sets and control families the records need. It writes nothing.
4. **Dry run**, then **Migrate**.

> **Read the readiness check before you run.** Several things a ControlMap record refers to cannot be created through the API: frameworks, users, control sets and families, risk categories, departments, teams and tags. A control naming a control set the destination doesn't have is skipped. Owners, approvers, teams and tags the destination doesn't have are left unset and listed in the results; readiness doesn't check those, so create them in the destination first.

**What stays behind:** policy and procedure version history, publish state and approval history, and controls' framework links (re-link them to requirements in the destination). Status, code, notes, review date and classification come across. Policy `source` and `frequency` cannot be set, so document- and link-based policies become HTML ones.

Re-running is safe for these types: each record is remembered as soon as it's created and carries its source code, so the tool finds it again (by exact code) and updates it instead of creating a second one.

**Not in this release:** risks, action items, evidence and vendors. They can be migrated, but with field losses (risk treatment and target scores, action-item effort) and, for action items and evidence, no settable code — so re-runs would have to match on name.

### ControlMap workstream sync

<img src="docs/images/controlmap-sync.png" alt="ControlMap workstream sync" width="300" align="right">

Turns ControlMap **risks** and **action items** into ScalePad CS initiatives, so security work sits on the client's roadmap.

1. Pick a ControlMap client. Clients with severe and high risks are listed first.
2. Confirm the matching ScalePad CS client (usually matched automatically).
3. On the **Risks** or **Action items** tab, choose the quarter for items without dates (3, 6 or 12 months out) and select items.
4. Click **Preview Sync**, then **Sync to ScalePad CS**.

Each item becomes an initiative named "code · title", with its description and treatment in the summary, a status, a priority from its severity, and a budget line when it has a cost. Dated items go in the quarter of their date; items marked Not applicable are skipped. Re-sync finds the initiative by the ControlMap code at the start of its name (keep that prefix) and overwrites its name, summary, status, priority and quarter; budget lines you add are kept.

<br clear="right">

---

## Checking results and fixing issues

<img src="docs/images/run-summary.png" alt="Run summary" width="300" align="right">

When a run finishes you'll see a **summary card**:

- ✅ **Migrated:** counts of initiatives and assessments created.
- **Worth a look:** things to check, such as answers with no matching question.
- **Handled automatically:** small adjustments the tool made for you, such as shortening very long text or moving very old dates into range.
- **Failed:** anything that couldn't be written, with the reason.

Tenant migrations show the same thing per client: what was copied, what was already there, and notes in plain language (for example, a client whose licence doesn't include Goals). **Copy details** copies the exact ScalePad responses for support, and **Retry** runs just the clients that failed.

Every item is also collected in **Migration issues**: the number on the **Apps** button shows how many need a look, and you open the list from the welcome screen or from **Apps › General**. Click an item to jump straight back to where it happened.

**Re-running is safe.** Run the same client again and the utility skips what's already there and only repairs what had problems.

**Running from more than one computer.** The record of what's been migrated is kept in the browser you ran it from. For Propel, MyITProcess and Strategy Overview, starting a run on a second computer, in another Chrome profile, or after reinstalling the extension doesn't duplicate anything: before creating an assessment or initiative, the utility checks ScalePad CS for a copy an earlier run already made and updates that instead. ControlMap tenant migration and workstream sync match by ControlMap code. ScalePad CS tenant migration, and Vanta and Drata evidence and risks, rely on this browser's record: import a backup first. The run summary says when this happens. To skip the check (and the time it takes), and to bring your settings along, open **Settings › Backup**: **Export backup** on the first computer and **Import backup** on the second. The backup holds every migration record (Propel, MyITProcess, Strategy Overview, Vanta, Drata, both tenant migrations and workstream sync) plus your default assigned user, source order and saved client matches. Send to Account Manager setup records aren't included, so Uninstall only works in the browser that ran setup. It never includes API keys or other secrets. Importing merges records, keeping entries the second computer already has, and asks before applying settings.

<br clear="right">

---

## Privacy and security

- **Your source-app password is never seen or stored.** The utility works inside your own signed-in browser tab, and the session stays in that page.
- **The ScalePad API key** is stored only in this browser profile and is sent only to `api.scalepad.com`.
- **Source apps are read-only.** Nothing in Propel, MyITProcess, Strategy Overview, Lifecycle Insights or ConnectWise CPQ is changed. The Lifecycle Insights migration writes to ScalePad CS only with your API key; the report only reads ScalePad CS, and without an API key it reads through your signed-in `lm.scalepad.com` tab, borrowing that page's session in page memory only.
- **Site access is opt-in.** Chrome asks before the utility can read each site, and you can remove access any time in `chrome://extensions`.
- **Support reports are sanitized before delivery.** Secrets, tokens, cookies, passwords and URLs are redacted. Customer or record names are excluded unless the user explicitly opts in. Reports are sent through the support relay; the Mailgun key is never stored in the extension.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Open … in this tab first" | Switch to a tab where you're signed in to that tool, then try again. |
| "Your session needs refreshing" | Reload the source app's tab (the utility often does this for you), then try again. Propel signs you in with a cookie, so this now reflects what Propel itself says rather than a stored expiry date. |
| Strategy Overview shows no data | Reload the Strategy Overview tab once. |
| A client isn't matched | Search for it in the client's row and click it, or choose **Skip — don't migrate**. Your choice is remembered. |
| "Worth a look: answers without a matching question" | The template changed since the audit was taken. The unmatched answers are listed in the assessment's notes. |
| "Assessment ...: N answer(s) are not saved" (tenant migration) | The copy was made but some answers did not land. Nothing is marked finished, so **run the migration again**: it fills in the existing copy (never a second one) and leaves it alone if it already has answers. |
| "N answer(s) left unanswered" (tenant migration) | The destination template has no question or no response with the same text. Running again won't change it: answer those questions by hand. |
| "Permissions missing: FeatureScorecardRoadmap" | The ScalePad client has no ScalePad CS or Lifecycle Manager licence, and ScalePad refuses roadmap items on unlicensed clients. Assign a licence in ScalePad, then retry. Step 2 flags these clients before you run. |
| "Blocked by ScalePad's API firewall" | Some text looks like database code (for example a quote followed by ; or --, or sleep(…)). The utility leaves out just those lines and retries; the run summary names what was left out. The full text stays in the source. |
| Something failed | Open **Migration issues** and read the reason. Fix it, then clear your client selection and click **Retry N Clients** at the bottom. Only the problem items are redone. |
| Load clients finds no clients (Lifecycle Insights) | The list comes from Lifecycle Insights' own client mapping, not the API key. In Lifecycle Insights, open **Migrate Data to Lifecycle Manager**, connect each client to its ScalePad CS client, then click **Reload clients**. If it still fails, use **Help › Report a problem**: the report now includes the Load clients result. |
| Tenant migration: meetings show Overdue / no attendees | Completed meetings are re-checked after creation and retried once; contacts are matched by email against the destination client and added one by one. Anything that can't be matched is listed by email in the run's warnings. |
| Tenant migration: meetings lost their linked notes or initiatives | Run the client again with Meetings (and Notes, Initiatives, Goals) ticked. Every copied meeting, including ones from earlier runs, gets the links its destination copy is missing; a meeting note that wasn't copied is copied then. Anything still unlinked is named in the warnings. |
| Tenant migration: duplicate agreements | Settings › Client data › **Skip PSA-synced agreements** (on by default) skips every synced agreement, and a same-name guard never duplicates an agreement already on the destination client. |
| Tenant migration: budget lines say "No product" | Each line's product is re-applied by SKU from the destination catalog. SKUs missing there are listed in the warnings. |
| Tenant migration: many clients to set to Don't migrate | Use **Don't migrate** / **Match by name** above the client list; they apply to the clients currently shown (respecting search and tabs). |
| Ready to migrate shows no clients | That filter only shows clients whose roadmap has been counted. Click **Count roadmap items** first. |
| I want to undo a test run | Use **Client clean up** on that client. |

---

## For developers

### Progress and loading feedback

Every long operation reports to the one bar under the header, so every app looks and behaves the same:

- `startJob(id, { title, read, openDetails, isOpen })` is for runs. `read()` returns `{ running, done, total, status, tone }`.
- `startLoad(id, { title, total })` is for loads and short actions. Call `load.progress(done, label)` as steps finish, then `load.finish(text)`, `load.warn(text)` or `load.fail(text)`. A load clears itself shortly after it succeeds. A failed or partial one stays, with **Report a problem**, and its result goes into the diagnostic log.
- `sendTracked(id, title, label, message)` wraps one background request in a load.
- Background workers report finer progress with `emitProgress(jobId, text, done, total)`. The panel reads it with `jobProgress(id)` inside a job's `read()`. ControlMap tenant migration and workstream sync use this.

New screens should use these rather than their own `loading` text or inline progress bar.

### Screen style: the ScalePad CS tenant migration is the reference

Every app in the panel should read as the same app. The tenant migration (`renderTenantMigration` in `sidepanel.js`) is the reference implementation; copy its vocabulary rather than inventing one.

**A main screen is flat.** Sections sit on the page background, each introduced by a `.list-head`. Do not wrap a list, a picker or a settings block in `.card` — `.card` is for a standalone form, such as pasting an API key, and nothing else. A screen built from stacked cards is the single thing that made the Lifecycle Insights app look unlike the rest.

| Need | Use | Not |
| --- | --- | --- |
| Section heading, with a count or link on the right | `.list-head` holding `<h2>` + `<span>`/`.link-btn` | `.card-title` |
| Rows that belong together | `.nav-list` or `.pick-list` (one surface, hairline dividers) | a `.card` per row, or a scrolling inner box |
| Row that opens a sub-screen | `navRow({ iconName, title, sub, subTone, onClick })` | a button with ad-hoc markup |
| Row you tick, with a destination | `.pick-row` > `.pick-check` + `.pick-main` | a row with an inline `<select>` |
| Source → destination in one row | `<strong class="pair">` + `.pair-arrow` | `name → name` in one text node |
| Filter across a list | `.seg.seg-3.seg-accent`, each button ending in `<b>count</b>` | bespoke chips |
| On/off set, such as data types | `.chip-grid` + `.toggle-chip` | `.type-grid`, `.chip-toggle` |
| Grouped block inside a sub-screen | `.settings-group` (its own 15px `<h2>`) | `.card` |
| Explanatory line under a control | `.field-help` | `.muted small` |
| Line under a screen title | `.screen-sub` | a paragraph in a card |
| The screen's primary action | `setActionBar({ info, actions })` | an inline `.btn-block` at the end of the page |
| Sub-screen header | `.back-link` + `h1.screen-title` | `.back-btn` + `.detail-head` |

**Long lists page, they do not scroll inside a box.** Render 40 rows, then a `.list-more` button; filter with `searchBox(value, placeholder, onInput, key)`.

**A nav row's `sub` is one line** and is clipped with an ellipsis. Keep it to a few words — put the detail on the screen it opens.

**Matching, wherever one record is paired with another**, follows the tenant migration exactly: an explicit choice wins; otherwise one unique name match, using `window.Propel.normName`; a name matching two candidates is left unmatched rather than guessed; and the sub-line says which it was ("Set by you" / "Matched by name" / "Not migrated" / "Choose destination"). Bulk actions over whatever the filter shows go in a second `.list-head` reading "Set desired action for the N … shown:".


```text
extension/
├── manifest.json               Chrome extension manifest (MV3)
├── relay/                      Cloudflare Worker sources for external relays
├── icons/                      Extension and brand icons
└── src/
    ├── sidepanel.html|css|js   Side panel: sources, shared migration engine, utilities
    ├── diagnostics.js          Sanitized session capture, report preview and local backup
    ├── sources.js              Source and utility catalogue (add new sources here)
    ├── propel.js               Propel adapter and shared mapping/planning helpers
    ├── myitp.js                MyITProcess adapter
    ├── so.js                   Strategy Overview adapter
    ├── so-auth-hook.js         Strategy Overview session hook (page world)
    ├── lci.js                  Lifecycle Insights and ScalePad CS page readers, comparison engine, CSV
    ├── lci-report.js           Lifecycle Insights comparison report (panel UI)
    ├── lci-migrate.js          Lifecycle Insights migration (panel UI)
    ├── lci-migrate-bg.js       Lifecycle Insights migration writer (background, API key)
    ├── cpq-lib.js              ConnectWise CPQ reader, mapping and Quoter/ScalePad CS loaders (generated by tools/port-cpq.mjs)
    ├── cpq-panel.js            ConnectWise CPQ migration (panel UI, dry run)
    ├── cpq.js                  ConnectWise CPQ migration writer (background, API key, ledger)
    ├── lm-auth-hook.js         ScalePad CS web app session hook (page world)
    ├── background.js           ScalePad API calls, migration writes, ledgers, utilities
    └── sidepanel-context.js    Active-page context capture
docs/images/                    Screenshots used in this README
tools/port-cpq.mjs              Rebuilds cpq-lib.js from a clone of the CPQ migrator repo
```

**How sources plug in:** each source adapter runs inside the signed-in tab, reads that app's own data API, and returns records in one shared shape. Template creation, client matching, filters, the migration ledger, outcome summaries and the issues centre are shared by every source.

**Quick checks**

```bash
node --check extension/src/background.js
node --check extension/src/sidepanel.js
node --check extension/src/propel.js
node --check extension/src/myitp.js
node --check extension/src/so.js
node --check extension/src/lci.js
node --check extension/src/lci-report.js
node --check extension/src/cpq-lib.js
node --check extension/src/cpq-panel.js
node --check extension/src/cpq.js
```
