/**
 * Cantabile - Lesson Audio Pipeline
 * Native document picker, Supabase Storage upload, Edge Function trigger,
 * and dual persistence (Local SQLite + Supabase Cloud PostgreSQL).
 */

import * as DocumentPicker from 'expo-document-picker';
import { db, FactLessonSummary, generateUUID } from '../database/schema';
import { supabase } from './supabaseClient';

export interface PickedAudioFile {
  name: string;
  size?: number;
  uri: string;
  mimeType?: string;
}

export const pickLessonAudioFile = async (): Promise<PickedAudioFile | null> => {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      copyToCacheDirectory: true,
    });

    console.log('[DEBUG] Full DocumentPicker Result:', JSON.stringify(result));

    if (result.canceled) {
      console.log('[DEBUG] User canceled the picker.');
      return null;
    }

    if (result.assets && result.assets.length > 0) {
      const selected = result.assets[0];
      console.log('[DEBUG] Asset selected:', selected.name, selected.uri);
      return {
        name: selected.name,
        size: selected.size ?? 0,
        uri: selected.uri,
        mimeType: selected.mimeType || 'audio/m4a',
      };
    }

    return null;
  } catch (error) {
    console.error('[DEBUG] DocumentPicker threw an exception:', error);
    throw error;
  }
};

/**
 * Upload Audio to Supabase Storage Bucket ('lesson-recordings')
 * Reads raw ArrayBuffer directly to avoid Android OkHttp FormData crashes.
 */
async function uploadAudioToSupabase(file: PickedAudioFile, userId: string): Promise<string> {
  const timestamp = Date.now();
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = `${userId}/${timestamp}_${safeName}`;

  console.log(`[STORAGE] Reading file as ArrayBuffer from: ${file.uri}`);

  const response = await fetch(file.uri);
  const arrayBuffer = await response.arrayBuffer();

  console.log(`[STORAGE] Uploading ArrayBuffer (${arrayBuffer.byteLength} bytes) to 'lesson-recordings'...`);

  const { data, error } = await supabase.storage
    .from('lesson-recordings')
    .upload(filePath, arrayBuffer, {
      contentType: file.mimeType || 'audio/m4a',
      upsert: true,
    });

  if (error) {
    console.error('[STORAGE ERROR]', error);
    throw new Error(`Storage upload failed: ${error.message}`);
  }

  console.log('[STORAGE SUCCESS] File uploaded successfully:', data?.path);
  return data.path;
}

/**
 * Executes Lesson Storage Upload & Edge Pipeline Trigger
 */
