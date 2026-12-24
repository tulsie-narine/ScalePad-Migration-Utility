/**
 * ConnectWise PSA (Manage) -> ScalePad CS "Send to Account Manager" Worker
 * ScalePad | Forward Deployment Engineering
 *
 * Flow (one ConnectWise ticket callback):
 *   1. Check the secret token in the callback URL (/callback/<CALLBACK_TOKEN>).
 *   2. Read the ticket from the ConnectWise REST API. Continue only if the
 *      "Send to ScalePad CS" custom field (checkbox) is ticked.
 *   3. Untick it (and clear the note) straight away so a re-save can't send twice.
 *   4. Take the ticket's company name and find the ScalePad CS client with the
 *      same name (exact match, then a case-insensitive match).
 *   5. Read that client's account team and pick the person in the chosen role.
 *   6. Create the ScalePad CS task (note + ticket details + link back).
 *   7. Add an internal note to the ConnectWise ticket with the result.
 *
 * Secrets (Settings -> Variables and Secrets, type "Secret"):
 *   SCALEPAD_API_KEY, CW_COMPANY_ID, CW_PUBLIC_KEY, CW_PRIVATE_KEY, CW_CLIENT_ID,
 *   CALLBACK_TOKEN, SETUP_TOKEN
 * Variables (plain text):
 *   CW_API_URL   e.g. https://staging.connectwisedev.com/v4_6_release/apis/3.0
 *   CW_WEB_URL   e.g. https://staging.connectwisedev.com/v4_6_release (for ticket links)
 */

const CF_SEND = "Send to ScalePad CS";
const CF_ROLE = "Assign ScalePad CS task to";
const CF_NOTE = "Note for Account Manager";
const SCALEPAD = "https://api.scalepad.com";

// ConnectWise cuts custom field captions at 25 characters, so match on the start too.
const sameCaption = (a, b) => {
  a = String(a || "").trim().toLowerCase(); b = String(b || "").trim().toLowerCase();
  return a === b || (a.length >= 20 && b.startsWith(a)) || (b.length >= 20 && a.startsWith(b));
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === "POST" && url.pathname.startsWith("/callback/")) return await handleCallback(request, env, ctx, url);
      if (url.pathname === "/setup") return await handleSetup(env, url);
      if (url.pathname === "/health") return await handleHealth(env, url);
      return new Response("ScalePad CS task bridge for ConnectWise PSA. Endpoints: POST /callback/<token>, /setup, /health", { status: 200 });
    } catch (err) {
      console.error("Unhandled error", err && err.stack || err);
      return new Response("error", { status: 500 });
    }
  },
};

/* ---------------- Callback ---------------- */

async function handleCallback(request, env, ctx, url) {
  const token = decodeURIComponent(url.pathname.slice("/callback/".length));
  if (!env.CALLBACK_TOKEN || !safeEqual(token, env.CALLBACK_TOKEN)) {
    console.warn("Rejected callback: bad token");
    return new Response("forbidden", { status: 403 });
  }
  let evt;
  try { evt = JSON.parse(await request.text()); } catch { return new Response("bad json", { status: 400 }); }
  const action = String(evt.Action || "").toLowerCase();
  const id = Number(evt.ID || evt.Id);
  if (!id || action === "deleted" || (evt.Type && !/ticket/i.test(evt.Type))) return new Response("ignored");

  // Cheap pre-check on the entity in the payload, so most ticket saves cost no API calls.
  try {
    const entity = typeof evt.Entity === "string" ? JSON.parse(evt.Entity) : evt.Entity;
    if (entity && Array.isArray(entity.customFields)) {
      const f = entity.customFields.find(c => sameCaption(c.caption, CF_SEND));
      if (f && f.value !== true && f.value !== "true") return new Response("ignored");
    }
  } catch { /* fall through and read the ticket */ }

  ctx.waitUntil(processTicket(id, env).catch(e => console.error("processTicket failed", id, e && e.stack || e)));
  return new Response("accepted", { status: 202 });
}

