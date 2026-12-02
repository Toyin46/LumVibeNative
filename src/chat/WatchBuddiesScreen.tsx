// src/chat/WatchBuddiesScreen.tsx
//
// "AI Match Me" — find someone to Co-Watch with.
//   • People are ranked by how much your TASTE matches theirs: what you both watch (watch time), like,
//     comment on, share and repost — plus a small bonus for friends.
//   • People who are ONLINE NOW come first. Anyone else can still be invited: they see your invite
//     (and a notification) the next time they open the app.
// Route: WatchBuddies  (inside the Messages / chat stack)

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, RefreshControl, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { supabase } from '../config/supabase';
import { useAuthStore } from '../store/authStore';
import StatusAvatar from '../components/StatusAvatar';
import { notifyCowatchInvite } from '../lib/notifications';

const GREEN = '#00ff88';
const VIBES: Record<string, { label: string; emoji: string }> = {
  fire: { label: 'Fire', emoji: '🔥' }, funny: { label: 'Funny', emoji: '😂' }, shocking: { label: 'Shocking', emoji: '😱' },
  love: { label: 'Love', emoji: '❤️' }, mindblow: { label: 'Mind-blown', emoji: '🤯' }, dead: { label: 'Dead', emoji: '💀' },
  hype: { label: 'Hype', emoji: '🚀' }, sad: { label: 'Sad', emoji: '😢' },
};
const topicLabel = (t: string) => t.startsWith('v:') ? (VIBES[t.slice(2)] ? `${VIBES[t.slice(2)].emoji} ${VIBES[t.slice(2)].label}` : t.slice(2)) : `#${t.slice(2)}`;

type Buddy = {
  id: string; username: string; display_name: string | null; avatar_url: string | null; is_verified: boolean;
  last_seen: string | null; online: boolean; pct: number; shared: string[]; is_friend: boolean; invited: boolean; invite_to_me: string | null;
};

