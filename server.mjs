import { createServer as httpCreateServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { settle, postReceipt, refund, adapterMode } from "./hedera-adapter.mjs";
import { computeReputation, staleness, parseWhatsAppListing, extractWhatsAppMessage } from "./features.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const nowIso = (hoursAgo = 0) => new Date(Date.now() - hoursAgo * 3600000).toISOString();

// Seeded demo catalogue. Sellers, prices, bonds and seeded track records are
// DEMO DATA, labelled as such. Live reputation is computed from receipts.
export const listings = [
  { id: "ngn-fx-rates", name: "Nigeria FX Rates", seller: "Lagos Data Co (demo seller)", sellerId: "lagos-data-co",
    capability: "exchange-rates", region: "Nigeria",
    description: "USD, GBP and EUR to NGN official and parallel market rates, updated hourly.",
    endpoint: "https://example.com/fx/ngn", price: 0.01, asset: "USDC", payTo: "0.0.1001",
    bond: { USDC: 5, HBAR: 0 }, updatedAt: nowIso(0.5), staleAfterHours: 2, seeded: true,
    trackRecord: { calls: 1284, successRate: 99.2, avgResponseMs: 180, seeded: true },
    sample: { pair: "USD/NGN", official: 1520.5, parallel: 1545.0, note: "Sample payload for demo" } },
  { id: "airtime-data-prices", name: "Airtime and Data Price Check", seller: "Abuja Mobile Data (demo seller)", sellerId: "abuja-mobile-data",
    capability: "airtime-data-pricing", region: "Nigeria",
    description: "Current airtime and data bundle prices across MTN, Airtel, Glo and 9mobile.",
    endpoint: "https://example.com/telecom/prices", price: 0.5, asset: "HBAR", payTo: "0.0.1002",
    bond: { USDC: 0, HBAR: 10 }, updatedAt: nowIso(1), staleAfterHours: 24, seeded: true,
    trackRecord: { calls: 862, successRate: 98.7, avgResponseMs: 240, seeded: true },
    sample: { network: "MTN", bundle: "1GB 30 days", priceNgn: 350, note: "Sample payload for demo" } },
  { id: "cac-business-check", name: "Business Registration Check", seller: "VerifyNG (demo seller)", sellerId: "verifyng",
    capability: "business-verification", region: "Nigeria",
    description: "Check whether a Nigerian business name is registered and active.",
    endpoint: "https://example.com/verify/business", price: 0.05, asset: "USDC", payTo: "0.0.1003",
    bond: { USDC: 5, HBAR: 0 }, updatedAt: nowIso(3), staleAfterHours: 24, seeded: true,
    trackRecord: { calls: 431, successRate: 97.9, avgResponseMs: 610, seeded: true },
    sample: { business: "Example Technologies", status: "registered", note: "Sample payload for demo" } },
  { id: "lagos-logistics-quote", name: "Lagos Logistics Quote", seller: "MoveIt Lagos (demo seller)", sellerId: "moveit-lagos",
    capability: "logistics-quote", region: "Lagos, Nigeria",
    description: "Same day delivery quote between two Lagos areas by parcel weight.",
    endpoint: "https://example.com/logistics/quote", price: 1, asset: "HBAR", payTo: "0.0.1004",
    bond: { USDC: 0, HBAR: 10 }, updatedAt: nowIso(2), staleAfterHours: 12, seeded: true,
    trackRecord: { calls: 297, successRate: 96.4, avgResponseMs: 420, seeded: true },
    sample: { from: "Ikeja", to: "Lekki", weightKg: 2, quoteNgn: 4500, note: "Sample payload for demo" } },
  { id: "west-africa-weather", name: "West Africa Weather", seller: "Sahel Weather (demo seller)", sellerId: "sahel-weather",
    capability: "weather", region: "West Africa",
    description: "Current conditions and 3 day forecast for West African cities.",
    endpoint: "https://example.com/weather/wa", price: 0.005, asset: "USDC", payTo: "0.0.1005",
    bond: { USDC: 5, HBAR: 0 }, updatedAt: nowIso(0.2), staleAfterHours: 3, seeded: true,
    trackRecord: { calls: 2103, successRate: 99.6, avgResponseMs: 150, seeded: true },
    sample: { city: "Abuja", tempC: 31, condition: "Sunny", note: "Sample payload for demo" } },
  { id: "africa-market-data", name: "African Market Snapshot", seller: "Accra Markets (demo seller)", sellerId: "accra-markets",
    capability: "market-data", region: "Ghana and Kenya",
    description: "Daily snapshot of selected Ghana and Kenya listed stocks and indices.",
    endpoint: "https://example.com/markets/snapshot", price: 0.02, asset: "USDC", payTo: "0.0.1006",
    bond: { USDC: 5, HBAR: 0 }, updatedAt: nowIso(30), staleAfterHours: 24, seeded: true,
    trackRecord: { calls: 518, successRate: 98.1, avgResponseMs: 300, seeded: true },
    sample: { index: "GSE Composite", changePct: 0.42, note: "Sample payload for demo" } },
];

export const receipts = [];
export const refunds = [];
export const alerts = [];
export const demands = [
  { id: "demand-abuja-fuel", wanted: "Verified Abuja fuel prices, updated daily", capability: "fuel-prices",
    region: "Abuja, Nigeria", price: 0.05, asset: "USDC", agent: "demo-agent", status: "open",
    claimedBy: null, listingId: null, demoData: true, at: nowIso(5) },
  { id: "demand-lagos-traffic", wanted: "Lagos traffic levels by major route, every 15 minutes", capability: "traffic",
    region: "Lagos, Nigeria", price: 0.5, asset: "HBAR", agent: "demo-agent", status: "open",
    claimedBy: null, listingId: null, demoData: true, at: nowIso(9) },
];

const ASSET_ID = { USDC: "0.0.429274", HBAR: "0.0.0" };
const ATOMIC = (price, asset) => String(Math.round(price * (asset === "USDC" ? 1e6 : 1e8)));

function json(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body, null, 2));
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}
function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }

