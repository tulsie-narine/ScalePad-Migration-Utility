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
      'The client is matched by name on every ticket: the PSA client or company → the ScalePad CS client with the same name. Each task lands on its own client; nothing is tied to one fixed client.',
      'The task title is the technician’s note (first line) plus the ticket number and client. The body carries the note, the ticket summary and a link back to the ticket.',
      'If nobody holds the chosen role on that client’s account team, the task is still created, unassigned.',
      'The ScalePad API key in Settings is the one the PSA uses, so it must belong to the ScalePad account that holds these clients.',
    ],
    warn: [
      'Names must match. Readiness shows which PSA clients have no ScalePad CS client of the same name, and near-misses that differ only in capitals or spacing. Rename one side so they pair.',
      'Uninstall removes what this browser set up. Objects that already existed before setup are reused and left in place.',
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
      { t: 'Choose the default assigned user', body: 'Migrated items keep their owner: the source person is matched to a ScalePad user by email, then by name. This user is used only when there’s no match.' },
      { t: 'Allow source access when asked', body: 'The first time you open a source, Chrome asks before the utility can read that site. Nothing in the source app is ever changed.' },
      { t: 'Arrange the sources (optional)', path: ['Home', 'Migrate from', 'Reorder'], body: 'Drag the sources or use the arrows. The order applies to the side rail too and is saved in backups.' },
    ],
    warn: ['The API key is stored only in this browser profile and sent only to api.scalepad.com.'],
  },

  'backup': {
    title: 'Back up and move to another computer',
    where: 'Settings › Backup',
    intro: 'The record of what’s been migrated lives in the browser you ran it from. A backup carries it, and your settings, to another computer or Chrome profile.',
    expect: [
      'Export backup saves one file: every migration record (Propel, MyITProcess, Strategy Overview, Vanta, Drata, tenant migrations), your default assigned user, source order and saved client matches.',
      'Import backup merges records, keeping entries this browser already has, and asks before applying settings.',
      'Without a backup nothing is duplicated either: before creating an assessment or initiative, a run checks ScalePad CS for a copy an earlier run made and updates it. The backup just skips that check.',
    ],
    warn: ['Backups never include API keys, Vanta or Drata credentials, or other secrets.'],
  },

  // ---------- migrations from page-based sources ----------
  'migration-how': {
    title: 'How every migration works',
    where: 'Overview',
    intro: 'Every page-based source uses the same two steps: create templates, then migrate client data.',
    expect: [
      'Step 1 turns your source templates into ScalePad CS assessment templates, with categories, questions and weights. Ones already in ScalePad CS are marked and skipped.',
      'Step 2 loads your clients, matches them to ScalePad CS clients by name (or ConnectWise ID for Propel), and migrates assessments and roadmaps.',
      'An audit, review or report becomes an assessment with every answer and comments as internal notes. Roadmap items become initiatives with status, priority, budget and schedule.',
      'Dry run makes the same reads but writes nothing, and shows per client what would be created, updated or skipped. Export it as CSV to check.',
      'Re-running is safe: what’s already there is skipped and only problem items are redone.',
    ],
    trouble: [
      ['“Open … in this tab first”', 'Switch to a tab where you’re signed in to that tool, then try again.'],
      ['“Your session needs refreshing”', 'Reload the source app’s tab, then try again.'],
      ['A client isn’t matched', 'Search for it in the client’s row and click it, or choose Skip. Your choice is remembered.'],
      ['“Answers without a matching question”', 'The template changed since the audit was taken. The unmatched answers are listed in the assessment’s notes.'],
      ['Something failed', 'Open Migration issues (the clipboard at the top) and read the reason. Fix it, then click Retry Clients in the run summary.'],
      ['I want to undo a test run', 'Use the Client clean up utility on that client.'],
    ],
  },

  'propel-start': {
    title: 'Migrate from Propel',
    where: 'In Propel and this panel',
    minutes: 10,
    steps: [
      { t: 'Sign in to Propel', body: 'Open app.propelyourmsp.com in this tab and sign in. Allow access when Chrome asks.' },
      { t: 'Create templates', body: 'Questionnaires tab: your Production questionnaires are listed first. Tick and click Create Templates. Project templates tab: turns Propel project templates into initiative templates, with costs, recurring agreements and business value.' },
      { t: 'Load and match companies', body: 'Load companies. They match ScalePad CS clients by ConnectWise ID, then by name. Fix anything marked Needs match.' },
      { t: 'Pick what to bring', body: 'Use Filters (Ready to migrate is a good start), tick Assessments and/or Roadmap per company, and choose the audit range: latest per questionnaire, the last 1 to 12 months, or all.' },
      { t: 'Dry run, then Migrate', body: 'Check the dry run, then click Migrate.' },
    ],
    expect: [
      'Pass / Fail / N/A answers become Satisfactory / At risk / Not applicable.',
      'Question weights follow Propel’s points.',
      'A failed question linked to a Propel project is linked to the migrated initiative.',
    ],
  },

  'mitp-start': {
    title: 'Migrate from MyITProcess',
    where: 'In MyITProcess and this panel',
    minutes: 10,
    steps: [
      { t: 'Sign in to MyITProcess', body: 'Open new.live.myitprocess.com in this tab. Any page works.' },
      { t: 'Create templates', body: 'Your review templates (the standards sections a review uses) are found automatically. Tick and click Create Templates.' },
      { t: 'Load and match clients', body: 'Load clients and fix anything marked Needs match.' },
      { t: 'Dry run, then Migrate', body: 'Tick Assessments and/or Roadmap per client, check the dry run, then Migrate. Reviews become assessments; Strategy recommendations become initiatives.' },
    ],
    expect: ['When a question has no vCIO rating, the engineer’s Yes / No / N/A is used. Engineer and vCIO comments are kept as internal notes.'],
    mapping: { title: 'Answer mapping', rows: [['Aligned', 'Satisfactory'], ['Marginal', 'Needs attention'], ['Vulnerable', 'At risk'], ['N/A', 'Not applicable']] },
  },

  'so-start': {
    title: 'Migrate from Strategy Overview',
    where: 'In Strategy Overview and this panel',
    minutes: 10,
    steps: [
      { t: 'Sign in to Strategy Overview', body: 'Open app.us.strategyoverview.com in this tab and allow access when Chrome asks.' },
      { t: 'Reload the Strategy Overview tab once', body: 'After allowing access, reload the tab so the utility can see your session.', warn: 'Skip this and the utility shows no data.' },
      { t: 'Create templates', body: 'Each strategy template is built from the newest report that uses it. Health weights carry across.' },
      { t: 'Load, match, dry run and migrate', body: 'Each report becomes an assessment. The roadmap includes the latest report’s IT Plan items and your Initiatives.' },
    ],
    expect: ['IT Plan items are scheduled from their dates, budget month, or Year › Quarter position. Placeholder years like “202X” stay unscheduled.'],
    mapping: { title: 'Grade mapping', rows: [['Healthy', 'Satisfactory'], ['Warning', 'Needs attention'], ['Danger', 'At risk'], ['Not Applicable', 'Not applicable'], ['In Progress', 'Satisfactory when green, otherwise Needs attention'], ['Question / Hidden', 'Left unanswered']] },
  },

  // ---------- GRC (API) sources ----------
  'vanta-what': {
    title: 'What comes across from Vanta',
    where: 'Reference',
    intro: 'Vanta is read through its API into one ControlMap client.',
    mapping: { title: 'Vanta → ControlMap', rows: [['Controls', 'Controls linked to the framework’s requirements, matched to existing ones by code or name'], ['Documents and files', 'Evidence linked to its controls, files attached'], ['Policies', 'Policy outline with a link back to Vanta (no text in Vanta’s API), In Review'], ['Risk scenarios', 'Risks with likelihood, impact, category and owner; treatment goes in the description'], ['Vendors', 'Vendors with contact, risk level and website'], ['Test results (optional)', 'Estimated control status, off by default']] },
    warn: ['Enable the frameworks on the ControlMap client first, and create the control set and family new controls need.', 'Not migrated: frameworks, people, assets, automated tests and integrations, audits, Trust Center, questionnaires.', 'Built from Vanta’s API documentation and not yet run against a live account: always Dry run first.'],
    trouble: [['It takes a while', 'Vanta allows about 50 requests a minute, so a large account takes several minutes.']],
  },

  'drata-what': {
    title: 'What comes across from Drata',
    where: 'Reference',
    intro: 'Drata is read through its API into one ControlMap client. Frameworks, controls and evidence belong to a workspace; policies, risks and vendors are account-wide.',
    mapping: { title: 'Drata → ControlMap', rows: [['Controls', 'Controls linked to the framework’s requirements, matched by code or name'], ['Control readiness', 'Status: ready → Implemented, partly → Partially Implemented'], ['Policies', 'Policies with their text, owner and linked controls, In Review'], ['Evidence', 'Evidence linked to controls, files attached, links added'], ['Risks', 'Risks with impact, likelihood, category and owner'], ['Vendors', 'Vendors with contact, risk level and website']] },
    warn: ['Enable the frameworks on the ControlMap client first, and create the control set and family new controls need.', 'Not migrated: frameworks, personnel, devices, assets, monitoring test logic, audits, vendor documents.', 'Built from Drata’s API documentation and not yet run against a live account: always Dry run first.'],
  },

  // ---------- utilities ----------
  'tenant-start': {
    title: 'Copy between ScalePad tenants',
    where: 'In this panel',
    minutes: 10,
    intro: 'Copies setup and client data FROM the tenant a source key belongs to, INTO the tenant connected in Settings.',
    steps: [
      { t: 'Get the source tenant’s API key', body: 'An admin of the source tenant creates a ScalePad API key there. Paste it here. It’s kept for this browser session only.' },
      { t: 'Choose what to copy', body: 'Pick the account setup (copied once per run) and the client data types.' },
      { t: 'Pair the clients', body: 'Pick each source client and its destination client.' },
      { t: 'Check the user matching', body: 'Owners, assignees, creators and evaluators are matched by email, then by name. The default assigned user covers anyone without a match.' },
      { t: 'Run', body: 'Items already copied are remembered and skipped next time.' },
    ],
    expect: [
      'Account setup: tags, custom initiative statuses and labels, goal outcomes, meeting types and your own templates. Anything with the same name in the destination is reused.',
      'Client data: initiatives, goals, notes, assessments, meetings, tasks, manual agreements, deliverables and client tags, with their links.',
    ],
    warn: ['Not copied: clients, contacts, users, hardware, PSA-synced agreements, tickets and quotes. These come from each tenant’s own integrations.'],
  },

  'cleanup-how': {
    title: 'Remove client data safely',
    where: 'In this panel',
    minutes: 3,
    intro: 'Handy after a test migration.',
    steps: [
      { t: 'Choose what to remove', body: 'Client data: pick record types and clients. Templates & tags: pick your own templates and tags (ScalePad’s built-in templates are never listed).' },
      { t: 'Preview counts', body: 'Preview Counts shows exactly how many records would be removed, per type.' },
      { t: 'Confirm', body: 'Tick the acknowledgement and type DELETE to confirm.' },
    ],
    warn: ['Deletion is permanent. There is no undo, so check the preview carefully.'],
  },

  'responses-how': {
    title: 'Add a response type to a template',
    where: 'In this panel',
    minutes: 3,
    intro: 'Adds a response (for example Needs attention) to an assessment template already in use, without rebuilding it. Every category, question and response keeps its identifier, so recorded answers, tips, weights and wording are unchanged.',
    steps: [
      { t: 'Pick the template', body: 'The panel shows its size and the responses already in use.' },
      { t: 'Download a backup', body: 'Save the template as JSON before changing it.' },
      { t: 'Choose the response to add', body: 'Pick it from the list, then write a description and optional default comments.' },
      { t: 'Preview, then add', body: 'Preview shows how many questions would change. Then click Add response type.' },
    ],
    expect: ['Run it again any time: questions that already have the response are left alone.'],
    warn: ['Responses are a fixed set per label type, not free text. Multi Response has Satisfactory, Needs Attention, At Risk, Acceptable Risk, Unknown and Not Applicable; Yes/No/Partial and Yes/No have their own. Ones the template already uses are greyed out.'],
  },

  'cm-tenant-start': {
    title: 'Copy a ControlMap client between tenants',
    where: 'In this panel',
    minutes: 10,
    steps: [
      { t: 'Paste the source tenant API key', body: 'Kept for this browser session only. The destination is the tenant whose key is in Settings.' },
      { t: 'Pair the clients', body: 'Pair one source client with one destination client: every ControlMap record belongs to a client.' },
      { t: 'Check readiness', body: 'Reads both tenants and reports what the destination is missing. It writes nothing.', warn: 'Frameworks, users, control sets and families, risk categories, departments, teams and tags can’t be created through the API. Create missing ones in the destination first, or records that need them are skipped or left without an owner.' },
      { t: 'Dry run, then Migrate', body: 'Copied today: controls, policies, procedures, governance and assessment answers.' },
    ],
    expect: ['Re-running is safe: each record carries its source code, and the tool updates the matching record instead of creating a second one.'],
    warn: ['Policy and procedure history, publish state and approvals stay behind: everything arrives as a fresh unpublished version in review.', 'Not in this release: risks, action items, evidence and vendors.'],
  },

  'cm-sync-how': {
    title: 'Sync ControlMap work into ScalePad CS',
    where: 'In this panel',
    minutes: 3,
    intro: 'Turns ControlMap risks and action items into ScalePad CS initiatives, so security work sits on the client’s roadmap.',
    steps: [
      { t: 'Pick a ControlMap client', body: 'Clients with severe and high risks are listed first.' },
      { t: 'Confirm the ScalePad CS client', body: 'Usually matched automatically. Change it if it’s wrong.' },
      { t: 'Choose a schedule and items', body: 'Items without dates are scheduled 3, 6 or 12 months out. Select the items and sync.' },
    ],
    expect: ['Run it again any time: changed items are updated and nothing is duplicated.'],
  },
};

