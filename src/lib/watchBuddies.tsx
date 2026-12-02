// src/lib/watchBuddies.tsx
//
// Two small helpers for Co-Watch invites:
//   usePresenceHeartbeat()  tells the server "I am online" every 45 s while the app is open,
//                           so other people can see who is online right now.
//   <CowatchInviteHost/>    shows "X wants to Co-Watch with you" the moment you open the app (or while you
//                           use it) — even if the invite was sent while you were offline.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { NavigationContainerRef } from '@react-navigation/native';
import { supabase } from '../config/supabase';
import { useAuthStore } from '../store/authStore';

type Invite = { id: string; from_user: string; conversation_id: string; created_at: string; username: string; display_name: string; avatar_url: string | null };

export function usePresenceHeartbeat() {
  const { user } = useAuthStore();
  useEffect(() => {
    if (!user?.id) return;
    const ping = () => { supabase.rpc('touch_presence').then(() => {}, () => {}); };
    ping();
    const t = setInterval(() => { if (AppState.currentState === 'active') ping(); }, 45000);
    const sub = AppState.addEventListener('change', s => { if (s === 'active') ping(); });
    return () => { clearInterval(t); sub.remove(); };
  }, [user?.id]);
}

function timeAgo(iso: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

export function CowatchInviteHost({ navigationRef }: { navigationRef: React.RefObject<NavigationContainerRef<any>> }) {
  const { user } = useAuthStore();
  const [invites, setInvites] = useState<Invite[]>([]);
  const [busy, setBusy] = useState(false);
  const snoozed = useRef<Set<string>>(new Set());          // "Not now" — don't ask again in this session

  const refresh = useCallback(async () => {
    if (!user?.id) { setInvites([]); return; }
    try {
      const { data, error } = await supabase.rpc('get_my_cowatch_invites');
      if (!error && Array.isArray(data)) setInvites(data as Invite[]);
    } catch {}
  }, [user?.id]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', s => { if (s === 'active') refresh(); });
    return () => sub.remove();
  }, [refresh]);
  useEffect(() => {
    if (!user?.id) return;
    const ch = supabase.channel(`cowatch-invites-${user.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'cowatch_invites', filter: `to_user=eq.${user.id}` }, () => refresh())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'cowatch_invites', filter: `to_user=eq.${user.id}` }, () => refresh())
      .subscribe();
    const poll = setInterval(refresh, 60000);                // safety net
    return () => { clearInterval(poll); supabase.removeChannel(ch); };
  }, [user?.id, refresh]);

  const current = invites.find(i => !snoozed.current.has(i.id));
  if (!current || !user?.id) return null;

  const respond = async (accept: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('respond_cowatch_invite', { p_invite_id: current.id, p_accept: accept });
      const res: any = data;
      setInvites(prev => prev.filter(i => i.id !== current.id));
      if (accept && !error && res?.success && res.conversation_id) {
        navigationRef.current?.navigate('Main', {
          screen: 'Messages',
          params: { screen: 'Cowatch', params: { conversationId: res.conversation_id, otherName: res.inviter_name || current.display_name, otherPhoto: res.inviter_photo || current.avatar_url || '' } },
        });
      }
    } finally { setBusy(false); }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { snoozed.current.add(current.id); setInvites(p => [...p]); }}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          {current.avatar_url
            ? <Image source={{ uri: current.avatar_url }} style={styles.avatar} />
            : <View style={[styles.avatar, styles.avatarPh]}><Text style={styles.avatarLetter}>{String(current.username || 'U').charAt(0).toUpperCase()}</Text></View>}
          <Text style={styles.title}>{current.display_name || current.username} wants to Co-Watch with you 🎬</Text>
          <Text style={styles.sub}>@{current.username} · {timeAgo(current.created_at)}</Text>
          {invites.length > 1 && <Text style={styles.more}>+{invites.length - 1} more invite{invites.length > 2 ? 's' : ''}</Text>}

          <TouchableOpacity style={styles.join} onPress={() => respond(true)} disabled={busy} activeOpacity={0.85}>
            {busy ? <ActivityIndicator color="#000" /> : <Text style={styles.joinText}>Join now</Text>}
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', gap: 10, width: '100%' }}>
            <TouchableOpacity style={styles.ghost} onPress={() => { snoozed.current.add(current.id); setInvites(p => [...p]); }} disabled={busy}>
              <Text style={styles.ghostText}>Not now</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.ghost} onPress={() => respond(false)} disabled={busy}>
              <Text style={[styles.ghostText, { color: '#ff6b6b' }]}>Decline</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 360, backgroundColor: '#0d0d0d', borderRadius: 24, borderWidth: 1, borderColor: '#1f3a2c', padding: 22, alignItems: 'center', gap: 10 },
  avatar: { width: 84, height: 84, borderRadius: 42, borderWidth: 2, borderColor: '#00ff88', backgroundColor: '#111' },
  avatarPh: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#0b1f14' },
  avatarLetter: { color: '#00ff88', fontSize: 34, fontWeight: '800' },
  title: { color: '#fff', fontSize: 19, fontWeight: '800', textAlign: 'center', lineHeight: 25 },
  sub: { color: '#8a8f93', fontSize: 13.5 },
  more: { color: '#00ff88', fontSize: 12.5, fontWeight: '700' },
  join: { backgroundColor: '#00ff88', borderRadius: 14, paddingVertical: 14, alignItems: 'center', width: '100%', marginTop: 8 },
  joinText: { color: '#000', fontSize: 16, fontWeight: '900' },
  ghost: { flex: 1, backgroundColor: '#1a1a1a', borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  ghostText: { color: '#fff', fontSize: 14.5, fontWeight: '700' },
});
