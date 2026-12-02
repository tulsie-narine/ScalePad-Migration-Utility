// In-app guides: setup steps, what to expect, warnings and troubleshooting for each tool.
// Content only; sidepanel.js renders it (inline step cards + the Help drawer).
//
// Guide shape:
//   { title, where, minutes, intro,
//     steps: [{ t, path: ['Menu', 'Sub'], body, values: [[label, value]], tip, warn, img: { src, alt } }],
//     expect: ['…'], warn: ['…'], trouble: [['Symptom', 'Fix']] }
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
      { t: 'Create a security level that allows webhooks', path: ['Admin', 'Account Settings & Users', 'Resources/Users (HR)', 'Security Levels'], body: 'Copy the built-in “API User (system) (API-only)” level.', values: [['Name', 'ScalePad CS API User (webhooks)'], ['Webhooks', 'Can create Webhooks (maximum 5)']] },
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
};

// Which guides the Help drawer shows for each tool (utility id or migration source id).
const GUIDE_TOPICS = {
  'psa-send-to-am': { title: 'Send to Account Manager', groups: [['Overview', ['sam-how']], ['Halo PSA', ['halo-connect', 'halo-test']], ['Autotask PSA', ['at-before', 'at-finish']]] },
  vanta: { title: 'Vanta → ControlMap', groups: [['Connect', ['vanta-connect']]] },
  drata: { title: 'Drata → ControlMap', groups: [['Connect', ['drata-connect']]] },
};
