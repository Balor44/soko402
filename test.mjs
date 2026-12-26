import { createServer } from "./server.mjs";
import { parseWhatsAppListing, computeReputation, staleness } from "./features.mjs";

const server = createServer();
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}`;
let passed = 0, failed = 0;
function check(name, cond) {
  if (!cond) { console.error(`FAIL ${name}`); process.exitCode = 1; failed++; }
  else { console.log(`PASS ${name}`); passed++; }
}
const payHeader = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const post = (path, body) => fetch(`${base}${path}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

// --- parser unit tests ---
for (const [text, price, asset] of [
  ["I sell daily Lagos market prices, 0.02 USDC per request", 0.02, "USDC"],
  ["List my Abuja fuel prices at 0.5 HBAR each", 0.5, "HBAR"],
  ["Sell: Kenya weather data for 0.01 USDC per call, region Kenya", 0.01, "USDC"],
  ["Please list verified Abuja fuel prices, price is $0.05 per request", 0.05, "USDC"],
  ["selling Enugu transport fares 1 HBAR per request", 1, "HBAR"],
]) {
  const p = parseWhatsAppListing(text);
  check(`parser: ${text.slice(0, 40)}`, p.ok && p.price === price && p.asset === asset && p.name.length > 3);
}
check("parser rejects no price", !parseWhatsAppListing("hello, I have data").ok);
check("reputation math", (() => {
  const r = computeReputation([
    { service: "a", payer: "x", success: true, responseMs: 100 },
    { service: "a", payer: "x", success: true, responseMs: 300 },
    { service: "a", payer: "y", success: false, responseMs: 200 },
  ], "a");
  return r.sales === 3 && r.successRate === 66.7 && r.avgResponseMs === 200 && r.repeatBuyers === 1 && r.uniqueBuyers === 2;
})());
check("staleness flags old data", staleness({ updatedAt: new Date(Date.now() - 30 * 3600000).toISOString(), staleAfterHours: 24 }).stale === true);
check("staleness fresh data", staleness({ updatedAt: new Date().toISOString(), staleAfterHours: 24 }).stale === false);

// --- core marketplace ---
const health = await (await fetch(`${base}/api/health`)).json();
check("health ok, simulated mode", health.ok && health.paymentMode === "simulated");

const all = await (await fetch(`${base}/api/listings`)).json();
check("at least 6 seeded listings", all.count >= 6);
check("seeded listings labelled demo data", all.listings.filter((l) => l.seeded).every((l) => l.demoData));
check("USDC and HBAR listings both present", all.listings.some((l) => l.asset === "USDC") && all.listings.some((l) => l.asset === "HBAR"));
check("USDC asset id is 0.0.429274", all.listings.filter((l) => l.asset === "USDC").every((l) => l.assetId === "0.0.429274"));
check("listings carry reputation and freshness", all.listings.every((l) => l.reputation && l.freshness && typeof l.freshness.stale === "boolean"));
check("one seeded listing flagged stale", all.listings.some((l) => l.freshness.stale));

const filtered = await (await fetch(`${base}/api/listings?region=Nigeria`)).json();
check("region filter works", filtered.count >= 3 && filtered.listings.every((l) => l.region.includes("Nigeria")));
const usdcOnly = await (await fetch(`${base}/api/listings?asset=USDC`)).json();
check("asset filter works", usdcOnly.listings.every((l) => l.asset === "USDC"));
const freshOnly = await (await fetch(`${base}/api/listings?fresh=true`)).json();
check("fresh filter drops stale", freshOnly.listings.every((l) => !l.freshness.stale));

const listing = all.listings.find((l) => l.id === "ngn-fx-rates");
const unpaid = await fetch(`${base}${listing.callUrl}`);
check("unpaid call returns 402", unpaid.status === 402);
const req = await unpaid.json();
check("402 carries hedera:testnet exact scheme", req.accepts[0].network === "hedera:testnet" && req.accepts[0].scheme === "exact");
check("402 price locked with atomic amount", req.accepts[0].priceLocked === true && req.accepts[0].amountAtomic === "10000" && req.accepts[0].asset === "0.0.429274");

