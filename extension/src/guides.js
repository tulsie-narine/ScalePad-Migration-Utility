// In-app guides: setup steps, what to expect, warnings and troubleshooting for each tool.
// Content only; sidepanel.js renders it (inline step cards + the Help drawer).
//
// Guide shape:
//   { title, where, minutes, intro,
//     steps: [{ t, path: ['Menu', 'Sub'], body, values: [[label, value, 'copy']], tip, warn, img: { src, alt } }],
//   A value gets a copy button only when marked 'copy' (text the user types in, such as a name).
//   Settings to pick or tick are shown plain.
//     expect: ['…'], warn: ['…'], trouble: [['Symptom', 'Fix']], mapping: { title, rows: [[from, to]] } }
// A guide with no steps renders as an article (intro + the other sections).
// Images live in extension/guides/ and are optional.

const GUIDES = {
  'sam-how': {
    title: 'How Send to Account Manager works',
    where: 'Overview',
    intro: 'A technician sends a PSA ticket to the client’s account team. The ticket becomes a ScalePad CS task on the matching client, assigned to the person in the chosen role.',
    expect: [
      'The client is matched by name on every ticket: the PSA client or company → the ScalePad CS client with the same name. Halo needs the exact name; Autotask and ConnectWise try the exact name, then ignore capitals. Each task lands on its own client.',
      'The task carries the technician’s note, the ticket number and client, and a link back to the ticket. In Autotask and ConnectWise the title is the note’s first line; in Halo it’s the whole note.',
      'In Autotask and ConnectWise, a ticket sent with no role picked goes to the Account Manager.',
      'If nobody holds the chosen role on that client’s account team, the task is still created, unassigned.',
      'The ScalePad API key in Settings is the one the PSA uses, so it must belong to the ScalePad account that holds these clients.',
    ],
    warn: [
      'Names must match. Readiness shows which PSA clients have no ScalePad CS client of the same name; for Halo it also lists near-misses that differ only in capitals or spacing. Rename one side so they pair.',
      'Uninstall works only in the browser that ran setup, and removes what that browser created. Anything that existed before (a dropdown, an integration, a button) is reused and left in place, including roles added to an existing dropdown.',
    ],
  },

  'halo-connect': {
    title: 'Create a Halo API application',
    where: 'In Halo',
    minutes: 3,
    intro: 'The utility needs an API application to build the button, field, integration and runbook in Halo.',
    steps: [
      { t: 'Open API applications', path: ['Configuration', 'Integrations', 'Halo API', 'View Applications'], body: 'Click New.' },
      { t: 'Set how it signs in', values: [['Authentication method', 'Client ID and Secret (Services)'], ['Login type', 'Agent'], ['Agent to log in as', 'An admin agent'], ['Permissions', 'all']], tip: 'Name it after its job, for example “ScalePad Send to Account Manager”, so nobody deletes it by mistake.' },
      { t: 'Copy the credentials', body: 'Save, then copy the Client ID and Client Secret and paste them below with your Halo address.', warn: 'Halo shows the secret once. If you lose it, generate a new one on the same application.' },
    ],
    warn: ['The connection is kept in memory for this browser session only and never saved to disk.'],
  },

  'halo-test': {
    title: 'Test it on one ticket',
    where: 'In Halo and ScalePad CS',
    minutes: 2,
    steps: [
      { t: 'Open a matching ticket', body: 'Pick a ticket for a client that exists in both Halo and ScalePad CS, on one of the ticket types you chose.' },
      { t: 'Send it', body: 'Click Send to Account Manager, write a short note, pick a role and save.' },
      { t: 'Check the runbook log', path: ['Configuration', 'Integrations', 'Custom Integrations', 'Integration Runbooks', 'Send to Account Manager - ScalePad CS Task', 'Log'], body: 'The newest run should end in Success.' },
      { t: 'Check the task in ScalePad CS', body: 'Open that client’s Tasks. The task carries the note, the ticket number and a link back, assigned to the person in that role.' },
    ],
    trouble: [
      ['The log shows 401 at the client lookup', 'Halo didn’t keep the ScalePad API key. Open the ScalePad API integration in Halo and paste the key as the Value next to x-api-key.'],
      ['The log says no client matched', 'The Halo client name differs from the ScalePad CS client name. Rename one side, then send again.'],
      ['The task is unassigned', 'Nobody holds that role on the client’s account team in ScalePad CS.'],
      ['The integration’s Test button refuses to run', 'Another integration uses the same output variable names. Real runs aren’t affected; test from a ticket instead.'],
    ],
  },

  'at-before': {
    title: 'Before you start',
    where: 'In Autotask and Cloudflare',
    minutes: 8,
    intro: 'Autotask can’t call ScalePad itself, so a small Cloudflare Worker relays each ticket. You need an Autotask API user that may create webhooks, and a Cloudflare token to deploy the Worker.',
    steps: [
      { t: 'Create a security level that allows webhooks', path: ['Admin', 'Account Settings & Users', 'Resources/Users (HR)', 'Security Levels'], body: 'Copy the built-in “API User (system) (API-only)” level.', values: [['Name', 'ScalePad CS API User (webhooks)', 'copy'], ['Webhooks', 'Can create Webhooks (maximum 5)']] },
      { t: 'Create the API user', path: ['Admin', 'Resources (Users)', 'New', 'New API User'], body: 'Click Generate Key and Generate Secret, and add every line of business whose tickets should use the button.', values: [['Security level', 'ScalePad CS API User (webhooks)'], ['API Tracking Identifier', 'Custom (Internal Integration)']], tip: 'Autotask opens this form in a pop-up window. Copy the username, secret and tracking identifier before you click Save & Close.', warn: 'Don’t generate a new secret on an API user another Worker already uses: that Worker stops working until it gets the new secret.' },
      { t: 'Create a Cloudflare API token', path: ['Cloudflare', 'My Profile', 'API Tokens', 'Create Token'], body: 'Use the template and scope it to your account. Copy the token (shown once) and your Account ID (in the dashboard address, after dash.cloudflare.com/).', values: [['Template', 'Edit Cloudflare Workers'], ['Account Resources', 'Include › your account']], tip: 'The token is only used while you set up, check or uninstall. The Worker keeps its own settings, so a short expiry is fine.' },
    ],
    warn: ['Everything you enter is kept in memory for this browser session only and never saved to disk.'],
  },

  'at-finish': {
    title: 'Finish in Autotask, then test',
    where: 'In Autotask and ScalePad CS',
    minutes: 5,
    steps: [
      { t: 'Show the fields on your ticket categories', path: ['Admin', 'Features & Settings', 'Service Desk (Tickets)', 'Ticket Categories'], body: 'For each category that should use the button: Edit › Details › Sections & Fields, make these three fields visible, then Save & Close.', values: [['Field', 'Assign ScalePad CS task to'], ['Field', 'Note for Account Manager'], ['Field', 'Send to ScalePad CS']] },
      { t: 'Send a test ticket', body: 'Open a ticket for a company that exists in both systems. Pick a role, write a note, set Send to ScalePad CS to Send, and save.' },
      { t: 'Watch the ticket', body: 'Within about a minute an Internal Only note “Sent to ScalePad CS” names the task, and the Send and note fields are cleared.' },
      { t: 'Check the task in ScalePad CS', body: 'Open the client’s Tasks. Run Health check here if nothing happened.' },
    ],
    trouble: [
      ['Nothing happens after saving', 'Run Health check. Then confirm the API user’s security level allows webhooks and that the field on the ticket says exactly “Send”.'],
      ['The note says no ScalePad CS client is named …', 'The Autotask company name differs from the ScalePad CS client name. Rename one side, then send again.'],
      ['Two tasks for one send', 'Another webhook (an older setup) also listens to the Send field. Deactivate one of them in Admin › Extensions & Integrations › Webhooks.'],
      ['The task is unassigned', 'Nobody holds that role on the client’s account team in ScalePad CS.'],
    ],
  },

  'cw-before': {
    title: 'Before you start',
    where: 'In ConnectWise and Cloudflare',
    minutes: 10,
    intro: 'ConnectWise can’t call ScalePad itself, so a small Cloudflare Worker relays each ticket. You need a ConnectWise API member with its keys, a developer Client ID, and a Cloudflare token to deploy the Worker.',
    steps: [
      { t: 'Create the API member', path: ['System', 'Members', 'API Members', '+'], body: 'Its security role must read and edit Service Tickets, read Companies, add and edit System › API Callbacks, and read Setup Tables custom fields.', values: [['Member ID', 'ScalePadCSTask', 'copy'], ['Member Name', 'ScalePad CS Task Worker']], tip: 'The member name appears on the notes the Worker writes back to tickets.' },
      { t: 'Create its API key', path: ['API member', 'API Keys', '+'], body: 'Give it a description such as ScalePad CS Worker and save. Copy the public and private keys.', warn: 'ConnectWise shows the private key only once. If you lose it, delete the key and create a new one.' },
      { t: 'Get a Client ID', path: ['developer.connectwise.com', 'ClientID', 'Create New Integration'], body: 'Register (free; ConnectWise approves new accounts, which can take a day or two), then create a Private integration for the Manage product and copy the GUID.', values: [['Integration Name', 'ScalePad CS Task Worker'], ['Integration Type', 'Private']], warn: 'Use your own Client ID, never one that belongs to another company or product.' },
      { t: 'Create a Cloudflare API token', path: ['Cloudflare', 'My Profile', 'API Tokens', 'Create Token'], body: 'Use the template and scope it to your account. Copy the token (shown once) and your Account ID (in the dashboard address, after dash.cloudflare.com/).', values: [['Template', 'Edit Cloudflare Workers'], ['Account Resources', 'Include › your account']], tip: 'The token is only used while you set up, check or uninstall. The Worker keeps its own settings, so a short expiry is fine.' },
    ],
    warn: ['Everything you enter is kept in memory for this browser session only and never saved to disk.', 'Company names must match: the Worker pairs each ticket’s ConnectWise company with the ScalePad CS client of the same name.'],
  },

  'cw-fields': {
    title: 'Create the three ticket fields',
    where: 'In ConnectWise',
    minutes: 4,
    intro: 'ConnectWise’s API can’t add fields to the Service Ticket screen, so create these by hand. The utility finds them on your tickets once they exist.',
    steps: [
      { t: 'Open the ticket custom fields', path: ['System', 'Setup Tables', 'Custom Fields', 'Ticket (Service Ticket screen)', '+'], body: 'Include every location, department and board that should use the button.' },
      { t: 'Assign ScalePad CS task to', values: [['Field Type', 'Text'], ['Method of Entry', 'List (Drop-down)'], ['Values', 'Your ScalePad CS account-team roles']], tip: 'ConnectWise cuts captions at 25 characters, so it saves as “Assign ScalePad CS task t”. That’s fine.' },
      { t: 'Note for Account Manager', values: [['Field Type', 'Text Area'], ['Method of Entry', 'Entry Field']] },
      { t: 'Send to ScalePad CS', values: [['Field Type', 'Checkbox'], ['Method of Entry', 'Entry Field']] },
    ],
  },

  'cw-finish': {
    title: 'Test in ConnectWise',
    where: 'In ConnectWise and ScalePad CS',
    minutes: 4,
    steps: [
      { t: 'Send a test ticket', body: 'Open a ticket for a company that exists in both systems. Pick a role, write a note, tick Send to ScalePad CS, and save.' },
      { t: 'Watch the ticket', body: 'Within about a minute an Internal note “Sent to ScalePad CS” names the task, and the box and note are cleared.' },
      { t: 'Check the task in ScalePad CS', body: 'Open the client’s Tasks. Run Health check here if nothing happened.' },
    ],
    trouble: [
      ['Nothing happens after saving', 'Run Health check. Then check System › Callbacks has the ScalePad CS callback and that the API member’s role can read tickets.'],
      ['The note says no ScalePad CS client is named …', 'The ConnectWise company name differs from the ScalePad CS client name. Rename one side, then send again.'],
      ['The ticket can’t be saved', 'The company’s status may have Disallow Saving ticked. Change the status, or untick it under Setup Tables › Company Status.'],
      ['The task is unassigned', 'Nobody holds that role on the client’s account team in ScalePad CS.'],
    ],
  },

  'vanta-connect': {
    title: 'Create a Vanta API application',
    where: 'In Vanta',
    minutes: 3,
    steps: [
      { t: 'Open the Developer Console', path: ['Settings', 'Developer Console'], body: 'You need to be a Vanta admin.' },
      { t: 'Create an application for this migration', values: [['Scope', 'vanta-api.all:read']], tip: 'Use a new application: Vanta allows one active login per application, so connecting here would sign out any other tool using it.' },
      { t: 'Copy the credentials', body: 'Paste the client ID and secret below.' },
    ],
    warn: ['Delete the application in Vanta when the migration is done.'],
  },

  'drata-connect': {
    title: 'Create a Drata API key',
    where: 'In Drata',
    minutes: 2,
    steps: [
      { t: 'Open API keys', path: ['Settings', 'API Keys'], body: 'Click Create API Key.' },
      { t: 'Choose read-only access', values: [['Access level', 'All read'], ['Expiry', 'Short, for example 7 days']], warn: 'Drata shows the key once.' },
      { t: 'Paste it below', body: 'Paste the key below and pick your region.' },
    ],
    warn: ['Revoke the key in Drata when the migration is done.'],
  },

  // ---------- getting started (Settings) ----------
  'getting-started': {
    title: 'Get started',
    where: 'In this panel',
    minutes: 3,
    intro: 'One-time setup before your first migration or utility run.',
    steps: [
      { t: 'Connect ScalePad CS', body: 'Paste your ScalePad API key below and click Save & Test. A green tick confirms the connection.', tip: 'No key yet? A ScalePad account admin can create one. It needs read and write access to ScalePad CS (Lifecycle Manager).' },
      { t: 'Choose the default assigned user', body: 'Migrated items keep their owner when a matching ScalePad user exists. This user is used only when there’s no match.' },
      { t: 'Allow source access when asked', body: 'The first time you open a source, Chrome asks before the utility can read that site. Nothing in the source app is ever changed.' },
      { t: 'Arrange the sources (optional)', path: ['Apps', 'Browse by source platform', 'Reorder'], body: 'Use the arrows to move a source. The order applies everywhere sources are listed and is saved in backups.' },
      { t: 'Show only your tools (optional)', path: ['Settings', 'Personalize'], body: 'Answer a few questions and the panel shows just the migrations and utilities you use. Show all, under any list, brings everything back for the session. The site you’re on always shows.' },
    ],
    warn: ['The API key is stored only in this browser profile and sent only to api.scalepad.com.'],
  },

  'backup': {
    title: 'Back up and move to another computer',
    where: 'Settings › Backup',
    intro: 'The record of what’s been migrated lives in the browser you ran it from. A backup carries it, and your settings, to another computer or Chrome profile.',
    expect: [
      'Export backup saves one file: every migration record (Propel, MyITProcess, Strategy Overview, Vanta, Drata, both tenant migrations, workstream sync), your default assigned user, source order and saved client matches.',
      'Import backup merges records, keeping entries this browser already has, and asks before applying settings.',
      'Propel, MyITProcess and Strategy Overview runs also check ScalePad CS for a copy an earlier run made, so they don’t duplicate without a backup. ControlMap tenant migration and workstream sync match by ControlMap code.',
    ],
    warn: [
      'ScalePad CS tenant migration, and Vanta and Drata evidence and risks, are remembered only in this browser. Import a backup before re-running them on another computer, or records are created again.',
      'Send to Account Manager setup records aren’t included, so Uninstall only works in the browser that ran setup.',
      'Backups never include API keys, Vanta or Drata credentials, or other secrets.',
    ],
  },

  // ---------- migrations from page-based sources ----------
  'migration-how': {
    title: 'How every migration works',
    where: 'Overview',
    intro: 'Every page-based source uses the same two steps: create templates, then migrate client data.',
    expect: [
      'Step 1 turns your source templates into ScalePad CS assessment templates, with categories, questions and weights. Ones already in ScalePad CS are marked and skipped.',
      'Step 2 loads your clients by itself and matches them to ScalePad CS clients by name (Propel tries the ConnectWise ID first). Fix anything marked Needs match.',
      'An audit, review or report becomes an assessment with every answer and its comments. Roadmap items become initiatives with status, priority, budget and schedule.',
      'Dry run makes the same reads but writes nothing, and shows per client what would be created, updated or skipped, plus any initiative templates it would create. Export it as CSV to check.',
      'Re-running is safe: items already migrated are skipped, so later edits in the source don’t come across. Only problem items and still-open audits are redone.',
      'If this browser has no record of a migration, an initiative with the same name on the client is updated instead of duplicated, including one someone created by hand.',
    ],
    warn: ['Long text is trimmed: titles to 200 characters, comments and summaries to 1,000, scoring instructions to 2,500. Dates older than ScalePad accepts move to the earliest quarter it allows.'],
    trouble: [
      ['“Open … in this tab first”', 'Switch to a tab where you’re signed in to that tool, then try again.'],
      ['“Your session needs refreshing”', 'Reload the source app’s tab, then try again.'],
      ['A client isn’t matched', 'Search for it in the client’s row and click it, or choose Skip. Your choice is remembered.'],
      ['“Answers without a matching question”', 'The template changed since the audit was taken. The unmatched answers are listed in the assessment’s notes.'],
      ['Something failed', 'Open Migration issues (the clipboard at the top) and read the reason. Fix it, then clear your client selection and click Retry N Clients at the bottom.'],
      ['Ready to migrate shows no clients', 'That filter only shows clients whose roadmap has been counted. Click Count roadmap items first.'],
      ['I want to undo a test run', 'Use the Client clean up utility on that client.'],
    ],
  },

  'propel-start': {
    title: 'Migrate from Propel',
    where: 'In Propel and this panel',
    minutes: 10,
    steps: [
      { t: 'Allow access and sign in', body: 'Click Allow Page Access, then Open Propel and sign in at app.propelyourmsp.com in this tab.' },
      { t: 'Create templates', body: 'Questionnaires tab: your Production questionnaires are listed first. Tick them and click Create. Project templates tab: turns Propel project templates into initiative templates, with costs, recurring agreements and business value.' },
      { t: 'Check the company matches', body: 'Companies load by themselves and match ScalePad CS clients by ConnectWise ID, then by name. Fix anything marked Needs match.' },
      { t: 'Pick what to bring', body: 'Use Filters (Ready to migrate is a good start), tick Assessments and/or Roadmap per company, and choose the audit range: latest per questionnaire, the last 1 to 12 months, or all.' },
      { t: 'Dry run, then Migrate', body: 'Check the dry run, then click Migrate.' },
    ],
    expect: [
      'Pass / Fail / N/A answers become Satisfactory / At risk / Not applicable.',
      'Question weights follow Propel’s points. Answers recorded per site merge into one; the worst wins.',
      'Tick Roadmap too: an answer tied to a Propel project is linked to that project’s migrated initiative.',
      'Critical priority becomes High. Projects are scheduled by month from their expected start; ones with no start date stay unscheduled.',
    ],
  },

  'mitp-start': {
    title: 'Migrate from MyITProcess',
    where: 'In MyITProcess and this panel',
    minutes: 10,
    steps: [
      { t: 'Sign in to MyITProcess', body: 'Open new.live.myitprocess.com in this tab. Any page works.' },
      { t: 'Create templates', body: 'Your review templates (the standards sections a review uses) are found automatically. Tick them and click Create.' },
      { t: 'Check the client matches', body: 'Clients load by themselves and match by name. Fix anything marked Needs match.' },
      { t: 'Dry run, then Migrate', body: 'Tick Assessments and/or Roadmap per client, check the dry run, then Migrate. Latest review brings only the client’s newest review; pick a month range for more.' },
    ],
    expect: [
      'Reviews become assessments, with questions weighted equally. Engineer and vCIO comments are kept as internal notes.',
      'Strategy recommendations become initiatives owned by the client’s vCIO. The budget becomes a one-time or recurring cost and the budget month sets the schedule. Archived recommendations are skipped.',
      'Recommendations linked to review findings are linked to the migrated initiatives.',
    ],
    warn: ['Reviews that were never started don’t come across, even with Include incomplete.', 'The Ready to migrate filter shows no MyITProcess clients until you click Count roadmap items.'],
    mapping: { title: 'Answer mapping', rows: [['Aligned', 'Satisfactory'], ['Marginal', 'Needs attention'], ['Vulnerable', 'At risk'], ['N/A', 'Not applicable'], ['No vCIO rating: engineer Yes', 'Satisfactory'], ['No vCIO rating: engineer No', 'At risk']] },
  },

  'so-start': {
    title: 'Migrate from Strategy Overview',
    where: 'In Strategy Overview and this panel',
    minutes: 10,
    steps: [
      { t: 'Sign in to Strategy Overview', body: 'Open app.us.strategyoverview.com in this tab and allow access when Chrome asks.' },
      { t: 'If no data appears, reload the tab', body: 'The panel retries by itself when Strategy Overview’s session isn’t ready yet. If the lists stay empty, reload the Strategy Overview tab once.' },
      { t: 'Create templates', body: 'Each strategy template is built from the newest report that uses it. Health weights carry across.' },
      { t: 'Match, dry run and migrate', body: 'The newest report per template becomes an assessment; choose a range for older ones. The roadmap includes the latest report’s IT Plan items and your Initiatives.' },
    ],
    expect: [
      'IT Plan items are scheduled from their dates, budget month, or Year › Quarter position. Placeholder years like “202X” stay unscheduled. Initiatives-module items get a budget but no schedule.',
      'Every initiative is owned by whoever prepared the latest report. Grades, statuses and custom columns go into internal notes.',
    ],
    warn: ['Every report comes across as a completed assessment, and the Active only and Include incomplete filters have no effect for Strategy Overview.'],
    mapping: { title: 'Grade mapping', rows: [['Healthy', 'Satisfactory'], ['Warning', 'Needs attention'], ['Danger', 'At risk'], ['Not Applicable', 'Not applicable'], ['In Progress', 'Satisfactory when green, otherwise Needs attention'], ['Question / Hidden', 'Left unanswered']] },
  },

  'lci-migrate': {
    title: 'Migrate Lifecycle Insights clients into ScalePad CS',
    where: 'In Lifecycle Insights, Settings and this panel',
    minutes: 15,
    steps: [
      { t: 'Add the API key', body: 'In Settings, add the API key of the ScalePad CS account to migrate into (a sandbox for testing), and choose a default assigned user. Migrated assessments are performed by the person who performed them in Lifecycle Insights, and meetings are owned by the client’s account manager, when ScalePad CS has that user; otherwise by this default user. It also owns migrated initiatives.' },
      { t: 'Open Lifecycle Insights', body: 'Sign in to app.lifecycleinsights.io in this browser and keep the tab open while the migration runs.' },
      { t: 'Switch to Migrate and load clients', body: 'On this screen choose Migrate, then Load clients. Each Lifecycle Insights client is matched to a ScalePad CS client with the same name; change the pick where needed.' },
      { t: 'If no clients load', body: 'The list normally comes from Lifecycle Insights’ own client mapping, built in its Migrate Data to Lifecycle Manager tool. When nothing is connected there, the panel falls back to reading every active client in the Lifecycle Insights account and pairing each with the ScalePad CS client of the same name. Check those pairs before migrating, and pick a client for any left unpaired.' },
      { t: 'Pick data and clients', body: 'Choose what to copy: recommendations, business reviews with notes, contracts, asset type lifecycle, assessments (their templates are created as needed) and Report Builder reports. For Report Builder, pick in Migration settings which templates become deliverables (none, one or several); each is rebuilt for every selected client that uses it.' },
      { t: 'Recommendation templates (optional)', body: 'Under Recommendation templates → initiative templates, click Load recommendation templates, tick the ones you want (or Select all) and click Create. Each becomes an initiative template with its name, description, labor and materials costs, recurring charges and a priority tag. Templates whose name already exists in ScalePad CS are skipped.' },
      { t: 'Migrate and check the results', body: 'Click Migrate. Each client shows what was created, what was already there, and notes on anything left out. Re-running skips what was migrated before.' },
      { t: 'Starting over on a client', body: 'After deleting a client’s records in ScalePad CS (Client Clean Up), click Forget migrated records for that client so the next run creates everything again.' },
    ],
  },
  'cpq-start': {
    title: 'Migrate ConnectWise CPQ into Quoter and ScalePad CS',
    where: 'In ConnectWise CPQ, Quoter, Settings and this panel',
    minutes: 15,
    steps: [
      { t: 'Check the API key', body: 'In Settings, add the ScalePad API key of the account to migrate into. It must reach Quoter as well as ScalePad CS: API keys only reach the products your account subscribes to, and only Administrators can use them.' },
      { t: 'Rebuild your print layouts in Quoter (optional)', body: 'A CPQ quote’s look (cover page, intro, closing, terms) comes from its print layout; in Quoter it comes from the quote template. Rebuild each layout once as a Quoter template, named like the layout, and it’s picked for you.' },
      { t: 'Open CPQ and read it', body: 'Sign in to ConnectWise CPQ in this browser and keep the tab open. Click Allow Page Access, then Read from CPQ. Nothing is changed in CPQ.' },
      { t: 'Choose, match and review', body: 'Pick what to bring and the Quoter templates, check each CPQ customer’s ScalePad client, then read the dry run: every draft’s sections, lines and totals, and what is skipped and why.' },
      { t: 'Start with the test run', body: 'The test run migrates the first five of each kind. Open the drafts under Quotes › Drafts in Quoter and the initiatives on the client’s roadmap, then click Migrate the rest. What the test created is skipped.' },
      { t: 'Fix and retry', body: 'Results explain each problem in plain words with what to do. Retry sends only the failed or partial records; nothing already created is created again. Download report gives a CSV for support.' },
    ],
    warn: [
      'Quoter’s API has no optional or pick-one flag yet: optional and alternative tabs and lines get “(Optional)” or “(Option A)” in their names and count toward the Quoter total. Check those drafts before sending.',
      'Quote PDFs can’t be downloaded from CPQ yet, so past quotes are left out unless you tick Include quotes without a PDF.',
      'Keep this panel open while the run goes; closing it asks first. If it does close, open it again: it says the run stopped partway, and Resume carries on without creating anything twice.',
    ],
  },
  'cpq-what': {
    title: 'What moves from ConnectWise CPQ',
    where: 'Reference',
    intro: 'CPQ is read through your signed-in tab; Quoter and ScalePad CS are written with your API key. Quoter clients are your ScalePad clients, so one client match covers both.',
    mapping: { title: 'CPQ → ScalePad', rows: [
      ['Open quotes', 'Quoter draft quotes: one section per CPQ tab, with its line items'],
      ['Quote templates', 'Quoter draft quotes named “TEMPLATE: …”'],
      ['Products', 'Quoter catalog items (existing ones are reused)'],
      ['Won, lost and expired quotes', 'ScalePad CS initiatives, internal by default'],
      ['Print layout', 'The Quoter template you pick for it'],
      ['Cover Letter tab', 'The draft’s intro'],
    ] },
    expect: [
      'Quantity 0 lines go in as quantity 1 at their CPQ price; the line and the internal notes say so.',
      'Lines on another billing interval are converted to the quote’s (yearly 1,200 → monthly 100).',
      'Negative lines (discounts) become an amount off the largest line in the tab.',
      'If Quoter refuses something, it’s retried in a simpler form, so one bad line never stops a quote.',
      'Won → Completed and lost or expired → Declined on the initiative; the roadmap quarter comes from the close date.',
    ],
    trouble: [
      ['This CPQ tab isn’t ready', 'Open the quote list in CPQ, make sure you’re signed in, and read again.'],
      ['Your ScalePad account doesn’t have access to Quoter', 'Ask a ScalePad Administrator to check the key’s Quoter access.'],
      ['Quoter blocked this request', 'A word in the record looked like an attack to Quoter’s firewall. Rename that text in CPQ and retry.'],
      ['Open quotes skipped for no contact email', 'Quoter needs a contact. Add an email to the quote’s Bill To or Quote To in CPQ, read again and migrate.'],
    ],
  },
  'lci-start': {
    title: 'Compare Lifecycle Insights with ScalePad CS',
    where: 'In Lifecycle Insights, ScalePad CS and this panel',
    minutes: 10,
    steps: [
      { t: 'Sign in to both apps', body: 'Open app.lifecycleinsights.io and sign in. Then either add a ScalePad API key in Settings, or open lm.scalepad.com and sign in. Keep the tabs open while the report runs.' },
      { t: 'Allow page access', body: 'Click Allow Page Access. Chrome asks once for app.lifecycleinsights.io and lm.scalepad.com.' },
      { t: 'If ScalePad CS was already open, reload it', body: 'The panel reads ScalePad CS with the session of the tab, and picks it up from the page’s own requests. A tab opened before this version was installed needs one reload.' },
      { t: 'Load clients', body: 'The panel reads LCI’s own client mapping (LCI company → ScalePad CS client), LCI’s migration run history, and the templates of both accounts. With nothing connected in LCI it reads every active LCI client instead and pairs them by name, which needs an API key in Settings.' },
      { t: 'Pick clients and data types, then Compare', body: 'All mapped clients are picked. Filter the list to compare a few. Pause or Stop at any time; a stopped run still reports the clients it finished.' },
      { t: 'Read and export', body: 'Needs attention lists clients with missing records, differences or errors. Open one for record-by-record detail. Export CSV gives one row per record and per differing field; Printable summary opens a one-page report.' },
    ],
    expect: [
      'Records are paired on natural keys: business reviews by date (then type), recommendations and templates by name, contracts by vendor or description (then end date), asset types by name, assessments by template and date. Names ignore capitals, punctuation and the “Migrated from LCI” suffix LCI adds.',
      'Each record is Matched, Matched with differences (the fields and both values are listed), Missing in ScalePad CS, or Only in ScalePad CS. LCI’s own migration result for each data type is shown next to it.',
      'Only in ScalePad CS is normal for records that came from elsewhere, such as PSA-synced agreements and ScalePad CS’s built-in hardware types.',
      'The last report is kept in this browser, so it’s still there when you reopen the panel.',
    ],
    warn: [
      'Read only: nothing is created, changed or deleted in either app. Migrating what’s missing comes later.',
      'Assessment scores are calculated differently in the two apps, so a score difference alone doesn’t mean the data is wrong. Compare items answered first.',
      'LCI’s recurring cost is compared with the initiative’s monthly recurring total, and LCI’s default life in months with the hardware type’s maximum age in years × 12.',
    ],
    trouble: [
      ['Lifecycle Insights refused a request (401)', 'Its sign-in expired. The panel reloads the LCI tab and retries once; if it still fails, sign in again and run the remaining clients.'],
      ['No clients loaded', 'Nothing is connected in LCI’s Migrate Data to Lifecycle Manager tool. The panel falls back to every active LCI client, paired with the ScalePad CS client of the same name, so check the pairs before relying on them. Inactive LCI clients are left out, and a name matching two ScalePad CS clients is left unpaired.'],
      ['The ScalePad CS tab needs refreshing', 'Reload lm.scalepad.com, wait for it to finish loading, then try again. Or add an API key in Settings.'],
      ['A client shows an error', 'Its row in the report says which app and which data type failed. Select just that client and Compare again.'],
    ],
    mapping: { title: 'What is compared', rows: [
      ['Business reviews → Meetings', 'Date, type, status, attendee count, client contact, notes'],
      ['Recommendations → Initiatives', 'Name, quarter, priority, status, one-time, labor, materials and monthly recurring cost'],
      ['Contracts → Agreements', 'Name, cost, billing cycle, end date, auto-renew'],
      ['Asset types → Hardware types', 'Name, default life, replacement cost (the client’s effective settings)'],
      ['Assessment events → Assessments', 'Template, date, score, items answered, item count'],
      ['Recommendation templates → Initiative templates', 'Name, one-time cost (account-wide)'],
      ['Assessment templates → Assessment templates', 'Name, item count (account-wide)'],
    ] },
  },

  // ---------- GRC (API) sources ----------
  'vanta-what': {
    title: 'What comes across from Vanta',
    where: 'Reference',
    intro: 'Vanta is read through its API into one ControlMap client.',
    mapping: { title: 'Vanta → ControlMap', rows: [['Controls', 'All custom controls, plus Vanta library controls in the chosen frameworks (on by default), linked to the framework’s requirements; existing ones matched by code or name'], ['Documents and files', 'Evidence linked to its controls, files attached'], ['Policies', 'Policy outline with the last approval date and a link back to Vanta (Vanta’s API has no policy text), In Review'], ['Risk scenarios', 'Risks with category, owner, and likelihood and impact when they’re 1–5; treatment goes in the description'], ['Vendors', 'Vendors with website, risk level when ControlMap has a matching option, and contact when name and email are 45 characters or fewer'], ['Test results (optional)', 'Estimated control status, off by default']] },
    warn: ['Enable the frameworks on the ControlMap client first, and create the control set and family new controls need.', 'Evidence and risks link to their controls only when Controls are migrated in the same run.', 'Evidence and risks are remembered only in this browser: re-running on another computer without importing a backup creates them again.', 'Not migrated: frameworks, people, assets, automated tests and integrations, audits, Trust Center, questionnaires.', 'Built from Vanta’s API documentation and not yet run against a live account: always Dry run first.'],
    trouble: [['It takes a while', 'Vanta allows about 50 requests a minute, so a large account takes several minutes.']],
  },

  'drata-what': {
    title: 'What comes across from Drata',
    where: 'Reference',
    intro: 'Drata is read through its API into one ControlMap client. Frameworks, controls and evidence belong to a workspace; policies, risks and vendors are account-wide.',
    mapping: { title: 'Drata → ControlMap', rows: [['Controls', 'Controls linked to the framework’s requirements, matched by code or name'], ['Control readiness', 'Status: ready → Implemented, partly → Partially Implemented'], ['Policies', 'Policies with their text (split into sections at headings), owner and linked controls, In Review'], ['Evidence', 'Evidence from the whole workspace, linked to controls, files attached, links added'], ['Risks', 'Risks with impact, likelihood, category and owner'], ['Vendors', 'Vendors with contact, risk level and website']] },
    warn: ['Enable the frameworks on the ControlMap client first, and create the control set and family new controls need.', 'Policies, evidence and risks link to their controls only when Controls are migrated in the same run.', 'Evidence and risks are remembered only in this browser: re-running on another computer without importing a backup creates them again.', 'Control status is set when you Migrate; Dry run doesn’t preview it.', 'Not migrated: frameworks, personnel, devices, assets, monitoring test logic, audits, vendor documents.', 'Built from Drata’s API documentation and not yet run against a live account: always Dry run first.'],
  },

  // ---------- utilities ----------
  'tenant-start': {
    title: "Copy between ScalePad CS tenants",
    where: "In this panel",
    minutes: 10,
    intro: "Copies setup and client data FROM the tenant a source key belongs to, INTO the tenant connected in Settings. If the key belongs to the same tenant, client data is cloned within it and account setup is skipped.",
    steps: [
      {
        t: "Connect the source tenant",
        body: "An admin of the source tenant creates a ScalePad API key there. Paste it and click Connect source. It’s kept for this browser session only."
      },
      {
        t: "Choose what to copy",
        body: "Open Migration settings and pick the account setup (copied once per run) and the client data types."
      },
      {
        t: "Assessment templates (optional)",
        body: "Open Assessment templates and tick the ones to copy. They are copied at the start of the run. Question tags come across by name. For templates the destination already has, choose Skip or Update: Update changes them in place so existing assessments keep their answers, and offers a backup of the old version."
      },
      {
        t: "Check the user matching",
        body: "Owners, assignees, creators and evaluators are matched to active destination users by email, then by full name (only when exactly one user has it). Open Owner matching to choose a destination user by hand, and set the fallback owner for anyone without a match."
      },
      {
        t: "Pick the clients and migrate",
        body: "Tick the clients to copy. Click a row to change its destination client. Then click Review migration and Migrate. There’s no dry run, so start with one client. You can open other apps while it runs; Details in the bottom bar brings you back."
      }
    ],
    expect: [
      "Account setup: tags, custom initiative statuses and labels, goal outcomes, meeting types and your own templates. Anything with the same name in the destination is reused. Assessment templates come across as needed with assessments.",
      "Client data: initiatives, goals, notes, assessments, meetings, tasks, manual agreements, deliverables and client tags, with their links.",
      "Items already copied are remembered and skipped on the next run."
    ],
    warn: [
      "Copies are remembered only in this browser. Import a backup before re-running on another computer, or records are created again.",
      "Not copied: clients, contacts, users, hardware, PSA-synced agreements, tickets and quotes (each tenant’s integrations provide them). Also left behind: deliverables with no matching template, devices on agreements, and meeting contacts the destination doesn’t have. Assessment comments are trimmed to 1,000 characters."
    ]
  },

  'cleanup-how': {
    title: "Remove client data safely",
    where: "In this panel",
    minutes: 3,
    intro: "Handy after a test migration.",
    steps: [
      {
        t: "Choose what to remove",
        body: "Client data: pick the record types (action items, notes, assessments, deliverables, meetings, contracts, goals, initiatives) and the clients. Templates & tags: click Load Items and pick your own templates and tags; ScalePad’s built-in templates aren’t listed."
      },
      {
        t: "Check what will go",
        body: "Client data: Preview Counts shows how many records each client would lose. Templates & tags: click Review to see the selected items."
      },
      {
        t: "Confirm",
        body: "Tick the acknowledgement, type DELETE and click Delete Permanently. A client-data run can be paused, and its results exported as CSV."
      }
    ],
    warn: [
      "Deletion is permanent. There is no undo, so check the preview carefully.",
      "ScalePad may refuse to delete a template that’s still in use."
    ]
  },

  'responses-how': {
    title: "Add a response type to a template",
    where: "In this panel",
    minutes: 3,
    intro: "Adds a response (for example Needs attention) to an assessment template already in use, without rebuilding it. Every category, question and response keeps its identifier, so recorded answers, tips, weights and wording are unchanged.",
    steps: [
      {
        t: "Pick the template",
        body: "The panel shows its size and the responses already in use."
      },
      {
        t: "Download a backup (optional)",
        body: "Use the link to save the template as JSON before changing it. Restoring from it is manual."
      },
      {
        t: "Choose the response to add",
        body: "Pick it from the list, then write a description and optional default comments. Responses the template already uses are marked “in use”."
      },
      {
        t: "Preview, then add",
        body: "Preview shows how many questions would change. Then click Add response type and confirm."
      }
    ],
    expect: [
      "Run it again any time: questions that already have the same response and description are left alone."
    ],
    warn: [
      "Responses are a fixed set per label type, not free text: the list shows the ones ScalePad allows for this template. Adding one that’s already in use, with a different description, creates a second option on those questions."
    ]
  },

  'cm-tenant-start': {
    title: "Copy a ControlMap client between tenants",
    where: "In this panel",
    minutes: 10,
    steps: [
      {
        t: "Connect the source tenant",
        body: "Paste the source tenant’s API key and click Save & Test. It’s kept for this browser session only; the destination is the tenant whose key is in Settings."
      },
      {
        t: "Pair the clients and pick what to copy",
        body: "Pair one source client with one destination client (every ControlMap record belongs to a client), then tick controls, policies, procedures, governance and assessment answers."
      },
      {
        t: "Check readiness",
        body: "Checks that the destination has the frameworks, control sets and control families these records need. It writes nothing.",
        warn: "Owners, approvers, teams and tags can’t be created through the API and aren’t checked. Create them in the destination first; any it doesn’t have are left unset and listed in the results."
      },
      {
        t: "Dry run, then Migrate",
        body: "Dry run shows what would be created or updated."
      }
    ],
    expect: [
      "Re-running is safe: each record is remembered and matched by its code, and the existing record is updated instead of copied again.",
      "Status, code, notes, review date and classification come across with each record."
    ],
    warn: [
      "Controls arrive without their framework links: re-link them to requirements in the destination.",
      "Policy and procedure version history, publish state and approval history stay behind.",
      "Not in this release: risks, action items, evidence and vendors."
    ]
  },

  'cm-sync-how': {
    title: "Sync ControlMap work into ScalePad CS",
    where: "In this panel",
    minutes: 3,
    intro: "Turns ControlMap risks and action items into ScalePad CS initiatives, so security work sits on the client’s roadmap.",
    steps: [
      {
        t: "Pick a ControlMap client",
        body: "Clients with severe and high risks are listed first."
      },
      {
        t: "Confirm the ScalePad CS client",
        body: "Matched by ID or name when possible. Change it if it’s wrong."
      },
      {
        t: "Pick the items",
        body: "Use the Risks or Action items tab, choose the quarter for items without dates (3, 6 or 12 months out), and select items."
      },
      {
        t: "Preview, then sync",
        body: "Preview Sync shows what would be created or updated. Then click Sync to ScalePad CS."
      }
    ],
    expect: [
      "Each item becomes an initiative named “code · title”, with its description and treatment in the summary, a status, a priority from its severity, and a budget line when it has a cost. Dated items go in the quarter of their date. Items marked Not applicable are skipped.",
      "Re-sync finds the initiative by the ControlMap code at the start of its name, so keep that prefix."
    ],
    warn: [
      "Re-sync overwrites the initiative’s name, summary, status, priority and quarter. Budget lines you add are kept."
    ]
  },
  'report-how': {
    title: "Create a business review report from a deliverable",
    where: "In this panel",
    minutes: 5,
    intro: "Turns a ScalePad CS deliverable into a short Word report written for a non-technical reader, such as an owner or office manager. It opens with the meeting agenda, a recap of the last meeting, a one-page scorecard and the decisions you need; then each section becomes a one or two page chapter with the key numbers, what they mean, and only the top items. It only reads ScalePad CS.",
    steps: [
      {
        t: "Set up the brand kit once",
        body: "Upload your logo, enter your company name, and pick a primary colour, an accent colour and fonts (Georgia headings with Calibri text give a magazine look). The preview shows the cover colours. Header, footer, confidentiality and closing text are under Header, footer and closing. The kit is saved on this computer."
      },
      {
        t: "Pick the client and deliverable",
        body: "Search for the client, choose one of their deliverables, then untick any sections you want to leave out. If some parts did not refresh last time, refresh the deliverable in ScalePad CS first."
      },
      {
        t: "Check the meetings",
        body: "Under Meeting, This meeting defaults to the client's next meeting and Previous meeting to the last completed one; change either if needed. The report takes the agenda and attendees from this meeting, and the recap (its note) and actions from last time (its tasks) from the previous one."
      },
      {
        t: "Create the report",
        body: "Pick US Letter or A4, the cover label and date, and whether to include the At a glance page and an appendix with the full detail. Click Create Word report; the .docx downloads."
      },
      {
        t: "Finish in Word",
        body: "The meeting pages are part of the template. Decisions are suggested from the deliverable (projects awaiting approval, renewals that do not renew on their own, devices due for replacement, urgent fixes). Anything ScalePad CS has no data for, such as next steps or the next meeting date, is a grey placeholder. Edit the wording, then print or save as PDF for the client."
      }
    ],
    expect: [
      "Figures come from the deliverable's last snapshot in ScalePad CS, the same numbers its pages show.",
      "Each chapter fits on one or two pages; tools that measure the same thing (security, survey tools) share one chapter with a status per area.",
      "Charts are real Word charts: click one to restyle it, or use Chart Design › Edit Data."
    ],
    warn: [
      "Use fonts that are installed wherever the report will be opened; Word substitutes missing fonts.",
      "Read the suggested decisions and recap before sharing: they come from your data, so check the wording suits the client."
    ]
  },
};

