import { useEffect, useState } from 'react';
import { Link, useLocalSearchParams } from 'expo-router';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { OAuthAuthorizationDetails } from '@supabase/supabase-js';
import { cleanClientName, describeRedirect, isSafeRedirectUrl, parseAuthorizationId, type RedirectTarget } from '@/domain/connect';
import { getClient } from '@/sync/client';
import { signIn, signOut } from '@/sync/engine';
import { colors, fontFamily, radius, space, type } from '@/theme/tokens';
import { useT } from '@/i18n';

// Consent page for OAuth clients such as claude.ai and ChatGPT (docs/ASSISTANT_PLAN.md, phase 2).
// Supabase Auth sends the user here with ?authorization_id=…; nothing is ever approved without a press of Allow.

// GitHub Pages cannot send frame headers, so the page refuses to work inside a frame (clickjacking).
const isFramed = () => Platform.OS === 'web' && typeof window !== 'undefined' && window.top !== window.self;

// undefined: the stored session is still loading; null: signed out.
type Account = { id: string; email: string } | null | undefined;

function useAccount(enabled: boolean): Account {
  const [account, setAccount] = useState<Account>(undefined);
  useEffect(() => {
    if (!enabled) return undefined;
    let stale = false;
    const adopt = (user: { id: string; email?: string } | undefined) => {
      if (!stale) setAccount((previous) => (!user ? null : previous?.id === user.id ? previous : { id: user.id, email: user.email ?? '' }));
    };
    const auth = getClient().auth;
    auth.getSession().then(({ data }) => adopt(data.session?.user)).catch(() => adopt(undefined));
    const { data } = auth.onAuthStateChange((_event, session) => adopt(session?.user));
    return () => { stale = true; data.subscription.unsubscribe(); };
  }, [enabled]);
  return account;
}

type PageState =
  | { name: 'loading' }
  | { name: 'consent'; details: OAuthAuthorizationDetails; target: RedirectTarget }
  | { name: 'redirecting' }
  | { name: 'expired' };

function SignInForm() {
  const t = useT();
  const copy = t.connect;
  const account = t.settings.account;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async () => {
    if (busy) return;
    if (!email.trim() || password.length < 6) { setError(account.needCredentials); return; }
    setBusy(true);
    setError(undefined);
    const message = await signIn(email, password).catch((failure: unknown) => (failure as { message?: string })?.message ?? account.wentWrong);
    // On success the account changes and this form is replaced.
    setBusy(false);
    if (message) setError(message);
  };

  return (
    <View style={styles.block}>
      <Text accessibilityRole="header" style={styles.title}>{copy.signInTitle}</Text>
      <TextInput value={email} onChangeText={setEmail} placeholder={account.email} accessibilityLabel={account.email} placeholderTextColor={colors.muted} style={styles.input} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" editable={!busy} />
      <TextInput value={password} onChangeText={setPassword} placeholder={account.password} accessibilityLabel={account.password} placeholderTextColor={colors.muted} style={styles.input} secureTextEntry autoCapitalize="none" autoComplete="current-password" textContentType="password" editable={!busy} onSubmitEditing={() => { void submit(); }} />
      {error ? <Text accessibilityLiveRegion="polite" style={[styles.hint, styles.danger]}>{error}</Text> : null}
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void submit(); }} style={({ pressed }) => [styles.button, styles.primary, (pressed || busy) && styles.dim]}><Text style={[styles.buttonText, styles.primaryText]}>{busy ? account.working : account.signIn}</Text></Pressable>
      <Text style={styles.hint}>{copy.signInHint}</Text>
    </View>
  );
}

