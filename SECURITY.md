# Security

## What's in place
- **Passwords**: scrypt with a per-user salt; unknown usernames are verified against a dummy hash so response time doesn't reveal which accounts exist.
- **Sessions**: random tokens, stored only as hashes, in an `HttpOnly`, `SameSite` cookie. Lock-out after repeated failures, per account and per IP (memory-bounded).
- **CSRF**: state-changing requests must be same-origin JSON.
- **Headers**: strict Content-Security-Policy, no inline script.
- **SQL**: every query is parameterised; the only interpolated values are constants or a sanitised backup path.
- **Webhooks**: Stripe/Square signatures checked with a constant-time compare; Stripe timestamps expire after 5 minutes.
- **CSV export**: cells that start with `= + - @` are neutralised so a hostile item name can't run as a spreadsheet formula.
- **Dependencies**: `npm audit` is clean (0 vulnerabilities); there are no native modules.

## Known limits (be aware before putting real money through it)
- Stripe and Square are covered by mock tests only, never live. Run a real test-mode payment first.
- The login lock-out lives in memory and resets on restart. Behind a proxy, set `trust proxy` correctly or all users share one IP.
- The Docker image runs as root. Fine for a single-tenant Fly volume; run as a non-root user if you move to shared hosting.
- A temporary admin password is printed to the log on first start. Change it immediately and clear the logs.
- No 2FA, no audit log, and password reset is CLI-only (`node reset-password.js`).
- SQLite has one writer. Plenty for a shop; not for hundreds of concurrent tills.

## Reporting a problem
Open a private security advisory on this repo (Security tab → Report a vulnerability).
