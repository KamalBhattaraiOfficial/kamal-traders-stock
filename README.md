# Kamal Traders Stock Register — GitHub Cloud Edition

This project preserves the existing Stock Register interface and adds optional GitHub-backed cloud storage through a Cloudflare Worker.

## What is included

- `index.html` — existing stock register with cloud connection controls in Settings.
- `data/stock-data.json` — initial data imported from the supplied `kamal-traders-stock-backup.json` (307 item records and the supplied category order).
- `workers/worker.js` — secure API proxy. The GitHub token is stored only as a Cloudflare Worker secret.

Purchase costs can be edited from each row's Actions menu. Settings includes an editable purchase-rate table for every inventory item.
The Sales Rates table shows one column per quantity tier. Choose **All items · Hide profit** to hide profit/loss figures without hiding prices; changing rates preserves the previous rates in the item's history.
New items can be entered with optional, multiple quantity-based sale rates in the Add Item form.

The app continues to use browser local storage as a fallback. When connected, edits are automatically synchronized after a short debounce. A cloud conflict or network error is shown in Settings; local changes remain in the browser.

## 1. Create the GitHub repository

1. Create a repository, preferably **Private**, e.g. `kamal-traders-stock`.
2. Upload `index.html` to the repository root.
3. Upload `data/stock-data.json` to the `data` folder.
4. Enable GitHub Pages: **Settings → Pages → Deploy from a branch → main → /(root)**.
5. Wait for the Pages URL to become available.

## 2. Create a GitHub fine-grained token

Create a fine-grained personal access token at GitHub → Settings → Developer settings → Personal access tokens.

- Repository access: only the repository you created.
- Repository permissions: **Contents: Read and write**.
- No token is needed in the website code.

Copy the token for the Cloudflare setup only. Do not put it in `index.html`, a public repository, screenshots, or chat.

## 3. Deploy the Cloudflare Worker

1. Create a Worker in the Cloudflare dashboard.
2. Replace its starter code with `workers/worker.js`.
3. Add Worker variables:
   - `GITHUB_OWNER` = your GitHub username or organization
   - `GITHUB_REPO` = your repository name
   - `GITHUB_BRANCH` = `main`
   - `DATA_PATH` = `data/stock-data.json`
4. Add Worker secrets:
   - `GITHUB_TOKEN` = the fine-grained GitHub token
   - `ADMIN_KEY` = a long random password you create (at least 32 random characters recommended)
5. Deploy the Worker and copy its `https://....workers.dev` URL.

## 4. Connect the website

1. Open the deployed GitHub Pages website.
2. Open **Settings** in the Stock Register.
3. Enter the Worker URL and the same `ADMIN_KEY`.
4. Click **Connect / Load cloud data**.
5. The supplied 307-item backup is already present in `data/stock-data.json`; the connection should load it.
6. The admin key is stored in the current browser session only. Re-enter it after the session ends.

## 5. First-time publish / recovery

- **Publish local data to GitHub** replaces the cloud file with the current browser data. Use only when intentionally initializing or restoring cloud data.
- **Sync now** immediately writes the current browser data.
- Normal edits are synchronized automatically when cloud connection is active.

## Important limitations and safeguards

- GitHub Contents API writes create commits; this is not a transactional database.
- Avoid editing the register from multiple browsers at the same time. A conflict is surfaced rather than silently merging changes.
- GitHub API rate limits and repository commit history apply.
- Keep the repository private if inventory/pricing data is confidential. GitHub Pages content is public even when its source repository is private on eligible plans; the website itself should not expose secrets.
- The Worker currently allows public reads and requires `ADMIN_KEY` for writes. If item data should not be publicly readable, add read authentication before using it with confidential records.
- The admin key is a shared access key, not a full multi-user identity system. For multiple staff accounts, audit trails, or frequent concurrent transactions, use Supabase or Cloudflare D1 instead.

## Local preview

Open `index.html` in a browser for local-only use. To test cloud sync, deploy the Worker and enter its URL and admin key in Settings.
# kamal-traders-stock