function publicListing(l) {
  const { sample, dataPayload, ...rest } = l;
  return {
    ...rest,
    callUrl: `/api/services/${l.id}/call`,
    assetId: ASSET_ID[l.asset],
    amountAtomic: ATOMIC(l.price, l.asset),
    reputation: computeReputation(receipts, l.id),
    freshness: staleness(l),
    demoData: !!l.seeded,
  };
}

function paymentRequirements(listing, resource) {
  const fresh = staleness(listing);
  return {
    x402Version: 2,
    error: "Payment required",
    accepts: [{
      scheme: "exact",
      network: "hedera:testnet",
      asset: ASSET_ID[listing.asset],
      assetSymbol: listing.asset,
      amount: String(listing.price),
      amountAtomic: ATOMIC(listing.price, listing.asset),
      priceLocked: true,
      payTo: listing.payTo,
      resource,
      maxTimeoutSeconds: 60,
      extra: { name: listing.name, seller: listing.seller, stale: fresh.stale, updatedAt: fresh.updatedAt },
    }],
    extensions: { bazaar: { info: {
      name: listing.name, capability: listing.capability, region: listing.region,
      description: listing.description, reputation: computeReputation(receipts, listing.id),
      freshness: fresh,
    } } },
  };
}

// Returns { ok, data, source }. ok=false means paid delivery failed and the
// caller must refund from the seller bond.
async function deliver(listing) {
  if (listing.dataPayload !== undefined && listing.dataPayload !== null) {
    return { ok: true, data: listing.dataPayload, source: "hosted by Soko402 from seller data" };
  }
  if (listing.seeded && listing.sample) {
    return { ok: true, data: listing.sample, source: "seeded sample payload (demo)" };
  }
  try {
    const url = new URL(listing.endpoint);
    const blocked = ["localhost", "127.0.0.1", "::1"].includes(url.hostname) ||
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname);
    if (url.protocol !== "https:" || blocked) throw new Error("endpoint not proxied (https public only)");
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`seller endpoint HTTP ${r.status}`);
    let data;
    try { data = JSON.parse(text); } catch { data = { body: text.slice(0, 2000) }; }
    return { ok: true, data, source: `proxied from seller endpoint, HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, data: null, source: "delivery failed", error: String(e.message || e) };
  }
}

async function queueSellerAlert(listing, text) {
  const alert = {
    id: randomUUID(), channel: "whatsapp", to: listing.sellerPhone || null,
    seller: listing.seller, text, at: new Date().toISOString(),
    status: "queued",
    note: "Queued only. No WhatsApp credentials configured, nothing was sent.",
  };
  if (process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID && alert.to) {
    try {
      const r = await fetch(`https://graph.facebook.com/v21.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to: alert.to, type: "text", text: { body: text } }),
      });
      alert.status = r.ok ? "sent" : "queued";
      alert.note = r.ok ? "Sent via WhatsApp Cloud API." : `WhatsApp send failed HTTP ${r.status}; kept queued.`;
    } catch (e) {
      alert.note = `WhatsApp send error: ${e.message}; kept queued.`;
    }
  }
  alerts.unshift(alert);
  return alert;
}

