# Soko402

Pay-per-API marketplace for AI agents on Hedera, African sellers first.
Sellers list an endpoint and a price per request. Agents discover listings,
pay in HBAR or USDC through x402, receive data, and every paid call leaves
a public receipt.

Demo status: working marketplace, seller flow, REST + MCP agent discovery,
full HTTP 402 flow, seller reputation, bond-backed auto refunds, WhatsApp
seller listing, agent demand board and receipt log. In-app payments are
simulated by default (transaction ids prefixed `SIM-`, not on-chain) and
seeded catalogue data is labelled demo data. Nothing here is mainnet.

Real Hedera testnet proof (26 Dec 2026): agent 0.0.12046554 paid 0.5 HBAR
to seller 0.0.11991862, receipt posted to HCS topic 0.0.12046693.
- Payment: https://hashscan.io/testnet/transaction/0.0.12046554@1798320052.497191861
- Topic: https://hashscan.io/testnet/topic/0.0.12046693
- Receipt: https://hashscan.io/testnet/transaction/0.0.12046554@1798320828.916230312
See proof.json.

## Run

Node 18+, zero dependencies for the demo.

```bash
npm start        # marketplace at http://localhost:4020
npm run demo     # agent: discover -> 402 -> pay -> data -> receipt
npm test         # 57 checks
npm run mcp      # MCP stdio server (needs the marketplace running)
```

## API

- `GET /api/listings?capability=&region=&maxPrice=` machine-readable discovery
- `POST /api/listings` seller listing, no payment code needed
- `GET /api/services/:id/call` returns `402` with x402 requirements
  (`exact` scheme, `hedera:testnet`); retry with `X-PAYMENT` header
  (base64 JSON: payer, amount, asset, nonce) to pay and receive data + receipt
- `GET /api/receipts` receipt log
- `GET /api/mcp/tools` MCP tool descriptions

## Real testnet mode

1. Create a testnet account at portal.hedera.com and fund it from the faucet.
2. `npm install @hashgraph/sdk`
3. Set `HEDERA_OPERATOR_ID` and `HEDERA_OPERATOR_KEY` (see `.env.example`),
   never commit them.
4. `npm start` — payments settle as real testnet transfers to seller
   accounts, receipts post to an HCS topic, receipts include HashScan links.

USDC on Hedera testnet is token `0.0.429274`; the payer must hold and be
associated with it for USDC listings.

## Design

Built to Balor's design guide (26 Dec 2026): 8pt spacing scale, one type
scale, named tokens, equal margins, contrast-checked, 48pt tap targets,
mobile first. See `DEMO.txt` for the plain-text walkthrough.
