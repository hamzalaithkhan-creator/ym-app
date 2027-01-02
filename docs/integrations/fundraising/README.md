# YM fundraising — direct Nizam integration

The Fundraising tab uses the existing YM App, not a Google web app or spreadsheet.
The design, national NN/SR rankings, authenticated member's own SR leaderboard,
animated receipt callouts, Eastern Time daily recap and shareable PNG remain in
the existing dashboard.

## Architecture

```text
Nizam (one signed delivery, possibly several donation lines)
    → POST /api/fundraising/nizam/webhook/
    → verified, canonical USD-cent line batch
    → Supabase ledger (atomic and idempotent)
    → /api/fundraising/summary/ and /api/fundraising/recap/
    → YM App Fundraising dashboard
```

Existing `neighbor_nets.id` and `subregions.id` identify the geography.
`neighbor_nets.subregion_id` provides the SR; active `memberships` determines
the viewer's SR. Display labels are not database identifiers. No second NN/SR
directory or manually entered SR is required. Duplicate national NN labels are
disambiguated with their SR name.

Migration `00034_fundraising.sql` creates four server-only tables:

- `fundraising_drives`: event title, goal in integer cents, start/cutover,
  the single active campaign display and an independent ingestion switch.
- `fundraising_nizam_campaigns`: maps the provider's stable campaign ID to
  one drive and an existing NN UUID. The existing NN fundraising link remains
  usable for donors, but a link or display name is not proof of its provider ID.
- `fundraising_nizam_lines`: one credited donation line per original
  transaction + line identity, with the geographic membership captured when
  the line first arrives. A random internal ID powers anonymous notifications.
- `fundraising_nizam_operations`: immutable settlements and refund operations.
  Retries do not add money twice. Refunds reduce credited principal, including
  when received before the settlement. Conflicting or excessive refunds
  reject the whole event instead of silently adjusting the ledger.

Only server-role RPCs can read or insert ledger entries. RLS and explicit
privilege revocation deny anonymous and ordinary authenticated database
access. The app releases aggregate values, ranked group names, anonymous
receipt IDs, and the current user's authorized regional standings; not donor
names, emails, payment references, raw Nizam events, or service credentials.
Summary reads poll every ten seconds with short server-side coalescing.
The recap reconstructs balances before and after a rolling 24-hour window,
net of refunds; daily dismissal uses America/New_York (EST/EDT).

## Status: prepared, not activated

The real vendor adapter in the webhook route intentionally remains **null**.
The direct database handler, canonical schema and read layer are implemented;
a disabled verifier rejects any real webhook even if the enable flag is
accidentally set. No live project migration, campaign insertion, data import,
deployment, or webhook switch has been performed.

The Nizam integration remains paused. On Jan 2, 2027, the actual delivery
history confirmed that the December 31 synthetic succeeded and refunded events
both returned HTTP 200 from the old probe. Nizam's delivery UI shows the JSON
request and response, but does not expose the signature headers on that
screen. The original Apps Script transport could not inspect those headers.
No live money was processed.

Both synthetic event types use the following API version 2026-07-01 shape:

- envelope: `id`, `type`, `object`, `created`, `api_version`, `organization`,
  `data.object`;
- transaction: `id`, `status`, `completed_at`, `lines[]`; each line includes
  `id`, `campaign.id`, `amounts.amount`, `covered_fee`, `grand_total`,
  `currency`, and matching line-level `settled` fields;
- refund: **`data.refund`** holds the refund ID, total and `lines[]`. Each
  refund line has its own `id`, original `order_line_id`, `campaign_id`,
  `refund_line_grand_total`, and `refund_line_covered_fee`. The synthetic
  full example has gross 5300, covered fee 300, and original principal 5000.

A candidate wire parser now converts the observed shape into canonical
settlement/refund operations, checks exact totals, original-line attribution,
currency, version and optional organization identity, and strips all donor
fields. The amount candidates are integer USD minor units and refund gross
minus covered fee. That matches the synthetic example; units, fee policy,
partial-refund semantics and signing/replay requirements still need actual
verification. The candidate remains disconnected from the real receiver.
The test-only probe reports its candidate shape result and line count plus
matching signing protocol candidates, not monetary values or raw data.

No individual NN campaign exists yet in the Nizam campaign list as checked Jan
2, 2027. The YM database has 118 active NNs across 22 SRs. The organizer asked
to wait for the team to create the NN campaigns, not create or publish them
here. The existing general/annual/draft campaigns and old NN fundraising links
must not be used as guesses for the new campaign IDs.

## Finish verification on an isolated HTTPS preview

1. Apply the migration to a disposable/local database and run the regression
   tests. The production project ID in the repo is not a staging database.
2. Temporarily enable the new diagnostic route on an approved isolated HTTPS
   host. Set `YM_NIZAM_PROBE_ENABLED=true`, a random 32+ character
   `YM_NIZAM_PROBE_TOKEN`, `YM_NIZAM_PROBE_EXPIRES_AT` to an absolute UTC
   expiry within 24 hours, and `YM_NIZAM_PROBE_SECRET` to the signing secret
   of the existing **test** webhook only. Never put secrets in Git or a browser
   bundle. Set the test webhook URL to
   `/api/fundraising/nizam/probe/?key=<temporary token>`. Treat this URL as a
   credential and remove it after testing.