function makeListing(b) {
  return {
    id: `${slug(b.name)}-${randomUUID().slice(0, 6)}`,
    name: b.name, seller: b.seller || "New seller (demo)",
    sellerId: b.sellerId || slug(b.seller || "new-seller"),
    sellerPhone: b.sellerPhone || null,
    capability: b.capability, region: b.region, description: b.description || "",
    endpoint: b.endpoint, price: Number(b.price),
    asset: b.asset === "HBAR" ? "HBAR" : "USDC",
    payTo: b.payTo || "0.0.9999",
    bond: b.bond || { USDC: b.asset === "HBAR" ? 0 : 1, HBAR: b.asset === "HBAR" ? 5 : 0 },
    updatedAt: new Date().toISOString(), staleAfterHours: b.staleAfterHours ?? 24,
    seeded: false, source: b.source || "web-form",
    dataPayload: b.dataPayload ?? null, demandId: b.demandId || null,
    trackRecord: { calls: 0, successRate: null, avgResponseMs: null, seeded: false },
  };
}

function sellerDashboard(sellerId) {
  const mine = listings.filter((l) => l.sellerId === sellerId);
  const myReceipts = receipts.filter((r) => mine.some((l) => l.id === r.service));
  const earnings = { USDC: 0, HBAR: 0 };
  for (const r of myReceipts) if (r.success) earnings[r.asset] = Math.round((earnings[r.asset] + r.price) * 1e6) / 1e6;
  const bond = { USDC: 0, HBAR: 0 };
  for (const l of mine) { bond.USDC += l.bond?.USDC || 0; bond.HBAR += l.bond?.HBAR || 0; }
  return {
    sellerId,
    seller: mine[0]?.seller || null,
    listings: mine.map(publicListing),
    sales: myReceipts.length,
    successfulSales: myReceipts.filter((r) => r.success).length,
    earnings,
    bond,
    refunds: refunds.filter((r) => mine.some((l) => l.id === r.service)),
    receipts: myReceipts,
    plainWords: mine.length
      ? `You have ${mine.length} listing(s). ${myReceipts.filter((r) => r.success).length} paid call(s) delivered. Earnings so far: ${earnings.USDC} USDC and ${earnings.HBAR} HBAR. Bond held for refunds: ${bond.USDC} USDC and ${bond.HBAR} HBAR.`
      : "No listings for this seller yet.",
  };
}

const MCP_INSTALL = {
  note: "Start the marketplace first (npm start), then add Soko402 to your agent. One command for Claude Code, one config block for Cursor or Claude Desktop.",
  claudeCode: "claude mcp add soko402 -- node /path/to/soko402/demo/mcp-server.mjs",
  cursorOrClaudeDesktop: {
    mcpServers: {
      soko402: {
        command: "node",
        args: ["/path/to/soko402/demo/mcp-server.mjs"],
        env: { BASE_URL: "http://localhost:4020" },
      },
    },
  },
  tools: ["search_services", "call_service", "get_receipts", "list_demands"],
};

