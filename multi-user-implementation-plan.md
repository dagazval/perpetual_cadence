# Perpetual Cadence: 4-Phase Multi-User Implementation Plan

Perpetual Cadence (Cantabile) currently operates on an offline-first architecture combining an on-device SQLite cache (`cantabile.db` via `expo-sqlite`) with a cloud Supabase PostgreSQL system of record. During initial single-tenant prototyping, database operations and Edge Function calls relied on a static developer UUID (`00000000-0000-0000-0000-000000000001`), a `current_app_user()` fallback function, and permissive `Allow anon` Row Level Security (RLS) policies.

Moving to a production multi-user architecture eliminates local SQLite wipe regressions across APK rebuilds, isolates tags, repertoire, and practice logs per user, and protects cloud transcription quotas from tampering. Executing the rollout in four sequential phases prevents foreign key constraint collisions and RLS lockouts during migration.

| Phase | Target Layer | Core Objective | Primary Files & Surfaces |
| :--- | :--- | :--- | :--- |
| **Phase A** | Supabase PostgreSQL & Storage | Refactor star schema, enforce strict `auth.uid()` RLS, deploy provisioning trigger | Supabase SQL Editor, `lesson-recordings` bucket |
| **Phase B** | Supabase Edge Functions | Authenticate callers via JWT header rather than request body `userId` | `supabase/functions/process-lesson-audio/index.ts` |
| **Phase C** | Local SQLite & Sync Layer | Mirror `user_instrument_state`, scope local queries by `user_id`, add cache wipe | `src/database/schema.ts`, `src/components/PracticeStopwatch.tsx` |
| **Phase D** | Mobile Auth UI & Build | Persist tokens in `expo-secure-store`, add Magic Link / OTP gate, build preview APK | `src/services/supabaseClient.ts`, `src/App.tsx`, EAS Build |

---

## 1. Phase A: Cloud Schema Refactoring & Strict RLS (Supabase SQL)

Phase A establishes multi-tenant data isolation at the database and storage layers before any client code switches to authenticated sessions. All SQL statements in this phase are executed in the Supabase SQL Editor.

### 1.1 Split `dim_instruments` into a Global Catalog and `user_instrument_state`

In the single-tenant prototype, `dim_instruments` stored both static instrument definitions (`Voice`, `Piano`, `Oboe`) and rapidly mutating per-user progression fields (`current_xp`, `current_level`, `target_days_rolling_week`). Splitting these concerns prevents instrument duplication across users and preserves Kimball dimensional modeling.

First, create the `user_instrument_state` bridge table keyed on `(user_id, instrument_id)` and enable strict RLS:

```sql
CREATE TABLE user_instrument_state (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    instrument_id UUID NOT NULL REFERENCES dim_instruments(instrument_id) ON DELETE CASCADE,
    target_days_rolling_week INT NOT NULL DEFAULT 4,
    current_xp INT NOT NULL DEFAULT 0,
    current_level INT NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (user_id, instrument_id)
);

ALTER TABLE user_instrument_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own instrument state"
ON user_instrument_state FOR ALL
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);
```

Before dropping progression columns from `dim_instruments`, migrate existing user progression rows into `user_instrument_state`, then convert `dim_instruments` into an immutable global catalog readable by all authenticated users:

```sql
CREATE TABLE dim_instruments (
    instrument_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(50) NOT NULL UNIQUE,
    family VARCHAR(30),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE dim_instruments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users view global instruments"
ON dim_instruments FOR SELECT
TO authenticated
USING (true);
```

### 1.2 Enforce Per-User Tag Isolation & Uniqueness (`dim_tags`)

A shared unique index on `(instrument_id, tag_name)` causes constraint collisions when two users create identical technique tags (such as `"Vowel Space"`) for the same instrument. Replace the legacy index with a user-scoped unique index and isolate tag visibility to each user's own rows plus optional global system defaults (`user_id IS NULL`):

```sql
DROP INDEX IF EXISTS uq_dim_tags_instrument_name_lower;

CREATE UNIQUE INDEX uq_dim_tags_user_instrument_name_lower
ON dim_tags (user_id, instrument_id, LOWER(TRIM(tag_name)));

ALTER TABLE dim_tags ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users access system tags and own tags"
ON dim_tags FOR SELECT
TO authenticated
USING (user_id IS NULL OR auth.uid() = user_id);

CREATE POLICY "Users insert own tags"
ON dim_tags FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users update own tags"
ON dim_tags FOR UPDATE
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users delete own tags"
ON dim_tags FOR DELETE
TO authenticated
USING (auth.uid() = user_id);
```

