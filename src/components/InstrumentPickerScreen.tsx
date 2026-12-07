import { Check, LogOut, Music, RefreshCw } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { db, DimInstrument, GlobalInstrument } from '../database/schema';

interface InstrumentPickerScreenProps {
  userId: string;
  userEmail?: string | null;
  initialSelectedIds?: string[];
  allowCancel?: boolean;
  initialError?: string | null;
  onConfirmed: (instruments: DimInstrument[]) => void;
  onCancel?: () => void;
  onSignOut: () => Promise<void>;
}

const FAMILY_ORDER = ['Vocal', 'Keyboard', 'Strings', 'Woodwind', 'Brass', 'Percussion', 'Other'];

export function InstrumentPickerScreen({
  userId,
  userEmail,
  initialSelectedIds = [],
  allowCancel = false,
  initialError = null,
  onConfirmed,
  onCancel,
  onSignOut,
}: InstrumentPickerScreenProps) {
  const insets = useSafeAreaInsets();
  const [catalog, setCatalog] = useState<GlobalInstrument[]>(() => db.getCatalogInstruments());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(initialSelectedIds));
  const [isSaving, setIsSaving] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);

  const groupedCatalog = useMemo(() => {
    const groups = new Map<string, GlobalInstrument[]>();
    for (const inst of catalog) {
      const family = inst.family || 'Other';
      const list = groups.get(family) || [];
      list.push(inst);
      groups.set(family, list);
    }

    return Array.from(groups.entries()).sort(([a], [b]) => {
      const idxA = FAMILY_ORDER.indexOf(a);
      const idxB = FAMILY_ORDER.indexOf(b);
      const rankA = idxA === -1 ? FAMILY_ORDER.length : idxA;
      const rankB = idxB === -1 ? FAMILY_ORDER.length : idxB;
      if (rankA !== rankB) return rankA - rankB;
      return a.localeCompare(b);
    });
  }, [catalog]);

  const toggleInstrument = (instrumentId: string) => {
    setErrorMessage(null);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(instrumentId)) {
        next.delete(instrumentId);
      } else {
        next.add(instrumentId);
      }
      return next;
    });
  };

  const handleRefreshCatalog = async () => {
    setErrorMessage(null);
    setIsRefreshing(true);
    try {
      const { error } = await db.syncInstrumentsAndStateFromCloud(userId);
      if (error) {
        setErrorMessage(error);
      }
      setCatalog(db.getCatalogInstruments());
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to load instruments from cloud.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleConfirm = async () => {
    if (selectedIds.size === 0 || isSaving) return;
    setErrorMessage(null);
    setIsSaving(true);
    try {
      const updated = await db.saveUserInstruments(Array.from(selectedIds), userId);
      onConfirmed(updated);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to save instrument selection.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <StatusBar barStyle="light-content" />

      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <View style={styles.brandRow}>
            <View style={styles.iconCircle}>
              <Music size={16} color="#ffffff" />
            </View>
            <View style={styles.headerTextGroup}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {allowCancel ? 'Manage Instruments' : 'Choose Your Instruments'}
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {userEmail || 'Perpetual Cadence'}
              </Text>
            </View>
          </View>

          {allowCancel && onCancel ? (
            <TouchableOpacity style={styles.secondaryButton} onPress={onCancel}>
              <Text style={styles.secondaryButtonText}>Cancel</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.secondaryButton} onPress={() => void onSignOut()}>
              <LogOut size={14} color="#a78bfa" />
              <Text style={styles.secondaryButtonText}>Sign out</Text>
            </TouchableOpacity>
          )}
        </View>

        <Text style={styles.instructions}>
          Select 1 or more instruments you practice. You can change these anytime.
        </Text>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {errorMessage && (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{errorMessage}</Text>
          </View>
        )}

        {groupedCatalog.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>No instruments found</Text>
            <Text style={styles.emptySub}>
              Pull the instrument catalog from Supabase to pick your instruments.
            </Text>
            <TouchableOpacity
              style={styles.refreshButton}
              disabled={isRefreshing}
              onPress={() => void handleRefreshCatalog()}
            >
              {isRefreshing ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <>
                  <RefreshCw size={15} color="#ffffff" />
                  <Text style={styles.refreshButtonText}>Refresh Catalog</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        ) : (
          groupedCatalog.map(([family, items]) => (
            <View key={family} style={styles.familySection}>
              <Text style={styles.familyHeading}>{family}</Text>
              <View style={styles.pillGrid}>
                {items.map((inst) => {
                  const isSelected = selectedIds.has(inst.instrument_id);
                  return (
                    <TouchableOpacity
                      key={inst.instrument_id}
                      activeOpacity={0.8}
                      onPress={() => toggleInstrument(inst.instrument_id)}
                      style={[styles.instrumentChip, isSelected && styles.instrumentChipSelected]}
                    >
                      {isSelected && <Check size={14} color="#ffffff" />}
                      <Text
                        style={[
                          styles.instrumentChipText,
                          isSelected && styles.instrumentChipTextSelected,
                        ]}
                      >
                        {inst.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          ))
        )}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <View style={styles.footerRow}>
          <Text style={styles.selectionCount}>
            {selectedIds.size === 0
              ? 'Select at least 1 instrument'
              : `${selectedIds.size} ${selectedIds.size === 1 ? 'instrument' : 'instruments'} selected`}
          </Text>
          <TouchableOpacity
            style={styles.syncCatalogLink}
            disabled={isRefreshing}
            onPress={() => void handleRefreshCatalog()}
          >
            <RefreshCw size={13} color="#a78bfa" />
            <Text style={styles.syncCatalogText}>
              {isRefreshing ? 'Refreshing...' : 'Refresh'}
            </Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity
          style={[
            styles.confirmButton,
            (selectedIds.size === 0 || isSaving) && styles.confirmButtonDisabled,
          ]}
          activeOpacity={0.85}
          disabled={selectedIds.size === 0 || isSaving}
          onPress={() => void handleConfirm()}
        >
          {isSaving ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <Text style={styles.confirmButtonText}>Confirm Selection</Text>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0f0a1e',
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#251b3d',
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  brandRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#6d28d9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTextGroup: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 19,
    fontWeight: 'bold',
    color: '#f3f4f6',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#9ca3af',
  },
  instructions: {
    marginTop: 12,
    fontSize: 13,
    color: '#9ca3af',
    lineHeight: 18,
  },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#1b132e',
    borderWidth: 1,
    borderColor: '#2e204d',
  },
  secondaryButtonText: {
    fontSize: 12,
    color: '#a78bfa',
    fontWeight: '600',
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 24,
  },
  errorBanner: {
    backgroundColor: '#3b1219',
    borderColor: '#7f1d1d',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  errorText: {
    fontSize: 12,
    color: '#fca5a5',
    lineHeight: 17,
  },
  emptyCard: {
    backgroundColor: '#1b132e',
    borderRadius: 16,
    padding: 20,
    borderWidth: 1,
    borderColor: '#2e204d',
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#f3f4f6',
  },
  emptySub: {
    marginTop: 6,
    fontSize: 13,
    color: '#9ca3af',
    textAlign: 'center',
  },
  refreshButton: {
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#6d28d9',
    paddingVertical: 11,
    paddingHorizontal: 18,
    borderRadius: 12,
  },
  refreshButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
  },
  familySection: {
    marginBottom: 22,
  },
  familyHeading: {
    fontSize: 12,
    fontWeight: '700',
    color: '#a78bfa',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 10,
  },
  pillGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  instrumentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: '#1b132e',
    borderWidth: 1,
    borderColor: '#2e204d',
  },
  instrumentChipSelected: {
    backgroundColor: '#4c1d95',
    borderColor: '#8b5cf6',
  },
  instrumentChipText: {
    fontSize: 14,
    color: '#d1d5db',
    fontWeight: '500',
  },
  instrumentChipTextSelected: {
    color: '#ffffff',
    fontWeight: '700',
  },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 14,
    backgroundColor: '#150d2a',
    borderTopWidth: 1,
    borderTopColor: '#251b3d',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  selectionCount: {
    fontSize: 13,
    color: '#d1d5db',
    fontWeight: '600',
  },
  syncCatalogLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 2,
  },
  syncCatalogText: {
    fontSize: 12,
    color: '#a78bfa',
    fontWeight: '600',
  },
  confirmButton: {
    backgroundColor: '#6d28d9',
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmButtonDisabled: {
    opacity: 0.45,
  },
  confirmButtonText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
});
