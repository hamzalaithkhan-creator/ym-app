# Fundraising integration

The desktop sidebar opens `/fundraising/` immediately after Finance. Phone members use the Fundraising row on Finance. The page is the organizer's supplied `GameDashboard.html` with the data transport adapted to the YM app (same-origin fetch instead of `google.script.run`) and the organizer-approved daily recap dialog. The national scoreboard, calculation logic, styles and donation animations remain intact. The old payment-channel panel is replaced by the signed-in member's subregion NN leaderboard. No iframe or external dashboard host.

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

The app's APIs forward only aggregate totals, national NN/SR ranks, the member's own subregion NN rankings, and anonymous donation event IDs/amounts. The member-facing summary no longer returns payment-channel totals. They do not expose raw donor records or credentials or permit donation writes. The authenticated Apps Script POST is a read-only data request, not a transaction. It follows Google ContentService redirects with GET and never sends the secret to the redirect URL.

The existing standalone Google viewer remains untouched. No production changes are required until maintainers merge and configure this integration. Dare features are not included in the current scope because the organizer's supplied live dashboard has no dare UI or backend.


## Daily recap

- On the first successful dashboard visit of each local calendar day, the recap requests `/api/fundraising/recap/` separately from the scoreboard's ten-second summary poll. Its read-only Apps Script action is `dailyRecap`, with a one-minute server cache. Users can reopen it using **Daily recap**. A date flag in browser storage suppresses automatic repeats on that browser/device; private mode or clearing site data may reset it. No account tracking or donor data is written to browser storage.
- The recap shows the preceding rolling 24 hours of positive receipts in `Donations!A:E`, using Date in column A, Amount in C, NN in D, SR in E, and current classification from `Settings!A18:C517` (explicit SR overrides the NN mapping). Totals include all dated receipts in the window, not just the most recent 60 events. Ranks are reconstructed from the full current ledger using receipt dates, current classifications and the current goal; they are not an audit snapshot of the previously displayed rankings.
- Top-five groups and all additional contributing or rank-changing groups are included (up to 500 per ranking, with a count of omitted groups); the dialog initially shows five rows per group and allows expansion. Mobile stacks the two rankings, with an independently scrolling content area and a visible continue button. Desktop displays the rankings side by side.
- Missing, ambiguous and future date cells are flagged; the dated donation total is still shown, but prior ranks and prior progress are unavailable until those dates are corrected. Zero donations and unavailable API responses have separate states. A failed recap never breaks the live scoreboard.
- Deploy the updated `PublicDashboardApi.gs` adapter as a new version of the same Apps Script deployment to activate live recap; the existing four Google Apps Script files do not need changes.

## Member subregion leaderboard

- The summary endpoint verifies the same YM Google sign-in as the rest of the app and reads the member's **active membership**. An NN membership resolves its parent subregion; a direct SR membership also works. The browser cannot select or supply an arbitrary region. A missing placement prompts the member to contact their coordinator; a failed lookup is not presented as a $0 result. If public viewing is enabled, signed-out viewers continue to see the national rankings and a sign-in prompt in the regional panel.
- The updated read-only Apps Script adapter aggregates all positive receipts from `Donations!C:E` by their resolved NN and SR, with current `Settings!A18:C517` mappings. The explicit Donations SR overrides the Settings assignment; missing or conflicted SRs are not guessed. Settings-assigned NNs with no receipts are retained, and the app also includes every active NN in the signed-in member's subregion from its existing geography roster. Matching uses trimmed, case-insensitive NN and SR names, so organizers should keep Sheet names aligned with the app roster. No database schema change is needed.
- The cached upstream summary contains aggregate region/NN credits, not personalized member data. The YM server filters that shared result to the authenticated member's own region before returning it; it never sends the cross-region table or payment totals to the member's browser. The leaderboard sorts by dollars with an alphabetical tie-break, displays every NN (including zero-credit entries), highlights the member's NN wherever it appears, and updates with the existing 10-second poll. Its NN total excludes receipts with no assigned NN, so it can be smaller than the national SR total.
- The additional regional aggregation is a separate read inside the existing summary action to preserve the original Apps Script functions. Concurrent ledger edits may momentarily make the two reads differ; the next poll refreshes both. An older adapter or a failed regional read leaves the national scoreboard functional and the regional panel displays unavailable, not fabricated zeros.
- Replace and redeploy only `PublicDashboardApi.gs` to enable live regional standings. The four original Apps Script files and the Google viewer stay unchanged. Verify that real app and Sheet NN/SR names agree, with a designated test account in an isolated preview before merging.

## Share snapshot

- Select **Share snapshot** to export a 1080-pixel-wide PNG of the last successful summary, with total raised, goal progress, national NN/SR top five and the viewer's subregion rankings when available. The local standings include up to 40 NNs (with an explicit omitted-count note if larger). Signed-out viewers get only national standings; demo images are visibly marked as sample data.
- The image uses confirmed aggregate values rather than animating numbers, excludes the viewer's NN affiliation marker and individual donation events, and includes the data's last-sync timestamp. It is frozen while the preview is open, so subsequent donations do not change the selected image. Reopen to capture the newest data.
- On browsers that support native sharing of PNG files, **Share image** opens the device share sheet; **Download PNG** is available as the fallback on desktop, tablet and phone. Image creation is entirely client-side; no uploads, new endpoint, permissions or Apps Script changes are needed. Sharing is subject to existing access policies and the recipient of a PNG can redistribute it.

## Nizam integration — isolated staging only (not live)

Nizam's authenticated YM Brothers dashboard confirms **Settings → Developers → Webhooks** supports signed server-to-server events, including `transaction.succeeded` (settled, final amounts), `transaction.refunded` (full or partial settled refund), `transaction.pending`, and `transaction.failed`. The Custom API integration is marked Planned. No Nizam campaigns or webhooks were created during inspection.