export async function processLessonRecording(
  file: PickedAudioFile,
  instrumentId: string,
  instrumentName: string,
  userId?: string,
  onProgress?: (stage: string) => void
): Promise<FactLessonSummary> {
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  const effectiveUserId = user?.id || userId || db.getActiveUserId();
  if (authError || !effectiveUserId) {
    throw new Error('Authentication required: please sign in before analyzing a lesson.');
  }

  const quota =
    typeof (db as any).getQuota === 'function'
      ? (db as any).getQuota(effectiveUserId)
      : { lessons_processed_this_month: 0, max_lessons_per_month: 4 };

  if (quota.lessons_processed_this_month >= quota.max_lessons_per_month) {
    throw new Error(
      `QUOTA_EXCEEDED (402): Monthly quota of ${quota.max_lessons_per_month} lesson analyses reached.`
    );
  }

  // 1. Upload to Supabase Storage under user-scoped directory
  if (onProgress) onProgress('Uploading audio to Supabase Storage...');
  console.log('[PIPELINE STEP 1] Uploading audio...');
  const uploadedPath = await uploadAudioToSupabase(file, effectiveUserId);
  console.log('[PIPELINE STEP 1 COMPLETE] File path:', uploadedPath);

  // 2. Invoke Cloud Edge Function (identity derived server-side from JWT)
  if (onProgress) onProgress('Transcribing & analyzing with Gemini in cloud...');
  console.log(`[PIPELINE STEP 2] Calling supabase.functions.invoke('process-lesson-audio')...`);

  const invokeResponse = await supabase.functions.invoke('process-lesson-audio', {
    body: {
      filePath: uploadedPath,
      instrumentName,
      instrumentId,
    },
  });

  if (invokeResponse.error) {
    let detail = invokeResponse.error.message;
    if ((invokeResponse.error as any).context) {
      try {
        const errJson = await (invokeResponse.error as any).context.json();
        detail = errJson.error || JSON.stringify(errJson);
      } catch {
        try {
          detail = await (invokeResponse.error as any).context.text();
        } catch {}
      }
    }
    console.error('[EDGE FUNCTION ERROR DETAIL]:', detail);
    throw new Error(`Edge Function trigger failed: ${detail}`);
  }

  const data = invokeResponse.data;
  if (!data || !data.analysis) {
    throw new Error(`Edge Function returned no analysis data. Received: ${JSON.stringify(data)}`);
  }

  const analysis = data.analysis;

// 3. Save locally to SQLite schema
  if (onProgress) onProgress('Saving critique to local database...');
  console.log('[PIPELINE STEP 3] Writing to local SQLite schema...');

  const today = new Date().toISOString().slice(0, 10);
  const areasOfGrowth = analysis.context_and_feedback?.areas_of_growth || [];
  const winsAndStrengths = analysis.context_and_feedback?.wins_and_strengths || [];
  const techniqueMechanicsCues = analysis.technique_and_mechanics_cues || [];
  const suggestedFocusTags = analysis.suggested_focus_tags || [];
  const transcriptText = `Ingested ${file.name}. Evaluated for ${instrumentName}.`;

  // Use the safe RFC 4122 UUID generator
  const validUuid = generateUUID();

  const summary = db.recordLessonSummary({
    user_id: effectiveUserId,
    lesson_id: validUuid,
    instrument_id: instrumentId,
    lesson_date: today,
    areas_of_growth: areasOfGrowth,
    wins_and_strengths: winsAndStrengths,
    technique_mechanics_cues: techniqueMechanicsCues,
    suggested_focus_tags: suggestedFocusTags,
    transcript_text: transcriptText,
  });

  console.log('[PIPELINE STEP 3 COMPLETE] Local summary saved:', summary.lesson_id);

  // 4. Dual-Write to Supabase Cloud PostgreSQL
  try {
    if (onProgress) onProgress('Syncing summary to cloud backup...');
    console.log('[PIPELINE STEP 4] Writing summary to Supabase PostgreSQL...');

    const cloudSummaryPayload = {
      lesson_id: validUuid,
      user_id: effectiveUserId,
      instrument_id: instrumentId,
      lesson_date: summary.lesson_date,
      areas_of_growth: summary.areas_of_growth,
      wins_and_strengths: summary.wins_and_strengths,
      technique_mechanics_cues: summary.technique_mechanics_cues,
      transcript_text: summary.transcript_text,
    };

    const { data: insertedData, error: sbError } = await supabase
      .from('fact_lesson_summaries')
      .insert(cloudSummaryPayload)
      .select();

    if (sbError) {
      console.error('================================================');
      console.error('[SUPABASE INSERT REJECTED]:', sbError.message);
      console.error('[SUPABASE ERROR DETAILS]:', JSON.stringify(sbError, null, 2));
      console.error('================================================');
    } else {
      console.log('[SUPABASE INSERT SUCCESS] Row written to cloud fact_lesson_summaries!', insertedData);
    }
    // ... rest of step 4 remains intact

    // Sync authoritative cloud quota & staged tags back down to SQLite
    if (suggestedFocusTags.length > 0) {
      const { data: existingTags } = await supabase
        .from('dim_tags')
        .select('tag_name')
        .eq('instrument_id', instrumentId)
        .or(`user_id.eq.${effectiveUserId},user_id.is.null`);

      const existingSet = new Set(
        (existingTags || []).map((t) => t.tag_name.trim().toLowerCase())
      );

      const newTagPayloads: any[] = [];
      for (const tagRaw of suggestedFocusTags) {
        const words = String(tagRaw).trim().split(/\s+/).slice(0, 2);
        const formatted = words
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
          .join(' ');

        if (formatted.length > 0 && !existingSet.has(formatted.toLowerCase())) {
          existingSet.add(formatted.toLowerCase());
          newTagPayloads.push({
            user_id: effectiveUserId,
            instrument_id: instrumentId,
            tag_name: formatted,
            tag_type: 'Technique Focus',
            status: 'staged',
            source: 'lesson_extracted',
          });
        }
      }

      if (newTagPayloads.length > 0) {
        const { error: tagError } = await supabase
          .from('dim_tags')
          .insert(newTagPayloads);

        if (tagError) {
          console.warn('[SUPABASE TAG WARNING]:', tagError.message);
        } else {
          console.log(`[SUPABASE TAG SUCCESS] Staged ${newTagPayloads.length} new unique tags.`);
        }
      }
    }

    await db.syncQuotaFromCloud(effectiveUserId);
    await db.syncTagsFromCloud(effectiveUserId);
  } catch (cloudErr) {
    console.error('[CLOUD DUAL-WRITE UNCAUGHT EXCEPTION]:', cloudErr);
  }

  return summary;
}