export function createServer() {
  return httpCreateServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;
    try {
      if (path === "/" || path === "/index.html") {
        const html = await readFile(join(here, "public", "index.html"), "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(html);
      }

      if (path === "/api/health") {
        return json(res, 200, { ok: true, service: "soko402-demo", paymentMode: adapterMode(),
          listings: listings.length, receipts: receipts.length, refunds: refunds.length,
          demands: demands.length, alertsQueued: alerts.filter((a) => a.status === "queued").length });
      }

      if (path === "/api/listings" && req.method === "GET") {
        const capability = url.searchParams.get("capability");
        const region = url.searchParams.get("region");
        const maxPrice = url.searchParams.get("maxPrice");
        const asset = url.searchParams.get("asset");
        const minSuccess = url.searchParams.get("minSuccessRate");
        const sort = url.searchParams.get("sort");
        let out = listings;
        if (capability) out = out.filter((l) => l.capability.includes(capability.toLowerCase()));
        if (region) out = out.filter((l) => l.region.toLowerCase().includes(region.toLowerCase()));
        if (maxPrice) out = out.filter((l) => l.price <= Number(maxPrice));
        if (asset) out = out.filter((l) => l.asset === asset.toUpperCase());
        if (url.searchParams.get("fresh") === "true") out = out.filter((l) => !staleness(l).stale);
        let pub = out.map(publicListing);
        if (minSuccess) pub = pub.filter((l) => (l.reputation.successRate ?? 0) >= Number(minSuccess));
        if (sort === "reputation") pub.sort((a, b) => b.reputation.score - a.reputation.score);
        if (sort === "price") pub.sort((a, b) => a.price - b.price);
        return json(res, 200, { marketplace: "Soko402", network: "hedera:testnet",
          paymentMode: adapterMode(), count: pub.length, listings: pub });
      }

      if (path === "/api/listings" && req.method === "POST") {
        const b = await readBody(req);
        for (const field of ["name", "endpoint", "price", "region", "capability"]) {
          if (!b[field] && b[field] !== 0) return json(res, 400, { error: `Missing field: ${field}` });
        }
        const listing = makeListing(b);
        listings.unshift(listing);
        return json(res, 201, { listing: publicListing(listing),
          note: "Listing live. Soko402 wraps your endpoint with x402 payment handling, no payment code needed from you." });
      }

      // WhatsApp seller listing: text or voice-note transcript in, hosted listing out.
      if (path === "/api/whatsapp/webhook" && req.method === "POST") {
        const b = await readBody(req);
        const msg = extractWhatsAppMessage(b);
        if (!msg || !msg.text) return json(res, 400, { error: "No WhatsApp text or transcript found in payload" });
        const parsed = parseWhatsAppListing(msg.text);
        if (!parsed.ok) {
          const alert = await queueSellerAlert({ seller: msg.sellerName || "WhatsApp seller", sellerPhone: msg.from },
            `Soko402: we could not list that yet. ${parsed.error}`);
          return json(res, 422, { error: parsed.error, replyAlert: alert });
        }
        const listing = makeListing({
          ...parsed,
          seller: msg.sellerName || "WhatsApp seller",
          sellerPhone: msg.from,
          payTo: msg.payTo || undefined,
          endpoint: "hosted-by-soko402",
          source: `whatsapp-${msg.kind}`,
          dataPayload: msg.data ?? { note: "Seller data pending first update. Send your latest data by WhatsApp to refresh this listing.", listing: parsed.name },
        });
        listing.endpoint = `/api/hosted/${listing.id}`;
        listings.unshift(listing);
        const alert = await queueSellerAlert(listing,
          `Soko402: your listing "${listing.name}" is live at ${listing.price} ${listing.asset} per request. Agents can buy it now. We will message you on every sale.`);
        return json(res, 201, { listing: publicListing(listing), parsed, alert,
          note: "Hosted listing created from WhatsApp message. Seller alert is queued unless WhatsApp credentials are configured; it is not claimed as sent." });
      }

      const hostedMatch = path.match(/^\/api\/hosted\/([^/]+)$/);
      if (hostedMatch) {
        const listing = listings.find((l) => l.id === hostedMatch[1]);
        if (!listing) return json(res, 404, { error: "Hosted listing not found" });
        return json(res, 200, { listing: listing.name, data: listing.dataPayload, updatedAt: listing.updatedAt, freshness: staleness(listing) });
      }

      // Agent demand board.
      if (path === "/api/demands" && req.method === "GET") {
        const status = url.searchParams.get("status");
        const out = status ? demands.filter((d) => d.status === status) : demands;
        return json(res, 200, { count: out.length, demands: out });
      }
      if (path === "/api/demands" && req.method === "POST") {
        const b = await readBody(req);
        if (!b.wanted || b.price == null) return json(res, 400, { error: "Missing field: wanted and price are required" });
        const demand = {
          id: `demand-${slug(b.wanted).slice(0, 32)}-${randomUUID().slice(0, 6)}`,
          wanted: b.wanted, capability: b.capability || slug(b.wanted).split("-").slice(0, 3).join("-"),
          region: b.region || "Africa", price: Number(b.price),
          asset: b.asset === "HBAR" ? "HBAR" : "USDC",
          agent: b.agent || "demo-agent", status: "open", claimedBy: null, listingId: null,
          demoData: false, at: new Date().toISOString(),
        };
        demands.unshift(demand);
        return json(res, 201, { demand, note: "Demand posted. Sellers can claim it and start earning per request." });
      }
      const claimMatch = path.match(/^\/api\/demands\/([^/]+)\/claim$/);
      if (claimMatch && req.method === "POST") {
        const demand = demands.find((d) => d.id === claimMatch[1]);
        if (!demand) return json(res, 404, { error: "Demand not found" });
        if (demand.status !== "open") return json(res, 409, { error: `Demand already ${demand.status}` });
        const b = await readBody(req);
        const listing = makeListing({
          name: b.name || demand.wanted, seller: b.seller || "Demand seller",
          sellerPhone: b.sellerPhone || null, capability: demand.capability, region: demand.region,
          description: `Fulfils agent demand: ${demand.wanted}`,
          endpoint: b.endpoint || "hosted-by-soko402", price: demand.price, asset: demand.asset,
          payTo: b.payTo, source: "demand-board", demandId: demand.id,
          dataPayload: b.data ?? (b.endpoint ? null : { note: "Seller data pending first update.", wanted: demand.wanted }),
        });
        if (!b.endpoint) listing.endpoint = `/api/hosted/${listing.id}`;
        listings.unshift(listing);
        demand.status = "claimed"; demand.claimedBy = listing.seller; demand.listingId = listing.id;
        const alert = await queueSellerAlert(listing,
          `Soko402: you claimed the demand "${demand.wanted}". Your listing is live at ${listing.price} ${listing.asset} per request.`);
        return json(res, 201, { demand, listing: publicListing(listing), alert });
      }

      const dashMatch = path.match(/^\/api\/sellers\/([^/]+)\/dashboard$/);
      if (dashMatch) return json(res, 200, sellerDashboard(decodeURIComponent(dashMatch[1])));
      if (path === "/api/sellers") {
        const ids = [...new Set(listings.map((l) => l.sellerId))];
        return json(res, 200, { sellers: ids.map((id) => ({ sellerId: id, seller: listings.find((l) => l.sellerId === id).seller })) });
      }

      if (path === "/api/alerts") return json(res, 200, { count: alerts.length, alerts });
      if (path === "/api/refunds") return json(res, 200, { count: refunds.length, refunds });
      if (path === "/api/mcp/install") return json(res, 200, MCP_INSTALL);

      const callMatch = path.match(/^\/api\/services\/([^/]+)\/call$/);
      if (callMatch) {
        const listing = listings.find((l) => l.id === callMatch[1]);
        if (!listing) return json(res, 404, { error: "Service not found" });
        const resource = `/api/services/${listing.id}/call`;
        const paymentHeader = req.headers["x-payment"];
        if (!paymentHeader) return json(res, 402, paymentRequirements(listing, resource));
        let payment;
        try { payment = JSON.parse(Buffer.from(paymentHeader, "base64").toString()); }
        catch { return json(res, 400, { error: "X-PAYMENT header is not base64 JSON" }); }
        // Price guard: exact locked price only. Underpay AND overcharge rejected.
        if (Number(payment.amount) !== listing.price || payment.asset !== listing.asset ||
            (payment.payTo && payment.payTo !== listing.payTo) ||
            (payment.assetId && payment.assetId !== ASSET_ID[listing.asset])) {
          return json(res, 402, { ...paymentRequirements(listing, resource),
            error: "Payment must match the locked price, asset and payTo exactly. Underpayment and overcharge are both rejected." });
        }
        const started = Date.now();
        const settlement = await settle({ sellerAccount: listing.payTo, amount: listing.price, asset: listing.asset });
        const delivered = await deliver(listing);
        const receipt = {
          id: randomUUID(), service: listing.id, serviceName: listing.name, seller: listing.seller,
          price: listing.price, asset: listing.asset, assetId: ASSET_ID[listing.asset],
          payer: payment.payer || "demo-agent", success: delivered.ok,
          responseMs: Date.now() - started, txId: settlement.txId, paymentMode: settlement.mode,
          hashscanUrl: settlement.hashscanUrl, freshness: staleness(listing),
          at: new Date().toISOString(),
        };
        listing.trackRecord.calls += 1;

        if (!delivered.ok) {
          // Auto refund from seller bond.
          const bondBefore = listing.bond[listing.asset] || 0;
          const covered = Math.min(bondBefore, listing.price);
          listing.bond[listing.asset] = Math.round((bondBefore - covered) * 1e6) / 1e6;
          const refundResult = await refund({ payerAccount: payment.payer, amount: listing.price, asset: listing.asset });
          const refundRecord = {
            id: randomUUID(), service: listing.id, seller: listing.seller,
            amount: listing.price, asset: listing.asset, payer: receipt.payer,
            reason: delivered.error, bondBefore, bondAfter: listing.bond[listing.asset],
            bondCovered: covered, bondShortfall: Math.round((listing.price - covered) * 1e6) / 1e6,
            mode: refundResult.mode, txId: refundResult.txId, hashscanUrl: refundResult.hashscanUrl,
            note: refundResult.note, at: new Date().toISOString(),
          };
          refunds.unshift(refundRecord);
          receipt.refund = refundRecord;
          receipt.hcs = await postReceipt(receipt);
          receipts.unshift(receipt);
          await queueSellerAlert(listing,
            `Soko402: a paid call to "${listing.name}" failed (${delivered.error}). ${listing.price} ${listing.asset} was refunded to the agent from your bond. Bond left: ${listing.bond[listing.asset]} ${listing.asset}.`);
          return json(res, 502, { error: "Seller delivery failed. Agent refunded from seller bond.",
            detail: delivered.error, receipt, refund: refundRecord });
        }

        receipt.hcs = await postReceipt(receipt);
        receipts.unshift(receipt);
        const alert = await queueSellerAlert(listing,
          `Soko402 sale: "${listing.name}" sold for ${listing.price} ${listing.asset} to agent ${receipt.payer}. Receipt ${receipt.id.slice(0, 8)}.`);
        return json(res, 200, { data: delivered.data, source: delivered.source, receipt,
          sellerAlert: { status: alert.status, note: alert.note } }, {
          "x-payment-response": Buffer.from(JSON.stringify({ txId: settlement.txId, mode: settlement.mode })).toString("base64"),
        });
      }

      if (path === "/api/receipts") {
        return json(res, 200, { count: receipts.length, paymentMode: adapterMode(), receipts });
      }

      if (path === "/api/mcp/tools") {
        return json(res, 200, {
          tools: [
            { name: "search_services", description: "Search Soko402 listings by capability, region, max price, asset and minimum success rate. Sort by reputation. Prices per request in HBAR or USDC on Hedera testnet.", inputSchema: { type: "object", properties: { capability: { type: "string" }, region: { type: "string" }, maxPrice: { type: "number" }, asset: { type: "string" }, minSuccessRate: { type: "number" }, sort: { type: "string" } } } },
            { name: "call_service", description: "Call a listed service. First call returns HTTP 402 with locked price; retry with X-PAYMENT header to pay exactly and receive data plus receipt. Failed delivery auto-refunds from seller bond.", inputSchema: { type: "object", properties: { serviceId: { type: "string" } }, required: ["serviceId"] } },
            { name: "get_receipts", description: "List recent payment receipts with service, price, success, response time and transaction id.", inputSchema: { type: "object", properties: {} } },
            { name: "list_demands", description: "List open agent demand bounties sellers can claim.", inputSchema: { type: "object", properties: {} } },
          ],
          install: MCP_INSTALL,
          note: "Run `npm run mcp` for the stdio MCP server exposing these tools.",
        });
      }

      return json(res, 404, { error: "Not found", path });
    } catch (e) {
      return json(res, 500, { error: String(e.message || e) });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4020);
  createServer().listen(port, () => {
    console.log(`Soko402 demo at http://localhost:${port}  paymentMode=${adapterMode()}`);
  });
}

// Vercel Node entry: default export must be a function or server.
export default createServer();
