// Netlify Function: receives { name, email, instagram, result } from the quiz and creates a contact in Systeme.io.
// Secrets and settings come from Netlify environment variables (never put them in index.html):
//   SYSTEMEIO_API_KEY            = Systeme.io public API key (Settings > MCP & API keys)
//   SYSTEMEIO_TAG_ID             = (optional) numeric ID of a tag added to every lead, e.g. to start a welcome email automation
//   SYSTEMEIO_IG_FIELD_SLUG      = (optional) slug of a custom contact field for the Instagram handle
//   SYSTEMEIO_RESULT_FIELD_SLUG  = (optional) slug of a custom contact field for the quiz result

const BASE = "https://api.systeme.io/api";

const reply = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body)
});

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, { ok: false, error: "Method not allowed" });

  let data;
  try { data = JSON.parse(event.body || "{}"); }
  catch (_) { return reply(400, { ok: false, error: "Invalid JSON" }); }

  const name = String(data.name || "").trim().slice(0, 80);
  const email = String(data.email || "").trim().toLowerCase().slice(0, 254);
  const instagram = String(data.instagram || "").trim().slice(0, 60);
  const result = String(data.result || "").trim().slice(0, 80);

  if (!name) return reply(400, { ok: false, error: "Name is required" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { ok: false, error: "Valid email is required" });

  const apiKey = process.env.SYSTEMEIO_API_KEY;
  if (!apiKey) {
    console.error("Missing SYSTEMEIO_API_KEY environment variable");
    return reply(500, { ok: false, error: "Server is not configured" });
  }
  const tagId = parseInt(process.env.SYSTEMEIO_TAG_ID, 10);
  const igSlug = (process.env.SYSTEMEIO_IG_FIELD_SLUG || "").trim();
  const resultSlug = (process.env.SYSTEMEIO_RESULT_FIELD_SLUG || "").trim();

  const headers = { "X-API-Key": apiKey, "Content-Type": "application/json", Accept: "application/json" };

  // Field sets to try, from richest to simplest. If Systeme.io rejects a field name, we fall back
  // so the email is never lost because of a field setting.
  const nameField = { slug: "first_name", value: name };
  const full = [nameField];
  if (igSlug && instagram) full.push({ slug: igSlug, value: instagram });
  if (resultSlug && result) full.push({ slug: resultSlug, value: result });
  const attempts = [full];
  if (full.length > 1) attempts.push([nameField]);
  attempts.push([]);

  const createContact = (fields) =>
    fetch(BASE + "/contacts", {
      method: "POST",
      headers,
      body: JSON.stringify(fields.length ? { email, fields } : { email })
    });

  try {
    let res = null;
    let used = -1;
    for (let i = 0; i < attempts.length; i++) {
      res = await createContact(attempts[i]);
      used = i;
      if (res.ok || (res.status !== 422 && res.status !== 400)) break;
    }

    let contactId = null;
    if (res.ok) {
      const body = await res.json().catch(() => ({}));
      contactId = body.id || null;
      if (used > 0) console.warn("Contact created with fewer fields than requested (check the field slugs in Systeme.io)");
    } else if (res.status === 422) {
      // Every attempt was rejected with 422: most likely the contact already exists.
      // That still counts as a lead; look up its ID so the tag can be added.
      contactId = await findContactId(email, headers);
    } else {
      const text = await res.text();
      console.error("Systeme.io error", res.status, text.slice(0, 500));
      return reply(502, { ok: false, error: "Could not save contact" });
    }

    if (tagId && contactId) {
      try {
        const tagRes = await fetch(`${BASE}/contacts/${contactId}/tags`, {
          method: "POST",
          headers,
          body: JSON.stringify({ tagId })
        });
        if (!tagRes.ok) console.error("Tag error", tagRes.status, (await tagRes.text()).slice(0, 300));
      } catch (err) { console.error("Tag request failed", err && err.message); }
    }

    return reply(200, { ok: true });
  } catch (err) {
    console.error("Systeme.io request failed", err && err.message);
    return reply(502, { ok: false, error: "Could not reach Systeme.io" });
  }
};

async function findContactId(email, headers) {
  try {
    const res = await fetch(`${BASE}/contacts?email=${encodeURIComponent(email)}`, { headers });
    if (!res.ok) return null;
    const d = await res.json();
    const items = d.items || d["hydra:member"] || d.member || [];
    const hit = items.find((c) => String(c.email || "").toLowerCase() === email) || items[0];
    return hit && hit.id ? hit.id : null;
  } catch (_) { return null; }
}