// Which guides the Help drawer shows for each tool (utility id, migration source id, or 'settings').
const GUIDE_TOPICS = {
  settings: { title: 'Getting started', groups: [['Setup', ['getting-started']], ['Backup', ['backup']], ['Migrations', ['migration-how']]] },
  propel: { title: 'Propel Your MSP', groups: [['Steps', ['propel-start']], ['Reference', ['migration-how']]] },
  myitprocess: { title: 'MyITProcess', groups: [['Steps', ['mitp-start']], ['Reference', ['migration-how']]] },
  strategyoverview: { title: 'Strategy Overview', groups: [['Steps', ['so-start']], ['Reference', ['migration-how']]] },
  vanta: { title: 'Vanta → ControlMap', groups: [['Connect', ['vanta-connect']], ['Reference', ['vanta-what']]] },
  drata: { title: 'Drata → ControlMap', groups: [['Connect', ['drata-connect']], ['Reference', ['drata-what']]] },
  'tenant-migration': { title: 'Tenant migration', groups: [['Steps', ['tenant-start']], ['Reference', ['backup']]] },
  'client-cleanup': { title: 'Client clean up', groups: [['Steps', ['cleanup-how']]] },
  'template-responses': { title: 'Template response types', groups: [['Steps', ['responses-how']]] },
  'psa-send-to-am': { title: 'Send to Account Manager', groups: [['Overview', ['sam-how']], ['Halo PSA', ['halo-connect', 'halo-test']], ['Autotask PSA', ['at-before', 'at-finish']]] },
  'controlmap-tenant': { title: 'ControlMap tenant migration', groups: [['Steps', ['cm-tenant-start']]] },
  'controlmap-sync': { title: 'Workstream sync', groups: [['Steps', ['cm-sync-how']]] },
};

// The guide shown inline at the top of each tool (the PSA, Vanta and Drata pages place their own).
const GUIDE_INLINE = {
  settings: 'getting-started', propel: 'propel-start', myitprocess: 'mitp-start', strategyoverview: 'so-start',
  'tenant-migration': 'tenant-start', 'client-cleanup': 'cleanup-how', 'template-responses': 'responses-how',
  'controlmap-tenant': 'cm-tenant-start', 'controlmap-sync': 'cm-sync-how',
};