const underpaid = await fetch(`${base}${listing.callUrl}`, { headers: { "x-payment": payHeader({ payer: "t", amount: 0, asset: listing.asset }) } });
check("underpayment rejected with 402", underpaid.status === 402);
const overpaid = await fetch(`${base}${listing.callUrl}`, { headers: { "x-payment": payHeader({ payer: "t", amount: listing.price * 2, asset: listing.asset }) } });
check("overcharge rejected with 402", overpaid.status === 402);
const wrongAsset = await fetch(`${base}${listing.callUrl}`, { headers: { "x-payment": payHeader({ payer: "t", amount: listing.price, asset: "HBAR" }) } });
check("wrong asset rejected with 402", wrongAsset.status === 402);

async function buy(l, payer) {
  const r = await fetch(`${base}${l.callUrl}`, { headers: { "x-payment": payHeader({ payer, amount: l.price, asset: l.asset, nonce: Date.now() }) } });
  return { status: r.status, body: await r.json() };
}
const first = await buy(listing, "test-agent");
check("paid call returns 200 with data", first.status === 200 && !!first.body.data);
check("receipt tx id is SIM-prefixed, no HashScan claim", first.body.receipt.txId.startsWith("SIM-") && first.body.receipt.hashscanUrl === null);
check("receipt has service, price, success, responseMs", !!first.body.receipt.service && first.body.receipt.price === listing.price && first.body.receipt.success && typeof first.body.receipt.responseMs === "number");
check("seller alert queued, not claimed sent", first.body.sellerAlert.status === "queued");
await buy(listing, "test-agent");
await buy(listing, "other-agent");

const afterSales = await (await fetch(`${base}/api/listings?capability=exchange-rates`)).json();
const rep = afterSales.listings[0].reputation;
check("reputation computed from receipts", rep.sales === 3 && rep.successRate === 100 && rep.repeatBuyers === 1 && rep.uniqueBuyers === 2 && rep.score > 0);
const sorted = await (await fetch(`${base}/api/listings?sort=reputation`)).json();
check("sort by reputation puts proven seller first", sorted.listings[0].reputation.score >= sorted.listings[1].reputation.score);
const minRep = await (await fetch(`${base}/api/listings?minSuccessRate=100`)).json();
check("minSuccessRate filter works", minRep.listings.every((l) => l.reputation.successRate >= 100) && minRep.count >= 1);

// --- seller listing + auto refund on failed delivery ---
const created = await post("/api/listings", { name: "Kenya Fuel Prices", seller: "Nairobi Data", endpoint: "https://example.com/fuel", price: 0.01, asset: "USDC", region: "Kenya", capability: "fuel-prices" });
check("seller listing flow creates listing", created.status === 201);
const createdBody = await created.json();
check("new listing has refund bond", createdBody.listing.bond.USDC > 0);
const discoverable = await (await fetch(`${base}/api/listings?capability=fuel-prices`)).json();
check("new listing discoverable", discoverable.count >= 1);

// Failing seller: endpoint is not public https, delivery must fail and refund.
const failCreated = await post("/api/listings", { name: "Broken Data Feed", seller: "Broken Co", endpoint: "http://localhost:9/feed", price: 0.5, asset: "HBAR", region: "Nigeria", capability: "broken-feed", bond: { USDC: 0, HBAR: 5 } });
const failListing = (await failCreated.json()).listing;
const failedBuy = await buy(failListing, "unlucky-agent");
check("failed delivery returns 502", failedBuy.status === 502);
check("auto refund record created", !!failedBuy.body.refund && failedBuy.body.refund.amount === 0.5 && failedBuy.body.refund.asset === "HBAR");
check("bond deducted by refund amount", failedBuy.body.refund.bondBefore === 5 && failedBuy.body.refund.bondAfter === 4.5);
check("refund honesty: bond-ledger, no fake tx", failedBuy.body.refund.mode === "bond-ledger" && failedBuy.body.refund.txId === null && failedBuy.body.refund.hashscanUrl === null);
const refunds = await (await fetch(`${base}/api/refunds`)).json();
check("refund log holds the refund", refunds.count === 1);

// --- WhatsApp listing ---
const wa = await post("/api/whatsapp/webhook", { from: "+2347000000000", sellerName: "Mama Nkechi Markets",
  text: "I sell daily Lagos market prices, 0.02 USDC per request",
  data: { market: "Mile 12 Lagos", tomatoBasketNgn: 45000 } });
