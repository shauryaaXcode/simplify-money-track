# Simplify Money — Track (Frontend Engineer Intern assignment)

Month-by-month transaction history across all accounts: search, transaction
detail, offline-first with incremental sync. Built with Expo (React Native).

## Run it (under 5 minutes)

```bash
# 1. Start the mock API (separate terminal, from the mock repo)
node server.js            # http://0.0.0.0:4010

# 2. This app
npm install
npm start                 # scan QR with Expo Go, or press "a" for Android emulator
```

- Android emulator reaches the API at `10.0.2.2:4010` automatically.
- Real phone on same Wi-Fi: `EXPO_PUBLIC_API_URL=http://<your-lan-ip>:4010 npm start`
- Tests: `npm test` · Typecheck: `npm run typecheck`
- Verify numbers against the checkpoint (server running): `npm run verify`

## How it works

First launch does a full sync (all pages, then `/changes` since the snapshot
token), persists everything to AsyncStorage, and renders from cache on later
launches before refreshing incrementally with the stored `sync_token`.
Pull-to-refresh runs the same incremental sync. Search filters merchant /
category / amount. Tapping a row opens full detail. Own-account transfers are
labelled and excluded from spent/earned.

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
10. **Pure logic in `src/lib/logic.js`, UI thin.** Normalisation, dedupe,
    grouping, totals and search have no RN imports, so Node's test runner
    covers them without Jest config. 10 tests, all aimed at real breakage
    (IST boundary, duplicate pages, tombstones, stale updates, fx).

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

## AI disclosure

I used Muse (Meta AI, "Jarvis") heavily: exploring the mock data, writing
the sync/logic/UI code, tests, and drafts of this README and the PR review.
Decisions above are ones I reviewed and can defend; numbers were verified by
running the sync against `checkpoint.json` (all 13 months match, count 4,686).

One concrete case where the AI was wrong: its first `package.json` omitted
`expo-asset` (and `babel-preset-expo`), so `expo export` failed with
"The required package `expo-asset` cannot be found" even though the code
typechecked. I caught it by actually bundling for Android, added the missing
packages via `expo install`, and re-ran the export successfully. Lesson I
kept: typecheck passing ≠ app runs — always bundle.

## Unfinished / honest list

- No APK/EAS build or walkthrough video yet (recording on a real phone).
- Task 0 one-pager and Task 1 teardown are separate documents, in progress.
- Search is substring-only; no date/account filters.
- Accessibility pass (TalkBack) not done beyond row labels.
- AsyncStorage blob will need SQLite if history grows well beyond ~5k rows.