// Which guides the Help drawer shows for each tool (utility id, migration source id, or 'settings').
const GUIDE_TOPICS = {
  settings: { title: 'Getting started', groups: [['Setup', ['getting-started']], ['Backup', ['backup']], ['Migrations', ['migration-how']]] },
  propel: { title: 'Propel Your MSP', groups: [['Steps', ['propel-start']], ['Reference', ['migration-how']]] },
  myitprocess: { title: 'MyITProcess', groups: [['Steps', ['mitp-start']], ['Reference', ['migration-how']]] },
  strategyoverview: { title: 'Strategy Overview', groups: [['Steps', ['so-start']], ['Reference', ['migration-how']]] },
  lifecycleinsights: { title: 'Lifecycle Insights', groups: [['Steps', ['lci-start', 'lci-migrate']]] },
  vanta: { title: 'Vanta → ControlMap', groups: [['Connect', ['vanta-connect']], ['Reference', ['vanta-what']]] },
  drata: { title: 'Drata → ControlMap', groups: [['Connect', ['drata-connect']], ['Reference', ['drata-what']]] },
  connectwisecpq: { title: 'ConnectWise CPQ', groups: [['Steps', ['cpq-start']], ['Reference', ['cpq-what']]] },
  'tenant-migration': { title: 'ScalePad CS tenant migration', groups: [['Steps', ['tenant-start']], ['Reference', ['backup']]] },
  'client-cleanup': { title: 'Client clean up', groups: [['Steps', ['cleanup-how']]] },
  'template-responses': { title: 'Template response types', groups: [['Steps', ['responses-how']]] },
  'report-studio': { title: 'Executive Report Studio', groups: [['Steps', ['report-how']]] },
  'psa-send-to-am': { title: 'Send to Account Manager', groups: [['Overview', ['sam-how']], ['Halo PSA', ['halo-connect', 'halo-test']], ['Autotask PSA', ['at-before', 'at-finish']], ['ConnectWise PSA', ['cw-before', 'cw-fields', 'cw-finish']]] },
  'controlmap-tenant': { title: 'ControlMap tenant migration', groups: [['Steps', ['cm-tenant-start']]] },
  'controlmap-sync': { title: 'Workstream sync', groups: [['Steps', ['cm-sync-how']]] },
};

// The guide shown inline at the top of each tool (the PSA, Vanta and Drata pages place their own).
const GUIDE_INLINE = {
  settings: 'getting-started', propel: 'propel-start', myitprocess: 'mitp-start', strategyoverview: 'so-start', lifecycleinsights: 'lci-start',
  'tenant-migration': 'tenant-start', 'client-cleanup': 'cleanup-how', 'template-responses': 'responses-how',
  'controlmap-tenant': 'cm-tenant-start', 'controlmap-sync': 'cm-sync-how',
};