async function processTicket(ticketId, env) {
  const cw = connectwise(env);
  const ticket = await cw.get(`service/tickets/${ticketId}`);
  const fields = ticket.customFields || [];
  const cf = caption => (fields.find(c => sameCaption(c.caption, caption)) || {}).value;

  const send = cf(CF_SEND);
  if (!(send === true || send === "true")) {
    console.log(`Ticket ${ticketId}: trigger not set, nothing to do`);
    return;
  }

  // 3. Untick the trigger (and clear the note) first so a second save can't double-send.
  const role = String(cf(CF_ROLE) || "Account Manager").trim();
  const note = String(cf(CF_NOTE) || "").trim();
  const cleared = fields.map(c =>
    sameCaption(c.caption, CF_SEND) ? { ...c, value: false } :
    sameCaption(c.caption, CF_NOTE) ? { ...c, value: null } : c);
  await cw.patch(`service/tickets/${ticketId}`, [{ op: "replace", path: "customFields", value: cleared }]);

  const result = await sendToScalePad({ ticket, role, note, env, cw });
  console.log(`Ticket ${ticketId}:`, JSON.stringify(result));

  // 7. Write the outcome back to the ticket as an internal note.
  const text = result.ok
    ? `Sent to ScalePad CS: task ${result.taskId} created on ${result.clientName} for role "${role}"` +
      (result.assignee ? `, assigned to ${result.assignee}.` : `. Nobody holds that role on the client's account team, so the task is unassigned.`)
    : `Not sent to ScalePad CS: ${result.error}`;
  try {
    await cw.post(`service/tickets/${ticketId}/notes`, { text, internalAnalysisFlag: true, detailDescriptionFlag: false });
  } catch (e) {
    console.error("Write-back note failed", e.message);
  }
}