### 1.3 Lock Down Repertoire, Practice Sessions, and Bridge Tags

Private repertoire assignments, practice session facts, and multi-tag bridge rows must be strictly scoped to the authenticated owner across all operations:

```sql
ALTER TABLE dim_repertoire ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own repertoire"
ON dim_repertoire FOR ALL
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);

ALTER TABLE fact_practice_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE bridge_session_tags ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users access own practice sessions"
ON fact_practice_sessions FOR ALL
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users access own bridge tags"
ON bridge_session_tags FOR ALL
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);
```

### 1.4 Reinstate Strict Foreign Keys on Lesson Analysis Tables

During dev debugging, `fact_lesson_jobs_user_id_fkey` and `fact_lesson_summaries_user_id_fkey` were dropped to accommodate the placeholder developer UUID. Reinstate cascading foreign keys referencing `auth.users(id)` across all lesson tables:

```sql
ALTER TABLE fact_lesson_jobs
ADD CONSTRAINT fact_lesson_jobs_user_id_fkey
FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE fact_lesson_summaries
ADD CONSTRAINT fact_lesson_summaries_user_id_fkey
FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE fact_teacher_comments
ADD CONSTRAINT fact_teacher_comments_user_id_fkey
FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
```

### 1.5 Harden `user_quotas` & Deploy Automated User Provisioning

Clients must never hold `INSERT` or `UPDATE` privileges on `user_quotas`, which serves as the financial circuit-breaker for Gemini audio analysis. Restrict `user_quotas` to `SELECT` only for authenticated users (leaving mutations exclusively to the Edge Function `service_role` key), and deploy a PostgreSQL trigger on `auth.users` to provision quotas and default instrument states automatically when a new user registers:

```sql
ALTER TABLE user_quotas ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users access own quota" ON user_quotas;

CREATE POLICY "Users view own quota"
ON user_quotas FOR SELECT
TO authenticated
USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.handle_new_user_setup()
RETURNS TRIGGER AS $$
BEGIN
  -- 1. Initialize free beta quota allocation
  INSERT INTO public.user_quotas (
    user_id,
    plan_tier,
    lessons_processed_this_month,
    max_lessons_per_month,
    billing_cycle_anchor
  )
  VALUES (
    NEW.id,
    'beta_free',
    0,
    4,
    CURRENT_DATE
  );

  -- 2. Seed initial instrument state bridge rows (Voice, Piano, Oboe)
  INSERT INTO public.user_instrument_state (user_id, instrument_id, target_days_rolling_week)
  SELECT NEW.id, instrument_id, 4
  FROM public.dim_instruments
  WHERE name = 'Voice'
  UNION ALL
  SELECT NEW.id, instrument_id, 3
  FROM public.dim_instruments
  WHERE name IN ('Piano', 'Oboe');

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_setup();
```

### 1.6 Drop Dev Fallbacks & Isolate `lesson-recordings` Storage

Remove all temporary `Allow anon` policies and the `current_app_user()` fallback function so unauthenticated requests using the public `anon` key can no longer resolve to the developer UUID:

```sql
DROP POLICY IF EXISTS "Allow anon select from dim_tags" ON dim_tags;
DROP POLICY IF EXISTS "Allow anon insert to dim_tags" ON dim_tags;
DROP POLICY IF EXISTS "Allow anon update to dim_tags" ON dim_tags;
DROP POLICY IF EXISTS "Allow anon delete from dim_tags" ON dim_tags;
DROP POLICY IF EXISTS "Allow anon insert to fact_lesson_summaries" ON fact_lesson_summaries;
DROP POLICY IF EXISTS "Allow anon select from fact_lesson_summaries" ON fact_lesson_summaries;
DROP POLICY IF EXISTS "Allow anon select from dim_instruments" ON dim_instruments;
DROP POLICY IF EXISTS "Allow anon insert to dim_instruments" ON dim_instruments;
DROP POLICY IF EXISTS "Allow anon update to dim_instruments" ON dim_instruments;
DROP POLICY IF EXISTS "Allow anon select from fact_practice_sessions" ON fact_practice_sessions;
DROP POLICY IF EXISTS "Allow anon insert to fact_practice_sessions" ON fact_practice_sessions;
DROP POLICY IF EXISTS "Allow anon select from user_quotas" ON user_quotas;
DROP POLICY IF EXISTS "Allow anon update to user_quotas" ON user_quotas;

DROP FUNCTION IF EXISTS current_app_user();
```

