# Circle payout demo

A payments company (a PSP) pays a supplier in USDC. The page walks through four steps on Circle's test environments and shows what each step means in real life.

```
Bank (USD) → Circle Mint (USDC) → PSP treasury wallet → Supplier wallet
```

1. **Bank money in.** The PSP wires US dollars to Circle. Circle mints the same amount of USDC into the PSP's Mint account. 1 USD in = 1 USDC out. The wire is simulated in the sandbox.
2. **Wallets.** Circle creates two wallets the PSP controls: a treasury wallet and a supplier wallet. Moving money needs the PSP's entity secret.
3. **Fund the treasury.** The treasury address is approved once, then Mint sends USDC to that wallet on Ethereum Sepolia.
4. **Pay the supplier.** The treasury pays the supplier in USDC, with an invoice reference. Circle screens the payment and pays the network fee.

A later step, paying the supplier in local currency through Circle Payments Network, is described on the page but not included here.

## Run it

You need Node.js 20.6 or later. Nothing else to install.

1. Copy `.env.example` to `.env` and fill in your keys.
2. Start the server:

```bash
node --env-file=.env server.js
```

3. Open http://localhost:3000

Keys stay on the server. The browser never sees them. Do not commit `.env`.

## Keys

| Variable | Where to get it |
| --- | --- |
| `CIRCLE_MINT_SANDBOX_API_KEY` | [app-sandbox.circle.com](https://app-sandbox.circle.com) → Developer → API Keys |
| `CIRCLE_WALLETS_TEST_API_KEY` | [console.circle.com](https://console.circle.com) → API Keys (starts with `TEST_API_KEY:`) |
| `CIRCLE_ENTITY_SECRET` | 64 hex characters. Generate with `openssl rand -hex 32`, then register it once in the console under Wallets → Configurator |

Optional: `PORT` (default 3000), `WALLET_BLOCKCHAIN` (default `ETH-SEPOLIA`), `MINT_CHAIN` (default `ETH`).
