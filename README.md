# Kamal Traders Stock Register

The existing stock register now uses a Cloudflare Worker and D1 for protected, shared online inventory. The Worker serves the website and API from one origin, so the browser does not need a Worker URL, admin key, or manual sync control.

## Architecture and data safety

- `index.html` contains the existing application interface, but no embedded inventory seed data.
- `workers/worker.js` handles login, secure sessions, state reads/writes, and the one-time import.
- `workers/migrations/` creates the D1 inventory, session, login-attempt, and password-override tables.
- `data/stock-data.json` remains the old GitHub backup/source and is excluded from Worker assets by `.assetsignore`.
- The import script reads the latest GitHub inventory and requires at least 308 uniquely identified items. It only inserts into an empty D1 database; it cannot overwrite an existing import.
- Each save uses a D1 revision compare-and-swap. A stale browser receives a conflict rather than silently replacing another device's changes. Offline changes remain in the browser and are available as a recovery download.
- The app uses `localStorage` as a cache, not as the authority for initial sign-in. Cloud state is loaded first. Pending local edits can be replayed only when their recorded cloud revision still matches.
- No customer, sales, or transaction ledger existed in the inspected application/data model; this conversion preserves the inventory data model rather than inventing additional records.

## Before deploying

1. Use a new application password of at least 10 characters. Prefer longer and unique; never reuse a password shared in chat.
2. The protected app and API are hosted on the Cloudflare Worker. A GitHub Pages copy of `index.html` redirects visitors to that Worker so authentication stays same-origin; publish the updated `index.html` to `main` if you want to keep a GitHub Pages entry link.
3. If the GitHub repository is public, its current JSON backup may still be publicly readable. Make the repository private if possible and retain a safe backup before changing repository visibility.
4. The canonical app URL is the Cloudflare `workers.dev` URL. GitHub Pages is only an optional redirect entry point; inventory changes are stored in D1, not synchronized to the GitHub JSON backup.

## Create and configure D1

From the project directory, create the database:

```powershell
npx wrangler@3.114.17 d1 create kamal-traders-stock-data
```

Copy the returned database ID into `database_id` in `wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`. Keep the binding name `STOCK_DB`.

Apply all pending schema migrations:

```powershell
npx wrangler@3.114.17 d1 migrations apply kamal-traders-stock-data --remote
```

## Configure credentials and deploy

The username is configured as `AUTH_USERNAME = "kamal"` in `wrangler.toml`. The password itself is never put in the frontend or repository. The initial password hash is a Worker secret; password changes from Settings store only a hash in D1.

Generate a PBKDF2-SHA256 hash locally. The script prompts without echoing the password and prints only its hash:

```powershell
python scripts\hash-password.py
```

Set the returned hash as a Cloudflare secret:

```powershell
npx wrangler@3.114.17 secret put AUTH_PASSWORD_HASH
```

Paste the hash at Wrangler's secure prompt. Also set a fresh, random, temporary migration key as a secret:

```powershell
npx wrangler@3.114.17 secret put MIGRATION_KEY
```

Deploy the Worker and its static assets:

```powershell
npx wrangler@3.114.17 deploy
```

The `.assetsignore` allowlist includes only `index.html`. The Worker source, SQL migrations, scripts, Git metadata, and old JSON inventory are not published as website assets.

After signing in, use **Settings → Change account password** to update the password. You cannot view the existing password; the form verifies the current one and saves only a salted hash. Other devices are signed out.

### Forgotten-password reset

Use the Cloudflare admin reset from the project directory:

1. Generate a new password hash with `python scripts\hash-password.py` and set it with `npx wrangler@3.114.17 secret put AUTH_PASSWORD_HASH`.
2. Remove the D1 password override so the Worker uses the new secret:

   ```powershell
   npx wrangler@3.114.17 d1 execute kamal-traders-stock-data --remote --command "DELETE FROM password_credentials WHERE id = 1;"
   ```

Never share the generated hash or password. A reset does not delete inventory.

## Import the live inventory once

Set the deployed Worker URL and the same temporary migration key in the current PowerShell session (do not save the key in a file):

```powershell
$env:STOCK_APP_URL = "https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev"
$env:MIGRATION_KEY = "the-temporary-migration-key-you-configured"
node scripts\migrate-stock-data.mjs
```

The script fetches the latest `data/stock-data.json` from the existing GitHub repository, validates item IDs and the 308-item minimum, then asks the Worker to initialize D1. A successful response prints the item, category, supplier-rate, and revision totals. If the database is already initialized, the Worker returns a conflict and leaves all stored data unchanged.

After confirming the import and signing in successfully, remove the temporary migration secret:

```powershell
npx wrangler@3.114.17 secret delete MIGRATION_KEY
Remove-Item Env:\MIGRATION_KEY
Remove-Item Env:\STOCK_APP_URL
```

Then open the Worker URL and sign in with username `kamal` and the new password. Do not use **Publish local data** or any old Pages/Worker workflow; the new app loads D1 after authentication and synchronizes edits automatically.

## Development checks

Run the Worker API tests:

```powershell
node --test workers\worker.test.mjs
```

The app is intentionally cloud-first. Opening `index.html` directly from disk does not provide an authenticated inventory service; use the deployed Worker URL.