3. Use the existing Nizam Send test controls for succeeded/refunded events.
   The probe accepts only synthetic `de_test_` IDs with the test token. It
   reports recognized signing header names and exact-match HMAC candidate
   formats (if any), and whether the candidate payload parser accepted the shape, not header values or bodies. It never touches a database.
   A 200 with an empty matches list is **not** signature verification.
   A match is diagnostic evidence, not a production verifier. Confirm the
   exact protocol, time/replay protections and financial units/linkage with
   Nizam or a sufficiently representative signed test workflow.
4. Implement the one verified contract in the real route. Verify original
   raw bytes before parsing. Test signature mismatch/tampering, delayed
   retries, multiple campaign lines, fee exclusion, partial and full refunds.
   Disable the probe, remove its environment variables, and retire the old
   test webhook after verification. Use a separate live signing secret.
5. When the actual NN campaigns exist in Nizam, obtain their stable campaign
   IDs and map each against the existing NN UUIDs using the owner-operated mapping generator below. Review unmapped IDs in
   Nizam's campaign list; unrelated campaigns are ignored by design. Replaying
   a previously ignored event after mapping is safe if it is in the approved
   import window. Do not guess mappings or remap used campaign IDs to another
   drive.
6. Agree on the real drive title, goal, start and cutover, and reconcile any
   pre-existing donations against Nizam's transaction export/API before
   switching sources. For a new drive with no receipts, choose a cutover before
   the first eligible donation. For a drive already accepting donations,
   explicitly plan its historical backfill and refund coverage. No old sheet
   values should be copied blindly or counted twice. Keep the old working
   Google dashboard unchanged until the new one is validated.
7. With maintainer approval, apply the reviewed migration once on the actual
   YM App environment, configure the mapping and active drive, set
   `YM_FUNDRAISING_ENABLED=true` and (only if desired) the existing
   `YM_FUNDRAISING_PUBLIC=true` flag. Only after the signed adapter and mapping
   tests pass, set the drive's `accept_nizam=true` and
   `YM_NIZAM_WEBHOOK_ENABLED=true`. Point Nizam at the direct live URL.
   Verify reconciliation and a retry before decommissioning the old Google
   deployment. The new code has no Google runtime requirement.

Only the database owner/migration process should configure drive and mapping
rows. The service role has ledger insert/read privileges, not configuration
writes. Nizam campaign IDs are not currently configured. The app displays
unavailable, rather than a fabricated zero, when no active drive exists.

## Testing

- `bun run test -- src/lib/fundraising/` verifies app read/write boundaries,
  data minimization, login-based regional scoping, signatures (synthetic
  diagnostic only), demo animation and no-write test events.
- `scripts/platform/test-database.sh` replays migrations and runs
  `supabase/tests/fundraising.sql` against an empty **local** PostgreSQL
  database. It covers privileges, multi-line donations, retries, both refund
  arrival orders, historic standings, invalid batches and full refunds.
- `YM_FUNDRAISING_DEMO=true` in development uses the original sample UI;
  it never contacts the fundraising database or admits a webhook.

The removed Apps Script integration is still accessible in Git history.
No existing external project, spreadsheet, or active deployment was deleted.


## Prepare and import the real NN campaign mappings (owner/maintainer)

The mapping tool assumes one real Nizam campaign for every active NN in this
drive. It will not create campaigns, infer IDs from names or links, enable
ingestion, or edit existing attribution. Obtain the real stable campaign IDs
from Nizam once those campaigns exist, and use this read-only roster query to
resolve the existing UUIDs:

```sql
select n.id as nn_id, n.name as nn, s.name as subregion
from public.neighbor_nets n
join public.subregions s on s.id = n.subregion_id
where n.is_active
order by s.name, n.name, n.id;
```

Create an untracked, private JSON manifest with the reviewed drive UUID and
one `{"nnId":"<NN UUID>","campaignId":"<actual Nizam campaign ID>"}` entry per
active NN in its `mappings` array. Do not commit real manifests or credentials.
The maintenance utility generates SQL, never opens an external connection:

```sh
bun scripts/platform/fundraising-campaign-mapping.ts /private/path/mapping.json > /private/path/mapping-preview.sql
```

After the reviewed migration and inactive/unenabled drive exist, have the owner
run the generated preview using the repository's private database maintenance
process. The preview validates complete active-roster coverage, rejects
duplicate or synthetic IDs, missing/inactive NNs, and prior conflicting
campaign assignments, and then rolls back the transaction. After validating
the actual manifest and approving the database write, regenerate it with
`--apply` for an insert-only, idempotent transaction; never run both a preview
and a live write automatically. This does not enable Nizam delivery.
Tested against a disposable PostgreSQL instance with fixture data.
