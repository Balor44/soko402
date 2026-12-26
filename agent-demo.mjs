// End-to-end agent demo: discover -> 402 -> pay -> data -> receipt.
// Starts its own server on an ephemeral port unless BASE_URL is set.
import { createServer } from "./server.mjs";

let base = process.env.BASE_URL;
let server = null;
if (!base) {
  server = createServer();
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
}
console.log(`Soko402 agent demo against ${base}`);

const search = await (await fetch(`${base}/api/listings?capability=exchange-rates&region=Nigeria`)).json();
console.log(`1. Discovery: ${search.count} service(s), paymentMode=${search.paymentMode}`);
const listing = search.listings[0];
console.log(`   Picked: ${listing.name} — ${listing.price} ${listing.asset}/request, region ${listing.region}`);

const unpaid = await fetch(`${base}${listing.callUrl}`);
const requirements = await unpaid.json();
console.log(`2. Unpaid call: HTTP ${unpaid.status}`);
console.log(`   Requires ${requirements.accepts[0].amount} ${requirements.accepts[0].assetSymbol} to ${requirements.accepts[0].payTo} on ${requirements.accepts[0].network} (scheme ${requirements.accepts[0].scheme})`);
if (unpaid.status !== 402) throw new Error("Expected HTTP 402");

const payment = Buffer.from(JSON.stringify({
  payer: "demo-agent", amount: listing.price, asset: listing.asset, nonce: Date.now(),
})).toString("base64");
const paid = await fetch(`${base}${listing.callUrl}`, { headers: { "x-payment": payment } });
const result = await paid.json();
console.log(`3. Paid call: HTTP ${paid.status}, mode=${result.receipt.paymentMode}`);
console.log(`   Data: ${JSON.stringify(result.data)}`);
console.log(`   Source: ${result.source}`);
console.log(`4. Receipt: service=${result.receipt.service} price=${result.receipt.price} ${result.receipt.asset} success=${result.receipt.success} responseMs=${result.receipt.responseMs}`);
console.log(`   txId=${result.receipt.txId}${result.receipt.hashscanUrl ? ` HashScan: ${result.receipt.hashscanUrl}` : " (simulated, not on-chain)"}`);

const receipts = await (await fetch(`${base}/api/receipts`)).json();
console.log(`5. Receipt log now holds ${receipts.count} receipt(s).`);
if (paid.status !== 200 || !result.receipt.success) throw new Error("Demo failed");
console.log("DEMO OK");
if (server) server.close();
