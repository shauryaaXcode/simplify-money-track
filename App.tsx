import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
// @ts-ignore - plain JS pure logic, shared with Node tests
import { buildSections, explainTransactions, formatDayIST, formatForeign, formatINR, formatTimeIST, searchTxns } from './src/lib/logic';
import { Account, loadStored, sync, Txn } from './src/lib/api';

const SECTION_HEADER_HEIGHT = 64;
const TRANSACTION_ROW_HEIGHT = 68;

const Row = React.memo(function Row({ t, account, onPress }: { t: Txn; account?: Account; onPress: (t: Txn) => void }) {
  const credit = t.direction === 'credit';
  return (
    <Pressable style={styles.row} onPress={() => onPress(t)} accessibilityRole="button"
      accessibilityHint="Opens transaction details"
      accessibilityLabel={`${t.merchant}, ${credit ? 'received' : 'paid'} ${formatINR(t.inrMinor ?? t.amountMinor)}, ${formatDayIST(t.ts)}, ${account?.nickname || t.accountId}, ${t.category || 'uncategorised'}${t.ownTransfer ? ', transfer between your own accounts, not counted in totals' : ''}${t.status !== 'POSTED' ? `, status ${t.status}` : ''}`}>
      <View style={{ flex: 1 }}>
        <Text style={styles.merchant} numberOfLines={1}>{t.merchant}</Text>
        <Text style={styles.sub}>
          {formatDayIST(t.ts)} · {account?.nickname || t.accountId}
          {t.ownTransfer ? ' · Own transfer' : ''}
          {t.status !== 'POSTED' ? ` · ${t.status}` : ''}
        </Text>
      </View>
      <Text style={[styles.amount, credit ? styles.credit : styles.debit]}>
        {credit ? '+' : '-'}{formatINR(t.inrMinor ?? t.amountMinor)}
      </Text>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
});

export default function App() {
  const [txns, setTxns] = useState<Txn[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [selected, setSelected] = useState<Txn | null>(null);
  const [explainedMonth, setExplainedMonth] = useState<any | null>(null);
  const listRef = useRef<SectionList<Txn>>(null);
  const pendingJumpRef = useRef<number | null>(null);
  const stateRef = useRef({ txns: [] as Txn[], accounts: [] as Account[], syncToken: null as string | null, syncedAt: null as number | null });

  const runSync = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    setSyncing(true);
    try {
      const result = await sync(stateRef.current, setProgress);
      stateRef.current = result;
      setTxns(result.txns); setAccounts(result.accounts); setSyncedAt(result.syncedAt);
      setError(null);
    } catch {
      // Failure never wipes what the user can already see.
      setError(stateRef.current.txns.length ? 'You appear to be offline — showing saved data from the last successful sync.' : 'Could not load transactions yet. Check your connection, then pull to retry.');
    } finally { setLoading(false); setRefreshing(false); setSyncing(false); }
  }, []);

  useEffect(() => {
    (async () => {
      const stored = await loadStored();
      stateRef.current = stored;
      if (stored.txns.length) { setTxns(stored.txns); setAccounts(stored.accounts); setSyncedAt(stored.syncedAt); setLoading(false); }
      runSync();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const sections = useMemo(() => buildSections(searchTxns(txns, query)), [txns, query]);
  const onPress = useCallback((t: Txn) => setSelected(t), []);
  const explanation = useMemo(
    () => explainedMonth ? explainTransactions(explainedMonth.data) : null,
    [explainedMonth],
  );
  const jumpToMonth = useCallback((sectionIndex: number) => {
    pendingJumpRef.current = sectionIndex;
    listRef.current?.scrollToLocation({ sectionIndex, itemIndex: 0, viewOffset: SECTION_HEADER_HEIGHT, animated: false });
  }, []);
  const getItemLayout = useCallback((data: any, index: number) => {
    let offset = 0;
    let cursor = 0;
    for (const section of data || []) {
      if (index === cursor) return { length: SECTION_HEADER_HEIGHT, offset, index };
      offset += SECTION_HEADER_HEIGHT;
      cursor += 1;
      if (index < cursor + section.data.length) {
        return {
          length: TRANSACTION_ROW_HEIGHT,
          offset: offset + (index - cursor) * TRANSACTION_ROW_HEIGHT,
          index,
        };
      }
      offset += section.data.length * TRANSACTION_ROW_HEIGHT;
      cursor += section.data.length;
    }
    return { length: TRANSACTION_ROW_HEIGHT, offset, index };
  }, []);
  const renderItem = useCallback(({ item }: { item: Txn }) => (
    <Row t={item} account={accountById.get(item.accountId)} onPress={onPress} />
  ), [accountById, onPress]);
  const renderSectionHeader = useCallback(({ section }: any) => (
    <View style={styles.header}>
      <View style={{ flex: 1 }}>
        <Text style={styles.headerTitle} accessibilityRole="header">{section.label}</Text>
        <Text style={styles.headerTotals}>Spent {formatINR(section.spendMinor)} · Earned {formatINR(section.incomeMinor)}</Text>
      </View>
      <Pressable
        style={styles.whyButton}
        onPress={() => setExplainedMonth(section)}
        accessibilityRole="button"
        accessibilityLabel={`Why this total for ${section.label}?`}
        accessibilityHint="Shows what was included and excluded from this month's totals"
      >
        <Text style={styles.whyButtonText}>Why?</Text>
      </Pressable>
    </View>
  ), []);

  return (
    <View style={styles.container}>
      <StatusBar style="dark" />
      <Text style={styles.title} accessibilityRole="header">Track</Text>
      <Text style={styles.meta} accessibilityLiveRegion="polite">
        {txns.length.toLocaleString('en-IN')} transactions
        {syncedAt ? ` · last synced ${formatDayIST(syncedAt)}, ${formatTimeIST(syncedAt)} IST` : ''}
        {loading && progress ? ` · loading ${progress.toLocaleString('en-IN')}…` : ''}
      </Text>
      <TextInput style={styles.search} placeholder="Search merchant, category or amount" value={query}
        onChangeText={setQuery} autoCorrect={false} clearButtonMode="while-editing"
        accessibilityLabel="Search transactions"
        accessibilityHint="Search by merchant, category or amount" />
      {sections.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.monthRail}
          contentContainerStyle={styles.monthRailContent} accessibilityLabel="Jump to month">
          {sections.map((section: any, index: number) => (
            <Pressable key={section.month} style={styles.monthChip} onPress={() => jumpToMonth(index)}
              accessibilityRole="button" accessibilityLabel={`Jump to ${section.label}`}>
              <Text style={styles.monthChipText}>{section.label.replace(' 20', " '")}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {error ? <Text style={styles.error} accessibilityLiveRegion="assertive">{error}</Text> : null}
      {!error && syncing && txns.length ? (
        <Text style={styles.syncing} accessibilityLiveRegion="polite">Refreshing… your saved data stays visible.</Text>
      ) : null}
      {loading && !txns.length ? (
        <View style={styles.center}><ActivityIndicator size="large" /><Text>Loading your history…</Text></View>
      ) : (
        <SectionList
          ref={listRef}
          sections={sections}
          keyExtractor={(t: Txn) => t.id}
          renderItem={renderItem}
          renderSectionHeader={renderSectionHeader}
          getItemLayout={getItemLayout}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            const sectionIndex = pendingJumpRef.current;
            (listRef.current as any)?.scrollToOffset({ offset: index * averageItemLength, animated: false });
            if (sectionIndex != null) {
              setTimeout(() => listRef.current?.scrollToLocation({ sectionIndex, itemIndex: 0, viewOffset: SECTION_HEADER_HEIGHT, animated: false }), 100);
            }
          }}
          stickySectionHeadersEnabled
          initialNumToRender={20} maxToRenderPerBatch={20} windowSize={11} removeClippedSubviews
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => runSync(true)} />}
          ListEmptyComponent={(
            <Text style={styles.center}>
              {query.trim()
                ? `No transactions match “${query.trim()}”.`
                : 'No transaction data is available yet. Pull down to refresh; this does not mean you spent ₹0.'}
            </Text>
          )}
        />
      )}
      <Modal visible={!!selected} animationType="slide" onRequestClose={() => setSelected(null)}>
        {selected && (
          <View style={styles.detail}>
            <Pressable onPress={() => setSelected(null)} accessibilityRole="button" accessibilityLabel="Close transaction details">
              <Text style={styles.close}>✕ Close</Text>
            </Pressable>
            <Text style={styles.detailMerchant} accessibilityRole="header">{selected.merchant}</Text>
            <Text style={[styles.detailAmount, selected.direction === 'credit' ? styles.credit : styles.debit]}>
              {selected.direction === 'credit' ? '+' : '-'}
              {selected.inrMinor != null
                ? formatINR(selected.inrMinor)
                : formatForeign(selected.amountMinor, selected.currency)}
            </Text>
            {selected.currency !== 'INR' && selected.inrMinor != null && (
              <Text style={styles.sub}>Original: {formatForeign(selected.amountMinor, selected.currency)}</Text>)}
            {selected.inrMinor == null && (
              <Text style={styles.sub}>INR value unavailable, so this transaction is excluded from totals rather than converted with an invented rate.</Text>)}
            {[
              ['Date', `${formatDayIST(selected.ts)}, ${formatTimeIST(selected.ts)} IST`],
              ['Account', accountById.get(selected.accountId)?.nickname || selected.accountId],
              ['Category', selected.category || 'Uncategorised'],
              ['Status', selected.status],
              ['Type', selected.ownTransfer ? 'Transfer between your own accounts (not counted in totals)' : selected.direction],
              ['Transaction ID', selected.id],
            ].map(([k, v]) => (
              <View key={k} style={styles.detailRow}><Text style={styles.detailKey}>{k}</Text><Text style={{ flex: 1 }}>{v}</Text></View>
            ))}
          </View>
        )}
      </Modal>
      <Modal visible={!!explainedMonth} animationType="slide" onRequestClose={() => setExplainedMonth(null)}>
        {explainedMonth && explanation && (
          <ScrollView style={styles.detail} contentContainerStyle={styles.explainContent}>
            <Pressable onPress={() => setExplainedMonth(null)} accessibilityRole="button" accessibilityLabel="Close total explanation">
              <Text style={styles.close}>✕ Close</Text>
            </Pressable>
            <Text style={styles.detailMerchant} accessibilityRole="header">Why this total?</Text>
            <Text style={styles.explainMonth}>{explainedMonth.label}{query.trim() ? ` · filtered by “${query.trim()}”` : ''}</Text>
            <Text style={styles.explainIntro}>
              Spent {formatINR(explanation.spendMinor)} from {explanation.spendCount} posted debit{explanation.spendCount === 1 ? '' : 's'}.
              Earned {formatINR(explanation.incomeMinor)} from {explanation.incomeCount} posted credit{explanation.incomeCount === 1 ? '' : 's'}.
            </Text>
            <Text style={styles.explainSection} accessibilityRole="header">Where the spend went</Text>
            {explanation.spendCategories.length ? explanation.spendCategories.slice(0, 5).map((row: any) => {
              const label = row.category.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c: string) => c.toUpperCase());
              const share = explanation.spendMinor ? (row.minor / explanation.spendMinor) * 100 : 0;
              const value = `${formatINR(row.minor)} · ${share.toFixed(1)}% · ${row.count} transaction${row.count === 1 ? '' : 's'}`;
              return (
                <View key={row.category} style={styles.detailRow} accessible accessibilityLabel={`${label}: ${value}`}>
                  <Text style={styles.detailKey}>{label}</Text><Text style={{ flex: 1 }}>{value}</Text>
                </View>
              );
            }) : <Text style={styles.explainNote}>No posted spending in this view.</Text>}
            {explanation.spendCategories.length > 5 ? (() => {
              const rest = explanation.spendCategories.slice(5);
              const minor = rest.reduce((sum: number, row: any) => sum + row.minor, 0);
              const count = rest.reduce((sum: number, row: any) => sum + row.count, 0);
              const share = explanation.spendMinor ? (minor / explanation.spendMinor) * 100 : 0;
              const value = `${formatINR(minor)} · ${share.toFixed(1)}% · ${count} transactions`;
              return (
                <View style={styles.detailRow} accessible accessibilityLabel={`Other categories: ${value}`}>
                  <Text style={styles.detailKey}>Other categories</Text><Text style={{ flex: 1 }}>{value}</Text>
                </View>
              );
            })() : null}
            <Text style={styles.explainSection} accessibilityRole="header">How the total was formed</Text>
            {[
              ['Included in Spent', `${explanation.spendCount} transactions · ${formatINR(explanation.spendMinor)}`],
              ['Included in Earned', `${explanation.incomeCount} transactions · ${formatINR(explanation.incomeMinor)}`],
              ['Refunds counted as Earned', explanation.refundCount ? `${explanation.refundCount} · ${formatINR(explanation.refundMinor)}` : 'None in this view'],
              ['Own-account transfers excluded', explanation.ownTransferCount ? `${explanation.ownTransferCount} · ${formatINR(explanation.ownTransferMinor)} moved, neither spent nor earned` : 'None in this view'],
              ['Pending excluded for now', explanation.pendingCount ? `${explanation.pendingCount} · ${formatINR(explanation.pendingMinor)} shown in the list, not totalled until posted` : 'None in this view'],
              ['Foreign-currency rows', explanation.foreignCount ? `${explanation.foreignCount} converted using the INR value supplied by the API` : 'None in this view'],
              ['Missing exchange rate', explanation.missingFxCount ? `${explanation.missingFxCount} excluded rather than inventing a rate` : 'None'],
              ['Freshness', syncedAt ? `Last synced ${formatDayIST(syncedAt)}, ${formatTimeIST(syncedAt)} IST` : 'Not synced yet'],
            ].map(([k, v]) => (
              <View key={k} style={styles.detailRow} accessible accessibilityLabel={`${k}: ${v}`}>
                <Text style={styles.detailKey}>{k}</Text><Text style={{ flex: 1 }}>{v}</Text>
              </View>
            ))}
            <Text style={styles.explainNote}>
              Totals are calculated from transactions in India time, in exact paise. The summary endpoint is not trusted when it disagrees with the transaction list.
            </Text>
          </ScrollView>
        )}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', paddingTop: 56 },
  title: { fontSize: 28, fontWeight: '700', paddingHorizontal: 16 },
  meta: { color: '#666', paddingHorizontal: 16, marginVertical: 4 },
  search: { margin: 16, marginTop: 8, marginBottom: 8, borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 12, fontSize: 16 },
  monthRail: { flexGrow: 0, marginBottom: 8 },
  monthRailContent: { paddingHorizontal: 16, gap: 8 },
  monthChip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 22, backgroundColor: '#eef6f5', borderWidth: 1, borderColor: '#cfe3e0' },
  monthChipText: { color: '#075e57', fontWeight: '600' },
  error: { color: '#b3261e', paddingHorizontal: 16, paddingBottom: 8 },
  syncing: { color: '#386641', paddingHorizontal: 16, paddingBottom: 8 },
  center: { textAlign: 'center', marginTop: 40, paddingHorizontal: 24, lineHeight: 21, color: '#666' },
  header: { height: SECTION_HEADER_HEIGHT, flexDirection: 'row', alignItems: 'center', backgroundColor: '#f4f4f4', paddingHorizontal: 16, paddingVertical: 10 },
  headerTitle: { fontWeight: '700', fontSize: 16, lineHeight: 20 },
  headerTotals: { color: '#555', marginTop: 2, lineHeight: 18 },
  whyButton: { minWidth: 52, minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, borderRadius: 22, backgroundColor: '#fff3c4', borderWidth: 1, borderColor: '#e3b505' },
  whyButtonText: { color: '#6b4e00', fontWeight: '700' },
  row: { height: TRANSACTION_ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#eee' },
  merchant: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
  sub: { color: '#777', fontSize: 12, lineHeight: 16, marginTop: 2 },
  amount: { fontSize: 15, fontWeight: '600' },
  chevron: { color: '#999', fontSize: 22, marginLeft: 8 },
  debit: { color: '#b3261e' }, credit: { color: '#1e7d32' },
  detail: { flex: 1, padding: 24, paddingTop: 64 },
  close: { fontSize: 16, color: '#1565c0', marginBottom: 24 },
  detailMerchant: { fontSize: 22, fontWeight: '700' },
  detailAmount: { fontSize: 28, fontWeight: '700', marginVertical: 12 },
  detailRow: { flexDirection: 'row', paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#eee' },
  detailKey: { width: 130, color: '#666' },
  explainContent: { paddingBottom: 48 },
  explainMonth: { color: '#075e57', fontSize: 17, fontWeight: '700', marginTop: 6 },
  explainIntro: { fontSize: 16, lineHeight: 23, marginVertical: 16 },
  explainSection: { fontSize: 17, fontWeight: '700', marginTop: 18, marginBottom: 4 },
  explainNote: { color: '#555', lineHeight: 21, marginTop: 18 },
});
