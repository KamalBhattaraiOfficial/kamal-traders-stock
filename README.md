# Kamal Traders Stock Register — GitHub Cloud Edition

This project preserves the existing Stock Register interface and adds optional GitHub-backed cloud storage through a Cloudflare Worker.

## What is included

- `index.html` — existing stock register with cloud connection controls in Settings.
- `data/stock-data.json` — initial data imported from the supplied `kamal-traders-stock-backup.json` (307 item records and the supplied category order).
- `workers/worker.js` — secure API proxy. The GitHub token is stored only as a Cloudflare Worker secret.

Purchase costs can be edited from each row's Actions menu. Settings includes an editable purchase-rate table for every inventory item.
The Sales Rates table shows one column per quantity tier. Choose **All items · Hide profit** to hide profit/loss figures without hiding prices; changing rates preserves the previous rates in the item's history.
New items can be entered with optional, multiple quantity-based sale rates in the Add Item form.

The app continues to use browser local storage as a fallback. When connected, saved inventory edits are automatically synchronized after a 1.2-second debounce. Writes are serialized; edits made during an active save are sent afterward. Temporary network/server failures receive up to three retries with increasing delays. Settings reports pending, saving, synced, and failed states, and the browser warns before leaving with unsynchronized changes.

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

1. Open the existing `kamal-traders-stock` Worker in the Cloudflare dashboard.
2. Replace its code with the updated `workers/worker.js`.
3. Add or verify Worker variables:
   - `GITHUB_OWNER` = your GitHub username or organization
   - `GITHUB_REPO` = your repository name
   - `GITHUB_BRANCH` = `main`
   - `DATA_PATH` = `data/stock-data.json`
4. Add Worker secrets:
   - `GITHUB_TOKEN` = the fine-grained GitHub token
   - `ADMIN_KEY` = a long random password you create (at least 32 random characters recommended)
5. Deploy the Worker and retain its existing `https://....workers.dev` URL. If using Wrangler from the repository root, run `npx wrangler deploy`; `wrangler.toml` targets the configured `kamal-traders-stock` Worker and repository. Deploy this Worker before publishing the updated website: writes now require the website to send the GitHub file SHA returned by a cloud load. Keep the existing `GITHUB_TOKEN` and `ADMIN_KEY` secrets configured in Cloudflare.

## 4. Connect the website

1. Open the deployed GitHub Pages website.
2. Open **Settings** in the Stock Register.
3. Enter the Worker URL and the same `ADMIN_KEY`.
4. Click **Connect / Load cloud data**. This only downloads cloud data; it does not publish local storage.
5. The supplied 307-item backup is already present in `data/stock-data.json`; the connection should load it.
6. The admin key is stored in the current browser session only. Re-enter it after the session ends.

## 5. First-time publish / recovery

- **Publish local data to GitHub** replaces the cloud file with the current browser data after confirmation. Use only when intentionally initializing or restoring cloud data.
- **Sync now** immediately flushes pending changes; when not connected, it loads the cloud file instead of uploading local storage.
- Normal edits are synchronized automatically when cloud connection is active.

## Important limitations and safeguards

- GitHub Contents API writes create commits; this is not a transactional database.
- The Worker checks the GitHub file SHA against the version the browser loaded. Concurrent edits from another browser cause a visible conflict instead of silently overwriting newer cloud data; reload cloud data before continuing.
- If an automatic save fails, the local data remains available and the pending status remains visible. Resolve the error and use **Sync now** to retry.
- GitHub API rate limits and repository commit history apply.
- Keep the repository private if inventory/pricing data is confidential. GitHub Pages content is public even when its source repository is private on eligible plans; the website itself should not expose secrets.
- The Worker currently allows public reads and requires `ADMIN_KEY` for writes. If item data should not be publicly readable, add read authentication before using it with confidential records.
- The admin key is a shared access key, not a full multi-user identity system. For multiple staff accounts, audit trails, or frequent concurrent transactions, use Supabase or Cloudflare D1 instead.

## Local preview

Open `index.html` in a browser for local-only use. To deploy an updated site, publish the updated `index.html` to the GitHub Pages branch and wait for the Pages deployment to finish. To update the API, paste `workers/worker.js` into the Cloudflare Worker editor and deploy; retain the existing secrets and verify the variables above. Then enter the Worker URL and admin key in Settings and connect to load the cloud data.
# kamal-traders-stock
