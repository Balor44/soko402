// Payment + receipt adapter.
//
// Default mode: SIMULATED. No on-chain transaction happens. Transaction ids
// are prefixed "SIM-" so they can never be mistaken for HashScan records.
//
// Real mode: set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY (testnet account
// from portal.hedera.com, funded by the faucet) and install the SDK:
//   npm install @hashgraph/sdk
// Then settle() submits a real testnet TransferTransaction to the seller
// account and postReceipt() writes to an HCS topic (created on first use,
// or set HEDERA_RECEIPT_TOPIC_ID). Real tx ids get a HashScan testnet link.
import { randomUUID } from "node:crypto";

export function adapterMode() {
  return process.env.HEDERA_OPERATOR_ID && process.env.HEDERA_OPERATOR_KEY
    ? "hedera-testnet"
    : "simulated";
}

async function realClient() {
  let sdk;
  try {
    sdk = await import("@hashgraph/sdk");
  } catch {
    throw new Error(
      "Real testnet mode needs the SDK: run `npm install @hashgraph/sdk` in demo/",
    );
  }
  const client = sdk.Client.forTestnet();
  client.setOperator(
    process.env.HEDERA_OPERATOR_ID,
    process.env.HEDERA_OPERATOR_KEY,
  );
  return { sdk, client };
}

export async function settle({ sellerAccount, amount, asset }) {
  if (adapterMode() === "simulated") {
    return {
      mode: "simulated",
      txId: `SIM-${randomUUID()}`,
      hashscanUrl: null,
      note: "Simulated settlement. No on-chain transaction. Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY (testnet) for real settlement.",
    };
  }
  const { sdk, client } = await realClient();
  try {
    // HBAR amounts are in HBAR; USDC on Hedera testnet is token 0.0.429274 (6 dp).
    const tx =
      asset === "USDC"
        ? new sdk.TransferTransaction()
            .addTokenTransfer("0.0.429274", process.env.HEDERA_OPERATOR_ID, -Math.round(amount * 1e6))
            .addTokenTransfer("0.0.429274", sellerAccount, Math.round(amount * 1e6))
        : new sdk.TransferTransaction()
            .addHbarTransfer(process.env.HEDERA_OPERATOR_ID, new sdk.Hbar(-amount))
            .addHbarTransfer(sellerAccount, new sdk.Hbar(amount));
    const response = await tx.execute(client);
    await response.getReceipt(client);
    const txId = response.transactionId.toString();
    return {
      mode: "hedera-testnet",
      txId,
      hashscanUrl: `https://hashscan.io/testnet/transaction/${txId}`,
      note: "Settled on Hedera testnet.",
    };
  } finally {
    client.close();
  }
}

let cachedTopicId = process.env.HEDERA_RECEIPT_TOPIC_ID || null;

export async function postReceipt(receipt) {
  if (adapterMode() === "simulated") {
    return { mode: "simulated", topicId: null, sequenceNumber: null, hashscanUrl: null };
  }
  const { sdk, client } = await realClient();
  try {
    if (!cachedTopicId) {
      const created = await new sdk.TopicCreateTransaction()
        .setTopicMemo("Soko402 receipts")
        .execute(client);
      const receipt0 = await created.getReceipt(client);
      cachedTopicId = receipt0.topicId.toString();
    }
    const submitted = await new sdk.TopicMessageSubmitTransaction()
      .setTopicId(cachedTopicId)
      .setMessage(JSON.stringify(receipt))
      .execute(client);
    const record = await submitted.getReceipt(client);
    return {
      mode: "hedera-testnet",
      topicId: cachedTopicId,
      sequenceNumber: record.topicSequenceNumber?.toString() ?? null,
      hashscanUrl: `https://hashscan.io/testnet/topic/${cachedTopicId}`,
    };
  } finally {
    client.close();
  }
}

// Refund from the seller bond. Real on-chain only when an operator key that
// controls the bond account is configured (HEDERA_OPERATOR_ID/KEY). Without
// it we return mode "bond-ledger" and NO tx id, never a fake HashScan link.
export async function refund({ payerAccount, amount, asset }) {
  if (adapterMode() === "simulated" || !payerAccount || !String(payerAccount).startsWith("0.0.")) {
    return {
      mode: "bond-ledger",
      txId: null,
      hashscanUrl: null,
      note: "Refund recorded against seller bond ledger. On-chain refund needs the bond operator key configured; none was used.",
    };
  }
  const { sdk, client } = await realClient();
  try {
    const tx =
      asset === "USDC"
        ? new sdk.TransferTransaction()
            .addTokenTransfer("0.0.429274", process.env.HEDERA_OPERATOR_ID, -Math.round(amount * 1e6))
            .addTokenTransfer("0.0.429274", payerAccount, Math.round(amount * 1e6))
        : new sdk.TransferTransaction()
            .addHbarTransfer(process.env.HEDERA_OPERATOR_ID, new sdk.Hbar(-amount))
            .addHbarTransfer(payerAccount, new sdk.Hbar(amount));
    const response = await tx.execute(client);
    await response.getReceipt(client);
    const txId = response.transactionId.toString();
    return { mode: "hedera-testnet", txId, hashscanUrl: `https://hashscan.io/testnet/transaction/${txId}`, note: "Refund settled on Hedera testnet from bond account." };
  } finally {
    client.close();
  }
}
