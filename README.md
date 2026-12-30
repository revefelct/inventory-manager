# Inventory Manager

[![tests](https://github.com/revefelct/inventory-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/revefelct/inventory-manager/actions/workflows/ci.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE) ![node](https://img.shields.io/badge/node-22%2B-black.svg)

A brand-agnostic inventory, barcode-label and scan-to-sell register system for small stores. Free to download, run and rebrand. See [ARCHITECTURE.md](ARCHITECTURE.md) for how it works and why it is built this way.

Inventory, barcode labels, a scan-to-sell register, and a usage statement for each billing period (1st-14th and 15th-end of month) for billing per item sold.

## What it does
- **Add stock:** name, category, size, what you paid, list price, quantity. Every item gets its own code (`INV-0001`) and a printable QR code label (name, size, price, shop name; each can be turned off). A classic barcode label is available as an option.
- **Register:** scan the QR code with the phone camera or a 2D (imager) USB/Bluetooth scanner, or type the code. Confirm the price, choose the quantity; the items are marked sold and profit is shown.
- **Import from another app:** upload a CSV (or paste rows from a spreadsheet) exported from Shopify, Square, eBay, Google Sheets, Excel or similar. Columns are matched automatically, you review and fix problems, and every item gets a new code and QR label. Sold history comes across with its profit. Old SKUs are kept so existing barcodes still scan. Re-uploading the same file is blocked.
- **Inventory:** filters, search, totals, estimated profit on unsold stock, edit, delete, undo a sale, CSV export.
- **Usage and billing (owner only):** one billable event = one item marked sold, counted once per item (undo and re-sell is not charged twice). Adding stock is free. Monthly statement with count, rate, optional cap and minimum, and a detail CSV of sales. Deleting a item never reduces a past bill.
- **Accounts:** one owner plus staff logins. Staff can add stock and ring up sales. Only the owner can edit/delete/undo, see billing, export and back up.
- **Backup:** owner can download a full database copy from the Account tab.

## Run it locally
```
npm install
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm start
# open http://localhost:3000
npm test        # 55 API checks and 10 payment checks
```
Needs Node 22.5 or newer. If you skip ADMIN_PASSWORD on first start, a temporary password is printed in the server log.

## Which way to run it
| Option | Website needed? | Good for | Limits |
|---|---|---|---|
| **Shop computer** (`npm start` on the counter PC) | No | One register with a USB scanner. Free. Works with no internet. | One computer only. You must back up the data file. Phone camera needs https, so it won't work this way. |
| **Hosted** (Docker host with a disk, steps below) | Yes, but the host gives you the address | Phone camera scanning, several devices, you can see the billing | Costs a few dollars a month. |
| **Shared demo page** | No | A trial week | Your account owns it, no logins, no enforced billing. |

## Deploy it for a client
Fastest path on Fly.io: install the Fly CLI, run `fly auth login`, then `./deploy.sh` and answer the questions. It creates the app, disk and settings, deploys, and prints the login. The manual steps below do the same thing by hand.

It is one small Node server with a SQLite file. Any host that runs a Docker container **and gives it a persistent disk** works (Fly.io, Render, Railway, a $5 VPS, etc.). Check each host's current docs and pricing.

1. Push this folder to a private Git repo, or deploy it directly with the host's CLI.
2. Create a service from the `Dockerfile`. Run **one** instance only (SQLite is a single file).
3. Attach a persistent volume mounted at `/data`.
4. Set the environment variables from `.env.example`. At minimum: `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `BUSINESS_NAME`, `RATE_PER_LOG`.
5. Make sure it is served over **https** (required for phone camera scanning). Hosts provide this automatically; add a custom domain if the client wants one.
6. Open the URL, sign in as the owner, change the password, add staff logins, add one test item, print its label, scan it, and sell it.
7. Delete the test item and hand over the URL.

Health check endpoint: `/healthz`.

## Rebuild the demo page
`node scripts/build-demo.js out.html` bundles this same front end into one file backed by an in-browser data layer (`demo/glue.js`). Publish that file as the shared demo.

## Billing
Set `RATE_PER_LOG`, `IMPORT_RATE_PER_LOG` (already-sold items brought in by file import; defaults to 0 = free; in-stock imports are free and bill only when sold) and optionally `MONTHLY_CAP` and `MONTHLY_MINIMUM`. The monthly total is `max(minimum, min(cap, sales × rate))`. The client sees the statement on the Account tab; you can ask them to send you the details CSV or view it yourself with their login. This app does not charge cards. Invoice the client monthly from the statement.

The client controls the server, so the rate shown is whatever is in the environment. If you need the billing numbers to be tamper-proof, host it yourself and give the client only a login.

## Scanning hardware
- **Phone camera:** works for QR codes with no extra hardware (needs https).
- **USB/Bluetooth scanner:** it must be a 2D *imager* scanner to read QR codes. Older laser scanners only read 1D barcodes. If the client already owns a laser scanner, switch the label to *Barcode* on the Account tab.
- The scanner types the code and presses Enter, so no setup is needed on the computer.
- Each QR code contains only the item's code (for example `INV-0001`), not prices or costs.

## Labels
Default label is 2.25 × 1.25 in (`LABEL_WIDTH_IN`, `LABEL_HEIGHT_IN`). On the Account tab choose *Label roll* (one label per page, for thermal label printers), *Sticker sheet* (30 per US Letter page, Avery 5160/8160 size, for any ordinary printer), or *Plain paper* (a grid to cut out). Choose the label printer in the browser print dialog and set scale to 100%.

## Backups and security
- Download a backup weekly (Account tab), or snapshot the `/data` volume with your host.
- Passwords are hashed (scrypt); sessions are httpOnly cookies; logins are rate limited.
- Restore a backup by stopping the app, replacing `/data/inventory.db`, and starting it again.

## Forgot a password

On the live site (after deploying this version), run in PowerShell:

```
fly ssh console -a <your-app-name> -C "node /app/reset-password.js owner@example.com"
```

It prints a new password (add a second argument to choose your own, 8+ characters). Sign in with it, then change it under Account.

## Team

Account > Team has a **Modify** button next to everyone (owner included) to edit name and email. Passwords are changed by the person under Account > Change password.

## Billing periods, baskets and prepaid credits

- **Periods:** the 1st to the 14th, and the 15th to the end of the month. Each settles on the next 1st or 15th. Only items marked sold are billed.
- **Baskets:** the Register takes several items for one customer, each with its own price, and completes them as one sale. Reports and the Today panel show customers, items per customer and average basket. Square or Apple Pay stays the real payment record.
- **Billing pipeline (Account):** shows what billing would be if everything in stock sold, and a prepay price with a discount (`PREPAY_DISCOUNT`, default 0.2 = 20% off). The owner taps Prepay, which records a request (shown to him as a green Requested state; he can cancel it in red). You see it with `node billing.js status`. Nothing is added until you confirm payment.
- **Operator commands** (run on the server, the owner cannot do these from the app):

      fly ssh console -a <your-app-name> -C "node /app/billing.js status"
      fly ssh console -a <your-app-name> -C "node /app/billing.js credits 500 paid 11/16"
      fly ssh console -a <your-app-name> -C "node /app/billing.js reset-sales"

  `credits` adds prepaid credits; each new sale uses a credit before it is billed. `reset-sales` clears the billed-sales log (for example to wipe test data) and does not touch inventory.


**Deleted or undone sales and billing:** a sale that is undone or deleted within `BILLING_GRACE_HOURS` (default 24) is taken off the bill, so mistakes and test data never get charged. Older sales stay billed even if the item is deleted later. Set it to 0 to never refund. To wipe all billing records (for example after testing), run `node /app/billing.js reset-sales`.

## One item, many sizes
- An item (name + category + condition) is one **product** with one product code (for example `INV-0001`). Its sizes live under it, and the inventory shows `M 2 left of 3`, `XS 2 left of 2`, and `4 of 6 in stock`.
- Add several sizes in one go with "+ Add another size". Adding the same item again later (or importing it) joins the existing product instead of creating a new one.
- Every size has one label code: product code + size (`INV-0001-M`). Scanning it sells one unit of that size. If someone else sells the same unit first, the basket swaps in another of that size.
- Selling decrements that size only. Undo sale puts it back. Billing is unchanged: one charge per sale.
- Existing inventory is grouped automatically the first time the new version starts. Older printed labels still scan.
- `npm test` (API) and `npm run test:e2e` (browser, needs Playwright) cover this.

## Taking card payments (Stripe or Square)
Both are optional and can be added at deploy time or later (`fly secrets set ...`). With either connected, the register gets a **Card · QR link** option: the basket becomes a payment, the customer scans a QR and pays on their phone, and the sale is recorded only after the provider confirms it. Cash and **Card · my terminal** are recorded straight away.

| Setting | What it is |
|---|---|
| `STRIPE_SECRET_KEY` | Stripe secret (or restricted) key: `sk_test_...` to try it, `sk_live_...` for real money |
| `STRIPE_WEBHOOK_SECRET` | optional, `whsec_...`; webhook to `https://<app>.fly.dev/api/webhooks/stripe`, event `checkout.session.completed` |
| `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID` | Square access token and location; `SQUARE_ENV=sandbox` to try it |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | optional; webhook to `https://<app>.fly.dev/api/webhooks/square`, events `payment.updated`, `order.updated` |
| `TAX_RATE` | sales tax percent (the owner can change it under Account) |
| `PUBLIC_URL` | the app's address (the deploy script sets it) |

Webhooks make confirmation instant; without them the register checks every few seconds, which also works.

How it behaves: units in an open payment are held (nobody else can sell them) for 35 minutes. The status always comes from asking the provider, never from a webhook body or a redirect. If a customer pays but the sale can't be recorded, or a card sale is undone or deleted later, it is listed under Account > "Card refunds to issue" so it is never forgotten. Refunds themselves are still issued in the Stripe or Square dashboard.

**Try it with test keys before going live:** Stripe test card `4242 4242 4242 4242`; Square sandbox test cards. Tests: `npm test` (API and payments against mock providers), `npm run test:e2e` and `node test/e2e-pay.js` (browser).

## Printing labels to a Bluetooth printer

Phone browsers can't print to Bluetooth label printers directly. On iPhone/iPad the Print buttons open
"Print N labels": **Send to printer app** makes a PDF (one label per page, sized `LABEL_WIDTH_IN` x `LABEL_HEIGHT_IN`,
default 2.25 x 1.25 in) and opens the share sheet. Choose your printer's app (for example Jadens Printer), pick the same label size there, and print.
If the share sheet is unavailable, **Save the PDF** puts it in Files; open it from there with the printer's app.

## Sizes: one row per size, or shorthand

Add each size on its own row (M x 3, XS x 2). Typing `XS-2/M-3` in the size box also works: it is read as 2 XS and 3 M
(clothing sizes only; shoe sizes like 10.5 or pants like 32x30 are never treated as quantities). Databases that already
hold units saved as "XS-2/M-3" are split into the right sizes the first time the new version starts.

## Making sure the update reached the site

After every deploy open `https://<app>.fly.dev/healthz`. It must read `ok v2.5`. The sidebar shows the same version,
and an open page that is older than the server shows a "Reload now" bar. Deploy scripts build with `--no-cache`.

## Branding it for a store

Set `BUSINESS_NAME` and `SKU_PREFIX` (see `.env.example`). With no logo files the app shows a plain letter mark. To use a store's own logo, add `public/brand/logo.png` (wide, on a black background) and `public/brand/mark-96.png` (square), and replace the four icons in `public/brand/` (`favicon-48`, `apple-touch-icon`, `icon-192`, `mark-512`).

Upgrading from an older install: if `kickz.db` already exists next to the new `inventory.db` path, the app keeps using it, so no data is hidden.

## Security
See [SECURITY.md](SECURITY.md) for what's protected and the known limits.
