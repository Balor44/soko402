import fs from 'fs';
import { Client, PrivateKey, AccountId, TransferTransaction, Hbar, TopicCreateTransaction, TopicMessageSubmitTransaction, AccountBalanceQuery } from '@hashgraph/sdk';

const env = Object.fromEntries(fs.readFileSync('.env.testnet','utf8').trim().split('\n').map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1)]}));
const payerKey = PrivateKey.fromStringECDSA(env.HEDERA_PAYER_KEY);
const payerEvm = env.HEDERA_PAYER_EVM;
const sellerId = AccountId.fromString(env.HEDERA_SELLER_ID);

// Resolve payer account id from mirror node by EVM alias
const mirror = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${payerEvm}`).then(r=>r.json());
console.log('mirror account:', mirror.account, 'balance tinybar:', mirror.balance?.balance);
if (!mirror.account) { console.error('No account yet for EVM address', JSON.stringify(mirror).slice(0,300)); process.exit(1); }
const payerId = AccountId.fromString(mirror.account);

const client = Client.forTestnet();
client.setOperator(payerId, payerKey);

// 1. Real payment: 0.5 HBAR agent -> seller (airtime/data listing price)
const payTx = await new TransferTransaction()
  .addHbarTransfer(payerId, new Hbar(-0.5))
  .addHbarTransfer(sellerId, new Hbar(0.5))
  .setTransactionMemo('Soko402 agent purchase: airtime/data pricing API')
  .execute(client);
const payReceipt = await payTx.getReceipt(client);
const payTxId = payTx.transactionId.toString();
console.log('PAYMENT status:', payReceipt.status.toString(), 'tx:', payTxId);

// 2. Create HCS receipt topic
const topicTx = await new TopicCreateTransaction().setTopicMemo('Soko402 receipts').execute(client);
const topicReceipt = await topicTx.getReceipt(client);
const topicId = topicReceipt.topicId.toString();
console.log('TOPIC:', topicId, 'tx:', topicTx.transactionId.toString());

// 3. Post receipt to HCS
const receiptMsg = JSON.stringify({service:'airtime-data-pricing', price:'0.5 HBAR', payer:payerId.toString(), seller:sellerId.toString(), paymentTx:payTxId, success:true, ts:new Date().toISOString()});
const msgTx = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(receiptMsg).execute(client);
const msgReceipt = await msgTx.getReceipt(client);
console.log('RECEIPT status:', msgReceipt.status.toString(), 'tx:', msgTx.transactionId.toString(), 'seq:', msgReceipt.topicSequenceNumber?.toString());

const bal = await new AccountBalanceQuery().setAccountId(payerId).execute(client);
console.log('payer balance after:', bal.hbars.toString());

const proof = { payerId:payerId.toString(), payerEvm, sellerId:sellerId.toString(), paymentTx:payTxId, paymentHashscan:`https://hashscan.io/testnet/transaction/${payTxId}`, topicId, topicHashscan:`https://hashscan.io/testnet/topic/${topicId}`, receiptTx:msgTx.transactionId.toString(), receiptHashscan:`https://hashscan.io/testnet/transaction/${msgTx.transactionId.toString()}`, amount:'0.5 HBAR', service:'airtime-data-pricing', ts:new Date().toISOString() };
fs.writeFileSync('proof.json', JSON.stringify(proof,null,2));
console.log(JSON.stringify(proof,null,2));
client.close();