Next, remove the temporary open bucket policies on `storage.objects` and partition `lesson-recordings` by user UUID (`${user.id}/${timestamp}_${filename}`):

```sql
DROP POLICY IF EXISTS "Allow authenticated audio uploads" ON storage.objects;
DROP POLICY IF EXISTS "Allow audio read" ON storage.objects;
DROP POLICY IF EXISTS "Allow audio delete" ON storage.objects;

CREATE POLICY "Users upload to own directory"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'lesson-recordings'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Users read own directory"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'lesson-recordings'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Users delete own directory"
ON storage.objects FOR DELETE
TO authenticated
USING (
  bucket_id = 'lesson-recordings'
  AND (storage.foldername(name))[1] = auth.uid()::text
);
```

---

## 2. Phase B: Edge Function JWT Verification (`process-lesson-audio`)

In `supabase/functions/process-lesson-audio/index.ts`, relying on a client-supplied `userId` in the JSON request body allows any caller to spoof another user's identity and consume their monthly lesson quota. Phase B moves identity resolution entirely to the server side by validating the `Authorization` JWT header.

### 2.1 Extract Verified User Identity from JWT

Replace the body-parsed `userId` and `00000000-0000-0000-0000-000000000001` fallback with `auth.getUser(token)`:

```typescript
const authHeader = req.headers.get('Authorization');
if (!authHeader) {
  return new Response(JSON.stringify({ error: 'Missing Authorization header' }), { status: 401 });
}

const token = authHeader.replace('Bearer ', '');
const { data: { user }, error: authError } = await supabaseClient.auth.getUser(token);

if (authError || !user) {
  return new Response(JSON.stringify({ error: 'Unauthorized user token' }), { status: 401 });
}

const verifiedUserId = user.id;
```

### 2.2 Verify Ephemeral Storage Purge & Quota Increments

After extracting `verifiedUserId`, ensure the Edge Function performs its `user_quotas` check, writes to `fact_lesson_summaries`, `fact_teacher_comments`, and `dim_tags`, increments `lessons_processed_this_month` using the `service_role` client, and deletes the temporary audio file from `lesson-recordings` immediately post-transcription. Deploy the updated function via:

```cmd
npx supabase functions deploy process-lesson-audio --project-ref oiqlvxzpbioeeibeghhz
```

---

## 3. Phase C: Local SQLite Schema & Sync Alignment (`src/database/schema.ts`)

Because local SQLite (`cantabile.db`) does not enforce PostgreSQL RLS, client-side queries and sync methods must explicitly filter by the active authenticated `user_id` and truncate local tables on sign-out.

### 3.1 Mirror `user_instrument_state` in Local SQLite

Update `initDatabase()` in `src/database/schema.ts` to create the local `user_instrument_state` table with a composite primary key `(user_id, instrument_id)` and remove hardcoded `CURRENT_USER_ID` seed blocks. When querying active instruments for the header switcher in `src/App.tsx`, join `user_instrument_state` with `dim_instruments`:

```sql
SELECT i.name, s.*
FROM user_instrument_state s
JOIN dim_instruments i ON s.instrument_id = i.instrument_id
WHERE s.user_id = ? AND s.is_active = 1;
```

When a qualifying practice session (`duration_seconds >= 300`) completes in `PracticeStopwatch.tsx`, update `current_xp` and `current_level` on `user_instrument_state` rather than mutating `dim_instruments`.

### 3.2 Parameterize Local Queries & Cloud Sync Methods

Replace references to the static `CURRENT_USER_ID` constant in `src/database/schema.ts` with the active session's `user_id` across all read, write, and cloud hydration helpers:

