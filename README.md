# Simplify Money Track

An offline-first React Native recreation of Simplify Money's Track experience:
month-by-month transaction history across all accounts, with search,
transaction detail, resilient incremental sync, and an auditable
“Why this total?” breakdown for every month.

## Features

- Month-by-month spent and earned totals in Indian ₹ formatting
- Search by merchant, category, or amount
- Tappable transaction rows with a full detail view
- Offline persistence with saved-data and last-synced state
- Pull-to-refresh with visible sync progress
- Month jump rail for moving through long history
- “Why this total?” category breakdown and reconciliation for every monthly total
- Handling for duplicate pages, legacy records, own-account transfers,
  pending transactions, foreign currency, deletions, and flaky API responses

## Tech stack

- Expo and React Native
- TypeScript for the app and API layer
- AsyncStorage for offline persistence
- Node's built-in test runner for the pure logic, sync, and storage tests

## Run it (under 5 minutes)

Clone the mock API beside this repo, then one command starts both:

```bash
npm install
npm run demo              # mock API on :4010 + Expo; scan QR or press "a"
```

Expected layout: `track-api-mock/` and this repo (`simplify-money-track/`) as sibling folders.
If you prefer separate terminals: `node ../track-api-mock/server.js`, then
`npm start`.

- Android emulator reaches the API at `10.0.2.2:4010` automatically.
- Real phone on same Wi-Fi: `EXPO_PUBLIC_API_URL=http://<your-lan-ip>:4010 npm run demo`
- Tests: `npm test` · Typecheck: `npm run typecheck`
- Verify numbers against the checkpoint (server running): `npm run verify`
- Logic benchmark: `npm run benchmark`
- Android APK profile: `npm run build:android` (EAS preview profile)

## How it works

First launch does a full sync (all pages, then `/changes` since the snapshot
token), persists everything to AsyncStorage, and renders from cache on later
launches before refreshing incrementally with the stored `sync_token`.
Pull-to-refresh runs the same incremental sync. Search filters merchant /
category / amount. Tapping a row opens full detail. Own-account transfers are
labelled and excluded from spent/earned. A month rail jumps across the full
history without hard scrolling, and every month header has a **Why?** button:
it shows where the spend went by category, then reconciles included
debits/credits, refunds, excluded own transfers, pending rows,
foreign-currency handling, missing-FX exclusions, and last-sync time.

## Decision log

1. **Expo over bare RN.** I know React (MERN) but had never shipped React
   Native; Expo gets a real-phone build fastest and EAS can produce the APK.
   Rejected bare RN: native tooling time with no benefit for this screen.
2. **AsyncStorage over SQLite.** ~4,700 small records serialise to ~1.5 MB;
   one JSON blob load is simpler and fast enough, and search/grouping happen
   in memory anyway. Rejected expo-sqlite: better at 100k+ rows, but schema +
   migrations are risk I didn't need. If history grows 10x, I'd switch.
3. **Compute totals from transactions, ignore `/summary/months`.** The
   summary endpoint disagrees with the checkpoint (e.g. Oct 2026 spend
   ₹1,04,824.31 vs ₹1,09,784.98 computed). Transactions are the truth I can
   verify; the endpoint also can't reflect local deletions.
4. **IST month grouping via Intl, never string slicing.** A salary credit at
   00:30 IST on the 1st is previous-month in UTC. This was the single biggest
   totals bug — fixing it made all 13 checkpoint months match exactly.
5. **Integer minor units everywhere.** Legacy amounts arrive as decimal
   strings ("516.49"); I parse them digit-wise, never via parseFloat, and sum
   integers. Floats + money is how paise quietly disappear.
6. **Own transfers excluded; transfers to people are spending.** Explicit
   markers win (`counterparty.type = OWN_ACCOUNT`, legacy `linked_account`,
   category `TRANSFER` incl. credit-card bill payment). `TRANSFERS_OUT` to a
   person (UPI/RAHUL SHARMA) counts as spend — excluding it broke the
   checkpoint, which confirmed the distinction.
7. **Refunds count as earned.** My first instinct was refunds reduce spend.
   The checkpoint disagreed in 9 months; counting credits as earned matched
   all 13. I followed the product's definition and labelled the header
   "Earned" rather than pretending it's salary-only.
8. **PENDING shown, not totalled.** Pending rows can still vanish or change
   amount; including them makes totals dishonest. They're visible with a
   status label. (In this dataset every pending row later posts via
   `/changes`, which the sync applies.)
9. **Failure never replaces data.** Full sync builds a new map and only
   swaps it in after every page + changes succeed; errors show a banner over
   saved data. The API randomly 500s/429s/503s, so retry with backoff is
   part of sync, not an afterthought. 410 `sync_token_expired` → full resync.
   Persistence is two-slot and checksummed: a kill during the newest cache
   write leaves the previous complete cache readable. Racing sync calls share
   one in-flight operation instead of competing as writers.
