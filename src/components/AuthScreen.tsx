import { makeRedirectUri } from 'expo-auth-session';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as WebBrowser from 'expo-web-browser';
import { LogIn, Music } from 'lucide-react-native';
import { useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '../services/supabaseClient';

WebBrowser.maybeCompleteAuthSession();

function parseOAuthCallbackParams(callbackUrl: string): Record<string, string> {
  const params: Record<string, string> = {};
  const [withoutHash, hashPart] = callbackUrl.split('#');
  const queryIndex = withoutHash.indexOf('?');
  const queryPart = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '';

  for (const segment of [queryPart, hashPart]) {
    if (!segment) continue;
    for (const pair of segment.split('&')) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
      const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
      const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
      if (key) params[key] = val;
    }
  }

  return params;
}

export function AuthScreen() {
  const insets = useSafeAreaInsets();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      const linkingUri = (Constants as any).linkingUri as string | undefined;
      const devHost =
        Constants.expoConfig?.hostUri ||
        (Constants.expoGoConfig as { debuggerHost?: string } | null)?.debuggerHost;
      const isExpoGo =
        Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
        Constants.appOwnership === 'expo' ||
        Boolean(Constants.expoGoConfig) ||
        Boolean(linkingUri && /^exps?:\/\//i.test(linkingUri));

      let redirectTo: string;
      if (isExpoGo && linkingUri && /^exps?:\/\//i.test(linkingUri)) {
        const base = linkingUri.replace(/\/+$/, '');
        redirectTo = base.endsWith('/--') ? `${base}/auth` : `${base}/--/auth`;
      } else if (isExpoGo && devHost) {
        redirectTo = `exp://${devHost.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}/--/auth`;
      } else if (isExpoGo) {
        redirectTo = makeRedirectUri({ path: 'auth' });
      } else {
        redirectTo = makeRedirectUri({
          scheme: 'perpetualcadence',
          path: 'auth',
        });
      }

      console.log('[AUTH] Env:', {
        executionEnvironment: Constants.executionEnvironment,
        appOwnership: Constants.appOwnership,
        hasExpoGoConfig: Boolean(Constants.expoGoConfig),
        linkingUri,
        hostUri: Constants.expoConfig?.hostUri,
      });
      console.log('[AUTH] Generated redirectTo:', redirectTo);

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect: true,
          queryParams: {
            prompt: 'select_account',
          },
        },
      });

      if (error || !data?.url) {
        throw error || new Error('Unable to start Google sign-in.');
      }

      console.log('[AUTH] Opening browser auth session...');
      const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
      console.log('[AUTH] WebBrowser result:', JSON.stringify(result));

      if (result.type === 'cancel' || result.type === 'dismiss') {
        return;
      }

      if (result.type !== 'success' || !result.url) {
        throw new Error('Google sign-in did not complete.');
      }

      const params = parseOAuthCallbackParams(result.url);
      console.log('[AUTH] Callback param keys:', Object.keys(params));
      if (params.error_description || params.error || params.errorCode) {
        throw new Error(
          params.error_description || params.error || params.errorCode || 'OAuth error'
        );
      }

      if (params.code) {
        console.log('[AUTH] Exchanging PKCE code for session...');
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(params.code);
        if (exchangeError) throw exchangeError;
        console.log('[AUTH] Session established via PKCE code.');
        return;
      }

      if (params.access_token && params.refresh_token) {
        console.log('[AUTH] Setting session from callback tokens...');
        const { error: sessionError } = await supabase.auth.setSession({
          access_token: params.access_token,
          refresh_token: params.refresh_token,
        });
        if (sessionError) throw sessionError;
        console.log('[AUTH] Session established via implicit tokens.');
        return;
      }

      throw new Error('Authentication callback did not include session credentials.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Unable to sign in with Google. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.inner}>
        <View style={styles.brandBlock}>
          <View style={styles.logoCircle}>
            <Music size={28} color="#ffffff" />
          </View>
          <Text style={styles.title}>Perpetual Cadence: Practice Studio</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardHeading}>Sign in to your studio</Text>
          <Text style={styles.cardBody}>
            Use your Google account to sync your practice sessions, focus tags, and lesson notes across devices.
          </Text>

          {errorMessage && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          )}

          <TouchableOpacity
            style={[styles.googleButton, isSubmitting && styles.buttonDisabled]}
            activeOpacity={0.85}
            disabled={isSubmitting}
            onPress={handleGoogleSignIn}
          >
            {isSubmitting ? (
              <ActivityIndicator color="#111827" size="small" />
            ) : (
              <>
                <LogIn size={18} color="#111827" />
                <Text style={styles.googleButtonText}>Continue with Google</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0f0a1e',
  },
  inner: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  brandBlock: {
    alignItems: 'center',
    marginBottom: 28,
  },
  logoCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#6d28d9',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: '#f3f4f6',
    textAlign: 'center',
  },
  card: {
    backgroundColor: '#1b132e',
    borderRadius: 20,
    padding: 22,
    borderWidth: 1,
    borderColor: '#2e204d',
  },
  cardHeading: {
    fontSize: 18,
    fontWeight: '700',
    color: '#f3f4f6',
    marginBottom: 6,
  },
  cardBody: {
    fontSize: 13,
    color: '#9ca3af',
    lineHeight: 19,
    marginBottom: 20,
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
  googleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#f3f4f6',
    borderRadius: 14,
    paddingVertical: 15,
  },
  buttonDisabled: {
    opacity: 0.65,
  },
  googleButtonText: {
    color: '#111827',
    fontSize: 15,
    fontWeight: '700',
  },
});
