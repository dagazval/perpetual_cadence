import { Session } from '@supabase/supabase-js';
import {
  BarChart2,
  BookOpen,
  LogOut,
  Music,
  Plus,
  Timer,
} from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import { AiLessonAnalyzer } from './components/AiLessonAnalyzer';
import { AuthScreen } from './components/AuthScreen';
import { InstrumentPickerScreen } from './components/InstrumentPickerScreen';
import { PracticeLog } from './components/PracticeLog';
import { PracticeStopwatch } from './components/PracticeStopwatch';
import { RollingConsistencyCard } from './components/RollingConsistencyCard';
import { db, DEFAULT_INSTRUMENT_IDS, DimInstrument } from './database/schema';
import { supabase } from './services/supabaseClient';

type ActiveTab = 'practice' | 'progress' | 'lessons';

interface MainAppProps {
  session: Session;
  onSignOut: () => Promise<void>;
}

function MainApp({ session, onSignOut }: MainAppProps) {
  const insets = useSafeAreaInsets();
  const userId = session.user.id;
  const [activeTab, setActiveTab] = useState<ActiveTab>('practice');
  const [instruments, setInstruments] = useState<DimInstrument[]>(() => {
    db.setActiveUserId(userId);
    return db.getInstruments(userId);
  });
  const [isHydrating, setIsHydrating] = useState<boolean>(false);
  const [hasSyncedOnce, setHasSyncedOnce] = useState<boolean>(false);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [isManagingInstruments, setIsManagingInstruments] = useState<boolean>(false);
  const [isSigningOut, setIsSigningOut] = useState<boolean>(false);
  const [activeInstrumentId, setActiveInstrumentId] = useState<string>(
    instruments[0]?.instrument_id || DEFAULT_INSTRUMENT_IDS.VOICE
  );
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);
  const hydratedUserIdRef = useRef<string | null>(null);

  const hydrateFromCloud = useCallback(async (uid: string) => {
    setIsHydrating(true);
    setHydrationError(null);
    try {
      db.setActiveUserId(uid);
      const { error: instSyncErr } = await db.syncAllFromCloud(uid);
      if (instSyncErr) {
        setHydrationError(instSyncErr);
      }
      const updated = db.getInstruments(uid);
      setInstruments(updated);
      setActiveInstrumentId((prev) =>
        updated.some((inst) => inst.instrument_id === prev)
          ? prev
          : updated[0]?.instrument_id || DEFAULT_INSTRUMENT_IDS.VOICE
      );
      setRefreshTrigger((prev) => prev + 1);
    } catch (err: any) {
      console.error('[CLOUD HYDRATION ERROR]:', err);
      setHydrationError(err?.message || 'Failed to sync with Supabase.');
    } finally {
      setIsHydrating(false);
      setHasSyncedOnce(true);
    }
  }, []);

  useEffect(() => {
    if (hydratedUserIdRef.current !== userId) {
      hydratedUserIdRef.current = userId;
      void hydrateFromCloud(userId);
    }
  }, [userId, hydrateFromCloud]);

  const activeInstrument =
    instruments.find((i) => i.instrument_id === activeInstrumentId) || instruments[0];

  const handleDataChanged = () => {
    try {
      setInstruments(db.getInstruments(userId));
      setRefreshTrigger((prev) => prev + 1);
    } catch (err) {
      console.error('[REFRESH ERROR]:', err);
    }
  };

  const handleSignOutPress = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      hydratedUserIdRef.current = null;
      await onSignOut();
    } finally {
      setIsSigningOut(false);
    }
  };

  if (!activeInstrument && (isHydrating || !hasSyncedOnce)) {
    return (
      <View style={[styles.loadingContainer, { paddingTop: insets.top }]}>
        <StatusBar barStyle="light-content" />
        <ActivityIndicator size="large" color="#a78bfa" />
        <Text style={styles.loadingTitle}>Restoring your studio...</Text>
        <Text style={styles.loadingSub}>
          Syncing instruments, tags, and practice history.
        </Text>
      </View>
    );
  }

  if (!activeInstrument || isManagingInstruments) {
    return (
      <InstrumentPickerScreen
        userId={userId}
        userEmail={session.user.email}
        initialSelectedIds={instruments.map((inst) => inst.instrument_id)}
        allowCancel={instruments.length > 0}
        initialError={hydrationError}
        onConfirmed={(updatedInstruments) => {
          setInstruments(updatedInstruments);
          setActiveInstrumentId((prev) =>
            updatedInstruments.some((inst) => inst.instrument_id === prev)
              ? prev
              : updatedInstruments[0]?.instrument_id || DEFAULT_INSTRUMENT_IDS.VOICE
          );
          setIsManagingInstruments(false);
          setRefreshTrigger((prev) => prev + 1);
        }}
        onCancel={() => setIsManagingInstruments(false)}
        onSignOut={handleSignOutPress}
      />
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <StatusBar barStyle="light-content" />

      {/* Header & Instrument Selector */}
      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <View style={styles.brandingRow}>
            <View style={styles.appIconCircle}>
              <Music size={16} color="#ffffff" />
            </View>
            <View style={styles.headerTextGroup}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                Perpetual Cadence
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {session.user.email || 'Practice Studio'}
              </Text>
            </View>
          </View>

          <TouchableOpacity
            style={styles.signOutButton}
            disabled={isSigningOut}
            onPress={() => void handleSignOutPress()}
          >
            {isSigningOut ? (
              <ActivityIndicator size="small" color="#a78bfa" />
            ) : (
              <>
                <LogOut size={14} color="#a78bfa" />
                <Text style={styles.signOutText}>Sign out</Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.instrumentBar}
          contentContainerStyle={styles.instrumentBarContent}
        >
          {instruments.map((inst, index) => {
            const isSelected = inst.instrument_id === activeInstrument.instrument_id;
            return (
              <TouchableOpacity
                key={`${inst.instrument_id}-${index}`}
                onPress={() => setActiveInstrumentId(inst.instrument_id)}
                style={[
                  styles.instrumentPill,
                  isSelected && styles.instrumentPillActive,
                ]}
              >
                <Text
                  style={[
                    styles.instrumentPillText,
                    isSelected && styles.instrumentPillTextActive,
                  ]}
                >
                  {inst.name}
                </Text>
              </TouchableOpacity>
            );
          })}
          <TouchableOpacity
            onPress={() => setIsManagingInstruments(true)}
            style={styles.manageInstrumentsPill}
          >
            <Plus size={13} color="#a78bfa" />
            <Text style={styles.manageInstrumentsText}>Instruments</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>

      {/* Main Tab Screen Area */}
      <View style={styles.content}>
        {/* Tab 1: Practice Stopwatch */}
        <View style={[styles.tabContainer, activeTab !== 'practice' && styles.hiddenTab]}>
          <ScrollView contentContainerStyle={styles.scrollContent}>
            <PracticeStopwatch
              activeInstrument={activeInstrument}
              refreshKey={refreshTrigger}
              onSessionSaved={handleDataChanged}
            />
          </ScrollView>
        </View>

        {/* Tab 2: Progress */}
        <View style={[styles.tabContainer, activeTab !== 'progress' && styles.hiddenTab]}>
          <ScrollView contentContainerStyle={styles.scrollContent}>
            <RollingConsistencyCard
              key={`consistency-${activeInstrument.instrument_id}-${refreshTrigger}`}
              instrument={activeInstrument}
            />
            <View style={{ marginTop: 24 }}>
              <PracticeLog
                key={`log-${activeInstrument.instrument_id}-${refreshTrigger}`}
                instrumentId={activeInstrument.instrument_id}
                refreshKey={refreshTrigger}
              />
            </View>
          </ScrollView>
        </View>

        {/* Tab 3: Lessons */}
        <View style={[styles.tabContainer, activeTab !== 'lessons' && styles.hiddenTab]}>
          <ScrollView contentContainerStyle={styles.scrollContent}>
            <AiLessonAnalyzer
              key={`lessons-${activeInstrument.instrument_id}-${refreshTrigger}`}
              activeInstrument={activeInstrument}
              onTagsUpdated={handleDataChanged}
            />
          </ScrollView>
        </View>
      </View>

      {/* Bottom Navigation Bar */}
      <View style={[styles.navBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <TouchableOpacity
          style={styles.navButton}
          onPress={() => setActiveTab('practice')}
        >
          <Timer
            size={22}
            color={activeTab === 'practice' ? '#a78bfa' : '#6b7280'}
          />
          <Text
            style={[
              styles.navLabel,
              activeTab === 'practice' && styles.navLabelActive,
            ]}
          >
            Practice
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.navButton}
          onPress={() => setActiveTab('progress')}
        >
          <BarChart2
            size={22}
            color={activeTab === 'progress' ? '#a78bfa' : '#6b7280'}
          />
          <Text
            style={[
              styles.navLabel,
              activeTab === 'progress' && styles.navLabelActive,
            ]}
          >
            Progress
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.navButton}
          onPress={() => setActiveTab('lessons')}
        >
          <BookOpen
            size={22}
            color={activeTab === 'lessons' ? '#a78bfa' : '#6b7280'}
          />
          <Text
            style={[
              styles.navLabel,
              activeTab === 'lessons' && styles.navLabelActive,
            ]}
          >
            Lessons
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function AuthGate() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);

  useEffect(() => {
    let isMounted = true;

    supabase.auth
      .getSession()
      .then(({ data: { session: initialSession } }) => {
        if (!isMounted) return;
        db.setActiveUserId(initialSession?.user?.id ?? null);
        setSession(initialSession);
        setAuthReady(true);
      })
      .catch((err) => {
        console.error('[AUTH RESTORE ERROR]:', err);
        if (isMounted) setAuthReady(true);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) return;
      db.setActiveUserId(nextSession?.user?.id ?? null);
      if (event === 'SIGNED_OUT') {
        db.clearLocalCache();
      }
      setSession(nextSession);
      setAuthReady(true);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleSignOut = async () => {
    try {
      await supabase.auth.signOut();
    } finally {
      db.clearLocalCache();
      setSession(null);
    }
  };

  if (!authReady) {
    return (
      <View style={styles.loadingContainer}>
        <StatusBar barStyle="light-content" />
        <ActivityIndicator size="large" color="#a78bfa" />
      </View>
    );
  }

  if (!session) {
    return <AuthScreen />;
  }

  return <MainApp key={session.user.id} session={session} onSignOut={handleSignOut} />;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthGate />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0f0a1e',
  },
  loadingContainer: {
    flex: 1,
    backgroundColor: '#0f0a1e',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  loadingTitle: {
    marginTop: 14,
    fontSize: 17,
    fontWeight: '700',
    color: '#f3f4f6',
  },
  loadingSub: {
    marginTop: 6,
    fontSize: 13,
    color: '#9ca3af',
    textAlign: 'center',
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 8,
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
  brandingRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  appIconCircle: {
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
    maxWidth: 210,
  },
  signOutButton: {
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
  signOutText: {
    fontSize: 12,
    color: '#a78bfa',
    fontWeight: '600',
  },
  instrumentBar: {
    marginTop: 14,
  },
  instrumentBarContent: {
    flexDirection: 'row',
    gap: 8,
  },
  instrumentPill: {
    paddingVertical: 6,
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: '#1e1435',
    borderWidth: 1,
    borderColor: '#372a56',
  },
  instrumentPillActive: {
    backgroundColor: '#4c1d95',
    borderColor: '#7c3aed',
  },
  instrumentPillText: {
    fontSize: 13,
    color: '#9ca3af',
    fontWeight: '500',
  },
  instrumentPillTextActive: {
    color: '#ffffff',
    fontWeight: '700',
  },
  manageInstrumentsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: '#150d2a',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#4c1d95',
  },
  manageInstrumentsText: {
    fontSize: 12,
    color: '#a78bfa',
    fontWeight: '600',
  },
  content: {
    flex: 1,
  },
  tabContainer: {
    flex: 1,
  },
  hiddenTab: {
    display: 'none',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
  },
  navBar: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingTop: 10,
    backgroundColor: '#150d2a',
    borderTopWidth: 1,
    borderTopColor: '#251b3d',
  },
  navButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  navLabel: {
    fontSize: 11,
    color: '#6b7280',
    fontWeight: '500',
  },
  navLabelActive: {
    color: '#a78bfa',
    fontWeight: '700',
  },
});