async function sendToScalePad({ ticket, role, note, env, cw }) {
  // 4. Pair the ConnectWise company with the ScalePad CS client of the same name.
  const name = ((ticket.company && ticket.company.name) || "").trim();
  const client = await findScalePadClient(name, env);
  if (!client) return { ok: false, error: `no ScalePad CS client is named "${name}". Check the name matches in ConnectWise and ScalePad CS.` };

  // 5. Pick the account team member in the chosen role.
  const detail = await sp(env, "GET", `/app/v1/clients/${encodeURIComponent(client.id)}`);
  const team = (detail.client && detail.client.account_team_members) || [];
  const member = team.find(m => (m.role || "").toLowerCase() === role.toLowerCase());

  // The ticket's initial description is its first Detail note.
  let description = "";
  try {
    const notes = await cw.get(`service/tickets/${ticket.id}/notes?orderBy=id%20asc&pageSize=5`);
    const first = (notes || []).find(n => n.detailDescriptionFlag) || (notes || [])[0];
    description = (first && first.text) || "";
  } catch (e) { console.warn("Could not read ticket notes", e.message); }

  // 6. Create the task.
  const web = (env.CW_WEB_URL || "https://staging.connectwisedev.com/v4_6_release").replace(/\/$/, "");
  const link = `${web}/services/system_io/Service/fv_sr100_request.rails?service_recid=${ticket.id}&companyName=${encodeURIComponent(env.CW_COMPANY_ID || "")}`;
  const firstLine = (note.split(/\r?\n/).find(l => l.trim()) || ticket.summary || "Follow up").trim();
  const title = truncate(`${firstLine} (ConnectWise #${ticket.id} - ${name})`, 250);

  const doc = { type: "doc", content: [] };
  const para = (text, bold) => doc.content.push(text
    ? { type: "paragraph", content: [{ type: "text", text, ...(bold ? { marks: [{ type: "bold" }] } : {}) }] }
    : { type: "paragraph" });
  const block = text => (text || "").replace(/\r/g, "").split("\n").forEach(l => para(l.trim()));

  if (note) { para("Note from technician", true); block(note); }
  para("ConnectWise ticket", true);
  para(`#${ticket.id}: ${ticket.summary || ""}`);
  if (description) block(truncate(description, 4000));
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

/* ---------------- Setup: register the ConnectWise ticket callback ---------------- */

async function handleSetup(env, url) {
  if (!env.SETUP_TOKEN || url.searchParams.get("token") !== env.SETUP_TOKEN) return new Response("forbidden", { status: 403 });
  if (!env.CALLBACK_TOKEN) return json({ error: "CALLBACK_TOKEN secret is missing" }, 400);
  const cw = connectwise(env);
  const target = `${url.origin}/callback/${encodeURIComponent(env.CALLBACK_TOKEN)}`;
  const out = {};

  // Filter on the server: a busy ConnectWise can hold well over a page of callbacks.
  const existing = await cw.get(`system/callbacks?pageSize=100&conditions=${encodeURIComponent(`url="${target}"`)}`);
  const mine = (existing || []).find(c => c.url === target);
  if (mine) {
    out.callbackId = mine.id;
    out.created = false;
    if (mine.inactiveFlag) {
      await cw.patch(`system/callbacks/${mine.id}`, [{ op: "replace", path: "inactiveFlag", value: false }]);
      out.reactivated = true;
    }
  } else {
    const created = await cw.post("system/callbacks", {
      description: "ScalePad CS - Send to Account Manager",
      url: target,
      objectId: 1,
      type: "ticket",
      level: "owner",
      inactiveFlag: false,
    });
    out.callbackId = created.id;
    out.created = true;
  }

  // Confirm the custom fields exist on tickets.
  try {
    const t = await cw.get("service/tickets?pageSize=1&fields=id,customFields");
    const caps = (((t || [])[0] || {}).customFields || []).map(c => c.caption);
    const has = name => caps.some(c => sameCaption(c, name));
    out.customFields = { [CF_SEND]: has(CF_SEND), [CF_ROLE]: has(CF_ROLE), [CF_NOTE]: has(CF_NOTE) };
  } catch (e) { out.customFields = e.message; }

  return json(out);
}

async function handleHealth(env, url) {
  if (!env.SETUP_TOKEN || url.searchParams.get("token") !== env.SETUP_TOKEN) return new Response("ok");
  const out = { secrets: {} };
  for (const k of ["SCALEPAD_API_KEY", "CW_COMPANY_ID", "CW_PUBLIC_KEY", "CW_PRIVATE_KEY", "CW_CLIENT_ID", "CALLBACK_TOKEN", "SETUP_TOKEN"]) out.secrets[k] = !!env[k];
  out.cwApiUrl = apiBase(env);
  try { const info = await connectwise(env).get("system/info"); out.connectwiseOk = !!info.version; out.connectwiseVersion = info.version; } catch (e) { out.connectwiseOk = e.message; }
  try { const r = await sp(env, "GET", "/app/v1/clients/lookup?page_size=1"); out.scalepadOk = typeof r.total_count === "number"; } catch (e) { out.scalepadOk = e.message; }
  if (url.searchParams.get("company")) {
    try { const c = await findScalePadClient(url.searchParams.get("company"), env); out.match = c ? { id: c.id, label: c.label } : null; } catch (e) { out.match = e.message; }
  }
  return json(out);
}

/* ---------------- API helpers ---------------- */

const apiBase = env => (env.CW_API_URL || "https://staging.connectwisedev.com/v4_6_release/apis/3.0").replace(/\/$/, "") + "/";

function connectwise(env) {
  const base = apiBase(env);
  const headers = {
    Authorization: "Basic " + btoa(`${env.CW_COMPANY_ID}+${env.CW_PUBLIC_KEY}:${env.CW_PRIVATE_KEY}`),
    ...(env.CW_CLIENT_ID ? { clientId: env.CW_CLIENT_ID } : {}),
    "Content-Type": "application/json",
    Accept: "application/vnd.connectwise.com+json; version=2022.1",
  };
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    if (!r.ok) throw new Error(`ConnectWise ${method} ${path.split("?")[0]} ${r.status}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  };
  return { get: p => call("GET", p), post: (p, b) => call("POST", p, b), patch: (p, b) => call("PATCH", p, b) };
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

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const truncate = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s);
const json = (o, status = 200) => new Response(JSON.stringify(o, null, 2), { status, headers: { "Content-Type": "application/json" } });
