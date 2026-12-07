/**
 * Cantabile - Native SQLite Dimensional Storage Engine
 * Multi-User Kimball-style Star Schema Implementation via expo-sqlite
 */
import * as SQLite from 'expo-sqlite';

import { supabase } from '../services/supabaseClient';

export interface GlobalInstrument {
  instrument_id: string;
  name: string;
  family: string | null;
  created_at: string;
}

export interface UserInstrumentState {
  user_id: string;
  instrument_id: string;
  target_days_rolling_week: number;
  current_xp: number;
  current_level: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

/** Joined per-user instrument view combining dim_instruments + user_instrument_state */
export interface DimInstrument {
  instrument_id: string;
  user_id: string;
  name: string;
  family?: string | null;
  target_days_rolling_week: number;
  current_xp: number;
  current_level: number;
  is_active?: boolean;
  created_at: string;
}

export interface DimRepertoire {
  repertoire_id: string;
  user_id: string;
  instrument_id: string;
  title: string;
  composer_arranger: string;
  is_active: boolean;
  created_at: string;
}

export interface DimTag {
  tag_id: string;
  user_id: string | null;
  instrument_id: string;
  tag_name: string;
  tag_type: 'Session Segment' | 'Technique Focus';
  status: 'staged' | 'active' | 'archived';
  source: 'user' | 'lesson_extracted';
  created_at: string;
}

export interface FactPracticeSession {
  session_id: string;
  user_id: string;
  instrument_id: string;
  started_at: string;
  ended_at: string;
  duration_seconds: number;
  xp_earned: number;
  counts_for_streak: boolean;
  sync_status: 'pending' | 'synced';
  created_at: string;
}

export interface BridgeSessionTag {
  session_id: string;
  tag_id: string;
  user_id: string;
}

export interface FactLessonSummary {
  lesson_id: string;
  user_id: string;
  instrument_id: string;
  lesson_date: string;
  areas_of_growth: string;
  wins_and_strengths: string;
  technique_mechanics_cues: string;
  transcript_text: string | null;
  created_at: string;
}

export interface FactTeacherComment {
  comment_id: string;
  user_id: string;
  lesson_id: string;
  instrument_id: string;
  card_category: string;
  comment_text: string;
  comment_date: string;
  sync_status: 'pending' | 'synced';
  created_at: string;
}

export interface UserQuota {
  user_id: string;
  plan_tier: string;
  lessons_processed_this_month: number;
  max_lessons_per_month: number;
  billing_cycle_anchor: string;
}

export interface PracticeSessionWithTags extends FactPracticeSession {
  instrument_name?: string;
  tags?: DimTag[];
}

// Pre-defined UUIDs conforming to Supabase PostgreSQL global dim_instruments catalog
export const DEFAULT_INSTRUMENT_IDS = {
  VOICE: '0fdab669-702b-42cc-88c3-044d5842b9a2',
  PIANO: '201b6d93-7f20-4f47-92b1-cbdb5efc578d',
  OBOE: 'f5a46c7f-c600-433d-9430-ba9f224c8d0d',
};

const sqliteDb = SQLite.openDatabaseSync('cantabile_v2.db');

// Pure JS RFC 4122 v4 UUID generator (Hermes / React Native safe)
export function generateUUID(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export class CantabileDatabase {
  private db: SQLite.SQLiteDatabase;
  private activeUserId: string | null = null;

  constructor() {
    this.db = sqliteDb;
    this.initDatabase();
  }

  public setActiveUserId(userId: string | null): void {
    this.activeUserId = userId;
  }

  public getActiveUserId(): string | null {
    return this.activeUserId;
  }

  private resolveUserId(userId?: string): string | null {
    return userId ?? this.activeUserId;
  }

  private requireUserId(userId?: string): string {
    const uid = this.resolveUserId(userId);
    if (!uid) {
      throw new Error('Cannot perform user-scoped database operation without an authenticated user_id.');
    }
    return uid;
  }

  private hasColumn(tableName: string, columnName: string): boolean {
    const columns = this.db.getAllSync<{ name: string }>(`PRAGMA table_info(${tableName});`);
    return columns.some((col) => col.name === columnName);
  }

  private initDatabase(): void {
    try {
      this.db.execSync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS dim_instruments (
          instrument_id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          family TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_instrument_state (
          user_id TEXT NOT NULL,
          instrument_id TEXT NOT NULL REFERENCES dim_instruments(instrument_id) ON DELETE CASCADE,
          target_days_rolling_week INTEGER NOT NULL DEFAULT 4,
          current_xp INTEGER NOT NULL DEFAULT 0,
          current_level INTEGER NOT NULL DEFAULT 1,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, instrument_id)
        );

        CREATE TABLE IF NOT EXISTS dim_repertoire (
          repertoire_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          instrument_id TEXT NOT NULL REFERENCES dim_instruments(instrument_id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          composer_arranger TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS dim_tags (
          tag_id TEXT PRIMARY KEY,
          user_id TEXT,
          instrument_id TEXT NOT NULL REFERENCES dim_instruments(instrument_id) ON DELETE CASCADE,
          tag_name TEXT NOT NULL,
          tag_type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          source TEXT NOT NULL DEFAULT 'user',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS fact_practice_sessions (
          session_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          instrument_id TEXT NOT NULL REFERENCES dim_instruments(instrument_id),
          started_at TEXT NOT NULL,
          ended_at TEXT NOT NULL,
          duration_seconds INTEGER NOT NULL,
          xp_earned INTEGER NOT NULL DEFAULT 0,
          counts_for_streak INTEGER NOT NULL DEFAULT 0,
          sync_status TEXT NOT NULL DEFAULT 'synced',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS bridge_session_tags (
          session_id TEXT NOT NULL REFERENCES fact_practice_sessions(session_id) ON DELETE CASCADE,
          tag_id TEXT NOT NULL REFERENCES dim_tags(tag_id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          PRIMARY KEY (session_id, tag_id)
        );

        CREATE TABLE IF NOT EXISTS fact_lesson_summaries (
          lesson_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          instrument_id TEXT NOT NULL REFERENCES dim_instruments(instrument_id),
          lesson_date TEXT NOT NULL,
          areas_of_growth TEXT NOT NULL,
          wins_and_strengths TEXT NOT NULL,
          technique_mechanics_cues TEXT NOT NULL,
          transcript_text TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS fact_teacher_comments (
          comment_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT '',
          lesson_id TEXT REFERENCES fact_lesson_summaries(lesson_id) ON DELETE CASCADE,
          instrument_id TEXT NOT NULL REFERENCES dim_instruments(instrument_id) ON DELETE CASCADE,
          card_category TEXT NOT NULL,
          comment_text TEXT NOT NULL,
          comment_date TEXT NOT NULL,
          sync_status TEXT NOT NULL DEFAULT 'synced',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_quotas (
          user_id TEXT PRIMARY KEY,
          plan_tier TEXT NOT NULL DEFAULT 'beta_free',
          lessons_processed_this_month INTEGER NOT NULL DEFAULT 0,
          max_lessons_per_month INTEGER NOT NULL DEFAULT 4,
          billing_cycle_anchor TEXT NOT NULL
        );
      `);

      // Migrate legacy single-tenant dim_instruments table if user_id column still exists on device
      if (this.hasColumn('dim_instruments', 'user_id')) {
        this.db.execSync(`
          PRAGMA foreign_keys = OFF;
          BEGIN TRANSACTION;
          CREATE TABLE dim_instruments_new (
            instrument_id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            family TEXT,
            created_at TEXT NOT NULL
          );
          INSERT OR IGNORE INTO dim_instruments_new (instrument_id, name, family, created_at)
          SELECT instrument_id, name, NULL, created_at FROM dim_instruments;
          DROP TABLE dim_instruments;
          ALTER TABLE dim_instruments_new RENAME TO dim_instruments;
          COMMIT;
          PRAGMA foreign_keys = ON;
        `);
      }

      // Ensure legacy fact_teacher_comments has user_id column
      if (!this.hasColumn('fact_teacher_comments', 'user_id')) {
        this.db.execSync(
          `ALTER TABLE fact_teacher_comments ADD COLUMN user_id TEXT NOT NULL DEFAULT '';`
        );
      }
    } catch (err) {
      console.error('[CRITICAL SQLITE INIT CRASH]:', err);
    }
  }

  /** Wipes all user-scoped local SQLite rows on sign-out while preserving global dim_instruments catalog */
  public clearLocalCache(): void {
    this.db.withTransactionSync(() => {
      this.db.runSync(`DELETE FROM bridge_session_tags;`);
      this.db.runSync(`DELETE FROM fact_practice_sessions;`);
      this.db.runSync(`DELETE FROM fact_teacher_comments;`);
      this.db.runSync(`DELETE FROM fact_lesson_summaries;`);
      this.db.runSync(`DELETE FROM user_instrument_state;`);
      this.db.runSync(`DELETE FROM dim_repertoire;`);
      this.db.runSync(`DELETE FROM dim_tags;`);
      this.db.runSync(`DELETE FROM user_quotas;`);
    });
    this.activeUserId = null;
  }

  /** Hydrates global dim_instruments and user_instrument_state from Supabase for the active user */
  public async syncInstrumentsAndStateFromCloud(userId?: string): Promise<{ error?: string }> {
    const uid = this.resolveUserId(userId);
    if (!uid) return { error: 'Not signed in.' };

    try {
      const { data: cloudInstruments, error: instErr } = await supabase
        .from('dim_instruments')
        .select('*');

      if (instErr) {
        console.error('[SUPABASE INSTRUMENT SYNC ERROR]:', instErr.message);
        return { error: instErr.message };
      }

      if (cloudInstruments && cloudInstruments.length > 0) {
        this.db.execSync(`PRAGMA foreign_keys = OFF;`);
        try {
          this.db.withTransactionSync(() => {
            for (const inst of cloudInstruments) {
              const byName = this.db.getFirstSync<{ instrument_id: string }>(
                `SELECT instrument_id FROM dim_instruments WHERE name = ?;`,
                [inst.name]
              );
              if (byName && byName.instrument_id !== inst.instrument_id) {
                const oldId = byName.instrument_id;
                const newId = inst.instrument_id;
                this.db.runSync(`UPDATE OR IGNORE user_instrument_state SET instrument_id = ? WHERE instrument_id = ?;`, [newId, oldId]);
                this.db.runSync(`DELETE FROM user_instrument_state WHERE instrument_id = ?;`, [oldId]);
                this.db.runSync(`UPDATE dim_tags SET instrument_id = ? WHERE instrument_id = ?;`, [newId, oldId]);
                this.db.runSync(`UPDATE dim_repertoire SET instrument_id = ? WHERE instrument_id = ?;`, [newId, oldId]);
                this.db.runSync(`UPDATE fact_practice_sessions SET instrument_id = ? WHERE instrument_id = ?;`, [newId, oldId]);
                this.db.runSync(`UPDATE fact_lesson_summaries SET instrument_id = ? WHERE instrument_id = ?;`, [newId, oldId]);
                this.db.runSync(`UPDATE fact_teacher_comments SET instrument_id = ? WHERE instrument_id = ?;`, [newId, oldId]);
                this.db.runSync(`DELETE FROM dim_instruments WHERE instrument_id = ?;`, [oldId]);
              }

              this.db.runSync(
                `INSERT INTO dim_instruments (instrument_id, name, family, created_at)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(instrument_id) DO UPDATE SET
                   name = excluded.name,
                   family = excluded.family;`,
                [
                  inst.instrument_id,
                  inst.name,
                  inst.family ?? null,
                  inst.created_at || new Date().toISOString(),
                ]
              );
            }
          });
        } finally {
          this.db.execSync(`PRAGMA foreign_keys = ON;`);
        }
      }

      const { data: cloudStates, error: stateErr } = await supabase
        .from('user_instrument_state')
        .select('*')
        .eq('user_id', uid);

      if (stateErr) {
        console.error('[SUPABASE INSTRUMENT STATE SYNC ERROR]:', stateErr.message);
        return { error: stateErr.message };
      }

      if (cloudStates && cloudStates.length > 0) {
        const nowIso = new Date().toISOString();
        this.db.withTransactionSync(() => {
          for (const st of cloudStates) {
            this.db.runSync(
              `INSERT INTO user_instrument_state (
                user_id, instrument_id, target_days_rolling_week,
                current_xp, current_level, is_active, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(user_id, instrument_id) DO UPDATE SET
                target_days_rolling_week = excluded.target_days_rolling_week,
                current_xp = excluded.current_xp,
                current_level = excluded.current_level,
                is_active = excluded.is_active,
                updated_at = excluded.updated_at;`,
              [
                st.user_id,
                st.instrument_id,
                st.target_days_rolling_week ?? 4,
                st.current_xp ?? 0,
                st.current_level ?? 1,
                st.is_active === false ? 0 : 1,
                st.created_at || nowIso,
                st.updated_at || nowIso,
              ]
            );
          }
        });
      }

      return {};
    } catch (err: any) {
      const message = err?.message || String(err);
      console.error('[CLOUD INSTRUMENT SYNC EXCEPTION]:', err);
      return { error: message };
    }
  }

  public async syncPracticeSessionsFromCloud(instrumentId?: string, userId?: string): Promise<void> {
    const uid = this.resolveUserId(userId);
    if (!uid) return;

    try {
      let query = supabase
        .from('fact_practice_sessions')
        .select('*')
        .eq('user_id', uid);

      if (instrumentId) {
        query = query.eq('instrument_id', instrumentId);
      }

      const { data, error } = await query;
      if (error) {
        console.error('[SUPABASE RESTORE ERROR]:', error.message);
        return;
      }

      if (data && data.length > 0) {
        this.db.withTransactionSync(() => {
          for (const row of data) {
            this.db.runSync(
              `INSERT OR IGNORE INTO fact_practice_sessions
                (session_id, user_id, instrument_id, started_at, ended_at, duration_seconds, xp_earned, counts_for_streak, sync_status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?);`,
              [
                row.session_id,
                row.user_id,
                row.instrument_id,
                row.started_at,
                row.ended_at,
                row.duration_seconds,
                row.xp_earned ?? Math.floor(row.duration_seconds / 60) * 10,
                row.counts_for_streak ? 1 : 0,
                row.created_at || new Date().toISOString(),
              ]
            );
          }
        });
        console.log(`[LOCAL RECONCILIATION]: Synced ${data.length} session(s) from Supabase.`);
      }

      // Restore session tag attributions for hydrated sessions
      const { data: bridgeRows, error: bridgeErr } = await supabase
        .from('bridge_session_tags')
        .select('*')
        .eq('user_id', uid);

      if (!bridgeErr && bridgeRows && bridgeRows.length > 0) {
        this.db.withTransactionSync(() => {
          for (const b of bridgeRows) {
            this.db.runSync(
              `INSERT OR IGNORE INTO bridge_session_tags (session_id, tag_id, user_id)
               VALUES (?, ?, ?);`,
              [b.session_id, b.tag_id, b.user_id]
            );
          }
        });
      }
    } catch (err) {
      console.error('[CLOUD SYNC EXCEPTION]:', err);
    }
  }

  public async syncTagsFromCloud(userId?: string, skipInstrumentSync = false): Promise<void> {
    const uid = this.resolveUserId(userId);
    if (!uid) return;

    try {
      if (!skipInstrumentSync) {
        await this.syncInstrumentsAndStateFromCloud(uid);
      }

      const { data, error } = await supabase
        .from('dim_tags')
        .select('*')
        .in('status', ['active', 'staged'])
        .or(`user_id.eq.${uid},user_id.is.null`);

      if (error) {
        console.error('[SUPABASE TAG RESTORE ERROR]:', error.message);
        return;
      }

      if (data && data.length > 0) {
        this.db.withTransactionSync(() => {
          for (const row of data) {
            const rowUserId = row.user_id ?? null;
            const existing = rowUserId
              ? this.db.getFirstSync<{ tag_id: string }>(
                  `SELECT tag_id FROM dim_tags
                   WHERE user_id = ? AND instrument_id = ? AND lower(trim(tag_name)) = lower(?);`,
                  [rowUserId, row.instrument_id, row.tag_name.trim()]
                )
              : this.db.getFirstSync<{ tag_id: string }>(
                  `SELECT tag_id FROM dim_tags
                   WHERE user_id IS NULL AND instrument_id = ? AND lower(trim(tag_name)) = lower(?);`,
                  [row.instrument_id, row.tag_name.trim()]
                );

            if (!existing) {
              this.db.runSync(
                `INSERT OR IGNORE INTO dim_tags
                  (tag_id, user_id, instrument_id, tag_name, tag_type, status, source, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
                [
                  row.tag_id,
                  rowUserId,
                  row.instrument_id,
                  row.tag_name.trim(),
                  row.tag_type || 'Technique Focus',
                  row.status || 'active',
                  row.source || 'lesson_extracted',
                  row.created_at || new Date().toISOString(),
                ]
              );
            } else {
              this.db.runSync(
                `UPDATE dim_tags SET status = ? WHERE tag_id = ?;`,
                [row.status || 'active', existing.tag_id]
              );
            }
          }
        });
        console.log(`[LOCAL RECONCILIATION]: Synced ${data.length} tag(s) from Supabase.`);
      }
    } catch (err) {
      console.error('[CLOUD TAG SYNC EXCEPTION]:', err);
    }
  }

  public async syncLessonSummariesFromCloud(userId?: string): Promise<void> {
    const uid = this.resolveUserId(userId);
    if (!uid) return;

    try {
      const { data, error } = await supabase
        .from('fact_lesson_summaries')
        .select('*')
        .eq('user_id', uid)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('[SUPABASE LESSON RESTORE ERROR]:', error.message);
        return;
      }

      if (data && data.length > 0) {
        this.db.withTransactionSync(() => {
          for (const row of data) {
            this.db.runSync(
              `INSERT OR IGNORE INTO fact_lesson_summaries (
                lesson_id, user_id, instrument_id, lesson_date,
                areas_of_growth, wins_and_strengths, technique_mechanics_cues,
                transcript_text, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
              [
                row.lesson_id,
                row.user_id,
                row.instrument_id,
                row.lesson_date,
                typeof row.areas_of_growth === 'string'
                  ? row.areas_of_growth
                  : JSON.stringify(row.areas_of_growth ?? []),
                typeof row.wins_and_strengths === 'string'
                  ? row.wins_and_strengths
                  : JSON.stringify(row.wins_and_strengths ?? []),
                typeof row.technique_mechanics_cues === 'string'
                  ? row.technique_mechanics_cues
                  : JSON.stringify(row.technique_mechanics_cues ?? []),
                row.transcript_text ?? null,
                row.created_at || new Date().toISOString(),
              ]
            );
          }
        });
      }
    } catch (err) {
      console.error('[CLOUD LESSON SYNC EXCEPTION]:', err);
    }
  }

  public async syncQuotaFromCloud(userId?: string): Promise<void> {
    const uid = this.resolveUserId(userId);
    if (!uid) return;

    try {
      const { data, error } = await supabase
        .from('user_quotas')
        .select('*')
        .eq('user_id', uid)
        .maybeSingle();

      if (error) {
        console.error('[SUPABASE QUOTA RESTORE ERROR]:', error.message);
        return;
      }

      if (data) {
        this.db.runSync(
          `INSERT INTO user_quotas (
            user_id, plan_tier, lessons_processed_this_month, max_lessons_per_month, billing_cycle_anchor
          ) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            plan_tier = excluded.plan_tier,
            lessons_processed_this_month = excluded.lessons_processed_this_month,
            max_lessons_per_month = excluded.max_lessons_per_month,
            billing_cycle_anchor = excluded.billing_cycle_anchor;`,
          [
            data.user_id,
            data.plan_tier || 'beta_free',
            data.lessons_processed_this_month ?? 0,
            data.max_lessons_per_month ?? 4,
            data.billing_cycle_anchor || new Date().toISOString().slice(0, 10),
          ]
        );
      }
    } catch (err) {
      console.error('[CLOUD QUOTA SYNC EXCEPTION]:', err);
    }
  }

  /** Hydrates all user-scoped tables in FK-safe dependency order */
  public async syncAllFromCloud(userId?: string): Promise<{ error?: string }> {
    const uid = this.resolveUserId(userId);
    if (!uid) return { error: 'Not signed in.' };

    const instResult = await this.syncInstrumentsAndStateFromCloud(uid);
    await this.syncTagsFromCloud(uid, true);
    await this.syncPracticeSessionsFromCloud(undefined, uid);
    await this.syncLessonSummariesFromCloud(uid);
    await this.syncQuotaFromCloud(uid);
    return instResult;
  }

  // Global Instrument Catalog (all available instruments)
  public getCatalogInstruments(): GlobalInstrument[] {
    try {
      return this.db.getAllSync<GlobalInstrument>(
        `SELECT * FROM dim_instruments ORDER BY COALESCE(family, 'Other') ASC, name ASC;`
      );
    } catch (err) {
      console.error('[DB ERROR getCatalogInstruments]:', err);
      return [];
    }
  }

  /** Saves user's selected instruments to Supabase user_instrument_state & local SQLite (preserves XP) */
  public async saveUserInstruments(
    instrumentIds: string[],
    userId?: string
  ): Promise<DimInstrument[]> {
    const uid = this.requireUserId(userId);
    const uniqueIds = Array.from(new Set(instrumentIds));
    if (uniqueIds.length === 0) {
      throw new Error('Select at least 1 instrument to continue.');
    }

    const nowIso = new Date().toISOString();
    const selectedSet = new Set(uniqueIds);
    const catalogById = new Map(
      this.getCatalogInstruments().map((inst) => [inst.instrument_id, inst])
    );

    const { data: existingCloud, error: fetchErr } = await supabase
      .from('user_instrument_state')
      .select('instrument_id, is_active')
      .eq('user_id', uid);

    if (fetchErr) {
      throw new Error(`Failed to check instrument state: ${fetchErr.message}`);
    }

    const existingMap = new Map(
      (existingCloud || []).map((row) => [row.instrument_id as string, Boolean(row.is_active)])
    );

    const toInsert = uniqueIds.filter((id) => !existingMap.has(id));
    const toActivate = uniqueIds.filter((id) => existingMap.get(id) === false);
    const toDeactivate = (existingCloud || [])
      .filter((row) => row.is_active && !selectedSet.has(row.instrument_id))
      .map((row) => row.instrument_id as string);

    if (toInsert.length > 0) {
      const insertPayloads = toInsert.map((instrumentId) => {
        const inst = catalogById.get(instrumentId);
        return {
          user_id: uid,
          instrument_id: instrumentId,
          target_days_rolling_week: inst?.name === 'Voice' ? 4 : 3,
          current_xp: 0,
          current_level: 1,
          is_active: true,
          created_at: nowIso,
          updated_at: nowIso,
        };
      });

      const { error: insertErr } = await supabase
        .from('user_instrument_state')
        .insert(insertPayloads);

      if (insertErr) {
        throw new Error(`Failed to save instruments: ${insertErr.message}`);
      }
    }

    if (toActivate.length > 0) {
      const { error: actErr } = await supabase
        .from('user_instrument_state')
        .update({ is_active: true, updated_at: nowIso })
        .eq('user_id', uid)
        .in('instrument_id', toActivate);

      if (actErr) {
        throw new Error(`Failed to activate instruments: ${actErr.message}`);
      }
    }

    if (toDeactivate.length > 0) {
      const { error: deactErr } = await supabase
        .from('user_instrument_state')
        .update({ is_active: false, updated_at: nowIso })
        .eq('user_id', uid)
        .in('instrument_id', toDeactivate);

      if (deactErr) {
        throw new Error(`Failed to update instruments: ${deactErr.message}`);
      }
    }

    // Mirror to local SQLite
    this.db.withTransactionSync(() => {
      for (const instrumentId of uniqueIds) {
        const inst = catalogById.get(instrumentId);
        const defaultTarget = inst?.name === 'Voice' ? 4 : 3;
        this.db.runSync(
          `INSERT INTO user_instrument_state (
             user_id, instrument_id, target_days_rolling_week,
             current_xp, current_level, is_active, created_at, updated_at
           ) VALUES (?, ?, ?, 0, 1, 1, ?, ?)
           ON CONFLICT(user_id, instrument_id) DO UPDATE SET
             is_active = 1,
             updated_at = excluded.updated_at;`,
          [uid, instrumentId, defaultTarget, nowIso, nowIso]
        );
      }

      if (toDeactivate.length > 0) {
        for (const instrumentId of toDeactivate) {
          this.db.runSync(
            `UPDATE user_instrument_state SET is_active = 0, updated_at = ?
             WHERE user_id = ? AND instrument_id = ?;`,
            [nowIso, uid, instrumentId]
          );
        }
      }
    });

    return this.getInstruments(uid);
  }

  // Dimension: Instruments (joined with user_instrument_state)
  public getInstruments(userId?: string): DimInstrument[] {
    const uid = this.resolveUserId(userId);
    if (!uid) return [];

    try {
      const rows = this.db.getAllSync<any>(
        `SELECT
           i.instrument_id,
           s.user_id,
           i.name,
           i.family,
           s.target_days_rolling_week,
           s.current_xp,
           s.current_level,
           s.is_active,
           i.created_at
         FROM user_instrument_state s
         JOIN dim_instruments i ON s.instrument_id = i.instrument_id
         WHERE s.user_id = ? AND s.is_active = 1
         ORDER BY i.created_at ASC;`,
        [uid]
      );

      const seen = new Set<string>();
      return rows
        .filter((inst) => {
          if (seen.has(inst.instrument_id)) return false;
          seen.add(inst.instrument_id);
          return true;
        })
        .map((inst) => ({
          ...inst,
          is_active: Boolean(inst.is_active),
        }));
    } catch (err) {
      console.error('[DB ERROR getInstruments]:', err);
      return [];
    }
  }

  public getInstrumentById(id: string, userId?: string): DimInstrument | undefined {
    const uid = this.resolveUserId(userId);
    if (!uid) return undefined;

    try {
      const row = this.db.getFirstSync<any>(
        `SELECT
           i.instrument_id,
           s.user_id,
           i.name,
           i.family,
           s.target_days_rolling_week,
           s.current_xp,
           s.current_level,
           s.is_active,
           i.created_at
         FROM user_instrument_state s
         JOIN dim_instruments i ON s.instrument_id = i.instrument_id
         WHERE s.user_id = ? AND s.instrument_id = ?;`,
        [uid, id]
      );
      if (!row) return undefined;
      return {
        ...row,
        is_active: Boolean(row.is_active),
      };
    } catch {
      return undefined;
    }
  }

  // Dimension: Tags
  public getTagsForInstrument(
    instrumentId: string,
    includeStaged = false,
    userId?: string
  ): DimTag[] {
    const uid = this.resolveUserId(userId);
    if (!uid) return [];

    try {
      if (includeStaged) {
        return this.db.getAllSync<DimTag>(
          `SELECT * FROM dim_tags
           WHERE (user_id = ? OR user_id IS NULL)
             AND instrument_id = ?
             AND status IN ('active', 'staged');`,
          [uid, instrumentId]
        );
      }
      return this.db.getAllSync<DimTag>(
        `SELECT * FROM dim_tags
         WHERE (user_id = ? OR user_id IS NULL)
           AND instrument_id = ?
           AND status = 'active';`,
        [uid, instrumentId]
      );
    } catch {
      return [];
    }
  }

  public getStagedTags(instrumentId?: string, userId?: string): DimTag[] {
    const uid = this.resolveUserId(userId);
    if (!uid) return [];

    try {
      if (instrumentId) {
        return this.db.getAllSync<DimTag>(
          `SELECT * FROM dim_tags WHERE user_id = ? AND instrument_id = ? AND status = 'staged';`,
          [uid, instrumentId]
        );
      }
      return this.db.getAllSync<DimTag>(
        `SELECT * FROM dim_tags WHERE user_id = ? AND status = 'staged';`,
        [uid]
      );
    } catch {
      return [];
    }
  }

  public addTag(tag: Omit<DimTag, 'tag_id' | 'created_at' | 'user_id'> & { user_id?: string }): DimTag {
    const uid = this.requireUserId(tag.user_id);
    const words = tag.tag_name.trim().split(/\s+/);
    if (words.length > 2) throw new Error('Tag name must not exceed 2 words');

    const newTag: DimTag = {
      ...tag,
      user_id: uid,
      tag_id: generateUUID(),
      created_at: new Date().toISOString(),
    };

    this.db.runSync(
      `INSERT INTO dim_tags (tag_id, user_id, instrument_id, tag_name, tag_type, status, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        newTag.tag_id,
        newTag.user_id,
        newTag.instrument_id,
        newTag.tag_name,
        newTag.tag_type,
        newTag.status,
        newTag.source,
        newTag.created_at,
      ]
    );

    return newTag;
  }

  public approveStagedTag(tagId: string, userId?: string): void {
    const uid = this.resolveUserId(userId);
    if (!uid) return;

    const tag = this.db.getFirstSync<DimTag>(
      `SELECT * FROM dim_tags WHERE tag_id = ? AND user_id = ?;`,
      [tagId, uid]
    );

    this.db.runSync(
      `UPDATE dim_tags SET status = 'active' WHERE tag_id = ? AND user_id = ?;`,
      [tagId, uid]
    );

    if (tag) {
      supabase
        .from('dim_tags')
        .update({ status: 'active' })
        .eq('user_id', uid)
        .eq('instrument_id', tag.instrument_id)
        .ilike('tag_name', tag.tag_name.trim())
        .select()
        .then(({ data, error }) => {
          if (error) {
            console.error('[SUPABASE TAG APPROVE ERROR]:', error.message);
          } else {
            console.log(
              `[SUPABASE TAG APPROVE SUCCESS]: Updated ${data?.length || 0} row(s) for "${tag.tag_name}"`
            );
          }
        });
    }
  }

  public discardStagedTag(identifier: string, instrumentId?: string, userId?: string): void {
    const uid = this.resolveUserId(userId);
    if (!uid) return;

    const tag = this.db.getFirstSync<DimTag>(
      `SELECT * FROM dim_tags WHERE user_id = ? AND (tag_id = ? OR tag_name = ?) LIMIT 1;`,
      [uid, identifier, identifier]
    );

    const targetName = tag ? tag.tag_name : identifier;
    const targetInstrument = tag ? tag.instrument_id : instrumentId;

    this.db.runSync(
      `DELETE FROM dim_tags WHERE user_id = ? AND (tag_id = ? OR tag_name = ?);`,
      [uid, identifier, identifier]
    );

    let query = supabase
      .from('dim_tags')
      .delete()
      .eq('user_id', uid)
      .ilike('tag_name', targetName.trim());

    if (targetInstrument) {
      query = query.eq('instrument_id', targetInstrument);
    }

    query.select().then(({ data, error }) => {
      if (error) {
        console.error('[SUPABASE TAG DISCARD ERROR]:', error.message);
      } else {
        console.log(
          `[SUPABASE TAG DISCARD SUCCESS]: Deleted ${data?.length || 0} row(s) for "${targetName}"`
        );
      }
    });
  }

  // Dimension: Repertoire
  public getActiveRepertoire(instrumentId: string, userId?: string): DimRepertoire[] {
    const uid = this.resolveUserId(userId);
    if (!uid) return [];

    try {
      const rows = this.db.getAllSync<any>(
        `SELECT * FROM dim_repertoire
         WHERE user_id = ? AND instrument_id = ? AND is_active = 1
         ORDER BY created_at ASC;`,
        [uid, instrumentId]
      );
      return rows.map((r) => ({
        ...r,
        is_active: Boolean(r.is_active),
      }));
    } catch (err) {
      console.error('[DB ERROR getActiveRepertoire]:', err);
      return [];
    }
  }

  public addRepertoire(piece: {
    user_id?: string;
    instrument_id: string;
    title: string;
    composer_arranger: string;
    is_active?: boolean;
  }): DimRepertoire {
    const uid = this.requireUserId(piece.user_id);
    const repertoireId = generateUUID();
    const nowIso = new Date().toISOString();
    const isActive = piece.is_active !== undefined ? (piece.is_active ? 1 : 0) : 1;

    this.db.runSync(
      `INSERT INTO dim_repertoire (
        repertoire_id, user_id, instrument_id, title, composer_arranger, is_active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?);`,
      [
        repertoireId,
        uid,
        piece.instrument_id,
        piece.title.trim(),
        piece.composer_arranger.trim(),
        isActive,
        nowIso,
      ]
    );

    return {
      repertoire_id: repertoireId,
      user_id: uid,
      instrument_id: piece.instrument_id,
      title: piece.title.trim(),
      composer_arranger: piece.composer_arranger.trim(),
      is_active: Boolean(isActive),
      created_at: nowIso,
    };
  }

  public setRepertoireActiveStatus(repertoireId: string, isActive: boolean, userId?: string): void {
    const uid = this.resolveUserId(userId);
    if (!uid) return;

    this.db.runSync(
      `UPDATE dim_repertoire SET is_active = ? WHERE repertoire_id = ? AND user_id = ?;`,
      [isActive ? 1 : 0, repertoireId, uid]
    );
  }

  // Core Fact: Practice Sessions
  public recordSession(data: {
    user_id?: string;
    instrument_id: string;
    started_at: string;
    ended_at: string;
    duration_seconds: number;
    tag_ids?: string[];
  }): { session: FactPracticeSession; xpEarned: number } {
    if (data.duration_seconds < 300) {
      throw new Error('Session under 300 seconds discarded per low-friction threshold rule.');
    }

    const uid = this.requireUserId(data.user_id);
    const minutes = Math.floor(data.duration_seconds / 60);
    const xpEarned = minutes * 10;
    const sessionId = generateUUID();
    const nowIso = new Date().toISOString();

    const session: FactPracticeSession = {
      session_id: sessionId,
      user_id: uid,
      instrument_id: data.instrument_id,
      started_at: data.started_at,
      ended_at: data.ended_at,
      duration_seconds: data.duration_seconds,
      xp_earned: xpEarned,
      counts_for_streak: true,
      sync_status: 'pending',
      created_at: nowIso,
    };

    let updatedXp: number | null = null;
    let updatedLevel: number | null = null;

    // 1. Transactional write to local SQLite
    this.db.withTransactionSync(() => {
      this.db.runSync(
        `INSERT INTO fact_practice_sessions (
          session_id, user_id, instrument_id, started_at, ended_at,
          duration_seconds, xp_earned, counts_for_streak, sync_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          session.session_id,
          session.user_id,
          session.instrument_id,
          session.started_at,
          session.ended_at,
          session.duration_seconds,
          session.xp_earned,
          session.counts_for_streak ? 1 : 0,
          session.sync_status,
          session.created_at,
        ]
      );

      if (data.tag_ids && data.tag_ids.length > 0) {
        for (const tagId of data.tag_ids) {
          this.db.runSync(
            `INSERT OR IGNORE INTO bridge_session_tags (session_id, tag_id, user_id)
             VALUES (?, ?, ?);`,
            [sessionId, tagId, uid]
          );
        }
      }

      // Update per-user instrument XP and level on user_instrument_state
      const instState = this.getInstrumentById(data.instrument_id, uid);
      if (instState) {
        updatedXp = instState.current_xp + xpEarned;
        updatedLevel = Math.max(1, Math.floor(Math.sqrt(updatedXp / 100)) + 1);
        this.db.runSync(
          `UPDATE user_instrument_state
           SET current_xp = ?, current_level = ?, updated_at = ?
           WHERE user_id = ? AND instrument_id = ?;`,
          [updatedXp, updatedLevel, nowIso, uid, data.instrument_id]
        );
      }
    });

    // 2. Dual-write to Supabase (practice session, bridge tags, and user_instrument_state)
    try {
      supabase
        .from('fact_practice_sessions')
        .insert({
          session_id: sessionId,
          user_id: uid,
          instrument_id: session.instrument_id,
          started_at: session.started_at,
          ended_at: session.ended_at,
          duration_seconds: session.duration_seconds,
          xp_earned: session.xp_earned,
          counts_for_streak: session.counts_for_streak,
          sync_status: 'synced',
          created_at: nowIso,
        })
        .select()
        .then(({ data: inserted, error }) => {
          if (error) {
            console.error('[SUPABASE PRACTICE INSERT REJECTED]:', error.message, JSON.stringify(error));
          } else {
            this.db.runSync(
              `UPDATE fact_practice_sessions SET sync_status = 'synced' WHERE session_id = ?;`,
              [sessionId]
            );
            console.log(`[SUPABASE PRACTICE SYNC SUCCESS]: Saved session ${sessionId}`, inserted);

            if (data.tag_ids && data.tag_ids.length > 0) {
              supabase
                .from('bridge_session_tags')
                .insert(
                  data.tag_ids.map((tagId) => ({
                    session_id: sessionId,
                    tag_id: tagId,
                    user_id: uid,
                  }))
                )
                .then(({ error: bridgeErr }) => {
                  if (bridgeErr) {
                    console.warn('[SUPABASE BRIDGE TAG WARNING]:', bridgeErr.message);
                  }
                });
            }
          }
        });

      if (updatedXp !== null && updatedLevel !== null) {
        supabase
          .from('user_instrument_state')
          .update({
            current_xp: updatedXp,
            current_level: updatedLevel,
            updated_at: nowIso,
          })
          .eq('user_id', uid)
          .eq('instrument_id', data.instrument_id)
          .then(({ error: stateErr }) => {
            if (stateErr) {
              console.warn('[SUPABASE INSTRUMENT STATE UPDATE WARNING]:', stateErr.message);
            }
          });
      }
    } catch (err) {
      console.error('[SUPABASE SYNC DISPATCH FAILED]:', err);
    }

    return { session, xpEarned };
  }

  // Practice Log Query
  public getPracticeSessions(
    instrumentId?: string,
    limit = 20,
    userId?: string
  ): PracticeSessionWithTags[] {
    const uid = this.resolveUserId(userId);
    if (!uid) return [];

    try {
      const rows: FactPracticeSession[] = instrumentId
        ? this.db.getAllSync<FactPracticeSession>(
            `SELECT * FROM fact_practice_sessions
             WHERE user_id = ? AND instrument_id = ?
             ORDER BY started_at DESC LIMIT ?;`,
            [uid, instrumentId, limit]
          )
        : this.db.getAllSync<FactPracticeSession>(
            `SELECT * FROM fact_practice_sessions
             WHERE user_id = ?
             ORDER BY started_at DESC LIMIT ?;`,
            [uid, limit]
          );

      return rows.map((session) => {
        const inst = this.getInstrumentById(session.instrument_id, uid);
        const tags = this.db.getAllSync<DimTag>(
          `SELECT t.* FROM dim_tags t
           JOIN bridge_session_tags b ON t.tag_id = b.tag_id
           WHERE b.session_id = ? AND b.user_id = ?;`,
          [session.session_id, uid]
        );

        return {
          ...session,
          counts_for_streak: Boolean(session.counts_for_streak),
          instrument_name: inst?.name || 'Instrument',
          tags,
        };
      });
    } catch {
      return [];
    }
  }

  // Rolling 7-Day Consistency Query
  public getRolling7DayStats(
    instrumentId: string,
    userId?: string
  ): {
    daysPracticed: number;
    targetDays: number;
    rollingDays: Array<{ dateStr: string; dayLetter: string; isPracticed: boolean; isToday: boolean }>;
  } {
    const uid = this.resolveUserId(userId);
    const inst = uid ? this.getInstrumentById(instrumentId, uid) : undefined;
    const targetDays = inst?.target_days_rolling_week ?? 4;

    if (!uid) {
      return { daysPracticed: 0, targetDays, rollingDays: [] };
    }

    try {
      const rows = this.db.getAllSync<{ practice_date: string }>(
        `SELECT DISTINCT substr(started_at, 1, 10) AS practice_date
         FROM fact_practice_sessions
         WHERE user_id = ?
           AND instrument_id = ?
           AND duration_seconds >= 300
           AND date(started_at) >= date('now', '-6 days');`,
        [uid, instrumentId]
      );

      const practicedDatesSet = new Set<string>(rows.map((r) => r.practice_date));
      const dayLabels = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
      const rollingDays: Array<{
        dateStr: string;
        dayLetter: string;
        isPracticed: boolean;
        isToday: boolean;
      }> = [];

      for (let i = 6; i >= 0; i--) {
        const targetDate = new Date();
        targetDate.setDate(targetDate.getDate() - i);
        const ymd = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, '0')}-${String(targetDate.getDate()).padStart(2, '0')}`;
        const dayOfWeek = targetDate.getDay();

        rollingDays.push({
          dateStr: ymd,
          dayLetter: dayLabels[dayOfWeek],
          isPracticed: practicedDatesSet.has(ymd),
          isToday: i === 0,
        });
      }

      const daysPracticed = rollingDays.filter((d) => d.isPracticed).length;

      return {
        daysPracticed,
        targetDays,
        rollingDays,
      };
    } catch {
      return {
        daysPracticed: 0,
        targetDays,
        rollingDays: [],
      };
    }
  }

  // Level Progression: Total XP = 100 * L^2
  public getLevelProgress(xp: number): {
    currentLevel: number;
    currentLevelBaseXp: number;
    nextLevelRequiredXp: number;
    progressPercent: number;
    xpToNextLevel: number;
  } {
    const currentLevel = Math.max(1, Math.floor(Math.sqrt(xp / 100)) + 1);
    const currentLevelBaseXp = 100 * Math.pow(currentLevel - 1, 2);
    const nextLevelRequiredXp = 100 * Math.pow(currentLevel, 2);
    const levelSpan = nextLevelRequiredXp - currentLevelBaseXp;
    const progressInLevel = Math.max(0, xp - currentLevelBaseXp);
    const progressPercent = Math.min(100, Math.round((progressInLevel / (levelSpan || 1)) * 100));
    const xpToNextLevel = Math.max(0, nextLevelRequiredXp - xp);

    return {
      currentLevel,
      currentLevelBaseXp,
      nextLevelRequiredXp,
      progressPercent,
      xpToNextLevel,
    };
  }

  // Lessons
  public getLessonSummaries(instrumentId?: string, userId?: string): FactLessonSummary[] {
    const uid = this.resolveUserId(userId);
    if (!uid) return [];

    try {
      if (instrumentId) {
        return this.db.getAllSync<FactLessonSummary>(
          `SELECT * FROM fact_lesson_summaries
           WHERE user_id = ? AND instrument_id = ?
           ORDER BY created_at DESC;`,
          [uid, instrumentId]
        );
      }
      return this.db.getAllSync<FactLessonSummary>(
        `SELECT * FROM fact_lesson_summaries WHERE user_id = ? ORDER BY created_at DESC;`,
        [uid]
      );
    } catch {
      return [];
    }
  }

  // Record Lesson Summary & Staged Focus Tags
  public recordLessonSummary(data: {
    user_id?: string;
    lesson_id?: string;
    instrument_id: string;
    lesson_date: string;
    areas_of_growth: string[];
    wins_and_strengths: string[];
    technique_mechanics_cues: string[];
    suggested_focus_tags: string[];
    transcript_text?: string;
  }): FactLessonSummary {
    const uid = this.requireUserId(data.user_id);
    const lessonId = data.lesson_id || generateUUID();
    const nowIso = new Date().toISOString();

    const summary: FactLessonSummary = {
      lesson_id: lessonId,
      user_id: uid,
      instrument_id: data.instrument_id,
      lesson_date: data.lesson_date,
      areas_of_growth: JSON.stringify(data.areas_of_growth),
      wins_and_strengths: JSON.stringify(data.wins_and_strengths),
      technique_mechanics_cues: JSON.stringify(data.technique_mechanics_cues),
      transcript_text: data.transcript_text || null,
      created_at: nowIso,
    };

    this.db.withTransactionSync(() => {
      this.db.runSync(
        `INSERT INTO fact_lesson_summaries (
          lesson_id, user_id, instrument_id, lesson_date,
          areas_of_growth, wins_and_strengths, technique_mechanics_cues,
          transcript_text, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          summary.lesson_id,
          summary.user_id,
          summary.instrument_id,
          summary.lesson_date,
          summary.areas_of_growth,
          summary.wins_and_strengths,
          summary.technique_mechanics_cues,
          summary.transcript_text,
          summary.created_at,
        ]
      );

      for (const tagRaw of data.suggested_focus_tags) {
        const trimmed = tagRaw.trim();
        const words = trimmed.split(/\s+/);
        const formatted = words
          .slice(0, 2)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
          .join(' ');

        if (formatted.length > 0) {
          const existing = this.db.getFirstSync<{ tag_id: string }>(
            `SELECT tag_id FROM dim_tags
             WHERE (user_id = ? OR user_id IS NULL)
               AND instrument_id = ?
               AND lower(trim(tag_name)) = lower(?);`,
            [uid, data.instrument_id, formatted]
          );

          if (!existing) {
            const tagId = generateUUID();
            this.db.runSync(
              `INSERT INTO dim_tags (
                tag_id, user_id, instrument_id, tag_name, tag_type, status, source, created_at
              ) VALUES (?, ?, ?, ?, 'Technique Focus', 'staged', 'lesson_extracted', ?);`,
              [tagId, uid, data.instrument_id, formatted, nowIso]
            );
          }
        }
      }

      // Optimistic local quota increment (cloud quota is enforced by Edge Function)
      this.db.runSync(
        `UPDATE user_quotas
         SET lessons_processed_this_month = lessons_processed_this_month + 1
         WHERE user_id = ?;`,
        [uid]
      );
    });

    return summary;
  }

  // Quotas
  public getQuota(userId?: string): UserQuota {
    const uid = this.resolveUserId(userId);
    const fallback: UserQuota = {
      user_id: uid || '',
      plan_tier: 'beta_free',
      lessons_processed_this_month: 0,
      max_lessons_per_month: 4,
      billing_cycle_anchor: new Date().toISOString().slice(0, 10),
    };

    if (!uid) return fallback;

    try {
      const quota = this.db.getFirstSync<UserQuota>(
        `SELECT * FROM user_quotas WHERE user_id = ?;`,
        [uid]
      );
      return quota || fallback;
    } catch {
      return fallback;
    }
  }
}

// Global Singleton Instance
export const db = new CantabileDatabase();
