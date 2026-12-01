/**
 * Autotask -> ScalePad CS "Send to Account Manager" Worker
 * ScalePad | Forward Deployment Engineering
 *
 * Flow (one Autotask ticket webhook callout):
 *   1. Verify the X-Hook-Signature (HMAC-SHA1, base64, "sha1=" prefix).
 *   2. Read the ticket from the Autotask REST API. Continue only if the
 *      "Send to ScalePad CS" UDF is "Send".
 *   3. Clear the trigger UDF straight away so a re-save can't send twice.
 *   4. Read the ticket's company name and find the ScalePad CS client with the
 *      same name (exact match, then a case-insensitive match).
 *   5. Read that client's account team and pick the person in the chosen role.
 *   6. Create the ScalePad CS task (note + ticket details + link back).
 *   7. Add an internal note to the Autotask ticket with the result.
 *
 * Secrets (Settings -> Variables and Secrets, type "Secret"):
 *   SCALEPAD_API_KEY, AT_USERNAME, AT_SECRET, AT_INTEGRATION_CODE,
 *   WEBHOOK_SECRET, SETUP_TOKEN
 * Variables (plain text, optional):
 *   AT_WEB_URL      e.g. https://ww2.autotask.net (for ticket links)
 *   AT_NOTE_TYPE    Autotask ticket note type id for the write-back note (default 1)
 */

const UDF_SEND = "Send to ScalePad CS";
const UDF_ROLE = "Assign ScalePad CS task to";
const UDF_NOTE = "Note for Account Manager";
const SCALEPAD = "https://api.scalepad.com";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === "POST" && url.pathname === "/webhook") return await handleWebhook(request, env, ctx);
      if (request.method === "POST" && url.pathname === "/deactivated") {
        console.log("Autotask webhook deactivated:", await request.text());
        return new Response("ok");
      }
      if (url.pathname === "/setup") return await handleSetup(request, env, url);
      if (url.pathname === "/health") return await handleHealth(env, url);
      return new Response("ScalePad CS task bridge for Autotask. Endpoints: POST /webhook, /setup, /health", { status: 200 });
    } catch (err) {
      console.error("Unhandled error", err && err.stack || err);
      return new Response("error", { status: 500 });
    }
  },
};

/* ---------------- Webhook ---------------- */

