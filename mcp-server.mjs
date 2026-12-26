// Minimal MCP-style stdio server (JSON-RPC 2.0, newline delimited).
// Tools: search_services, call_service, get_receipts.
// Talks to the Soko402 HTTP API at BASE_URL (default http://localhost:4020).
import { createInterface } from "node:readline";

const base = process.env.BASE_URL || "http://localhost:4020";

const tools = [
  {
    name: "search_services",
    description: "Search Soko402 pay-per-API listings by capability, region and max price. Prices are per request in HBAR or USDC on Hedera testnet.",
    inputSchema: { type: "object", properties: { capability: { type: "string" }, region: { type: "string" }, maxPrice: { type: "number" } } },
  },
  {
    name: "call_service",
    description: "Buy one call to a listed service: handles the HTTP 402 payment step and returns data plus receipt.",
    inputSchema: { type: "object", properties: { serviceId: { type: "string" } }, required: ["serviceId"] },
  },
  {
    name: "list_demands",
    description: "List open agent demand bounties on Soko402 that sellers can claim.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_receipts",
    description: "List recent Soko402 payment receipts.",
    inputSchema: { type: "object", properties: {} },
  },
];

async function callTool(name, args = {}) {
  if (name === "search_services") {
    const q = new URLSearchParams();
    if (args.capability) q.set("capability", args.capability);
    if (args.region) q.set("region", args.region);
    if (args.maxPrice != null) q.set("maxPrice", String(args.maxPrice));
    if (args.asset) q.set("asset", args.asset);
    if (args.minSuccessRate != null) q.set("minSuccessRate", String(args.minSuccessRate));
    if (args.sort) q.set("sort", args.sort);
    const r = await fetch(`${base}/api/listings?${q}`);
    return r.json();
  }
  if (name === "call_service") {
    const catalogue = await (await fetch(`${base}/api/listings`)).json();
    const listing = catalogue.listings.find((l) => l.id === args.serviceId);
    if (!listing) throw new Error(`Unknown serviceId ${args.serviceId}`);
    const unpaid = await fetch(`${base}${listing.callUrl}`);
    if (unpaid.status !== 402) throw new Error(`Expected 402, got ${unpaid.status}`);
    const payment = Buffer.from(JSON.stringify({
      payer: "mcp-agent", amount: listing.price, asset: listing.asset, nonce: Date.now(),
    })).toString("base64");
    const paid = await fetch(`${base}${listing.callUrl}`, { headers: { "x-payment": payment } });
    return paid.json();
  }
  if (name === "list_demands") {
    const r = await fetch(`${base}/api/demands?status=open`);
    return r.json();
  }
  if (name === "get_receipts") {
    const r = await fetch(`${base}/api/receipts`);
    return r.json();
  }
  throw new Error(`Unknown tool ${name}`);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }) + "\n");
  const fail = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32000, message } }) + "\n");
  try {
    if (msg.method === "initialize") {
      reply({ protocolVersion: "2024-11-05", serverInfo: { name: "soko402", version: "0.1.0" }, capabilities: { tools: {} } });
    } else if (msg.method === "tools/list") {
      reply({ tools });
    } else if (msg.method === "tools/call") {
      const result = await callTool(msg.params?.name, msg.params?.arguments);
      reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }] });
    } else if (msg.id != null) {
      fail(`Unsupported method ${msg.method}`);
    }
  } catch (e) {
    fail(String(e.message || e));
  }
});
