-- ============================================================================
-- Perpetual Cadence (Cantabile) - Phase A: Multi-User Schema, RLS & Provisioning
-- Consolidated single-transaction migration for Supabase SQL Editor
-- ============================================================================

BEGIN;

-- ============================================================================
-- 0. Reassign existing dev UUID data to the real auth.users UUID
-- ============================================================================
DO $$
DECLARE
  v_dev_uuid CONSTANT UUID := '00000000-0000-0000-0000-000000000001';
  v_real_user_id CONSTANT UUID := '2bd0f2ed-dd9f-4eec-a81c-cc1bd681e4a0';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_real_user_id) THEN
    RAISE EXCEPTION 'Target user % does not exist in auth.users', v_real_user_id;
  END IF;

  UPDATE public.dim_instruments SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  UPDATE public.dim_tags SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  UPDATE public.fact_practice_sessions SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  UPDATE public.bridge_session_tags SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  UPDATE public.fact_lesson_summaries SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;

  IF NOT EXISTS (SELECT 1 FROM public.user_quotas WHERE user_id = v_real_user_id) THEN
    UPDATE public.user_quotas SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  ELSE
    DELETE FROM public.user_quotas WHERE user_id = v_dev_uuid;
  END IF;

  IF to_regclass('public.dim_repertoire') IS NOT NULL THEN
    UPDATE public.dim_repertoire SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  END IF;

  IF to_regclass('public.fact_lesson_jobs') IS NOT NULL THEN
    UPDATE public.fact_lesson_jobs SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  END IF;

  IF to_regclass('public.fact_teacher_comments') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'fact_teacher_comments'
         AND column_name = 'user_id'
     ) THEN
    UPDATE public.fact_teacher_comments SET user_id = v_real_user_id WHERE user_id = v_dev_uuid;
  END IF;
END $$;

-- ============================================================================
-- 1. Split dim_instruments -> Global Catalog + user_instrument_state
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_instrument_state (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  instrument_id UUID NOT NULL REFERENCES public.dim_instruments(instrument_id) ON DELETE CASCADE,
  target_days_rolling_week INT NOT NULL DEFAULT 4,
  current_xp INT NOT NULL DEFAULT 0,
  current_level INT NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, instrument_id)
);

-- Backfill per-user state before removing mutable progression columns from dim_instruments
INSERT INTO public.user_instrument_state (
  user_id,
  instrument_id,
  target_days_rolling_week,
  current_xp,
  current_level,
  created_at
)
SELECT
  d.user_id,
  d.instrument_id,
  d.target_days_rolling_week,
  d.current_xp,
  d.current_level,
  COALESCE(d.created_at, NOW())
FROM public.dim_instruments d
WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = d.user_id)
ON CONFLICT (user_id, instrument_id) DO NOTHING;

-- Drop legacy policies referencing dim_instruments.user_id before dropping the column
DROP POLICY IF EXISTS "Users access own instruments" ON public.dim_instruments;
DROP POLICY IF EXISTS "Allow anon select from dim_instruments" ON public.dim_instruments;
DROP POLICY IF EXISTS "Allow anon insert to dim_instruments" ON public.dim_instruments;
DROP POLICY IF EXISTS "Allow anon update to dim_instruments" ON public.dim_instruments;
DROP POLICY IF EXISTS "Authenticated users view global instruments" ON public.dim_instruments;

ALTER TABLE public.dim_instruments
  DROP CONSTRAINT IF EXISTS uq_user_instrument,
  DROP COLUMN IF EXISTS user_id,
  DROP COLUMN IF EXISTS target_days_rolling_week,
  DROP COLUMN IF EXISTS current_xp,
  DROP COLUMN IF EXISTS current_level,
  ADD COLUMN IF NOT EXISTS family VARCHAR(30);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.dim_instruments'::regclass
      AND conname = 'uq_dim_instruments_name'
  ) THEN
    ALTER TABLE public.dim_instruments ADD CONSTRAINT uq_dim_instruments_name UNIQUE (name);
  END IF;
END $$;

ALTER TABLE public.dim_instruments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users view global instruments"
  ON public.dim_instruments FOR SELECT
  TO authenticated
  USING (true);

ALTER TABLE public.user_instrument_state ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own instrument state" ON public.user_instrument_state;
CREATE POLICY "Users manage own instrument state"
  ON public.user_instrument_state FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ============================================================================