10. **Pure logic, thin UI.** Normalisation, dedupe, grouping, totals, search,
    storage envelopes and the sync engine have no RN imports, so Node's test
    runner covers them without Jest config. 19 tests, all aimed at real
    breakage (IST boundary, duplicate pages, tombstones, stale updates, fx,
    torn cache writes, expired tokens, racing syncs, mid-sync failure).

## What the data made me decide

- **Two record shapes.** ~half the history is a legacy schema (epoch-seconds
  `txn_time`, string amounts, `DR`/`CR`, account as last-4). Normalising at
  the boundary — and returning null rather than guessing on bad records —
  keeps the rest of the app shape-agnostic for hidden data.
- **Pages overlap.** Full sync received 4,722 rows for 4,675 unique ids.
  Dedupe by id with latest `updated_at` wins is mandatory, not defensive.
- **USD subscriptions carry `fx.inr_minor`.** Totals use the INR value;
  detail shows the original $ amount. Without fx I'd exclude from totals
  rather than invent an exchange rate.
- **Null categories / odd merchants** (POS UNKNOWN, UPI numbers) render as
  Uncategorised/Unknown instead of crashing or hiding the row — every
  transaction appears exactly once.
- **The server is flaky on purpose** (500/429/503 + latency). Sync retries,
  shows progress, and the list is usable from cache while it works.

## Stretch work

### Sync that holds up
- Concurrent sync calls return the same in-flight promise; there is one writer.
- A 410 expired token falls back to full sync while the old cache stays visible.
- A failure halfway through full sync saves nothing over the visible cache.
- Cache writes alternate between two checksummed slots. If the app is killed
  during the newest write, launch validation rejects that torn slot and uses
  the previous complete generation.
- These cases are unit tests, not just claims: `__tests__/sync.test.js` and
  `__tests__/storage.test.js`.

### Performance
The list is virtualised (`SectionList`, memoised rows, stable callbacks,
windowing). I also measured the pure grouping/search work with
`npm run benchmark` (deterministic generated rows, median of 15 runs):

| Rows | Work | Before | After |
|---:|---|---:|---:|
| 4,686 | group + totals + sort | 28.07 ms | 2.02 ms |
| 50,000 | group + totals + sort | 320.77 ms | 29.72 ms |
| 4,686 | merchant search | — | 0.66 ms |

The change was caching the IST month key by calendar day instead of running
`Intl.DateTimeFormat.formatToParts` for every transaction. These are JS logic
numbers from my development machine, not Android FPS measurements.

### Accessibility
Rows expose merchant, direction, amount, date, account, category, own-transfer
and pending status to TalkBack/VoiceOver, with a detail hint. Search, month
jump chips, Why? buttons, modal close buttons and month headings have labels/
roles; sync and error text use live regions; interactive targets are at least
44–56 pt high.

### Something you didn't ask for: “Why this total?”
Finance numbers need receipts. The Why? sheet first shows where the month's
spend went by category, then reconciles the exact displayed total and names
every exclusion. It also turns hidden-data surprises into visible product
behaviour instead of silent arithmetic.

## AI disclosure

I used Muse (Meta AI, "Jarvis") heavily: exploring the mock data, writing
the sync/logic/UI code, tests, and drafts of this README and the PR review.
Decisions above are ones I reviewed and can defend; numbers were verified by
running the sync against `checkpoint.json` (all 13 months match, count 4,686).

One concrete case where the AI was wrong: its first `package.json` omitted
`expo-asset` (and `babel-preset-expo`), so `expo export` failed with
"The required package `expo-asset` cannot be found" even though the code
typechecked.

AI version (relevant dependencies):

```json
"dependencies": {
  "@react-native-async-storage/async-storage": "1.24.0",
  "expo": "~52.0.0",
  "expo-status-bar": "~2.0.0",
  "react": "18.3.1",
  "react-native": "0.76.5"
}
```

Corrected version after bundling exposed the failure:

```json
"dependencies": {
  "@react-native-async-storage/async-storage": "1.24.0",
  "expo": "~52.0.0",
  "expo-asset": "~11.0.5",
  "expo-status-bar": "~2.0.0",
  "react": "18.3.1",
  "react-native": "0.76.5"
},
"devDependencies": {
  "babel-preset-expo": "~12.0.0"
}
```

Difference: the corrected version actually bundles for Android; the AI version
only typechecked. Lesson I kept: typecheck passing ≠ app runs — always bundle.

## Known limitations

- Search is substring-only; there are no date or account filter controls.
- Accessibility labels, live regions, and target sizes are implemented, but
  they have not yet had a full TalkBack-only pass on a real Android phone.
- The benchmark above measures JS logic timing, not Android scroll FPS.
- AsyncStorage JSON will need SQLite if history grows well beyond ~5k rows.
- The Android preview build allows cleartext HTTP only so it can reach the
  local mock API on a LAN address; a production build should use HTTPS and
  remove that exception.
