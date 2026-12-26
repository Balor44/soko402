// Soko402 feature logic: reputation, staleness, WhatsApp listing parser.
// Pure functions, unit tested in test.mjs.

export function computeReputation(receipts, listingId) {
  const mine = receipts.filter((r) => r.service === listingId);
  const sales = mine.length;
  const successes = mine.filter((r) => r.success).length;
  const buyers = new Map();
  for (const r of mine) buyers.set(r.payer, (buyers.get(r.payer) || 0) + 1);
  const repeatBuyers = [...buyers.values()].filter((n) => n > 1).length;
  const avgResponseMs = sales
    ? Math.round(mine.reduce((s, r) => s + (r.responseMs || 0), 0) / sales)
    : null;
  const successRate = sales ? Math.round((successes / sales) * 1000) / 10 : null;
  // Score 0-100: success dominates, repeat buyers and volume add trust.
  const score = sales
    ? Math.round(
        (successRate / 100) * 70 +
          Math.min(repeatBuyers, 10) * 2 +
          Math.min(sales, 100) * 0.1,
      )
    : 0;
  return {
    sales,
    successes,
    failures: sales - successes,
    successRate,
    avgResponseMs,
    uniqueBuyers: buyers.size,
    repeatBuyers,
    score,
    source: "computed from Soko402 receipts",
  };
}

export function staleness(listing, now = Date.now()) {
  const updatedAt = listing.updatedAt ? Date.parse(listing.updatedAt) : null;
  const staleAfterMs = (listing.staleAfterHours ?? 24) * 3600 * 1000;
  const ageMs = updatedAt ? now - updatedAt : null;
  return {
    updatedAt: listing.updatedAt || null,
    ageHours: ageMs == null ? null : Math.round((ageMs / 3600000) * 10) / 10,
    staleAfterHours: listing.staleAfterHours ?? 24,
    stale: ageMs != null && ageMs > staleAfterMs,
  };
}

const ASSET_RE = /(\d+(?:\.\d+)?)\s*(USDC|HBAR)\b/i;
const DOLLAR_RE = /\$\s*(\d+(?:\.\d+)?)/;

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// Parse a WhatsApp seller message into a listing draft.
// Examples:
//  "I sell daily Lagos market prices, 0.02 USDC per request"
//  "List my Abuja fuel prices at 0.5 HBAR each"
//  "Sell: Kenya weather data for 0.01 USDC per call, region Kenya"
//  "Please list verified Abuja fuel prices, price is $0.05 per request"
export function parseWhatsAppListing(text) {
  const raw = String(text || "").trim();
  if (!raw) return { ok: false, error: "Empty message" };

  let price = null;
  let asset = null;
  const m = raw.match(ASSET_RE);
  if (m) {
    price = Number(m[1]);
    asset = m[2].toUpperCase();
  } else {
    const d = raw.match(DOLLAR_RE);
    if (d) {
      price = Number(d[1]);
      asset = "USDC";
    }
  }
  if (price == null || !(price > 0)) {
    return { ok: false, error: "No price found. Say e.g. 0.02 USDC per request." };
  }

  // Strip price phrase and command words to get the product name.
  let name = raw
    .replace(ASSET_RE, " ")
    .replace(DOLLAR_RE, " ")
    .replace(/\b(per request|per call|each|price is|priced at|at|for)\b/gi, " ")
    .replace(/^(please\s+)?(i\s+)?(want to\s+)?(sell|list|selling)\b[:\s]*/i, "")
    .replace(/^(my|the)\s+/i, "")
    .replace(/,\s*region\s+[^,]+$/i, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.:-]+|[\s,.:-]+$/g, "")
    .trim();
  if (!name) return { ok: false, error: "No product name found in message" };
  name = name.charAt(0).toUpperCase() + name.slice(1);

  const regionMatch = raw.match(/\bregion[:\s]+([A-Za-z][A-Za-z\s]*?)(?:,|$)/i);
  const knownPlaces = ["Lagos", "Abuja", "Nigeria", "Kenya", "Ghana", "Accra", "Nairobi", "West Africa", "Enugu", "Kano", "Ibadan"];
  const place = knownPlaces.find((p) => new RegExp(`\\b${p}\\b`, "i").test(raw));
  const region = regionMatch ? regionMatch[1].trim() : place || "Africa";

  return {
    ok: true,
    name,
    price,
    asset,
    region,
    capability: slug(name).split("-").slice(0, 4).join("-"),
    description: `Listed by WhatsApp message: "${raw}"`,
  };
}

// Extract text + sender from Meta WhatsApp webhook shape or a simple shape.
export function extractWhatsAppMessage(body) {
  if (!body || typeof body !== "object") return null;
  if (body.text || body.transcript) {
    return {
      from: body.from || body.phone || null,
      text: body.text || body.transcript,
      kind: body.transcript && !body.text ? "voice-note-transcript" : "text",
      sellerName: body.sellerName || null,
      payTo: body.payTo || null,
      data: body.data ?? null,
    };
  }
  const msg = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
  if (msg) {
    return {
      from: msg.from || null,
      text: msg.text?.body || msg.audio?.transcript || msg.voice?.transcript || null,
      kind: msg.text ? "text" : "voice-note-transcript",
      sellerName: null,
      payTo: null,
      data: null,
    };
  }
  return null;
}