*   **`getTagsForInstrument(instrumentId)`**: Filter by `(user_id = ? OR user_id IS NULL) AND instrument_id = ? AND status = 'active'`.
*   **`getActiveRepertoire(instrumentId)`**: Filter by `user_id = ? AND instrument_id = ? AND is_active = 1 ORDER BY created_at ASC`.
*   **`getRolling7DayStats(instrumentId)`**: Filter `fact_practice_sessions` by `user_id = ? AND instrument_id = ? AND duration_seconds >= 300` over the local rolling 7-day window.
*   **`getPracticeSessions(instrumentId)`**: Scope session history queries by `user_id = ?`.
*   **`syncTagsFromCloud()` & `syncPracticeSessionsFromCloud()`**: Ensure cloud hydration pulls only rows belonging to the active `auth.uid()` (plus system default tags where `user_id IS NULL`) and upserts them into local SQLite.

### 3.3 Implement `clearLocalCache()` for Shared Devices

Add a transactional cache-clearing method to `CantabileDatabase` in `src/database/schema.ts` so no user data persists on the device after logout:

```typescript
public clearLocalCache(): void {
  this.db.withTransactionSync(() => {
    this.db.runSync(`DELETE FROM bridge_session_tags;`);
    this.db.runSync(`DELETE FROM fact_practice_sessions;`);
    this.db.runSync(`DELETE FROM fact_teacher_comments;`);
    this.db.runSync(`DELETE FROM fact_lesson_summaries;`);
    this.db.runSync(`DELETE FROM user_instrument_state;`);
    this.db.runSync(`DELETE FROM dim_repertoire;`);
    this.db.runSync(`DELETE FROM dim_tags;`);
  });
}
```

---

## 4. Phase D: Passwordless Auth UI, Session Persistence & Build Verification

Phase D connects the mobile UI to Supabase Auth using passwordless Magic Link / 6-digit Email OTP authentication, eliminating password friction for students and instructors.

### 4.1 Persist Auth Sessions with `expo-secure-store`

In `src/services/supabaseClient.ts`, configure the Supabase client to store and restore JWT sessions using `expo-secure-store` so users authenticate once per device and remain signed in across app restarts. Update `uploadAudioToSupabase` in `src/services/lessonPipeline.ts` so uploaded files use the user-scoped storage path `${user.id}/${timestamp}_${safeName}` instead of `uploads/${timestamp}_${safeName}`.

### 4.2 Add the Auth Gate & Sign-Out Handler in `src/App.tsx`

In `src/App.tsx`, listen to `supabase.auth.getSession()` and `supabase.auth.onAuthStateChange(...)`. Render a lightweight email OTP / Magic Link login screen when no active session exists, and trigger cloud hydration (`syncPracticeSessionsFromCloud()` and `syncTagsFromCloud()`) once authenticated. Wire `db.clearLocalCache()` directly into the sign-out routine:

```typescript
async function handleSignOut() {
  await supabase.auth.signOut();
  db.clearLocalCache();
}
```

### 4.3 Validate & Build Preview APK

Before compiling a standalone Android build, verify project configuration and dependencies locally, commit and push changes to GitHub, and trigger the EAS preview build:

1.  Run `npx expo-doctor` in the project root to confirm all Expo SDK 52 dependencies pass health checks.
2.  Test live authentication, SQLite hydration, and Edge Function JWT verification over Metro (`npx expo start -c --tunnel`).
3.  Commit and push all changes to `main` on GitHub.
4.  Compile the standalone `.apk` via `eas build -p android --profile preview`.

---

## 5. End-to-End Verification Checklist

After completing Phases A through D, validate the multi-tenant boundary across four verification scenarios:

1.  **New User Provisioning**: Sign in with a fresh test email via OTP and confirm `handle_new_user_setup()` automatically creates one `user_quotas` row (`beta_free`, `0 / 4`) and three `user_instrument_state` rows (`Voice`, `Piano`, `Oboe`).
2.  **Cross-User Tag & Session Isolation**: Create a custom tag and log a `>= 5`-minute practice session as User A, sign out (verifying `clearLocalCache()` empties local SQLite), sign in as User B, and confirm User B cannot see User A's tags, repertoire, or sessions.
3.  **JWT & Storage Boundary Enforcement**: Trigger `process-lesson-audio` as an authenticated user and verify the audio uploads to `${user.id}/...`, processes via Gemini, increments `user_quotas` server-side, and purges from `lesson-recordings`.
4.  **Cold-Boot Cloud Hydration**: Clear app storage on the Android device, relaunch the app, sign back in as User A, and confirm `syncPracticeSessionsFromCloud()` and `syncTagsFromCloud()` restore all practice history and active tags from Supabase.