-- 2. Isolate dim_tags per user (+ optional NULL system tags)
-- ============================================================================
ALTER TABLE public.dim_tags
  ALTER COLUMN user_id DROP NOT NULL,
  ALTER COLUMN user_id SET DEFAULT auth.uid();

-- Deduplicate any pre-existing duplicate tags per (user_id, instrument_id, lower(trim(tag_name)))
-- while preserving bridge_session_tags references before creating the unique index
DO $$
DECLARE
  dup RECORD;
BEGIN
  CREATE TEMP TABLE _tag_dedup_map ON COMMIT DROP AS
  SELECT
    t.tag_id AS old_tag_id,
    FIRST_VALUE(t.tag_id) OVER (
      PARTITION BY t.user_id, t.instrument_id, LOWER(TRIM(t.tag_name))
      ORDER BY
        CASE t.status WHEN 'active' THEN 0 WHEN 'staged' THEN 1 ELSE 2 END,
        t.created_at ASC,
        t.tag_id ASC
    ) AS keep_tag_id
  FROM public.dim_tags t;

  DELETE FROM _tag_dedup_map WHERE old_tag_id = keep_tag_id;

  IF EXISTS (SELECT 1 FROM _tag_dedup_map) THEN
    FOR dup IN SELECT old_tag_id, keep_tag_id FROM _tag_dedup_map LOOP
      INSERT INTO public.bridge_session_tags (session_id, tag_id, user_id)
      SELECT session_id, dup.keep_tag_id, user_id
      FROM public.bridge_session_tags
      WHERE tag_id = dup.old_tag_id
      ON CONFLICT (session_id, tag_id) DO NOTHING;

      DELETE FROM public.bridge_session_tags WHERE tag_id = dup.old_tag_id;
    END LOOP;

    DELETE FROM public.dim_tags t
    USING _tag_dedup_map m
    WHERE t.tag_id = m.old_tag_id;
  END IF;
END $$;

DROP INDEX IF EXISTS public.uq_dim_tags_instrument_name_lower;
DROP INDEX IF EXISTS public.uq_dim_tags_user_instrument_name_lower;
CREATE UNIQUE INDEX uq_dim_tags_user_instrument_name_lower
  ON public.dim_tags (user_id, instrument_id, LOWER(TRIM(tag_name))) NULLS NOT DISTINCT;

ALTER TABLE public.dim_tags ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users access own tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Allow anon select from dim_tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Allow anon insert to dim_tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Allow anon update to dim_tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Allow anon delete from dim_tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Users access system tags and own tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Users insert own tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Users update own tags" ON public.dim_tags;
DROP POLICY IF EXISTS "Users delete own tags" ON public.dim_tags;

CREATE POLICY "Users access system tags and own tags"
  ON public.dim_tags FOR SELECT TO authenticated
  USING (user_id IS NULL OR auth.uid() = user_id);

CREATE POLICY "Users insert own tags"
  ON public.dim_tags FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users update own tags"
  ON public.dim_tags FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users delete own tags"
  ON public.dim_tags FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- ============================================================================
-- 3. Lock down practice sessions, bridge tags, lesson summaries, repertoire
-- ============================================================================
ALTER TABLE public.fact_practice_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users access own sessions" ON public.fact_practice_sessions;
DROP POLICY IF EXISTS "Users access own practice sessions" ON public.fact_practice_sessions;
DROP POLICY IF EXISTS "Allow anon select from fact_practice_sessions" ON public.fact_practice_sessions;
DROP POLICY IF EXISTS "Allow anon insert to fact_practice_sessions" ON public.fact_practice_sessions;
CREATE POLICY "Users access own practice sessions"
  ON public.fact_practice_sessions FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

ALTER TABLE public.bridge_session_tags ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users access own bridge tags" ON public.bridge_session_tags;
CREATE POLICY "Users access own bridge tags"
  ON public.bridge_session_tags FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

ALTER TABLE public.fact_lesson_summaries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users access own lesson summaries" ON public.fact_lesson_summaries;
DROP POLICY IF EXISTS "Allow anon insert to fact_lesson_summaries" ON public.fact_lesson_summaries;
DROP POLICY IF EXISTS "Allow anon select from fact_lesson_summaries" ON public.fact_lesson_summaries;
CREATE POLICY "Users access own lesson summaries"
  ON public.fact_lesson_summaries FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DO $$
BEGIN
  IF to_regclass('public.dim_repertoire') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.dim_repertoire ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Users access own repertoire" ON public.dim_repertoire';
    EXECUTE 'DROP POLICY IF EXISTS "Users manage own repertoire" ON public.dim_repertoire';
    EXECUTE 'CREATE POLICY "Users manage own repertoire" ON public.dim_repertoire FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)';
  END IF;
