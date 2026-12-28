# PR #412 review — "Track: load transactions from the new API"

Overall: **Request changes.** The happy path renders, but this screen would
show wrong money, duplicate rows, and blank itself on the first network
hiccup. Comments most-important first; "Block" = must fix before merge.

1. **[Block] Any error wipes the list.** `catch` does `setTransactions([])`,
   so one flaky request (the API 500s/429s regularly) deletes everything
   the user was looking at. Keep showing cached data and surface a
   non-destructive error. This alone breaks "a failure never loses data".

2. **[Block] Pagination duplicates and races.** `load()` reads stale
   `transactions`/`cursor` from closure; `onEndReached` can fire repeatedly,
   and refresh racing loadMore appends old pages onto a fresh list. The API
   also returns overlapping pages, and nothing dedupes by `id` — I measured
   4,722 rows received for 4,675 unique transactions. Dedupe by id, guard
   in-flight requests, use functional state updates.

3. **[Block] It only reads page one shape and ignores sync.** No
   `sync_token`, no `/changes`, no tombstones — deleted/updated transactions
   would live forever, and PENDING rows that later post never update.
   Also no handling of the legacy record shape (`txn_time`, `amount:"516.49"`,
   `type:"DR"`) that roughly half the history uses; those rows render as
   `undefined` merchant/amount.

4. **[Block] Month grouping is UTC, users are in India.**
   `occurred_at.slice(0, 7)` puts a 00:30 IST transaction on the 1st into
   the previous month. Group by Asia/Kolkata calendar month. This shifts
   salary/spend across months and the totals will never reconcile.

5. **[Block] `monthTotal` is wrong in four ways.** Float division
   (`amount_minor / 100`) accumulates paise errors; it counts own-account
   transfers and credit-card bill payments as spending; it counts PENDING
   rows; and it ignores income entirely, so the header can't show earned.
   Sum integer minor units, exclude own transfers, show spent + earned.

6. **[Block] Money formatting is US, not Indian.** `toLocaleString('en-US')`
   gives ₹285,256.89 instead of ₹2,85,256.89. Use `en-IN`. Also USD rows
   need their `fx.inr_minor` value in totals, not raw cents treated as paise.

7. **[Block] No `res.ok` check.** A 429/500 body `{error: ...}` parses as
   JSON, `body.items` is undefined, and spreading it throws — landing in
   the same data-wiping catch. Check status, retry 429/5xx with backoff
   (honour `Retry-After`), and treat 410 `sync_token_expired` as full resync.

8. **[Block] Index keys + unmemoized rows.** `keyExtractor={(_, i) => String(i)}`
   with prepends/refresh makes React reuse rows for different transactions;
   `groupByMonth` + flattening runs on every render and `Row` isn't memoized,
   so ~5k rows will stutter. Key by transaction id, memoize sections/rows,
   tune FlatList windowing.

9. **[Allow, but needed for the brief] Missing product surface.** No offline
   persistence (aeroplane mode = empty screen), no search, no transaction
   detail, hardcoded `10.0.2.2` so it can't run on a real phone. Fine as a
   first slice, not fine to ship as "Track".

10. **[Allow] No tests.** The risky logic (grouping, totals, dedupe) is
    exactly what unit tests catch cheaply. Add tests around IST month
    boundaries, transfer exclusion, and duplicate pages before this grows.

## Check against my implementation

I checked each comment against my own app rather than assuming I had avoided
the same traps:

- Errors keep saved data visible; full sync only replaces the cache after all
  pages and changes succeed.
- Rows dedupe by id with latest `updated_at` winning; racing syncs share one
  in-flight writer.
- Both API record shapes normalise at the boundary; `/changes`, tombstones,
  pending-to-posted updates and 410 token expiry are handled.
- Months group in Asia/Kolkata; money sums integer paise and formats `en-IN`;
  own transfers and pending rows are excluded from totals; USD uses supplied
  INR FX values.
- HTTP status is checked, transient failures retry with backoff/Retry-After,
  and definitive 4xx responses are not retried.
- List keys are transaction ids, rows/sections are memoised, and the list is
  virtualised with windowing.
- Offline persistence, search, transaction detail and configurable API URL are
  implemented.
- 19 Node tests cover the risky logic, including torn cache writes, racing
  syncs, expired tokens and failure halfway through full sync.
