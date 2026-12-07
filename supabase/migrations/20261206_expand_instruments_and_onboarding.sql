-- ============================================================================
-- Perpetual Cadence - Expand Global Instrument Catalog & Onboarding Trigger
-- Run in Supabase SQL Editor
-- ============================================================================

BEGIN;

-- 1. Seed global instrument catalog (preserves existing Voice/Piano/Oboe UUIDs via ON CONFLICT (name))
INSERT INTO public.dim_instruments (instrument_id, name, family)
VALUES
  ('0fdab669-702b-42cc-88c3-044d5842b9a2', 'Voice', 'Vocal'),
  ('201b6d93-7f20-4f47-92b1-cbdb5efc578d', 'Piano', 'Keyboard'),
  ('f5a46c7f-c600-433d-9430-ba9f224c8d0d', 'Oboe', 'Woodwind'),
  (gen_random_uuid(), 'Organ', 'Keyboard'),
  (gen_random_uuid(), 'Harpsichord', 'Keyboard'),
  (gen_random_uuid(), 'Synthesizer', 'Keyboard'),
  (gen_random_uuid(), 'Violin', 'Strings'),
  (gen_random_uuid(), 'Viola', 'Strings'),
  (gen_random_uuid(), 'Cello', 'Strings'),
  (gen_random_uuid(), 'Double Bass', 'Strings'),
  (gen_random_uuid(), 'Harp', 'Strings'),
  (gen_random_uuid(), 'Acoustic Guitar', 'Strings'),
  (gen_random_uuid(), 'Electric Guitar', 'Strings'),
  (gen_random_uuid(), 'Bass Guitar', 'Strings'),
  (gen_random_uuid(), 'Ukulele', 'Strings'),
  (gen_random_uuid(), 'Flute', 'Woodwind'),
  (gen_random_uuid(), 'Clarinet', 'Woodwind'),
  (gen_random_uuid(), 'Bassoon', 'Woodwind'),
  (gen_random_uuid(), 'Saxophone', 'Woodwind'),
  (gen_random_uuid(), 'Recorder', 'Woodwind'),
  (gen_random_uuid(), 'Trumpet', 'Brass'),
  (gen_random_uuid(), 'French Horn', 'Brass'),
  (gen_random_uuid(), 'Trombone', 'Brass'),
  (gen_random_uuid(), 'Euphonium', 'Brass'),
  (gen_random_uuid(), 'Tuba', 'Brass'),
  (gen_random_uuid(), 'Drums', 'Percussion'),
  (gen_random_uuid(), 'Percussion', 'Percussion'),
  (gen_random_uuid(), 'Marimba', 'Percussion')
ON CONFLICT (name) DO UPDATE
  SET family = EXCLUDED.family;

-- 2. Update new-user trigger so users choose their own instruments during onboarding
--    (still provisions user_quotas automatically on signup)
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

  RETURN NEW;
END;
$$;

-- 3. Ensure authenticated role has table-level privileges alongside RLS
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON public.dim_instruments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_instrument_state TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.dim_tags TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fact_practice_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bridge_session_tags TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fact_lesson_summaries TO authenticated;
GRANT SELECT ON public.user_quotas TO authenticated;

DO $$
BEGIN
  IF to_regclass('public.dim_repertoire') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.dim_repertoire TO authenticated';
  END IF;
  IF to_regclass('public.fact_lesson_jobs') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.fact_lesson_jobs TO authenticated';
  END IF;
  IF to_regclass('public.fact_teacher_comments') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.fact_teacher_comments TO authenticated';
  END IF;
END $$;

COMMIT;