END $$;

-- ============================================================================
-- 4. Reinstate strict auth.users FKs on lesson tables
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.fact_lesson_summaries'::regclass
      AND conname = 'fact_lesson_summaries_user_id_fkey'
  ) THEN
    ALTER TABLE public.fact_lesson_summaries
      ADD CONSTRAINT fact_lesson_summaries_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF to_regclass('public.fact_lesson_jobs') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.fact_lesson_jobs'::regclass
        AND conname = 'fact_lesson_jobs_user_id_fkey'
    ) THEN
      ALTER TABLE public.fact_lesson_jobs
        ADD CONSTRAINT fact_lesson_jobs_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    END IF;

    EXECUTE 'ALTER TABLE public.fact_lesson_jobs ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Users access own lesson jobs" ON public.fact_lesson_jobs';
    EXECUTE 'CREATE POLICY "Users access own lesson jobs" ON public.fact_lesson_jobs FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)';
  END IF;

  IF to_regclass('public.fact_teacher_comments') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'fact_teacher_comments'
        AND column_name = 'user_id'
    ) THEN
      ALTER TABLE public.fact_teacher_comments
        ADD COLUMN user_id UUID DEFAULT auth.uid();

      UPDATE public.fact_teacher_comments c
      SET user_id = COALESCE(
        (SELECT s.user_id FROM public.fact_lesson_summaries s WHERE s.lesson_id = c.lesson_id),
        '2bd0f2ed-dd9f-4eec-a81c-cc1bd681e4a0'::uuid
      )
      WHERE c.user_id IS NULL;

      ALTER TABLE public.fact_teacher_comments
        ALTER COLUMN user_id SET NOT NULL;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.fact_teacher_comments'::regclass
        AND conname = 'fact_teacher_comments_user_id_fkey'
    ) THEN
      ALTER TABLE public.fact_teacher_comments
        ADD CONSTRAINT fact_teacher_comments_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    END IF;

    EXECUTE 'ALTER TABLE public.fact_teacher_comments ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Users access own teacher comments" ON public.fact_teacher_comments';
    EXECUTE 'CREATE POLICY "Users access own teacher comments" ON public.fact_teacher_comments FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)';
  END IF;
END $$;

-- ============================================================================
-- 5. Harden user_quotas + deploy user provisioning trigger
-- ============================================================================
ALTER TABLE public.user_quotas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users access own quota" ON public.user_quotas;
DROP POLICY IF EXISTS "Users view own quota" ON public.user_quotas;
DROP POLICY IF EXISTS "Allow anon select from user_quotas" ON public.user_quotas;
DROP POLICY IF EXISTS "Allow anon update to user_quotas" ON public.user_quotas;
CREATE POLICY "Users view own quota"
  ON public.user_quotas FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.handle_new_user_setup()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.user_quotas (
    user_id,
    plan_tier,
    lessons_processed_this_month,
    max_lessons_per_month,
    billing_cycle_anchor
  ) VALUES (
    NEW.id,
    'beta_free',
    0,
    4,
    CURRENT_DATE
  )
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.user_instrument_state (
    user_id,
    instrument_id,
    target_days_rolling_week
  )
  SELECT
    NEW.id,
    instrument_id,
    CASE WHEN name = 'Voice' THEN 4 ELSE 3 END
  FROM public.dim_instruments
  WHERE name IN ('Voice', 'Piano', 'Oboe')
  ON CONFLICT (user_id, instrument_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_setup();

-- ============================================================================
-- 6. Drop dev fallback + isolate lesson-recordings storage bucket
-- ============================================================================
DROP FUNCTION IF EXISTS public.current_app_user() CASCADE;

DROP POLICY IF EXISTS "Allow authenticated audio uploads" ON storage.objects;
DROP POLICY IF EXISTS "Allow audio read" ON storage.objects;
DROP POLICY IF EXISTS "Allow audio delete" ON storage.objects;
DROP POLICY IF EXISTS "Users upload to own directory" ON storage.objects;
DROP POLICY IF EXISTS "Users read own directory" ON storage.objects;
DROP POLICY IF EXISTS "Users delete own directory" ON storage.objects;

CREATE POLICY "Users upload to own directory"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'lesson-recordings'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Users read own directory"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'lesson-recordings'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Users delete own directory"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'lesson-recordings'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

COMMIT;