const waBody = await wa.json();
check("WhatsApp message creates hosted listing", wa.status === 201 && waBody.listing.price === 0.02 && waBody.listing.asset === "USDC" && waBody.listing.source.startsWith("whatsapp"));
check("WhatsApp seller alert queued not sent", waBody.alert.status === "queued" && /not.*sent|Queued only/i.test(waBody.alert.note));
const waBuy = await buy(waBody.listing, "market-agent");
check("WhatsApp hosted listing sells seller data", waBuy.status === 200 && waBuy.body.data.tomatoBasketNgn === 45000);
const waVoice = await post("/api/whatsapp/webhook", { from: "+2347000000001", sellerName: "Voice Seller",
  transcript: "List my Abuja fuel prices at 0.5 HBAR each", data: { petrolNgnPerLitre: 950 } });
check("voice-note transcript creates listing", waVoice.status === 201 && (await waVoice.json()).listing.asset === "HBAR");
const waMeta = await post("/api/whatsapp/webhook", { entry: [{ changes: [{ value: { messages: [{ from: "2347000000002", text: { body: "Sell: Kenya weather data for 0.01 USDC per call, region Kenya" } }] } }] }] });
check("Meta webhook shape creates listing", waMeta.status === 201);
const waBad = await post("/api/whatsapp/webhook", { from: "+2347", text: "hello I have data" });
check("WhatsApp message without price rejected with guidance", waBad.status === 422);

// --- demand board ---
const demands0 = await (await fetch(`${base}/api/demands?status=open`)).json();
check("demand board lists open demands", demands0.count >= 2);
const newDemand = await post("/api/demands", { wanted: "Verified Enugu fuel prices daily", price: 0.05, asset: "USDC", region: "Enugu, Nigeria", agent: "fuel-agent" });
const demandBody = await newDemand.json();
check("agent posts demand", newDemand.status === 201 && demandBody.demand.status === "open");
const claim = await post(`/api/demands/${demandBody.demand.id}/claim`, { seller: "Enugu Data", data: { petrolNgnPerLitre: 970 } });
const claimBody = await claim.json();
check("seller claims demand, listing linked", claim.status === 201 && claimBody.demand.status === "claimed" && claimBody.listing.demandId === demandBody.demand.id && claimBody.listing.price === 0.05);
const claimBuy = await buy(claimBody.listing, "fuel-agent");
check("claimed demand listing sells", claimBuy.status === 200 && claimBuy.body.data.petrolNgnPerLitre === 970);
const reclaim = await post(`/api/demands/${demandBody.demand.id}/claim`, { seller: "Late Seller" });
check("double claim rejected", reclaim.status === 409);

// --- dashboard, alerts, MCP ---
const dash = await (await fetch(`${base}/api/sellers/lagos-data-co/dashboard`)).json();
check("seller dashboard earnings and plain words", dash.earnings.USDC === 0.03 && dash.successfulSales === 3 && dash.plainWords.includes("Earnings"));
const alerts = await (await fetch(`${base}/api/alerts`)).json();
check("alerts all honestly queued without credentials", alerts.count > 0 && alerts.alerts.every((a) => a.status === "queued"));
const mcpInstall = await (await fetch(`${base}/api/mcp/install`)).json();
check("MCP one-click install snippets", mcpInstall.claudeCode.includes("claude mcp add soko402") && !!mcpInstall.cursorOrClaudeDesktop.mcpServers.soko402);
const mcpTools = await (await fetch(`${base}/api/mcp/tools`)).json();
check("MCP tools include list_demands", mcpTools.tools.some((t) => t.name === "list_demands"));

const receipts = await (await fetch(`${base}/api/receipts`)).json();
check("receipt log holds purchases incl failure", receipts.count >= 6 && receipts.receipts.some((r) => !r.success && r.refund));

const home = await (await fetch(`${base}/`)).text();
check("homepage renders Soko402 and new panels", home.includes("Soko402") && home.includes("African APIs") &&
  home.includes("Sell by WhatsApp") && home.includes("Agent demand board") &&
  home.includes("Seller dashboard") && home.includes("Add Soko402 to your agent"));

console.log(`${passed} checks passed, ${failed} failed`);
server.close();