async function handleWebhook(request, env, ctx) {
  const raw = await request.text();
  const sig = request.headers.get("X-Hook-Signature") || "";
  if (!(await verifySignature(raw, sig, env.WEBHOOK_SECRET))) {
    console.warn("Rejected callout: bad signature");
    return new Response("bad signature", { status: 401 });
  }
  let evt;
  try { evt = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
  if (evt.EntityType && !/ticket/i.test(evt.EntityType)) return new Response("ignored");
  if (evt.Action === "Delete" || evt.Action === "Deactivated" || !evt.Id) return new Response("ignored");

  // Reply fast; do the work in the background.
  ctx.waitUntil(processTicket(evt.Id, env).catch(e => console.error("processTicket failed", evt.Id, e && e.stack || e)));
  return new Response("accepted", { status: 202 });
}

async function processTicket(ticketId, env) {
  const at = await autotask(env);
  const ticket = (await at.get(`Tickets/${ticketId}`)).item;
  const udf = name => ((ticket.userDefinedFields || []).find(u => u.name === name) || {}).value;

  if ((udf(UDF_SEND) || "").trim() !== "Send") {
    console.log(`Ticket ${ticketId}: trigger not set, nothing to do`);
    return;
  }

  // 3. Clear the trigger (and the note) first so a second save can't double-send.
  const role = (udf(UDF_ROLE) || "Account Manager").trim();
  const note = (udf(UDF_NOTE) || "").trim();
  await at.patch("Tickets", {
    id: ticket.id,
    userDefinedFields: [{ name: UDF_SEND, value: null }, { name: UDF_NOTE, value: null }],
  });

  const result = await sendToScalePad({ ticket, role, note, env, at });
  console.log(`Ticket ${ticket.ticketNumber}:`, JSON.stringify(result));

  // 7. Write the outcome back to the ticket as an internal note.
  const body = result.ok
    ? `ScalePad CS task ${result.taskId} created on ${result.clientName} for role "${role}"` +
      (result.assignee ? `, assigned to ${result.assignee}.` : `. Nobody holds that role on the client's account team, so the task is unassigned.`)
    : `Not sent to ScalePad CS: ${result.error}`;
  try {
    await at.post(`Tickets/${ticket.id}/Notes`, {
      ticketID: ticket.id,
      title: result.ok ? "Sent to ScalePad CS" : "ScalePad CS send failed",
      description: body,
      noteType: Number(env.AT_NOTE_TYPE || 1),
      publish: 2, // internal only
    });
  } catch (e) {
    console.error("Write-back note failed", e.message);
  }
}

async function sendToScalePad({ ticket, role, note, env, at }) {
  // 4. Pair the Autotask company with the ScalePad CS client of the same name.
  const company = (await at.get(`Companies/${ticket.companyID}`)).item;
  const name = (company.companyName || "").trim();
  const client = await findScalePadClient(name, env);
  if (!client) return { ok: false, error: `no ScalePad CS client is named "${name}". Check the name matches in Autotask and ScalePad CS.` };

  // 5. Pick the account team member in the chosen role.
  const detail = await sp(env, "GET", `/app/v1/clients/${encodeURIComponent(client.id)}`);
  const team = (detail.client && detail.client.account_team_members) || [];
  const member = team.find(m => (m.role || "").toLowerCase() === role.toLowerCase());

  // 6. Create the task.
  const link = `${(env.AT_WEB_URL || "https://ww2.autotask.net").replace(/\/$/, "")}/Mvc/ServiceDesk/TicketDetail.mvc?ticketId=${ticket.id}`;
  const firstLine = (note.split(/\r?\n/).find(l => l.trim()) || ticket.title || "Follow up").trim();
  const title = truncate(`${firstLine} (Autotask ${ticket.ticketNumber} - ${name})`, 250);

  const doc = { type: "doc", content: [] };
  const para = (text, bold) => doc.content.push(text
    ? { type: "paragraph", content: [{ type: "text", text, ...(bold ? { marks: [{ type: "bold" }] } : {}) }] }
    : { type: "paragraph" });
  const block = text => (text || "").replace(/\r/g, "").split("\n").forEach(l => para(l.trim()));

  if (note) { para("Note from technician", true); block(note); }
  para("Autotask ticket", true);
  para(`${ticket.ticketNumber}: ${ticket.title || ""}`);
  if (ticket.description) block(truncate(ticket.description, 4000));
  para(link);

  const task = await sp(env, "POST", "/app/v1/tasks", {
    client_key: { id: client.id },
    title,
    description_json: JSON.stringify(doc),
    assigned_user_ids: member ? [{ email: member.email }] : [],
  });
  return {
    ok: true,
    taskId: task.id,
    clientName: client.label,
    assignee: member ? `${[member.first_name, member.last_name].filter(Boolean).join(" ")} (${member.email})` : null,
  };
}

async function findScalePadClient(name, env) {
  if (!name) return null;
  const res = await sp(env, "GET", `/app/v1/clients/lookup?search=${encodeURIComponent(name)}&page_size=50`);
  const rows = res.data || [];
  return rows.find(r => r.label === name)
      || rows.find(r => (r.label || "").trim().toLowerCase() === name.toLowerCase())
      || null;
}

/* ---------------- Setup: register the Autotask ticket webhook ---------------- */

async function handleSetup(request, env, url) {
  if (!env.SETUP_TOKEN || url.searchParams.get("token") !== env.SETUP_TOKEN) return new Response("forbidden", { status: 403 });
  const at = await autotask(env);
  const origin = url.origin;
  const out = {};

  // Find the UDF definition id for the trigger field.
  const udfs = await at.post("UserDefinedFieldDefinitions/query", { filter: [{ op: "eq", field: "name", value: UDF_SEND }] });
  const udfDef = (udfs.items || []).find(u => u.name === UDF_SEND);
  if (!udfDef) return json({ error: `Ticket UDF "${UDF_SEND}" not found` }, 400);
  out.udfFieldID = udfDef.id;

  // Reuse an existing webhook that points here, or create one.
  const existing = await at.post("TicketWebhooks/query", { filter: [{ op: "eq", field: "webhookUrl", value: `${origin}/webhook` }] });
  let hook = (existing.items || [])[0];
  if (!hook) {
    const created = await at.post("TicketWebhooks", {
      name: "ScalePad CS - Send to Account Manager",
      webhookUrl: `${origin}/webhook`,
      deactivationUrl: `${origin}/deactivated`,
      secretKey: env.WEBHOOK_SECRET,
      isActive: false,
      isSubscribedToCreateEvents: true,
      isSubscribedToUpdateEvents: true,
      isSubscribedToDeleteEvents: false,
      sendThresholdExceededNotification: false,
    });
    hook = { id: created.itemId };
    out.created = true;
  }
  out.webhookId = hook.id;

  // Subscribe to the trigger UDF.
  try {
    await at.post(`TicketWebhooks/${hook.id}/UdfFields`, { webhookID: hook.id, udfFieldID: udfDef.id, isSubscribedField: true, isDisplayAlwaysField: false });
    out.udfSubscribed = true;
  } catch (e) { out.udfSubscribed = e.message; }

  // Don't call back for the Worker's own updates.
  try {
    const me = await at.post("Resources/query", { filter: [{ op: "eq", field: "userName", value: env.AT_USERNAME }] });
    const rid = ((me.items || [])[0] || {}).id;
    if (rid) {
      await at.post(`TicketWebhooks/${hook.id}/ExcludedResources`, { webhookID: hook.id, resourceID: rid });
      out.excludedResource = rid;
    }
  } catch (e) { out.excludedResource = e.message; }

  // Activate.
  try {
    await at.patch("TicketWebhooks", { id: hook.id, isActive: true, isReady: true });
    out.active = true;
  } catch (e) { out.active = e.message; }

  return json(out);
}

async function handleHealth(env, url) {
  if (!env.SETUP_TOKEN || url.searchParams.get("token") !== env.SETUP_TOKEN) return new Response("ok");
  const out = { secrets: {} };
  for (const k of ["SCALEPAD_API_KEY", "AT_USERNAME", "AT_SECRET", "AT_INTEGRATION_CODE", "WEBHOOK_SECRET"]) out.secrets[k] = !!env[k];
  try { const at = await autotask(env); out.autotaskZone = at.base; out.autotaskOk = !!(await at.get("ThresholdInformation")); } catch (e) { out.autotaskOk = e.message; }
  try { const r = await sp(env, "GET", "/app/v1/clients/lookup?page_size=1"); out.scalepadOk = typeof r.total_count === "number"; } catch (e) { out.scalepadOk = e.message; }
  if (url.searchParams.get("company")) {
    try { const c = await findScalePadClient(url.searchParams.get("company"), env); out.match = c ? { id: c.id, label: c.label } : null; } catch (e) { out.match = e.message; }
  }
  return json(out);
}

/* ---------------- API helpers ---------------- */

async function autotask(env) {
  const z = await fetch(`https://webservices.autotask.net/atservicesrest/v1.0/zoneInformation?user=${encodeURIComponent(env.AT_USERNAME)}`);
  if (!z.ok) throw new Error(`Autotask zone lookup ${z.status}`);
  const base = (await z.json()).url.replace(/\/?$/, "/") + "v1.0/";
  const headers = {
    "Content-Type": "application/json",
    ApiIntegrationcode: env.AT_INTEGRATION_CODE,
    UserName: env.AT_USERNAME,
    Secret: env.AT_SECRET,
  };
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    if (!r.ok) throw new Error(`Autotask ${method} ${path} ${r.status}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  };
  return { base, get: p => call("GET", p), post: (p, b) => call("POST", p, b), patch: (p, b) => call("PATCH", p, b) };
}

async function sp(env, method, path, body) {
  const r = await fetch(SCALEPAD + path, {
    method,
    headers: { "x-api-key": env.SCALEPAD_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`ScalePad ${method} ${path} ${r.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

async function verifySignature(raw, header, secret) {
  if (!secret || !header) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  const expected = "sha1=" + btoa(String.fromCharCode(...new Uint8Array(mac)));
  const given = header.trim();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

const truncate = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s);
const json = (o, status = 200) => new Response(JSON.stringify(o, null, 2), { status, headers: { "Content-Type": "application/json" } });
