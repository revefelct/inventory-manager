# Architecture

One small Node process, one SQLite file, no framework on the client. It is built so a shop owner can run it on a counter PC, and so it can be hosted for a few dollars a month.

```mermaid
flowchart LR
  subgraph Phone_or_PC["Phone or shop computer"]
    UI["Plain JS app<br/>(register, inventory, labels)"]
    CAM["Camera / USB scanner"]
    PDF["Label PDF<br/>(built in the browser)"]
  end
  subgraph Server["Node 22 process"]
    API["Express API<br/>auth, CSRF guard, rate limits"]
    BILL["Usage billing"]
    PAY["Payment adapters<br/>Stripe / Square"]
  end
  DB[("SQLite file<br/>node:sqlite")]
  CAM --> UI
  UI --> API
  UI --> PDF
  API --> DB
  API --> BILL --> DB
  API --> PAY
  PAY -- "signed webhooks" --> API
```

## Decisions worth a look

**One row per physical unit.** A product (name + category + condition) has many units, one row each. "5 hoodies, 3 M and 2 XS" is five rows grouped under one product code. Selling a unit flips that row, so the count per size can never drift out of sync with reality, and two people scanning the same unit can't both sell it.

**Sizes can't be misread as quantities.** Shorthand like `XS-2/M-3` means two XS and three M. A shoe size like `10.5` or a pant size like `32x30` is never read as a quantity. A migration repairs older rows that were saved the wrong way.

**Zero native dependencies.** The database is Node's built-in `node:sqlite`, so installs never compile anything and the Docker image stays small.

**Labels are made on the device.** Each label is drawn on a canvas and packed into a PDF in the browser, one page per label at the exact label size. That PDF is handed to a Bluetooth printer app through the phone's share sheet, so no printer driver or cloud service is involved.

**Payments are held, not assumed.** A card sale puts a hold on the unit, then confirms it from a signed webhook. If a customer pays after the unit sold elsewhere, it is flagged for refund and never double sold. Amounts that don't match are never accepted.

**The server never trusts the browser.** Passwords use scrypt. State-changing requests must be same-origin JSON (a cross-site form can't send that). Webhooks are verified with HMAC over the raw body. A strict Content-Security-Policy blocks inline scripts.

**Stale-deploy protection.** `/healthz` reports the running version, assets carry a version query string, and the app shows a "Reload now" banner if the server is newer than the page. This exists because a stale front end once cost a day of debugging.

## Tests

`npm test` runs 55 API checks and 10 payment checks against mock providers. `npm run test:e2e` drives a real browser (Playwright) through the register, labels and payment flows.