**Activation blocker:** the publicly available Nizam documentation does not specify the wire payload, signature format/signing secret encoding, exact signed bytes, timestamp/replay policy, units or the refund amount semantics. Obtain the exact contract from Nizam Support (including a redacted sample of both settled transaction and refund). Do not assume Stripe, Svix or Standard Webhooks headers. The app's webhook route deliberately passes a null verifier and returns 503 even if a flag is accidentally enabled. This is a tested staging foundation, not a working live Nizam connection.

### Architecture and setup after contract verification

1. Create an isolated test Google spreadsheet (not the live fundraising workbook). Add [NizamInbox.gs](./NizamInbox.gs) as its own bound Apps Script project. Run `configureNizamInbox` from the editor. It creates only `Nizam Inbox` and refuses any workbook with `Donations` or `Settings` sheets. Its `doPost` is separate; **do not paste it into the existing fundraiser Apps Script project**.
2. Generate a new random secret at least 32 characters and set `YM_NIZAM_INBOX_SECRET` in that test script's script properties. Set `YM_NIZAM_INBOX_CAMPAIGNS` to a JSON list of specifically approved test campaign IDs (`[]` until known). Deploy that isolated script as a web app, execute as the owner and permit requests without Google login; its secret authenticates the app's sanitized staging POST. Keep the secret private. Do not reuse the dashboard read secret.
3. Implement the official Nizam signer/verifier in the server-side route (currently deliberately disabled) and test it against vendor examples, including signature mismatch, replay window, malformed/resigned events, retries, and units. Only write scoped, verified events. Nizam's original raw body must be verified before extracting fields. A successful `transaction.succeeded` is staged as integer USD cents; refund semantics are not assumed or applied to totals.
4. Deploy an isolated HTTPS preview of the YM app with server-only `YM_NIZAM_INBOX_URL`, `YM_NIZAM_INBOX_SECRET` and `YM_NIZAM_CAMPAIGN_IDS` set, and `YM_NIZAM_WEBHOOK_ENABLED=true` **only after signer implementation and approval**. The exact POST route is `/api/fundraising/nizam/webhook/`; it bypasses member-login middleware only when enabled, and still requires signature verification. Google Apps Script web-app event arguments do not expose arbitrary incoming HTTP headers, so do not connect a signed Nizam webhook directly to Apps Script.
5. After obtaining the public preview URL, register it in Nizam's Developers → Webhooks. Select only settled/refunded transaction events; do not select contact or payout events. Configure the vendor-generated signing secret in secure server environment settings, not source code or a URL. Use a vendor test delivery (if offered) or an approved designated test event before accepting real campaign events. Do not initiate a real payment for testing.
6. When real NN fundraising campaigns exist, map their exact stable campaign IDs to the existing Settings NN→SR mapping. Separately approve and implement ledger reconciliation/promotion. Dedupe settled donations by stable transaction ID as well as event ID, handle multiple partial and full refunds/disputes and out-of-order or repeated deliveries, and ensure campaign scope/amount units are correct. Historical receipts require a separate authenticated export/backfill. Never credit the inbox blindly: a refund row is not a donation.

The inbox is not the member dashboard. It stores only allowlisted canonical event/transaction/campaign identifiers, event type, USD cents and UTC timestamps. No raw payload, donor/contact identity, bank/card data, email, or payment instrument details are stored or echoed. Exact event retries are idempotent under a script lock; conflicting retries fail. Multiple different event IDs for one transaction remain separate event records pending reconciliation: they must never be summed as distinct receipts. Live original dashboard, viewer, Donations sheet, Settings sheet, and their read-only bridge remain unchanged. Access to the test workbook must be restricted to authorized finance administrators.

### Temporary schema probe (separate from signed staging)

The organizer approved a temporary signature-unverified test only, before NN campaigns are available. [NizamWebhookProbe.gs](./NizamWebhookProbe.gs) is a **standalone** Apps Script project and stores only schema/type information in its own Script Properties. The probe uses a random temporary URL key, expires after 24 hours and caps unique deliveries at five. It never reads or writes any sheet, returns no received data, and neither enables the signed production route nor credits receipts. It does not verify Nizam's signature. Unknown labels and sensitive subtrees are omitted; actual donor/financial data values and transaction identifiers are never stored. The probe may need a vendor-provided schema because it intentionally omits unknown keys. After a test, remove the Nizam webhook and run `stopNizamProbe`; the owner can delete the `YM_NIZAM_PROBE_DELIVERY_*` properties. Do not use this diagnostic endpoint as production infrastructure.

### Organizer-selected same-project probe

The organizer has explicitly selected the existing fundraising Apps Script project, rather than the standalone project. Use [NizamWebhook.gs](./NizamWebhook.gs) instead of the standalone probe. Keep the existing five files and add the single route guard at the start of the existing `PublicDashboardApi.gs` `doPost(e)` (see file header). Never add a second doGet/doPost. All helper functions are private to the Apps Script server. Run `setupNizamProbe_` only from the editor (not a webpage), which changes only namespaced probe properties, and create a new deployment from the **same** project to avoid changing the active dashboard deployment. Nizam webhook URL: new deployment's `/exec/nizam-probe?key=<temporary key>`. Keep key private; project owners can find it in Project Settings → Script Properties. Scope the webhook to transaction succeeded/refunded only; have the organizer authorize before registration. After testing, revoke the key, remove the temporary Nizam webhook, and archive the test deployment. Do not connect the probe to live receipt credits. Existing API requests without the probe path still undergo their original token checks. Production webhook signature verification remains required before ledger promotion.