// Keyed by authorization id and account, so a result for another request or account can never land here.
function Authorization({ id, email }: { id: string; email: string }) {
  const t = useT();
  const copy = t.connect;
  const [view, setView] = useState<PageState>({ name: 'loading' });
  const [busy, setBusy] = useState(false);
  const [mounted] = useState(() => ({ current: true }));

  const leave = (url: unknown) => {
    if (!isSafeRedirectUrl(url)) { setView({ name: 'expired' }); return; }
    setView({ name: 'redirecting' });
    window.location.assign(url);
  };

  useEffect(() => {
    let stale = false;
    mounted.current = true;
    getClient().auth.oauth.getAuthorizationDetails(id).then(({ data, error }) => {
      if (stale) return;
      if (error || !data) { setView({ name: 'expired' }); return; }
      // Already consented earlier: the server answers with the redirect only.
      if (!('authorization_id' in data)) { leave(data.redirect_url); return; }
      const target = describeRedirect(data.redirect_uri);
      setView(target ? { name: 'consent', details: data, target } : { name: 'expired' });
    }).catch(() => { if (!stale) setView({ name: 'expired' }); });
    return () => { stale = true; mounted.current = false; };
  }, [id, mounted]);

  const decide = async (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const oauth = getClient().auth.oauth;
      const options = { skipBrowserRedirect: true };
      const { data, error } = allow ? await oauth.approveAuthorization(id, options) : await oauth.denyAuthorization(id, options);
      if (!mounted.current) return;
      if (error || !data) setView({ name: 'expired' });
      else leave(data.redirect_url);
    } catch {
      if (mounted.current) setView({ name: 'expired' });
    }
    if (mounted.current) setBusy(false);
  };

  if (view.name === 'loading') return <Text style={styles.line}>{copy.loading}</Text>;
  if (view.name === 'redirecting') return <View style={styles.block}><Text style={styles.line}>{copy.redirecting}</Text><Text style={styles.hint}>{copy.redirectingHint}</Text></View>;
  if (view.name === 'expired') return <View style={styles.block}><Text accessibilityLiveRegion="polite" style={styles.line}>{copy.expired}</Text><TodayLink /></View>;

  const { details, target } = view;
  const name = cleanClientName(details.client.name) || copy.unnamed;
  return (
    <View style={styles.block}>
      <Text accessibilityRole="header" style={styles.title}>{copy.wants(name)}</Text>
      <View style={styles.account}>
        <Text style={styles.hint}>{copy.signedInAs(email)}</Text>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void signOut(); }} hitSlop={8}><Text style={[styles.hint, styles.link]}>{copy.anotherAccount}</Text></Pressable>
      </View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{copy.can}</Text>
        <Text style={styles.cardLine}>{copy.canRead}</Text>
        <Text style={styles.cardLine}>{copy.canAdd}</Text>
        <Text style={[styles.cardTitle, styles.cardGap]}>{copy.cannot}</Text>
        <Text style={styles.cardLine}>{copy.cannotChange}</Text>
        <Text style={styles.cardLine}>{copy.cannotCalendars}</Text>
      </View>
      <Text style={styles.line}>{copy.returnTo(target.label)}</Text>
      {target.kind === 'local' ? <Text style={styles.hint}>{copy.localApp}</Text> : null}
      {target.kind === 'unknown' ? <Text style={[styles.hint, styles.danger]}>{copy.caution}</Text> : null}
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void decide(true); }} style={({ pressed }) => [styles.button, styles.primary, (pressed || busy) && styles.dim]}><Text style={[styles.buttonText, styles.primaryText]}>{copy.allow}</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void decide(false); }} style={({ pressed }) => [styles.button, (pressed || busy) && styles.dim]}><Text style={styles.buttonText}>{copy.deny}</Text></Pressable>
    </View>
  );
}

function TodayLink() {
  const t = useT();
  return <Link href="/" style={[styles.hint, styles.link]}>{t.connect.toToday}</Link>;
}

export default function ConnectScreen() {
  const t = useT();
  const copy = t.connect;
  const params = useLocalSearchParams<{ authorization_id?: string | string[] }>();
  const id = parseAuthorizationId(params.authorization_id);
  const [framed] = useState(isFramed);
  const web = Platform.OS === 'web';
  const account = useAccount(web && !framed && id !== null);

  let body;
  if (!web) body = <View style={styles.block}><Text style={styles.line}>{copy.webOnly}</Text><TodayLink /></View>;
  else if (framed) body = (
    <View style={styles.block}>
      <Text style={styles.line}>{copy.framed}</Text>
      <Pressable accessibilityRole="button" onPress={() => { window.open(window.location.href, '_blank', 'noopener'); }} style={({ pressed }) => [styles.button, pressed && styles.dim]}><Text style={styles.buttonText}>{copy.openInTab}</Text></Pressable>
    </View>
  );
  else if (!id) body = <View style={styles.block}><Text style={styles.line}>{copy.missing}</Text><TodayLink /></View>;
  else if (account === undefined) body = <Text style={styles.line}>{copy.loading}</Text>;
  else if (account === null) body = <SignInForm />;
  else body = <Authorization key={`${id}:${account.id}`} id={id} email={account.email} />;

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Image source={require('../assets/brand-mark.png')} accessibilityLabel="Daymark" style={styles.brand} />
      {body}
    </ScrollView>
  );
}

// Korean wraps between words, not inside them.
const keepAll = Platform.select({ web: { wordBreak: 'keep-all' } as object, default: {} });

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: colors.canvas },
  page: { flexGrow: 1, padding: space.lg, paddingVertical: space.xl, maxWidth: 440, width: '100%', alignSelf: 'center', alignItems: 'center', justifyContent: 'center', gap: space.xl },
  brand: { width: 56, height: 56, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, backgroundColor: colors.white },
  block: { alignSelf: 'stretch', alignItems: 'stretch', gap: space.sm },
  title: { ...type.title, color: colors.ink, fontFamily, textAlign: 'center', marginBottom: space.xs, ...keepAll },
  line: { ...type.body, color: colors.inkSoft, fontFamily, textAlign: 'center', ...keepAll },
  hint: { ...type.meta, color: colors.muted, fontFamily, textAlign: 'center', ...keepAll },
  link: { color: colors.accent },
  danger: { color: colors.danger },
  account: { alignItems: 'center', gap: space.xxs },
  card: { marginVertical: space.sm, padding: space.lg, gap: space.xxs, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper },
  cardTitle: { ...type.meta, color: colors.muted, fontFamily },
  cardGap: { marginTop: space.md },
  cardLine: { ...type.body, color: colors.ink, fontFamily },
  input: { minHeight: 44, paddingHorizontal: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.canvas, color: colors.ink, fontSize: 16, fontFamily },
  button: { minHeight: 48, paddingHorizontal: space.lg, borderRadius: radius.round, borderWidth: 1, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: colors.ink, borderColor: colors.ink },
  buttonText: { ...type.bodyMedium, color: colors.ink, fontFamily },
  primaryText: { color: colors.paper },
  dim: { opacity: 0.5 },
});
