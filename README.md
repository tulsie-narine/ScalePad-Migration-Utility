<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="extension/icons/scalepad-logo-white.svg">
    <img src="extension/icons/scalepad-logo.svg" alt="ScalePad" width="260">
  </picture>
</p>

<h1 align="center">ScalePad Migration Utility</h1>

<p align="center">
  A Chrome side panel that moves your data from other platforms into ScalePad, with no exports and no spreadsheets.
</p>

<p align="center">
  <img src="docs/images/home.png" alt="The Migration Utility side panel" width="320">
</p>

---

## Contents

- [What it does](#what-it-does)
- [Download and install](#download-and-install)
- [First-time setup](#first-time-setup)
- [How every migration works](#how-every-migration-works)
- [How-to guides by source](#how-to-guides-by-source)
  - [Propel Your MSP](#propel-your-msp)
  - [MyITProcess](#myitprocess)
  - [Strategy Overview](#strategy-overview)
  - [Vanta → ControlMap](#vanta--controlmap)
  - [Drata → ControlMap](#drata--controlmap)
  - [Coming soon: vCIO Toolbox and ConnectWise CPQ](#coming-soon)
- [ScalePad utilities](#scalepad-utilities)
- [Checking results and fixing issues](#checking-results-and-fixing-issues)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [For developers](#for-developers)

---

## What it does

The Migration Utility lives in Chrome's side panel. You sign in to the tool you use today, open the panel, and it copies your templates, assessments and roadmaps into ScalePad.

| Migrate from | Moves into | What comes across | Status |
| --- | --- | --- | --- |
| **Propel Your MSP** | ScalePad CS | Questionnaires, project templates, audits, roadmaps | ✅ Available |
| **MyITProcess** | ScalePad CS | Review templates, Alignment reviews, Strategy recommendations | ✅ Available |
| **Strategy Overview** | ScalePad CS | Strategy templates, report assessments, IT Plan, Initiatives | ✅ Available |
| **vCIO Toolbox** | ScalePad CS | Planning and client strategy | 🕒 Coming soon |
| **ConnectWise CPQ** | Quoter | Quote templates | 🕒 Coming soon |
| **Vanta** | ControlMap | Controls, evidence and files, policies, risks, vendors | 🧪 In progress |
| **Drata** | ControlMap | Controls with readiness, policies with text, evidence and files, risks, vendors | 🧪 In progress |

It also includes five **ScalePad utilities**: Tenant migration, Client clean up, Template response types, ControlMap tenant migration and ControlMap workstream sync.

**Why it's different**

- **Nothing to export.** It reads your data through the app you're already signed in to, right in the browser.
- **Safe to run again.** It remembers what it already moved, so a second run fixes gaps instead of creating duplicates.
- **Clear results.** Every run ends with a plain-language summary of what moved and what needs a look.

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

Open **Settings** (the gear at the bottom of the side rail).

1. **Connect ScalePad CS.** Paste your ScalePad API key and click **Save & Test**. A green tick confirms the connection.
   - Don't have a key? An account admin can create one in ScalePad. It needs read and write access to Lifecycle Manager (ScalePad CS).
   - The key is stored only in this browser and is sent only to `api.scalepad.com`.
2. **Choose the default assigned user.** Each migrated item keeps its owner: the person who owns, created or evaluated it in the source is matched to a ScalePad user by email, then by name. This user is used only when there is no match.
3. **Allow source access.** The first time you open a source, Chrome asks before the utility can read that site. Nothing in the source app is ever changed.
4. **Arrange the sources (optional).** On the home screen, click **Reorder** next to *Migrate from*, then drag the sources or use the arrows. The order is saved in this browser, applies to the side rail too, and is included in backups. **Reset** restores the default order.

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

1. Click **Load** to read your clients and ScalePad CS clients. They're **matched automatically** by name, or by ConnectWise ID for Propel.
2. For any client marked **Needs match**, type in its **Search ScalePad CS clients…** box and click the right one, or choose **Skip — don't migrate**. Use **Change** to correct an automatic match.
3. Use **Filters** to narrow the list:
   - **Ready to migrate:** active clients assessed in the last 12 months that have a roadmap.
   - **Last audit / review:** any time, the last 3, 6 or 12 months, or never.
   - **Roadmap:** has items or empty. Click **Count roadmap items** for exact counts.
   - **Strategic Advisor:** show only one vCIO's clients.
   - **Include incomplete** audits or reviews. These come across with the answers so far and stay open in ScalePad CS.
4. Tick **Assessments** and/or **Roadmap** for each client (or **Select all**).
5. Click **Dry run** first if you want to see what would happen. It makes the same reads as a real run but writes nothing, then shows per client how many items would be **created**, **updated** or **skipped** as already migrated, along with any templates that would be created and any client with no match or no audits in range. Export it as CSV to check before committing. Your selection is kept, so **Migrate** follows straight on.
6. Click **Migrate**.

<br clear="right">

**What comes across**

| From your current tool | Becomes in ScalePad CS |
| --- | --- |
| Audit, review or report | An **assessment** with every answer, comments as internal notes, and a summary of who did it and when |
| Roadmap project, recommendation or plan item | An **initiative** with status, priority, budget, recurring costs and schedule |
| A finding linked to roadmap work | The assessment question **linked** to that initiative |
| Strategic Advisor / vCIO | The initiative **owner**, when a matching ScalePad user exists (otherwise the evaluating user from Settings) |

---

## How-to guides by source

<a id="propel-your-msp"></a>
### Propel Your MSP

1. Sign in to Propel at `app.propelyourmsp.com` in the current tab.
2. Open the utility and click **Propel Your MSP**. Allow access when Chrome asks.
3. **Step 1:** the Questionnaires tab lists your Production questionnaires first. Tick and create. The Project templates tab turns project templates into **initiative templates**, including costs, recurring agreements and business value.
4. **Step 2:** load companies, match them, filter and migrate.

**Good to know**

- Pass / Fail / N/A answers map to Satisfactory / At risk / Not applicable.
- Question weights follow Propel's points.
- Choose the audit range per client: latest per questionnaire, the last 1 to 12 months, or all.
- A failed question linked to a Propel project is linked to the migrated initiative.

<a id="myitprocess"></a>
### MyITProcess

<img src="docs/images/source-myitprocess.png" alt="MyITProcess" width="300" align="right">

1. Sign in to MyITProcess at `new.live.myitprocess.com`. Any page works.
2. Open the utility and click **MyITProcess**.
3. **Step 1:** your **review templates** are found automatically (a template is the set of standards sections a review uses). Tick and create.
4. **Step 2:** load clients, match, filter and migrate. Reviews become assessments; Strategy **recommendations** become initiatives.

**Answer mapping**

| MyITProcess vCIO rating | ScalePad CS answer |
| --- | --- |
| Aligned | Satisfactory |
| Marginal | Needs attention |
| Vulnerable | At risk |
| N/A | Not applicable |

When a question has no vCIO rating, the engineer's Yes / No / N/A is used. Engineer and vCIO comments are kept as internal notes.

<br clear="right">

<a id="strategy-overview"></a>
### Strategy Overview

1. Sign in to Strategy Overview at `app.us.strategyoverview.com`.
2. Open the utility, click **Strategy Overview** and allow access. Then **reload the Strategy Overview tab once** so the utility can see your session.
3. **Step 1:** your **strategy templates** are built from the newest report that uses each one. Health weights carry across.
4. **Step 2:** load companies, match and migrate. Each report becomes an assessment. The roadmap includes the latest report's **IT Plan** items and your **Initiatives**.

**Grade mapping**

| Strategy Overview grade | ScalePad CS answer |
| --- | --- |
| Healthy | Satisfactory |
| Warning | Needs attention |
| Danger | At risk |
| Not Applicable | Not applicable |
| In Progress | Satisfactory when green, otherwise Needs attention |
| Question / Hidden | Left unanswered |

IT Plan items are scheduled from their dates, budget month, or Year › Quarter position. Placeholder years like "202X" stay unscheduled.

### Vanta → ControlMap

**In progress:** built from Vanta's API documentation and not yet run against a live Vanta account. Always use **Dry run** first.

Unlike the other sources, Vanta is read through its API rather than its web pages, into one ControlMap client.

1. **Create a Vanta app.** In Vanta, open **Settings → Developer Console** (you need to be a Vanta admin). Create an application for this migration only, with the read-only scope `vanta-api.all:read`.
2. **Connect.** On the Vanta page in the panel, choose the region, paste the client ID and secret, and click **Connect Vanta**. Chrome asks for access to `api.vanta.com`. The secret is kept in memory for this browser session only. Vanta allows one active login per app, so don't reuse an app another tool depends on, and delete it in Vanta when you're done.
3. **Choose.** Pick the ControlMap client, the Vanta frameworks, and what to bring: controls, policies, evidence & files, risks, vendors. New controls need a control set and family, which must already exist in ControlMap.
4. **Check readiness, Dry run, then Migrate.** Vanta allows about 50 requests a minute, so a large account takes several minutes.

| Vanta | Becomes in ControlMap | Notes |
|---|---|---|
| Controls (custom, plus Vanta's standard controls if you include them) | Controls linked to the framework's requirements | Matched to existing controls by code or name first. Owner by email. Type defaults to Preventive. |
| Documents and their files | Evidence, linked to its controls, with the files attached | Files up to 10 MB upload directly; larger ones use an upload link. Deleted uploads are skipped. |
| Policies | Policy outline with a link back to Vanta | Vanta's API has no policy text or approvals; new policies start In Review. |
| Risk scenarios | Risks with likelihood, impact, category and owner, linked to controls | Treatment and residual scores go into the description: ControlMap can't set them by API. |
| Vendors | Vendors with description, contact, risk level and website link | Names over 45 characters are shortened; the full name is kept in the description. |
| *(optional)* Test and document results | Estimated control status | Off by default, and labelled as an estimate. |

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
| Control readiness | Control status | On by default: ready → Implemented; some passing tests or valid evidence → Partially Implemented; otherwise Not Implemented. |
| Policies | Policies with their text (split into sections at headings), owner and linked controls | New policies start In Review; Drata's approval history stays in Drata. |
| Evidence and its artifacts | Evidence linked to its controls, with files attached and link artifacts added as links | Automated test results have no file and are skipped. |
| Risks | Risks with impact, likelihood, category and owner, linked to controls | Treatment and residual scores go into the description. Scores above 5 (larger risk matrices) go into the description too. |
| Vendors | Vendors with description, contact, risk level and website link | Names over 45 characters are shortened; the full name is kept in the description. |

Not migrated: frameworks (enable them on the ControlMap client first), personnel and compliance checks, devices, assets, monitoring test logic, audits, vendor documents.

<a id="coming-soon"></a>
### Coming soon: vCIO Toolbox and ConnectWise CPQ

<img src="docs/images/coming-soon-cpq.png" alt="ConnectWise CPQ, coming soon" width="300" align="right">

Both appear in the panel with a **Coming soon** badge.

- **vCIO Toolbox → ScalePad CS:** planning and client strategy.
- **ConnectWise CPQ → Quoter:** your CPQ **quote templates** moved into Quoter.

Their pages show how the migration will work. The full migration isn't built yet.

<br clear="right">

---

## ScalePad utilities

<img src="docs/images/utilities.png" alt="ScalePad utilities" width="300" align="right">

Open them from **ScalePad utilities** on the home screen, or the wrench in the side rail. They are grouped by the ScalePad product they act on, each with that product's accent colour — ScalePad CS in Atmosphere green, ControlMap in Galaxy purple.

> **Adding one:** give it a `product` in `extension/src/sources.js` matching an id in `SCALEPAD_PRODUCTS`, and it appears under that heading with the right accent. Products with no utilities draw no heading, and anything untagged falls under **Other**.

### Tenant migration

Copies a ScalePad tenant's setup and client data into another tenant.

| Copied | What comes with it |
|---|---|
| **Account setup** (once per run) | Tags, custom initiative statuses and labels, goal outcomes, meeting types, and your own meeting, task, initiative, goal, roadmap, agreement and deliverable templates. Anything that already exists with the same name is reused. |
| **Client data** | Initiatives (budget, schedule, status, owner), goals, notes, assessments, meetings (attendees, completion), tasks (assignees, completion, pin), manual agreements and their line items, deliverables rebuilt from their template, client tags |
| **Links** | Goal → initiative; meeting → initiative, goal and note; task → initiative, goal and meeting; initiative tags, external links, files and linked assessment findings |

Not copied: clients, contacts, users, hardware, PSA-synced agreements, tickets and quotes. These come from each tenant's own integrations, and the utility matches against them instead.

1. Paste the **source tenant's API key**. It's kept only for this browser session.
2. Choose the account setup and client data to copy, then pick each source client and its destination client.
3. Check the user matching. Owners, assignees, creators and evaluators are matched by email, then by name; the **default assigned user** covers anyone without a match.
4. Run. Items already copied are remembered and skipped next time.

<br clear="right">

### Client clean up

<img src="docs/images/client-cleanup.png" alt="Client clean up" width="300" align="right">

Removes data you no longer want. Handy after a test migration.

- **Client data:** choose record types (action items, notes, assessments, initiatives and more) and clients, then **Preview Counts** to see exactly what would be removed.
- **Templates & tags:** remove your own assessment, initiative, roadmap, goal, task, deliverable or agreement templates and tags. ScalePad's built-in templates are never listed.
- ⚠️ **Deletion is permanent.** You must tick the acknowledgement and type `DELETE` to confirm.

<br clear="right">

### Send to Account Manager (PSA ticket → ScalePad CS task)

Sets up a button in your PSA. A technician clicks **Send to Account Manager** on a ticket, writes a note and picks a role, and the ticket becomes a ScalePad CS task on the **matching client**, assigned to the person in that role on the client's account team. The client is matched by name every time (the ticket's PSA client → the ScalePad CS client with the same name), so each task lands on the right client; nothing is tied to one fixed client.

**Halo PSA** (available). Everything runs inside Halo.

1. In Halo, create an API application: **Configuration › Integrations › Halo API › View Applications › New**, authentication **Client ID and Secret (Services)**, an admin agent, permission **all**.
2. In the utility, pick **Halo PSA**, enter your Halo address and the client ID and secret, and click **Connect Halo** (kept for this browser session only).
3. Check **Readiness**: how many Halo clients match a ScalePad CS client by name, names that differ only in capitals or spacing (rename one side so they pair), what's already set up in Halo (reused, never duplicated), the roles for the dropdown (your ScalePad CS account-team roles, spelled exactly), and which ticket types and workflows get the button.
4. **Preview**, then **Set up**. The utility creates the role field, adds it to the chosen ticket types, creates the button and allows it on the chosen workflows, adds the ScalePad API integration (with the key from Settings) and its three methods, the runbook, and the trigger that starts the runbook when the button is used. Ticket types and workflows are saved before they're changed.
5. Test on one ticket, then check the runbook's **Log** in Halo and the client's **Tasks** in ScalePad CS. If the log shows a 401 at the client lookup, paste the ScalePad API key into the ScalePad API integration in Halo once.
6. **Uninstall** removes everything the utility created, and takes the field and button back off the ticket types and workflows it changed.

**Autotask PSA** (available). Autotask can't call ScalePad itself, so the utility deploys a small Cloudflare Worker to your Cloudflare account that receives the ticket webhook and creates the task.

1. In Autotask, create a security level from **API User (system)** with **Can create webhooks** allowed, then an **API user** on it (Admin › Resources › New › New API User). Generate the key and secret, and set the tracking identifier to **Custom (Internal Integration)**.
2. In Cloudflare, create an API token from the **Edit Cloudflare Workers** template (My Profile › API Tokens), and note your account ID.
3. In the utility, pick **Autotask PSA**, enter the API username, secret, tracking identifier, your Autotask web address, the Cloudflare account ID and token, and a Worker name, then **Connect** (kept for this browser session only).
4. Check **Readiness**: how many Autotask companies match a ScalePad CS client by name, which fields already exist (reused; Autotask can't delete fields), the roles for the dropdown, and whether the Worker already exists.
5. **Preview**, then **Set up**. The utility creates the ticket fields **Send to ScalePad CS**, **Assign ScalePad CS task to** and **Note for Account Manager** (or adds missing roles to the existing ones), deploys the Worker with its settings, checks it can reach Autotask and ScalePad, and registers the signed ticket webhook.
6. In Autotask, show the three fields on each ticket category that should have them. Then set **Send to ScalePad CS** to **Send** on a ticket and save: the Worker creates the task, clears the field and adds an internal note to the ticket saying which task it made.
7. **Uninstall** deletes the webhook and the Worker and switches off the fields the utility created.

The ScalePad API key in Settings must belong to the ScalePad account that holds these clients. **ConnectWise PSA** is coming next.

### Template response types

Adds a response type (for example **Needs attention**) to an assessment template that is already in use, without rebuilding it.

The template is read from ScalePad CS and written back with its own content: every category, question and response keeps its identifier, so remediation tips, scoring instructions, default comments, weights, scope, tags and custom wording are unchanged, and answers already recorded against each response stay attached to it. Only the new response is added, and only to questions that don't already have it.

1. Pick the template. The panel shows its size and the responses already in use.
2. **Download a backup** of the template as JSON.
3. Pick the **response to add** from the list, and write a description plus optional default comments.
4. **Preview** to see how many questions would change, then **Add response type**.

> **Responses are a fixed set, not free text.** ScalePad defines the available responses per label type, and a template can only use responses from its own type. The **Multi Response** set is Satisfactory, Needs Attention, At Risk, Acceptable Risk, Unknown and Not Applicable; **Yes/No/Partial** and **Yes/No** templates have their own. The picker shows the set your template uses and greys out the ones it already has, so a template using four of the six Multi Response labels can add the remaining two and no others. You can word the response however you like in the description — the label itself is ScalePad's.

Run it again any time: questions that already have the response are left alone.

### ControlMap tenant migration

Copies a client's compliance content from one ControlMap tenant into another. Paste the source tenant's API key, pair a source client with a destination client, pick what to copy, and run.

**Copied today:** controls, policies, procedures, governance and assessment answers.

1. Paste the **source tenant API key**. It is kept for this browser session only; the destination is the tenant whose key is in Settings.
2. Pair the **source client** with the **destination client**. Every ControlMap record belongs to a client, so a run copies one client into one.
3. **Check readiness.** This reads both tenants and reports what the destination is missing. It writes nothing.
4. **Dry run**, then **Migrate**.

> **Read the readiness check before you run.** Several things a ControlMap record refers to cannot be created through the API: frameworks, users, control sets and families, risk categories, departments, teams and tags. A control naming a control set the destination doesn't have is skipped, and owners that don't exist there are left unset. Create those in the destination first.

**What stays behind:** policy and procedure version history, publish state and approval history — everything arrives as a fresh unpublished version in review. Policy `source` and `frequency` cannot be set, so document- and link-based policies become HTML ones.

Re-running is safe for these types: each record carries its source code, and the tool looks the code up in the destination and updates that record instead of creating a second one.

**Not in this release:** risks, action items, evidence and vendors. They can be migrated, but with field losses (risk treatment and target scores, action-item effort) and, for action items and evidence, no settable code — so re-runs would have to match on name.

### ControlMap workstream sync

<img src="docs/images/controlmap-sync.png" alt="ControlMap workstream sync" width="300" align="right">

Turns ControlMap **risks** and **action items** into ScalePad CS initiatives, so security work sits on the client's roadmap.

1. Pick a ControlMap client. Clients with severe and high risks are listed first.
2. Confirm the matching ScalePad CS client (usually matched automatically).
3. Choose a schedule for items without dates (3, 6 or 12 months out), select items and sync.
4. Run it again any time. Changed items are updated, and nothing is duplicated.

<br clear="right">

---

## Checking results and fixing issues

<img src="docs/images/run-summary.png" alt="Run summary" width="300" align="right">

When a run finishes you'll see a **summary card**:

- ✅ **Migrated:** counts of initiatives and assessments created.
- **Worth a look:** things to check, such as answers with no matching question.
- **Handled automatically:** small adjustments the tool made for you, such as shortening very long text or moving very old dates into range.
- **Failed:** anything that couldn't be written, with the reason.

Every item is also collected in the **Migration issues** centre (the clipboard icon at the top). Click an item to jump straight back to where it happened.

**Re-running is safe.** Run the same client again and the utility skips what's already there and only repairs what had problems.

**Running from more than one computer.** The record of what's been migrated is kept in the browser you ran it from. Starting a run on a second computer, in another Chrome profile, or after reinstalling the extension doesn't duplicate anything: before creating an assessment or initiative, the utility checks ScalePad CS for a copy an earlier run already made and updates that instead. The run summary says when this happens. To skip the check (and the time it takes), and to bring your settings along, open **Settings › Backup**: **Export backup** on the first computer and **Import backup** on the second. The backup holds every migration record (Propel, MyITProcess, Strategy Overview, Vanta, Drata and the tenant migrations) plus your default assigned user, source order and saved client matches. It never includes API keys or other secrets. Importing merges records, keeping entries the second computer already has, and asks before applying settings.

<br clear="right">

---

## Privacy and security

- **Your source-app password is never seen or stored.** The utility works inside your own signed-in browser tab, and the session stays in that page.
- **The ScalePad API key** is stored only in this browser profile and is sent only to `api.scalepad.com`.
- **Source apps are read-only.** Nothing in Propel, MyITProcess or Strategy Overview is changed.
- **Site access is opt-in.** Chrome asks before the utility can read each site, and you can remove access any time in `chrome://extensions`.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Open … in this tab first" | Switch to a tab where you're signed in to that tool, then try again. |
| "Your session needs refreshing" | Reload the source app's tab (the utility often does this for you), then try again. Propel signs you in with a cookie, so this now reflects what Propel itself says rather than a stored expiry date. |
| Strategy Overview shows no data | Reload the Strategy Overview tab once after allowing access. |
| A client isn't matched | Search for it in the client's row and click it, or choose **Skip — don't migrate**. Your choice is remembered. |
| "Worth a look: answers without a matching question" | The template changed since the audit was taken. The unmatched answers are listed in the assessment's notes. |
| Something failed | Open **Migration issues** and read the reason. Fix it, then click **Retry Clients** in the run summary. Only the problem items are redone. |
| I want to undo a test run | Use **Client clean up** on that client. |

---

## For developers

```text
extension/
├── manifest.json               Chrome extension manifest (MV3)
├── icons/                      Extension and brand icons
└── src/
    ├── sidepanel.html|css|js   Side panel: sources, shared migration engine, utilities
    ├── sources.js              Source and utility catalogue (add new sources here)
    ├── propel.js               Propel adapter and shared mapping/planning helpers
    ├── myitp.js                MyITProcess adapter
    ├── so.js                   Strategy Overview adapter
    ├── so-auth-hook.js         Strategy Overview session hook (page world)
    ├── background.js           ScalePad API calls, migration writes, ledgers, utilities
    └── sidepanel-context.js    Active-page context capture
docs/images/                    Screenshots used in this README
```

**How sources plug in:** each source adapter runs inside the signed-in tab, reads that app's own data API, and returns records in one shared shape. Template creation, client matching, filters, the migration ledger, outcome summaries and the issues centre are shared by every source.

**Quick checks**

```bash
node --check extension/src/background.js
node --check extension/src/sidepanel.js
node --check extension/src/propel.js
node --check extension/src/myitp.js
node --check extension/src/so.js
```
