/*
 * Circle payout demo: a payments company (PSP) pays a supplier in USDC.
 *
 * The story, in four steps:
 *   1. Bank money in   The PSP wires USD to Circle Mint. Circle mints the same amount of USDC.
 *   2. Wallets         The PSP gets two wallets it controls: a treasury wallet and a supplier wallet.
 *   3. Fund treasury   The PSP moves USDC from Mint to its treasury wallet on the blockchain.
 *   4. Pay supplier    The treasury pays the supplier in USDC, with an invoice reference.
 *
 * Run (Node.js 20.6 or later, nothing to install):
 *   1. Copy .env.example to .env and fill in your keys
 *   2. node --env-file=.env server.js
 *   3. Open http://localhost:3000
 *
 * Your keys stay on this server. The browser never sees them.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const MINT_BASE = 'https://api-sandbox.circle.com';
const W3S_BASE = 'https://api.circle.com';
const MINT_KEY = process.env.CIRCLE_MINT_SANDBOX_API_KEY || '';
const W3S_KEY = process.env.CIRCLE_WALLETS_TEST_API_KEY || '';
const ENTITY_SECRET = process.env.CIRCLE_ENTITY_SECRET || '';
const BLOCKCHAIN = process.env.WALLET_BLOCKCHAIN || 'ETH-SEPOLIA'; // chain name in Circle Wallets
const MINT_CHAIN = process.env.MINT_CHAIN || 'ETH';                // same chain, as Circle Mint names it (Sepolia in sandbox)
const STATE_FILE = path.join(__dirname, 'state.json');

// ---------- helpers ----------

let state = {};
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { state = {}; }
const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
const uuid = () => crypto.randomUUID();
const explorer = (kind, value) => `https://sepolia.etherscan.io/${kind}/${value}`;

// One call to Circle. Returns the request and response so the page can show them.
async function circle(base, key, method, route, body) {
  if (!key) {
    return { ok: false, status: 0, request: { method, url: base + route, body }, response: { error: 'API key missing in .env' } };
  }
  const res = await fetch(base + route, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  const shownBody = body && body.entitySecretCiphertext ? { ...body, entitySecretCiphertext: '[encrypted, hidden]' } : body;
  return { ok: res.ok, status: res.status, request: { method, url: base + route, body: shownBody }, response: json };
}
const mint = (m, r, b) => circle(MINT_BASE, MINT_KEY, m, r, b);
const w3s = (m, r, b) => circle(W3S_BASE, W3S_KEY, m, r, b);

function fail(call, what) {
  const msg = call.response?.message || call.response?.error || JSON.stringify(call.response);
  const err = new Error(`${what} failed (${call.status}): ${msg}`);
  err.calls = [call];
  throw err;
}

// Wallet actions need your entity secret, encrypted fresh for every request.
let publicKeyPem = null;
async function entitySecretCiphertext() {
  if (!/^[0-9a-fA-F]{64}$/.test(ENTITY_SECRET)) throw new Error('CIRCLE_ENTITY_SECRET in .env must be 64 hex characters');
  if (!publicKeyPem) {
    const r = await w3s('GET', '/v1/w3s/config/entity/publicKey');
    if (!r.ok) fail(r, 'Fetching Circle public key');
    publicKeyPem = r.response.data.publicKey;
  }
  return crypto.publicEncrypt(
    { key: publicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(ENTITY_SECRET, 'hex'),
  ).toString('base64');
}

async function walletUsdc(walletId) {
  const r = await w3s('GET', `/v1/w3s/wallets/${walletId}/balances`);
  const usdc = (r.response?.data?.tokenBalances || []).find((b) => b.token?.symbol === 'USDC');
  return { amount: usdc?.amount || '0', tokenId: usdc?.token?.id, call: r };
}

// ---------- the four steps ----------

const routes = {
  // Where is the money right now?
  'GET /api/overview': async () => {
    const calls = [];
    const out = { keys: { mint: !!MINT_KEY, wallets: !!W3S_KEY, entitySecret: !!ENTITY_SECRET }, state };
    const mb = await mint('GET', '/v1/businessAccount/balances');
    calls.push(mb);
    out.mint = mb.ok ? (mb.response.data.available.find((a) => a.currency === 'USD')?.amount || '0.00') : null;
    if (state.treasury) {
      const t = await walletUsdc(state.treasury.id); calls.push(t.call); out.treasury = t.amount;
      const s = await walletUsdc(state.supplier.id); calls.push(s.call); out.supplier = s.amount;
    }
    out.calls = calls;
    return out;
  },

  // STEP 1: bank money in
  'POST /api/step1': async ({ amount = '100.00' }) => {
    const calls = [];
    if (!state.bankId) {
      const bank = await mint('POST', '/v1/businessAccount/banks/wires', {
        idempotencyKey: uuid(),
        accountNumber: '12340010',
        routingNumber: '121000248',
        billingDetails: { name: 'Demo PSP Ltd', city: 'Boston', country: 'US', line1: '100 Money Street', district: 'MA', postalCode: '01234' },
        bankAddress: { bankName: 'SAN FRANCISCO', city: 'SAN FRANCISCO', country: 'US', line1: '100 Money Street', district: 'CA' },
      });
      calls.push(bank);
      if (!bank.ok) fail(bank, 'Linking the bank account');
      state.bankId = bank.response.data.id; save();
    }
    const ins = await mint('GET', `/v1/businessAccount/banks/wires/${state.bankId}/instructions?currency=USD`);
    calls.push(ins);
    if (!ins.ok) fail(ins, 'Getting wire instructions');
    state.trackingRef = ins.response.data.trackingRef;
    state.beneficiaryAccountNumber = ins.response.data.beneficiaryBank?.accountNumber;
    save();
    const wire = await mint('POST', '/v1/mocks/payments/wire', {
      trackingRef: state.trackingRef,
      amount: { amount: String(amount), currency: 'USD' },
      beneficiaryBank: { accountNumber: state.beneficiaryAccountNumber },
    });
    calls.push(wire);
    if (!wire.ok) fail(wire, 'Simulating the wire');
    return {
      calls,
      summary: [
        `The PSP's bank account is linked to Circle Mint.`,
        `Circle gave the PSP a wire reference (${state.trackingRef}) and its own receiving account (${state.beneficiaryAccountNumber}). That's how Circle knows the money is from this PSP.`,
        `A wire of ${amount} USD was sent (simulated). Circle will mint ${amount} USDC once it lands.`,
        `In the sandbox this can take a few minutes. Click "Refresh" in "Where the money is" to see the Mint balance go up.`,
      ],
    };
  },

  // STEP 2: wallets (custody)
  'POST /api/step2': async () => {
    if (state.treasury) {
      return { calls: [], summary: ['Wallets already exist. Nothing to do.', `Treasury: ${state.treasury.address}`, `Supplier: ${state.supplier.address}`], links: walletLinks() };
    }
    const calls = [];
    const set = await w3s('POST', '/v1/w3s/developer/walletSets', { idempotencyKey: uuid(), name: 'PSP payout demo', entitySecretCiphertext: await entitySecretCiphertext() });
    calls.push(set);
    if (!set.ok) fail(set, 'Creating the wallet set');
    const walletSetId = set.response.data.walletSet.id;
    const wallets = await w3s('POST', '/v1/w3s/developer/wallets', {
      idempotencyKey: uuid(), walletSetId, blockchains: [BLOCKCHAIN], count: 2, accountType: 'SCA', entitySecretCiphertext: await entitySecretCiphertext(),
    });
    calls.push(wallets);
    if (!wallets.ok) fail(wallets, 'Creating the wallets');
    const [treasury, supplier] = wallets.response.data.wallets;
    Object.assign(state, { walletSetId, treasury: { id: treasury.id, address: treasury.address }, supplier: { id: supplier.id, address: supplier.address } });
    save();
    return {
      calls,
      summary: [
        'Two wallets were created on the Ethereum Sepolia test network.',
        `Treasury (the PSP's own money): ${state.treasury.address}`,
        `Supplier (who the PSP will pay): ${state.supplier.address}`,
        'They are developer-controlled: the PSP controls them through Circle\'s API, and every action needs the PSP\'s entity secret. That is the custody model.',
      ],
      links: walletLinks(),
    };
  },

  // STEP 3a: approve the treasury address in Mint (one-time)
  'POST /api/step3/recipient': async () => {
    if (!state.treasury) throw new Error('Do step 2 first (create the wallets).');
    const calls = [];
    if (!state.mintRecipientId) {
      const r = await mint('POST', '/v1/businessAccount/wallets/addresses/recipient', {
        idempotencyKey: uuid(), address: state.treasury.address, chain: MINT_CHAIN, currency: 'USD', description: 'PSP treasury wallet',
      });
      calls.push(r);
      if (!r.ok) fail(r, 'Adding the treasury as a recipient');
      state.mintRecipientId = r.response.data.id; save();
    }
    const list = await mint('GET', '/v1/businessAccount/wallets/addresses/recipient');
    calls.push(list);
    const me = (list.response?.data || []).find((a) => a.id === state.mintRecipientId);
    const status = me?.status || 'unknown';
    return {
      calls,
      summary: [
        'The treasury wallet address is on Mint\'s list of allowed destinations.',
        `Status: ${status}.`,
        status === 'active' || status === 'verified' || status === 'complete'
          ? 'It is approved. You can send USDC to it now.'
          : 'If it is still pending, approve it in the Mint sandbox console (app-sandbox.circle.com), then click this button again to check.',
        'Why: Mint only sends money to addresses a person has approved. It stops funds going to a wrong or unknown wallet.',
      ],
    };
  },

  // STEP 3b: send USDC from Mint to the treasury wallet
  'POST /api/step3/send': async ({ amount = '10.00' }) => {
    if (!state.mintRecipientId) throw new Error('Do step 3a first (approve the treasury address).');
    const r = await mint('POST', '/v1/businessAccount/transfers', {
      idempotencyKey: uuid(), destination: { type: 'verified_blockchain', addressId: state.mintRecipientId }, amount: { amount: String(amount), currency: 'USD' },
    });
    if (!r.ok) fail(r, 'Sending from Mint');
    state.lastMintTransferId = r.response.data.id; save();
    return {
      calls: [r],
      summary: [
        `${amount} USDC is leaving the PSP's Mint account for its treasury wallet on the blockchain.`,
        'Click "Check status" until it says complete, then refresh "Where the money is".',
      ],
    };
  },

  'GET /api/step3/status': async () => {
    if (!state.lastMintTransferId) throw new Error('Nothing sent yet (step 3b).');
    const r = await mint('GET', `/v1/businessAccount/transfers/${state.lastMintTransferId}`);
    if (!r.ok) fail(r, 'Checking the Mint transfer');
    const d = r.response.data;
    return {
      calls: [r],
      summary: [`Status: ${d.status}.`, d.status === 'complete' ? 'The USDC is now in the treasury wallet.' : 'Still moving. Check again in a few seconds.'],
      links: d.transactionHash ? [{ label: 'See it on the blockchain', url: explorer('tx', d.transactionHash) }] : [],
    };
  },

  // STEP 4: pay the supplier
  'POST /api/step4': async ({ amount = '1', invoice = '' }) => {
    if (!state.treasury) throw new Error('Do step 2 first (create the wallets).');
    const { tokenId, amount: before } = await walletUsdc(state.treasury.id);
    if (!tokenId || Number(before) <= 0) throw new Error('The treasury wallet has no USDC yet. Do step 3 first.');
    const refId = invoice || `INV-${Date.now()}`;
    const r = await w3s('POST', '/v1/w3s/developer/transactions/transfer', {
      idempotencyKey: uuid(), walletId: state.treasury.id, tokenId, destinationAddress: state.supplier.address,
      amounts: [String(amount)], feeLevel: 'MEDIUM', refId, entitySecretCiphertext: await entitySecretCiphertext(),
    });
    if (!r.ok) fail(r, 'Paying the supplier');
    state.lastPayoutId = r.response.data.id; save();
    return {
      calls: [r],
      summary: [
        `Paying ${amount} USDC from the treasury to the supplier, with reference ${refId}.`,
        'Circle screens the payment, pays the network fee for you, and sends it. The page checks the status automatically.',
      ],
      poll: true,
    };
  },

  'GET /api/step4/status': async () => {
    if (!state.lastPayoutId) throw new Error('No payment yet (step 4).');
    const r = await w3s('GET', `/v1/w3s/transactions/${state.lastPayoutId}`);
    if (!r.ok) fail(r, 'Checking the payment');
    const t = r.response.data.transaction;
    const done = ['CONFIRMED', 'COMPLETE'].includes(t.state);
    const secs = t.firstConfirmDate ? Math.round((new Date(t.firstConfirmDate) - new Date(t.createDate)) / 1000) : null;
    const summary = [`Status: ${t.state}.`];
    if (done) {
      summary.push(`Settled on the blockchain in ${secs} seconds.`);
      summary.push(`Reference: ${t.refId}. Screened by Circle: ${t.transactionScreeningEvaluation ? 'yes' : 'no'}. Custody: ${t.custodyType}.`);
      summary.push(t.state === 'CONFIRMED' ? 'CONFIRMED means it is on the blockchain. It becomes COMPLETE after a few more blocks.' : 'COMPLETE means it is final.');
    } else if (['FAILED', 'DENIED', 'CANCELLED'].includes(t.state)) {
      summary.push(`It did not go through: ${t.errorReason || 'see the technical details'}.`);
    } else {
      summary.push('Still in progress. Checking again shortly.');
    }
    return {
      calls: [r],
      summary,
      poll: !done && !['FAILED', 'DENIED', 'CANCELLED'].includes(t.state),
      links: t.txHash ? [{ label: 'See it on the blockchain', url: explorer('tx', t.txHash) }] : [],
    };
  },

  // One-time setup helper, only needed if you did not let the console create your entity secret
  'POST /api/setup/ciphertext': async () => ({
    summary: ['Paste this into Circle Console > Wallets > Dev Controlled > Configurator, then click Register. One time only.'],
    ciphertext: await entitySecretCiphertext(),
  }),

  'POST /api/reset': async () => { state = {}; save(); return { summary: ['Demo reset. Saved IDs cleared. Your Circle accounts are not changed.'] }; },
};

function walletLinks() {
  return [
    { label: 'Treasury wallet on the blockchain', url: explorer('address', state.treasury.address) },
    { label: 'Supplier wallet on the blockchain', url: explorer('address', state.supplier.address) },
  ];
}

// ---------- web server ----------

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) { res.writeHead(404); return res.end('Not found'); }
  let body = '';
  for await (const chunk of req) body += chunk;
  let input = {};
  try { input = body ? JSON.parse(body) : {}; } catch { input = {}; }
  try {
    const out = await handler(input);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message, calls: err.calls || [] }));
  }
}).listen(PORT, () => {
  console.log(`Circle payout demo: http://localhost:${PORT}`);
  console.log(`Keys loaded: Mint=${!!MINT_KEY} Wallets=${!!W3S_KEY} EntitySecret=${!!ENTITY_SECRET}`);
});