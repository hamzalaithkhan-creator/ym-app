# Fundraising integration

The desktop sidebar opens `/fundraising/` immediately after Finance. Phone members use the Fundraising row on Finance. The page is the organizer's supplied `GameDashboard.html` with only the data transport adapted to the YM app (same-origin fetch instead of `google.script.run`). No iframe, external dashboard host, new dashboard controls or changes to the organizer's calculations, rankings, styles or animations.

## Local preview (synthetic data, no writes)

Use the project's pinned Node 20 and Bun 1.2.21. Install with `bun install --frozen-lockfile`. Set `YM_FUNDRAISING_DEMO=true` in an ignored `.env.local`, then run `bun run dev` and visit `http://localhost:3000/fundraising/`. The original sample buttons simulate donation changes, multiple donations and a goal break. This flag is ignored in production. The protected member screens still need an authorized development Supabase account.

## Connect the actual data

1. Preserve the existing `Code.gs`, `GameDashboard.html`, `LiveDashboard.gs` and `DashboardDonationEvents.gs`. Create one new script file in the existing Apps Script project, [PublicDashboardApi.gs](./PublicDashboardApi.gs). The four supplied files have no `doPost` handler; if one has been added elsewhere, merge rather than create a duplicate. No other Apps Script edits are required.
2. Add a random 32-character-or-longer `YM_PUBLIC_API_SECRET` in Apps Script Project Settings → Script Properties. Never put it in HTML, Git, a public env variable or a URL. Update the existing deployment to a new version; backend requests need its `/exec` URL with Execute as Me and access permitted for unauthenticated HTTP requests (the new API handler checks the secret).
3. Set server-only environment variables in the Next.js host:
   - `YM_APPS_SCRIPT_URL`: the viewer's deployed `/exec` URL
   - `YM_PUBLIC_API_SECRET`: the matching secret
   - `YM_FUNDRAISING_DEMO=false`
   - `YM_FUNDRAISING_PUBLIC=false` (default, requires a YM account)
4. Verify the summary with authorized test data. When organizers approve public access, set `YM_FUNDRAISING_PUBLIC=true` to open only the scoreboard and its read-only summary API. The rest of the app retains existing auth rules.

## Data flow

```text
Google Sheets  ←  existing Apps Script live aggregation + API adapter
                         ↑ server-only secret
                    YM Next.js API
                         ↑ same-origin requests
                     /fundraising/
```

The existing dashboard refreshes about every ten seconds. The server coalesces requests and briefly caches read responses within each server instance (five seconds). All progress, ranks, amounts, donation notifications and goal-break behavior come from the original dashboard and live aggregation.

The API forwards only aggregate totals, NN/SR names, payment-channel totals and anonymous donation event IDs/amounts. It does not expose raw donor records or credentials or permit donation writes. The authenticated Apps Script POST is a read-only data request, not a transaction. It follows Google ContentService redirects with GET and never sends the secret to the redirect URL.

The existing standalone Google viewer remains untouched. No production changes are required until maintainers merge and configure this integration. Dare features are not included in the current scope because the organizer's supplied live dashboard has no dare UI or backend.
