# Fundraising integration

The desktop sidebar opens `/fundraising/` immediately after Finance. Phone members use the Fundraising row on Finance. The existing campaign scoreboard and `/fundraising/dares/` are same-origin, full-document routes, not iframes or redirects to Google.

## Local preview (synthetic data, no writes)

Use the project's pinned Node 20 and Bun 1.2.21. Install with `bun install --frozen-lockfile`. Set `YM_FUNDRAISING_DEMO=true` in an ignored `.env.local`, then run `bun run dev` and visit `http://localhost:3000/fundraising/`. The sample buttons simulate donation changes, multiple donations and a goal break; the Dare Board has illustrative entries only. This flag is ignored in production. The protected member screens still need an authorized development Supabase account.

## Connect the actual data

1. In the existing Apps Script **viewer** project, check whether a `doPost(e)` API handler already exists. If it doesn't, add [PublicDashboardApi.gs](./PublicDashboardApi.gs). If it does, merge the handlers rather than creating a duplicate. Preserve `doGet`, `getLiveFundraisingData`, the donation-event helper and Dare Challenge functions. The adapter expects the existing aggregate and recent-donation response shape. Confirm those functions exist in the deployed version before connecting it.
2. Add a random 32-character-or-longer `YM_PUBLIC_API_SECRET` in Apps Script Project Settings → Script Properties. Never put it in HTML, Git, a public env variable or a URL. Update the existing deployment to a new version; backend requests need its `/exec` URL with Execute as Me and access permitted for unauthenticated HTTP requests (the API handler checks the secret).
3. Set server-only environment variables in the Next.js host:
   - `YM_APPS_SCRIPT_URL`: the viewer's deployed `/exec` URL
   - `YM_PUBLIC_API_SECRET`: the matching secret
   - `YM_FUNDRAISING_DEMO=false`
   - `YM_FUNDRAISING_PUBLIC=false` (default, requires a YM account)
   - `YM_FUNDRAISING_ENABLE_DARE_SUBMISSIONS=false` (default, read-only)
4. Verify the summary and Dare Board with authorized test data. Do not submit real donations as a test. When finance and NS approve public access, set `YM_FUNDRAISING_PUBLIC=true` to open only the scoreboard, board and four specified API endpoints. The rest of the app retains its existing auth rules. Only enable dare submissions after validating moderation, duplicate handling, payment confirmation, donation link, abuse controls and consent to display names and videos.

## Data flow

```text
Google Sheets  ←→  existing Apps Script viewer + API adapter
                         ↑ server-only secret
                    YM Next.js API
                         ↑ same-origin requests
               /fundraising/ and /fundraising/dares/
```

Summary requests refresh approximately every ten seconds; Dare Board requests every fifteen seconds. Polls pause when the tab is hidden. The server coalesces requests and briefly caches read responses within each server instance (five seconds for summary, ten for dare configuration/board). Rank movement, amount counting and donation toasts animate between snapshots, not on an artificial timer that changes real amounts.

The API forwards only aggregate totals, NN/SR names, payment-channel totals and anonymous donation event IDs/amounts, plus the moderated Dare Board fields. It does not return raw donor records or expose credentials to the browser. It follows Google ContentService redirects with GET and never sends the secret to the redirect URL. Payments remain on the configured donation service; this integration does not collect payment-card details or mark a dare paid.

The existing standalone Google viewer remains untouched. No production changes are required until maintainers merge and configure this integration.
