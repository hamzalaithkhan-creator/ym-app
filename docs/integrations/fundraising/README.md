# Fundraising integration

The desktop sidebar opens `/fundraising/` immediately after Finance. Phone members use the Fundraising row on Finance. The page is the organizer's supplied `GameDashboard.html` with the data transport adapted to the YM app (same-origin fetch instead of `google.script.run`) and the organizer-approved daily recap dialog. The existing scoreboard, calculation logic, styles and donation animations remain intact. No iframe or external dashboard host.

## Local preview (synthetic data, no writes)

Use the project's pinned Node 20 and Bun 1.2.21. Install with `bun install --frozen-lockfile`. Set `YM_FUNDRAISING_DEMO=true` in an ignored `.env.local`, then run `bun run dev` and visit `http://localhost:3000/fundraising/`. The original sample buttons simulate donation changes, multiple donations and a goal break. This flag is ignored in production. The protected member screens still need an authorized development Supabase account.

## Connect the actual data

1. Preserve the existing `Code.gs`, `GameDashboard.html`, `LiveDashboard.gs` and `DashboardDonationEvents.gs`. Create (or replace the previously added) one script file in the existing Apps Script project, [PublicDashboardApi.gs](./PublicDashboardApi.gs). The four supplied files have no `doPost` handler; if one has been added elsewhere, merge rather than create a duplicate. No other Apps Script edits are required.
2. Add a random 32-character-or-longer `YM_PUBLIC_API_SECRET` in Apps Script Project Settings → Script Properties. Never put it in HTML, Git, a public env variable or a URL. Update the existing deployment to a new version; backend requests need its `/exec` URL with Execute as Me and access permitted for unauthenticated HTTP requests (the new API handler checks the secret).
3. Set server-only environment variables in the Next.js host:
   - `YM_APPS_SCRIPT_URL`: the viewer's deployed `/exec` URL
   - `YM_PUBLIC_API_SECRET`: the matching secret
   - `YM_FUNDRAISING_DEMO=false`
   - `YM_FUNDRAISING_PUBLIC=false` (default, requires a YM account)
4. Verify the summary with authorized test data. When organizers approve public access, set `YM_FUNDRAISING_PUBLIC=true` to open only the scoreboard and its two read-only APIs. The rest of the app retains existing auth rules.

## Data flow

```text
Google Sheets  ←  existing Apps Script live aggregation + API adapter
                         ↑ server-only secret
                    YM Next.js API
                         ↑ same-origin requests
                     /fundraising/
```

The existing dashboard refreshes about every ten seconds. The server coalesces summary requests and briefly caches them within each server instance (five seconds). All progress, ranks, amounts, donation notifications and goal-break behavior come from the original dashboard and live aggregation.

The APIs forward only aggregate totals, NN/SR names and ranks, payment-channel totals and anonymous donation event IDs/amounts. They do not expose raw donor records or credentials or permit donation writes. The authenticated Apps Script POST is a read-only data request, not a transaction. It follows Google ContentService redirects with GET and never sends the secret to the redirect URL.

The existing standalone Google viewer remains untouched. No production changes are required until maintainers merge and configure this integration. Dare features are not included in the current scope because the organizer's supplied live dashboard has no dare UI or backend.


## Daily recap

- On the first successful dashboard visit of each local calendar day, the recap requests `/api/fundraising/recap/` separately from the scoreboard's ten-second summary poll. Its read-only Apps Script action is `dailyRecap`, with a one-minute server cache. Users can reopen it using **Daily recap**. A date flag in browser storage suppresses automatic repeats on that browser/device; private mode or clearing site data may reset it. No account tracking or donor data is written to browser storage.
- The recap shows the preceding rolling 24 hours of positive receipts in `Donations!A:E`, using Date in column A, Amount in C, NN in D, SR in E, and current classification from `Settings!A18:C517` (explicit SR overrides the NN mapping). Totals include all dated receipts in the window, not just the most recent 60 events. Ranks are reconstructed from the full current ledger using receipt dates, current classifications and the current goal; they are not an audit snapshot of the previously displayed rankings.
- Top-five groups and all additional contributing or rank-changing groups are included (up to 500 per ranking, with a count of omitted groups); the dialog initially shows five rows per group and allows expansion. Mobile stacks the two rankings, with an independently scrolling content area and a visible continue button. Desktop displays the rankings side by side.
- Missing, ambiguous and future date cells are flagged; the dated donation total is still shown, but prior ranks and prior progress are unavailable until those dates are corrected. Zero donations and unavailable API responses have separate states. A failed recap never breaks the live scoreboard.
- Deploy the updated `PublicDashboardApi.gs` adapter as a new version of the same Apps Script deployment to activate live recap; the existing four Google Apps Script files do not need changes.
