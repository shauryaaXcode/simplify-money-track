import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
// @ts-ignore - plain JS pure logic, shared with Node tests
import { buildSections, formatDayIST, formatForeign, formatINR, formatTimeIST, searchTxns } from './src/lib/logic';
import { Account, loadStored, sync, Txn } from './src/lib/api';

const Row = React.memo(function Row({ t, account, onPress }: { t: Txn; account?: Account; onPress: (t: Txn) => void }) {
  const credit = t.direction === 'credit';
  return (
    <Pressable style={styles.row} onPress={() => onPress(t)} accessibilityRole="button"
      accessibilityLabel={`${t.merchant}, ${credit ? 'received' : 'paid'} ${formatINR(t.inrMinor ?? t.amountMinor)}`}>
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
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [selected, setSelected] = useState<Txn | null>(null);
  const stateRef = useRef({ txns: [] as Txn[], accounts: [] as Account[], syncToken: null as string | null, syncedAt: null as number | null });

  const runSync = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const result = await sync(stateRef.current, setProgress);
      stateRef.current = result;
      setTxns(result.txns); setAccounts(result.accounts); setSyncedAt(result.syncedAt);
      setError(null);
    } catch {
      // Failure never wipes what the user can already see.
      setError(txns.length ? 'You appear to be offline — showing saved data from the last successful sync.' : 'Could not load transactions yet. Check your connection, then pull to retry.');
    } finally { setLoading(false); setRefreshing(false); }
  }, [txns.length]);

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

  return (
    <View style={styles.container}>
      <StatusBar style="dark" />
      <Text style={styles.title}>Track</Text>
      <Text style={styles.meta}>
        {txns.length.toLocaleString('en-IN')} transactions
        {syncedAt ? ` · last synced ${formatDayIST(syncedAt)}, ${formatTimeIST(syncedAt)} IST` : ''}
        {loading && progress ? ` · loading ${progress.toLocaleString('en-IN')}…` : ''}
      </Text>
      <TextInput style={styles.search} placeholder="Search merchant or category" value={query}
        onChangeText={setQuery} autoCorrect={false} clearButtonMode="while-editing" />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {loading && !txns.length ? (
        <View style={styles.center}><ActivityIndicator size="large" /><Text>Loading your history…</Text></View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(t: Txn) => t.id}
          renderItem={({ item }: { item: Txn }) => <Row t={item} account={accountById.get(item.accountId)} onPress={onPress} />}
          renderSectionHeader={({ section }: any) => (
            <View style={styles.header}>
              <Text style={styles.headerTitle}>{section.label}</Text>
              <Text style={styles.headerTotals}>Spent {formatINR(section.spendMinor)} · Earned {formatINR(section.incomeMinor)}</Text>
            </View>
          )}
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
            <Pressable onPress={() => setSelected(null)}><Text style={styles.close}>✕ Close</Text></Pressable>
            <Text style={styles.detailMerchant}>{selected.merchant}</Text>
            <Text style={[styles.detailAmount, selected.direction === 'credit' ? styles.credit : styles.debit]}>
              {selected.direction === 'credit' ? '+' : '-'}{formatINR(selected.inrMinor ?? selected.amountMinor)}
            </Text>
            {selected.currency !== 'INR' && (
              <Text style={styles.sub}>Original: {formatForeign(selected.amountMinor, selected.currency)}</Text>)}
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
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', paddingTop: 56 },
  title: { fontSize: 28, fontWeight: '700', paddingHorizontal: 16 },
  meta: { color: '#666', paddingHorizontal: 16, marginVertical: 4 },
  search: { margin: 16, marginTop: 8, borderWidth: 1, borderColor: '#ddd', borderRadius: 10, padding: 12, fontSize: 16 },
  error: { color: '#b3261e', paddingHorizontal: 16, paddingBottom: 8 },
  center: { textAlign: 'center', marginTop: 40, paddingHorizontal: 24, lineHeight: 21, color: '#666' },
  header: { backgroundColor: '#f4f4f4', paddingHorizontal: 16, paddingVertical: 10 },
  headerTitle: { fontWeight: '700', fontSize: 16 },
  headerTotals: { color: '#555', marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#eee' },
  merchant: { fontSize: 15, fontWeight: '500' },
  sub: { color: '#777', fontSize: 12, marginTop: 2 },
  amount: { fontSize: 15, fontWeight: '600' },
  chevron: { color: '#999', fontSize: 22, marginLeft: 8 },
  debit: { color: '#b3261e' }, credit: { color: '#1e7d32' },
  detail: { flex: 1, padding: 24, paddingTop: 64 },
  close: { fontSize: 16, color: '#1565c0', marginBottom: 24 },
  detailMerchant: { fontSize: 22, fontWeight: '700' },
  detailAmount: { fontSize: 28, fontWeight: '700', marginVertical: 12 },
  detailRow: { flexDirection: 'row', paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#eee' },
  detailKey: { width: 130, color: '#666' },
});
