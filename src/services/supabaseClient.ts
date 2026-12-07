import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';

const SUPABASE_URL = 'https://oiqlvxzpbioeeibeghhz.supabase.co';
const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9pcWx2eHpwYmlvZWVpYmVnaGh6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM0MDY1NDQsImV4cCI6MjEwODk4MjU0NH0.MZhqcMqVD-MD3P5nlbBQOpRQEGhuFAeMf3jpMJkPly8';

// Keep chunks under SecureStore's 2048-byte limit so full Supabase JWT sessions persist reliably
const SECURE_STORE_CHUNK_SIZE = 1800;

const ExpoSecureStoreAdapter = {
  async getItem(key: string): Promise<string | null> {
    if (Platform.OS === 'web') {
      return AsyncStorage.getItem(key);
    }

    const chunkCountStr = await SecureStore.getItemAsync(`${key}_chunks`);
    if (chunkCountStr) {
      const chunkCount = Number.parseInt(chunkCountStr, 10);
      if (!Number.isFinite(chunkCount) || chunkCount <= 0) {
        return null;
      }
      const chunks: string[] = [];
      for (let i = 0; i < chunkCount; i++) {
        const chunk = await SecureStore.getItemAsync(`${key}_chunk_${i}`);
        if (chunk === null) return null;
        chunks.push(chunk);
      }
      return chunks.join('');
    }

    return SecureStore.getItemAsync(key);
  },

  async setItem(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') {
      await AsyncStorage.setItem(key, value);
      return;
    }

    const prevCountStr = await SecureStore.getItemAsync(`${key}_chunks`);
    const prevCount = prevCountStr ? Number.parseInt(prevCountStr, 10) : 0;

    if (value.length <= SECURE_STORE_CHUNK_SIZE) {
      await SecureStore.setItemAsync(key, value);
      await SecureStore.deleteItemAsync(`${key}_chunks`);
      for (let i = 0; i < prevCount; i++) {
        await SecureStore.deleteItemAsync(`${key}_chunk_${i}`);
      }
      return;
    }

    const chunks: string[] = [];
    for (let i = 0; i < value.length; i += SECURE_STORE_CHUNK_SIZE) {
      chunks.push(value.slice(i, i + SECURE_STORE_CHUNK_SIZE));
    }

    await SecureStore.deleteItemAsync(key);
    for (let i = 0; i < chunks.length; i++) {
      await SecureStore.setItemAsync(`${key}_chunk_${i}`, chunks[i]);
    }
    await SecureStore.setItemAsync(`${key}_chunks`, String(chunks.length));

    for (let i = chunks.length; i < prevCount; i++) {
      await SecureStore.deleteItemAsync(`${key}_chunk_${i}`);
    }
  },

  async removeItem(key: string): Promise<void> {
    if (Platform.OS === 'web') {
      await AsyncStorage.removeItem(key);
      return;
    }

    const chunkCountStr = await SecureStore.getItemAsync(`${key}_chunks`);
    const chunkCount = chunkCountStr ? Number.parseInt(chunkCountStr, 10) : 0;

    await SecureStore.deleteItemAsync(key);
    await SecureStore.deleteItemAsync(`${key}_chunks`);
    for (let i = 0; i < chunkCount; i++) {
      await SecureStore.deleteItemAsync(`${key}_chunk_${i}`);
    }
  },
};

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: ExpoSecureStoreAdapter,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      supabase.auth.startAutoRefresh();
    } else {
      supabase.auth.stopAutoRefresh();
    }
  });
}