function ago(iso?: string | null) {
  if (!iso) return 'Away';
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 2) return 'Online now';
  if (m < 60) return `Active ${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `Active ${h}h ago`;
  return `Active ${Math.round(h / 24)}d ago`;
}

export default function WatchBuddiesScreen() {
  const navigation = useNavigation<any>();
  const { user, userProfile } = useAuthStore();
  const [people, setPeople]   = useState<Buddy[]>([]);
  const [topics, setTopics]   = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRef]  = useState(false);
  const [busyId, setBusyId]   = useState<string | null>(null);
  const [allow, setAllow]     = useState(true);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_watch_buddies', { p_limit: 40 });
      if (error) throw error;
      setPeople(((data as any)?.people as Buddy[]) || []);
      setTopics(((data as any)?.my_topics as string[]) || []);
    } catch (e) { console.warn('get_watch_buddies failed:', e); }
    setLoading(false); setRef(false);
  }, []);

  useFocusEffect(useCallback(() => {
    load();
    timer.current = setInterval(() => load(true), 20000);       // keep "online now" fresh
    return () => { if (timer.current) clearInterval(timer.current); };
  }, [load]));

  useEffect(() => {
    if (!user?.id) return;
    supabase.from('users').select('allow_cowatch_matching').eq('id', user.id).maybeSingle()
      .then(({ data }: any) => { if (data && typeof data.allow_cowatch_matching === 'boolean') setAllow(data.allow_cowatch_matching); });
  }, [user?.id]);

  // someone I invited said yes while I am looking at this screen
  useEffect(() => {
    if (!user?.id) return;
    const ch = supabase.channel(`wb-invites-${user.id}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'cowatch_invites', filter: `from_user=eq.${user.id}` }, (payload: any) => {
        const row = payload.new;
        if (row?.status === 'accepted') {
          const who = people.find(p => p.id === row.to_user);
          Alert.alert('Invite accepted 🎉', `${who?.display_name || who?.username || 'Your buddy'} is ready to watch with you.`, [
            { text: 'Later', style: 'cancel' },
            { text: 'Join now', onPress: () => navigation.navigate('Cowatch', { conversationId: row.conversation_id, otherName: who?.display_name || who?.username || '', otherPhoto: who?.avatar_url || '' }) },
          ]);
          load(true);
        }
      }).subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [user?.id, people, load, navigation]);

  const toggleAllow = async (v: boolean) => {
    setAllow(v);
    const { error } = await supabase.rpc('set_cowatch_matching', { p_allowed: v });
    if (error) { setAllow(!v); Alert.alert('Could not save', error.message); }
  };

  const goWatch = (b: Buddy, conversationId: string) =>
    navigation.navigate('Cowatch', { conversationId, otherName: b.display_name || b.username, otherPhoto: b.avatar_url || '' });

  const invite = async (b: Buddy) => {
    if (busyId) return;
    setBusyId(b.id);
    try {
      const { data, error } = await supabase.rpc('send_cowatch_invite', { p_to: b.id });
      const res: any = data;
      if (error || !res?.success) { Alert.alert('Could not invite', res?.error || error?.message || 'Please try again.'); return; }
      setPeople(prev => prev.map(p => p.id === b.id ? { ...p, invited: true } : p));
      if (b.online) {
        goWatch(b, res.conversation_id);                    // they are here — start the watch room, it rings them
      } else {
        // not online: also send them a push notification (they will ALSO see the invite when they open the app)
        const me: any = userProfile || {};
        notifyCowatchInvite(b.id, user!.id, me.display_name || me.username || 'Someone', res.conversation_id, '' as any, me.avatar_url || me.photo_url || undefined)
          .catch((e: any) => console.warn('invite push failed:', e));
        Alert.alert(
          'Invite sent ✅',
          `${b.display_name || b.username} isn't online right now. They'll see that you want to Co-Watch the next time they open LumVibe.`,
          [{ text: 'OK' }, { text: 'Wait in Co-Watch', onPress: () => goWatch(b, res.conversation_id) }],
        );
      }
    } finally { setBusyId(null); }
  };

  const accept = async (b: Buddy) => {
    if (!b.invite_to_me || busyId) return;
    setBusyId(b.id);
    try {
      const { data, error } = await supabase.rpc('respond_cowatch_invite', { p_invite_id: b.invite_to_me, p_accept: true });
      const res: any = data;
      if (error || !res?.success) { Alert.alert('Could not join', res?.error || error?.message || 'Please try again.'); load(true); return; }
      goWatch(b, res.conversation_id);
    } finally { setBusyId(null); }
  };

  const online  = people.filter(p => p.online);
  const away    = people.filter(p => !p.online);
  const rows: ({ k: 'head'; key: string; title: string; sub?: string } | { k: 'p'; key: string; b: Buddy })[] = [
    ...(online.length ? [{ k: 'head' as const, key: 'h-on', title: `Online now · ${online.length}` }] : []),
    ...online.map(b => ({ k: 'p' as const, key: b.id, b })),
    ...(away.length ? [{ k: 'head' as const, key: 'h-off', title: 'Not online', sub: "They'll see your invite when they come back" }] : []),
    ...away.map(b => ({ k: 'p' as const, key: b.id, b })),
  ];

  const renderBuddy = (b: Buddy) => {
    const name = b.display_name || b.username;
    const busy = busyId === b.id;
    return (
      <View style={styles.row}>
        <StatusAvatar userId={b.id} avatarUrl={b.avatar_url} name={name} letter={b.username} size={48} style={{ margin: -5, marginRight: 7 }} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Text style={styles.name} numberOfLines={1}>{name}</Text>
            {b.is_verified && <Ionicons name="checkmark-circle" size={14} color={GREEN} />}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 1 }}>
            <View style={[styles.dot, { backgroundColor: b.online ? GREEN : '#555' }]} />
            <Text style={styles.sub} numberOfLines={1}>@{b.username}  ·  {ago(b.last_seen)}</Text>
          </View>
          {b.shared.length > 0
            ? <Text style={styles.shared} numberOfLines={1}>You both like: {b.shared.map(topicLabel).join(' · ')}</Text>
            : <Text style={styles.sharedMuted} numberOfLines={1}>{b.is_friend ? 'Friend' : 'New to your taste — say hi!'}</Text>}
        </View>
        <View style={{ alignItems: 'center', gap: 6 }}>
          {b.pct > 0 && <View style={styles.pct}><Text style={styles.pctText}>{b.pct}%</Text></View>}
          {b.invite_to_me ? (
            <TouchableOpacity style={[styles.btn, { backgroundColor: GREEN }]} onPress={() => accept(b)} disabled={busy}>
              {busy ? <ActivityIndicator size="small" color="#000" /> : <Text style={[styles.btnText, { color: '#000' }]}>Accept</Text>}
            </TouchableOpacity>
          ) : b.invited ? (
            <View style={[styles.btn, styles.btnOff]}><Text style={[styles.btnText, { color: '#9aa0a6' }]}>Invited ✓</Text></View>
          ) : (
            <TouchableOpacity style={[styles.btn, b.online && { backgroundColor: GREEN }]} onPress={() => invite(b)} disabled={busy}>
              {busy ? <ActivityIndicator size="small" color={b.online ? '#000' : '#fff'} />
                : <Text style={[styles.btnText, b.online && { color: '#000' }]}>Invite</Text>}
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Ionicons name="arrow-back" size={26} color="#fff" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Watch buddies</Text>
          <Text style={styles.subtitle}>Matched by what you watch, like and comment on</Text>
        </View>
      </View>

      {loading ? <ActivityIndicator color={GREEN} style={{ marginTop: 50 }} /> : (
        <FlatList
          data={rows} keyExtractor={r => r.key}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRef(true); load(true); }} tintColor={GREEN} />}
          ListHeaderComponent={
            <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 10 }}>
              <View style={styles.taste}>
                <Text style={styles.tasteTitle}>Your taste</Text>
                {topics.length
                  ? <View style={styles.chips}>{topics.map(t => <View key={t} style={styles.chip}><Text style={styles.chipText}>{topicLabel(t)}</Text></View>)}</View>
                  : <Text style={styles.sharedMuted}>Watch, like and comment on a few videos and your matches get sharper.</Text>}
              </View>
              <View style={styles.privacy}>
                <Ionicons name={allow ? 'eye' : 'eye-off'} size={18} color={allow ? GREEN : '#888'} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.privTitle}>Let people find me for Co-Watch</Text>
                  <Text style={styles.privSub}>{allow ? 'You appear in other people’s lists, with your online status' : 'Hidden — only friends can invite you'}</Text>
                </View>
                <Switch value={allow} onValueChange={toggleAllow} trackColor={{ false: '#333', true: GREEN }} thumbColor="#fff" />
              </View>
            </View>
          }
          renderItem={({ item }) => item.k === 'head'
            ? <View style={styles.head}><Text style={styles.headText}>{item.title}</Text>{!!item.sub && <Text style={styles.headSub}>{item.sub}</Text>}</View>
            : renderBuddy(item.b)}
          ListEmptyComponent={
            <View style={{ padding: 36, alignItems: 'center', gap: 10 }}>
              <Ionicons name="people-outline" size={44} color="#444" />
              <Text style={styles.emptyTitle}>No one to match yet</Text>
              <Text style={styles.emptySub}>People appear here after they have used LumVibe recently. Pull down to refresh, or invite a friend from Messages.</Text>
              <TouchableOpacity style={[styles.btn, { backgroundColor: GREEN, marginTop: 6 }]} onPress={() => navigation.navigate('MessagesHome')}>
                <Text style={[styles.btnText, { color: '#000' }]}>Open my chats</Text>
              </TouchableOpacity>
            </View>}
          contentContainerStyle={{ paddingBottom: 40 }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#000' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#171717' },
  title: { color: '#fff', fontSize: 20, fontWeight: '800' },
  subtitle: { color: '#8a8f93', fontSize: 12.5, marginTop: 1 },
  taste: { backgroundColor: '#0f1a14', borderColor: '#1b3427', borderWidth: 1, borderRadius: 14, padding: 12, gap: 8 },
  tasteTitle: { color: GREEN, fontSize: 12.5, fontWeight: '800', letterSpacing: 0.5, textTransform: 'uppercase' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { backgroundColor: 'rgba(0,255,136,0.1)', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  chipText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  privacy: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#111', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: '#1f1f1f' },
  privTitle: { color: '#fff', fontSize: 14, fontWeight: '700' },
  privSub: { color: '#8a8f93', fontSize: 12, marginTop: 1 },
  head: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6 },
  headText: { color: '#cfd3d6', fontSize: 13, fontWeight: '800', letterSpacing: 0.4, textTransform: 'uppercase' },
  headSub: { color: '#777', fontSize: 12, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10 },
  name: { color: '#fff', fontSize: 16, fontWeight: '700', flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  sub: { color: '#8a8f93', fontSize: 12.5, flexShrink: 1 },
  shared: { color: '#bfe9d3', fontSize: 12.5, marginTop: 3 },
  sharedMuted: { color: '#7d848a', fontSize: 12.5, marginTop: 3 },
  pct: { backgroundColor: 'rgba(0,255,136,0.12)', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  pctText: { color: GREEN, fontSize: 12, fontWeight: '900' },
  btn: { backgroundColor: '#242424', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 8, minWidth: 82, alignItems: 'center' },
  btnOff: { backgroundColor: '#161616', borderWidth: 1, borderColor: '#2a2a2a' },
  btnText: { color: '#fff', fontSize: 13.5, fontWeight: '800' },
  emptyTitle: { color: '#fff', fontSize: 17, fontWeight: '700' },
  emptySub: { color: '#8a8f93', fontSize: 13.5, textAlign: 'center', lineHeight: 19 },
});
