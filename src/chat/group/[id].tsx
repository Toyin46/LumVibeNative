// src/chat/group/[id].tsx
// ─────────────────────────────────────────────────────────────
// LumVibe — Group Chat Screen
// ✅ Full real-time group messaging
// ✅ Group info header with member count
// ✅ Send text, images, voice notes
// ✅ Message reactions
// ✅ Member avatars on messages
// ─────────────────────────────────────────────────────────────
//
// ✅ Removed TWO dead expo-router imports:
//    `import { router, useLocalSearchParams } from 'expo-router'`
//    `import { navigate } from 'expo-router/build/global-state/routing'`
//    Neither `router` nor the bare `navigate` function were ever called
//    anywhere in this file.
// ✅ CRITICAL FIX: `useNavigation()` was at MODULE scope. Moved inside
//    GroupChatScreen().
// ✅ Converted route param: `id` now comes from useRoute() against
//    ChatStackParamList's GroupChat: { id: string }.
// ✅ GroupInfo is built and registered (see group/info.tsx, ChatStack.tsx).

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, FlatList, TextInput, TouchableOpacity,
  StyleSheet, StatusBar, KeyboardAvoidingView,
  Platform, Image, ActivityIndicator, Alert, Modal,
} from 'react-native';
// FIX: same issue as chat/[id].tsx — plain react-native's SafeAreaView is
// iOS-only (a no-op View on Android), which is why this header could clip
// under the status bar. react-native-safe-area-context's version works on
// both platforms.
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAudioRecorder, AudioModule, RecordingPresets } from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';
import { RealtimeChannel } from '@supabase/supabase-js';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../../config/supabase';
import { useAuthStore } from '../../store/authStore';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { ChatStackParamList } from '../../navigation/ChatStackTypes';

type GroupChatRouteProp = RouteProp<ChatStackParamList, 'GroupChat'>;
type NavProp = NativeStackNavigationProp<ChatStackParamList>;

const C = {
  black: '#000000', card: '#1a1a1a', card2: '#222222',
  border: '#2a2a2a', green: '#00e676', greenBg: 'rgba(0,230,118,0.1)',
  red: '#e53935', white: '#ffffff', muted: '#888888', muted2: '#555555',
};

const REACTIONS = ['❤️','😂','🔥','😮','😢','👏','💀','🙌'];

interface GroupInfo {
  id: string; name: string; description?: string;
  avatar_url?: string; member_count: number; created_by: string;
}
interface GroupMessage {
  id: string; group_id: string; sender_id: string; created_at: string;
  content?: string; message_type: string;
  media_url?: string; media_duration?: number;
  is_deleted: boolean;
  reactions?: { emoji: string; user_id: string }[];
  sender?: { id: string; display_name: string; username: string; photo_url?: string };
}

const AV_COLORS = [
  { bg: '#1a2e1a', text: '#00e676' }, { bg: '#1a1a2e', text: '#7c8fff' },
  { bg: '#2e1a1a', text: '#ff7043' }, { bg: '#2a2a1a', text: '#f5c518' },
];
function getAvColor(str: string) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = str.charCodeAt(i) + ((hash << 5) - hash);
  return AV_COLORS[Math.abs(hash) % AV_COLORS.length];
}

function formatTime(d: string) {
  return new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// FIX: same wrong-cloud-name issue as circle/[id].tsx — hardcoding the
// proven-working values instead of an env var that may not be loading.

import * as ImageManipulator from 'expo-image-manipulator';
import { createAudioPlayer } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import StatusAvatar from '../../components/StatusAvatar';
import { ChatWallpaper, uploadToCloudinary, videoPosterUrl, lowDataImageUrl, GIFT_PACKAGES, VOICE_PRESET } from './shared';

import { LimitedButton, LimitedBubble } from './LimitedMedia';

function Player({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, p => { p.play(); });
  return <VideoView player={player} style={{ width: '100%', height: '80%' }} contentFit="contain" />;
}

export default function GroupChatScreen() {
  const navigation = useNavigation<NavProp>();
  const route = useRoute<GroupChatRouteProp>();
  const { id } = route.params;

  // FIX: same missing-tab-bar-hide bug as chat/[id].tsx — MainTabBar
  // already knows how to hide itself when a screen asks it to; this
  // screen just never asked, so the tab bar sat visible at the bottom of
  // every group chat, eating space the layout didn't budget for.
  useEffect(() => {
    navigation.getParent()?.setOptions({ tabBarStyle: { display: 'none' } });
    return () => { navigation.getParent()?.setOptions({ tabBarStyle: undefined }); };
  }, [navigation]);

  const { user } = useAuthStore();
  const flatRef = useRef<FlatList>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const audioRecorder = useAudioRecorder(VOICE_PRESET);
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [group,       setGroup]       = useState<GroupInfo | null>(null);
  const [messages,    setMessages]    = useState<GroupMessage[]>([]);
  const [inputText,   setInputText]   = useState('');
  const [loading,     setLoading]     = useState(true);
  const [sending,     setSending]     = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recDur,      setRecDur]      = useState(0);
  const [selectedMsg, setSelectedMsg] = useState<GroupMessage | null>(null);
  const [showReact,   setShowReact]   = useState(false);

  const [lowData, setLowData] = useState(false);
  const [viewer, setViewer] = useState<GroupMessage | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const soundRef = useRef<any>(null);
  const [giftOpen, setGiftOpen] = useState(false);
  const [giftTo, setGiftTo] = useState<{ id: string; name: string } | null>(null);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const giftBusy = useRef(false);

  useEffect(() => {
    if (!user?.id) return;
    supabase.from('users').select('low_data_mode').eq('id', user.id).single()
      .then(({ data }) => setLowData(!!data?.low_data_mode));
    return () => { soundRef.current?.remove(); };
  }, [user?.id]);

  // picks up a new group picture after returning from Group Info
  useEffect(() => navigation.addListener('focus', () => { loadGroup(); }), [navigation, id]);

  const toggleLowData = async () => {
    const next = !lowData; setLowData(next);
    const { error } = await supabase.from('users').update({ low_data_mode: next }).eq('id', user!.id);
    if (error) setLowData(!next);
  };

  const playVoice = async (m: GroupMessage) => {
    soundRef.current?.remove(); soundRef.current = null;
    if (playingId === m.id) { setPlayingId(null); return; }
    await AudioModule.setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    const p = createAudioPlayer({ uri: m.media_url! });
    p.addListener('playbackStatusUpdate', (st: any) => { if (st.didJustFinish) setPlayingId(null); });
    p.play(); soundRef.current = p; setPlayingId(m.id);
  };

  const openGifts = async () => {
    const { data: rows } = await supabase.from('group_members').select('user_id').eq('group_id', id);
    const ids = (rows || []).map(r => r.user_id).filter(u => u !== user?.id);
    const { data } = await supabase.from('users').select('id, display_name, username').in('id', ids);
    setMembers((data || []).map(u => ({ id: u.id, name: u.display_name || u.username })));
    setGiftTo(null); setGiftOpen(true);
  };

  const sendGift = async (g: { name: string; icon: string; coins: number }) => {
    if (!giftTo || giftBusy.current) return;
    giftBusy.current = true;
    const { data, error } = await supabase.rpc('send_group_gift', {
      p_group_id: id, p_to_user: giftTo.id, p_amount: g.coins, p_label: g.name, p_icon: g.icon,
    });
    giftBusy.current = false;
    if (error || !data?.success) { Alert.alert('Could not send gift', data?.error || error?.message || 'Try again.'); return; }
    setGiftOpen(false);
  };

  useEffect(() => {
    if (!id || id === 'new-group' || id === 'undefined') {
      Alert.alert('Error', 'Invalid group.'); navigation.goBack(); return;
    }
    loadGroup();
    loadMessages();
    subscribeMessages();
    return () => { if (channelRef.current) supabase.removeChannel(channelRef.current); };
  }, [id]);

  const loadGroup = async () => {
    try {
      const { data } = await supabase.from('groups').select('*').eq('id', id).single();
      setGroup(data);
    } catch (e) { console.error(e); }
  };

  const loadMessages = async () => {
    try {
      const { data: msgs } = await supabase
        .from('group_messages')
        .select('*')
        .eq('group_id', id)
        .eq('is_deleted', false)
        .order('created_at', { ascending: true })
        .limit(50);

      if (!msgs || msgs.length === 0) { setLoading(false); return; }

      const senderIds = [...new Set(msgs.map((m: any) => m.sender_id))];
      const { data: senders } = await supabase
        .from('users').select('id, display_name, username, photo_url').in('id', senderIds);
      const senderMap: Record<string, any> = {};
      (senders || []).forEach((u: any) => { senderMap[u.id] = u; });

      const { data: reactions } = await supabase
        .from('group_message_reactions').select('*').in('message_id', msgs.map((m: any) => m.id));
      const reactMap: Record<string, any[]> = {};
      (reactions || []).forEach((r: any) => {
        if (!reactMap[r.message_id]) reactMap[r.message_id] = [];
        reactMap[r.message_id].push(r);
      });

      setMessages(msgs.map((m: any) => ({
        ...m,
        sender: senderMap[m.sender_id],
        reactions: reactMap[m.id] || [],
      })));
    } catch (e) { console.error('loadMessages error:', e); }
    finally { setLoading(false); }
  };

  const subscribeMessages = () => {
    if (!id) return;
    // FIX: same remount race fixed in circle/[id].tsx and messages.tsx.
    const mountId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    channelRef.current = supabase.channel(`group:${id}:${mountId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'group_messages', filter: `group_id=eq.${id}` },
        async (payload) => {
          const { data: sender } = await supabase.from('users')
            .select('id, display_name, username, photo_url').eq('id', payload.new.sender_id).single();
          setMessages(prev => prev.some(m => m.id === payload.new.id) ? prev : [...prev, { ...payload.new as any, sender, reactions: [] }]);
          setTimeout(() => flatRef.current?.scrollToEnd({ animated: true }), 100);
        })
      .subscribe();
  };

  const sendText = async () => {
    const text = inputText.trim();
    if (!text || !user?.id || !id) return;
    setInputText(''); setSending(true);
    try {
      // FIX: this used to be `await supabase.from(...).insert(...)` with no
      // error check. Supabase-js does NOT throw on an RLS-denied insert —
      // it resolves normally with { error } populated. Since nothing checked
      // that, an RLS-blocked message failed completely silently: input
      // cleared as if sent, nothing ever landed in group_messages, so the
      // realtime subscription had nothing to show. Now it actually surfaces.
      const { error } = await supabase.from('group_messages').insert({
        group_id: id, sender_id: user.id, message_type: 'text', content: text,
      });
      if (error) throw error;
      await supabase.from('groups').update({ last_message: text, last_message_at: new Date().toISOString() }).eq('id', id);
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Failed to send message.');
      setInputText(text); // give the message back so it isn't lost
    }
    finally { setSending(false); }
  };

  const sendMedia = async (from: 'camera' | 'gallery') => {
    const perm = from === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { Alert.alert('Permission needed', `Allow ${from} access.`); return; }
    const options = { mediaTypes: ImagePicker.MediaTypeOptions.All, videoMaxDuration: 60, quality: lowData ? 0.4 : 0.8 };
    const result = from === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
    const asset = result.canceled ? null : result.assets[0];
    if (!asset || !user?.id) return;
    const type = asset.type === 'video' ? 'video' : 'image';
    setSending(true);
    try {
      let uri = asset.uri;
      if (type === 'image') {
        uri = (await ImageManipulator.manipulateAsync(uri,
          (asset.width || 0) > (lowData ? 900 : 1600) ? [{ resize: { width: lowData ? 900 : 1600 } }] : [],
          { compress: lowData ? 0.5 : 0.8, format: ImageManipulator.SaveFormat.JPEG })).uri;
      }
      const url = await uploadToCloudinary(uri, type);
      if (!url) throw new Error('Upload failed. Try again.');
      const { error } = await supabase.from('group_messages').insert({
        group_id: id, sender_id: user.id, message_type: type, media_url: url,
      });
      if (error) throw error;
    } catch (e: any) { Alert.alert('Error', e?.message || 'Could not send.'); }
    finally { setSending(false); }
  };

  // FIX (same race as chat/[id].tsx): startRecording awaits mic permission
  // + prepareToRecordAsync before actually calling record(). A quick
  // tap-and-release could fire stopRecording before that finishes, so
  // stopRecording ran on a not-yet-started recorder (no-op), and moments
  // later startRecording's record() call had nothing left to stop it —
  // exactly "release the button but it keeps recording."
  const stopRequestedRef = useRef(false);
  const isStartingRef    = useRef(false);

  const startRecording = async () => {
    stopRequestedRef.current = false;
    isStartingRef.current = true;
    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permission needed', 'Allow microphone access to send voice notes.');
        return;
      }
      await AudioModule.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      try {
        await audioRecorder.prepareToRecordAsync();
      } catch (prepErr: any) {
        // FIX: expo-audio can leave the recorder stuck thinking it's still
        // "prepared" from the previous voice note even after stop() ran
        // (documented native state-tracking quirk, not unique to this app —
        // see github.com/expo/expo issues on useAudioRecorder state races).
        // Force-release the stuck session, then retry once.
        if (String(prepErr?.message || prepErr).includes('already been prepared')) {
          await audioRecorder.stop().catch(() => {});
          await audioRecorder.prepareToRecordAsync();
        } else {
          throw prepErr;
        }
      }
      if (stopRequestedRef.current) return; // user already let go — don't start at all
      audioRecorder.record();
      setIsRecording(true); setRecDur(0);
      recordTimerRef.current = setInterval(() => setRecDur(p => p + 1), 1000);
    } catch (e) {
      console.error(e);
      Alert.alert('Recording error', 'Could not start recording — try again.');
    }
    finally { isStartingRef.current = false; }
  };

  const stopRecording = async (discard = false) => {
    stopRequestedRef.current = true;
    if (isStartingRef.current) return; // nothing recording yet — startRecording will bail itself out
    if (recordTimerRef.current) clearInterval(recordTimerRef.current);
    if (!user?.id) return;
    try {
      await audioRecorder.stop();
      const uri = audioRecorder.uri;
      setIsRecording(false);
      if (!discard && uri && recDur > 0) {
        setSending(true);
        const url = await uploadToCloudinary(uri, 'voice');
        if (url) {
          const { error } = await supabase.from('group_messages').insert({
            group_id: id, sender_id: user.id, message_type: 'voice',
            media_url: url, media_duration: recDur,
          });
          if (error) Alert.alert('Error', error.message);
        } else {
          Alert.alert('Upload failed', 'Try again.');
        }
        setSending(false);
      }
    } catch (e) { console.error(e); }
    setRecDur(0);
  };

  const handleReaction = async (emoji: string) => {
    if (!selectedMsg || !user?.id) return;
    setShowReact(false);
    await supabase.from('group_message_reactions').upsert({
      message_id: selectedMsg.id, user_id: user.id, emoji,
    });
    await loadMessages();
    setSelectedMsg(null);
  };

  const deleteMsg = async (msg: GroupMessage) => {
    if (msg.sender_id !== user?.id) return;
    await supabase.from('group_messages').update({ is_deleted: true }).eq('id', msg.id);
    setMessages(prev => prev.filter(m => m.id !== msg.id));
  };

  const renderMessage = ({ item }: { item: GroupMessage }) => {
    const isMe = item.sender_id === user?.id;
    const av = getAvColor(item.sender_id);
    if ((item as any).secret_id) return (
      <View>
        {!isMe && <Text style={ms.senderName}>{item.sender?.display_name || 'Member'}</Text>}
        <LimitedBubble message={item} isMe={isMe} />
      </View>
    );
    const reactionGroups = (item.reactions || []).reduce((acc: any, r: any) => {
      acc[r.emoji] = (acc[r.emoji] || 0) + 1; return acc;
    }, {});

    return (
      <View style={[ms.row, isMe && ms.rowMe]}>
        {!isMe && (
          <View style={ms.av}>
            <StatusAvatar userId={item.sender_id} avatarUrl={item.sender?.photo_url || ''} name={item.sender?.display_name || 'U'} size={28} />
          </View>
        )}
        <View style={[ms.col, isMe && ms.colMe]}>
          {!isMe && <Text style={ms.senderName}>{item.sender?.display_name || 'Member'}</Text>}
          <TouchableOpacity
            style={[ms.bubble, isMe ? ms.bubbleMe : ms.bubbleThem]}
            onLongPress={() => { setSelectedMsg(item); setShowReact(true); }}
            activeOpacity={0.85}
          >
            {(item.message_type === 'image' || item.message_type === 'video') && item.media_url ? (
              <TouchableOpacity onPress={() => setViewer(item)} onLongPress={() => { setSelectedMsg(item); setShowReact(true); }}>
                <Image style={ms.msgImg} resizeMode="cover" source={{ uri: item.message_type === 'video'
                  ? videoPosterUrl(item.media_url) : lowData ? lowDataImageUrl(item.media_url) : item.media_url }} />
                {item.message_type === 'video' && (
                  <Ionicons name="play-circle" size={44} color="#fff" style={{ position: 'absolute', alignSelf: 'center', top: '38%' }} />
                )}
              </TouchableOpacity>
            ) : item.message_type === 'voice' ? (
              <TouchableOpacity style={ms.voiceRow} onPress={() => playVoice(item)}>
                <Ionicons name={playingId === item.id ? 'pause' : 'play'} size={18} color={isMe ? '#000' : C.green} />
                <View style={ms.voiceBar} />
                <Text style={[ms.voiceDur, isMe && { color: '#000' }]}>
                  {`${Math.floor((item.media_duration || 0) / 60)}:${((item.media_duration || 0) % 60).toString().padStart(2, '0')}`}
                </Text>
              </TouchableOpacity>
            ) : item.message_type === 'gift' ? (() => {
              let g: any = {}; try { g = JSON.parse(item.content || '{}'); } catch {}
              return <Text style={[ms.bubbleText, isMe && { color: '#000' }]}>{g.emoji || '🎁'} {g.name || 'Gift'} · {g.coins} coins → {g.to_name}</Text>;
            })() : <Text style={[ms.bubbleText, isMe && { color: '#000', fontWeight: '500' }]}>{item.content}</Text>}
          </TouchableOpacity>
          {Object.keys(reactionGroups).length > 0 && (
            <View style={[ms.reactRow, isMe && ms.reactRowMe]}>
              {Object.entries(reactionGroups).map(([emoji, count]) => (
                <View key={emoji} style={ms.reactPill}>
                  <Text style={{ fontSize: 11 }}>{emoji}</Text>
                  <Text style={ms.reactCount}>{count as number}</Text>
                </View>
              ))}
            </View>
          )}
          <Text style={[ms.time, isMe && ms.timeMe]}>{formatTime(item.created_at)}</Text>
        </View>
      </View>
    );
  };

  if (loading) {
    return (
      <SafeAreaView style={[s.safe, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator color={C.green} size="large" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="light-content" backgroundColor={C.black} />

      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="chevron-back" size={22} color={C.white} />
        </TouchableOpacity>
        <View style={s.groupAv}>
          {(group as any)?.avatar_url
            ? <Image source={{ uri: lowDataImageUrl((group as any).avatar_url) }} style={{ width: '100%', height: '100%', borderRadius: 99 }} />
            : <Ionicons name="people-outline" size={20} color={C.green} />}
        </View>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={s.groupName} numberOfLines={1}>{group?.name || 'Group'}</Text>
          <Text style={s.memberCount}>{group?.member_count || 0} members</Text>
        </View>
        <TouchableOpacity style={s.infoBtn} onPress={toggleLowData}>
          <Ionicons name="cellular-outline" size={20} color={lowData ? C.green : C.muted} />
        </TouchableOpacity>
        <TouchableOpacity style={s.infoBtn}
          onPress={() => navigation.navigate('GroupInfo', { id: id! })}>
          <Ionicons name="information-circle-outline" size={22} color={C.muted} />
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ flex: 1 }}>
        <ChatWallpaper />
        <FlatList
          ref={flatRef}
          data={messages}
          keyExtractor={m => m.id}
          renderItem={renderMessage}
          contentContainerStyle={{ padding: 14, gap: 6, paddingBottom: 10 }}
          showsVerticalScrollIndicator={false}
          onLayout={() => flatRef.current?.scrollToEnd({ animated: false })}
          ListEmptyComponent={
            <View style={{ alignItems: 'center', paddingTop: 80, gap: 10 }}>
              <Text style={{ fontSize: 36 }}>👋</Text>
              <Text style={{ fontSize: 16, color: C.muted }}>Say hello to the group!</Text>
            </View>
          }
        />

        </View>

        <View style={s.attachRow}>
          <LimitedButton scope="group" targetId={id!} />
          {([['camera-outline', () => sendMedia('camera')], ['image-outline', () => sendMedia('gallery')], ['gift-outline', openGifts]] as const).map(([icon, press]) => (
            <TouchableOpacity key={icon} style={s.attachBtn} onPress={press} disabled={sending}>
              <Ionicons name={icon} size={20} color={icon === 'gift-outline' ? '#ffd700' : C.muted} />
            </TouchableOpacity>
          ))}
        </View>

        <View style={s.inputBar}>
          <TouchableOpacity
            style={[s.micBtn, isRecording && { borderColor: C.red }]}
            onPress={() => isRecording ? stopRecording(true) : startRecording()}
          >
            <Ionicons name={isRecording ? 'trash-outline' : 'mic-outline'} size={18} color={isRecording ? C.red : C.muted} />
          </TouchableOpacity>
          <View style={[s.inputWrap, isRecording && { borderColor: C.red }]}>
            {isRecording
              ? <Text style={s.recordText}>🔴 {Math.floor(recDur / 60)}:{(recDur % 60).toString().padStart(2, '0')} · tap ✓ to send</Text>
              : <TextInput
                  style={s.input}
                  placeholder="Message group…"
                  placeholderTextColor={C.muted2}
                  value={inputText}
                  onChangeText={setInputText}
                  onSubmitEditing={sendText}
                  multiline maxLength={2000}
                />}
          </View>
          <TouchableOpacity
            style={[s.sendBtn, !isRecording && (!inputText.trim() || sending) && { opacity: 0.4 }]}
            onPress={() => isRecording ? stopRecording() : sendText()} disabled={!isRecording && (!inputText.trim() || sending)}
          >
            {sending
              ? <ActivityIndicator size="small" color="#000" />
              : <Ionicons name={isRecording ? 'checkmark' : 'send'} size={16} color="#000" />}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>

      <Modal visible={showReact} transparent animationType="fade" onRequestClose={() => setShowReact(false)}>
        <TouchableOpacity style={s.reactOverlay} onPress={() => setShowReact(false)}>
          <View style={s.reactPicker}>
            {REACTIONS.map(r => (
              <TouchableOpacity key={r} onPress={() => handleReaction(r)}>
                <Text style={{ fontSize: 28 }}>{r}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {selectedMsg?.sender_id === user?.id && (
            <TouchableOpacity style={s.deleteBtn} onPress={() => { setShowReact(false); if (selectedMsg) deleteMsg(selectedMsg); }}>
              <Ionicons name="trash-outline" size={14} color={C.red} />
              <Text style={{ color: C.red, fontSize: 14, fontWeight: '600', marginLeft: 6 }}>Delete</Text>
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </Modal>

      <Modal visible={!!viewer} onRequestClose={() => setViewer(null)}>
        <View style={{ flex: 1, backgroundColor: '#000', justifyContent: 'center' }}>
          {viewer?.message_type === 'video'
            ? <Player uri={viewer.media_url!} />
            : <Image source={{ uri: viewer?.media_url }} style={{ width: '100%', height: '80%' }} resizeMode="contain" />}
          <TouchableOpacity onPress={() => setViewer(null)} style={{ position: 'absolute', top: 48, right: 20 }}>
            <Ionicons name="close" size={30} color="#fff" />
          </TouchableOpacity>
        </View>
      </Modal>

      <Modal visible={giftOpen} transparent animationType="slide" onRequestClose={() => setGiftOpen(false)}>
        <View style={{ flex: 1, justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#111', padding: 18, maxHeight: '60%', borderTopLeftRadius: 20, borderTopRightRadius: 20 }}>
            <Text style={{ color: '#fff', fontWeight: '700', marginBottom: 10 }}>
              {giftTo ? `Gift for ${giftTo.name}` : 'Who is the gift for?'}
            </Text>
            <FlatList
              key={giftTo ? 'gifts' : 'members'}
              numColumns={giftTo ? 4 : 1}
              data={(giftTo ? GIFT_PACKAGES : members) as any[]}
              keyExtractor={x => x.id}
              renderItem={({ item }) => (
                <TouchableOpacity style={{ flex: 1, padding: 10, alignItems: giftTo ? 'center' : 'flex-start' }}
                  onPress={() => giftTo ? sendGift(item) : setGiftTo(item)}>
                  <Text style={{ color: '#fff', fontSize: giftTo ? 26 : 16 }}>{giftTo ? item.icon : item.name}</Text>
                  {giftTo && <Text style={{ color: '#ffd700', fontSize: 11 }}>{item.coins}</Text>}
                </TouchableOpacity>
              )}
            />
            <TouchableOpacity onPress={() => setGiftOpen(false)} style={{ padding: 12, alignItems: 'center' }}>
              <Text style={{ color: '#888' }}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const ms = StyleSheet.create({
  row:      { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginVertical: 2 },
  rowMe:    { flexDirection: 'row-reverse' },
  av:       { width: 28, height: 28, marginBottom: 18 },
  avImg:    { width: 28, height: 28, borderRadius: 14 },
  col:      { maxWidth: '74%', gap: 2 },
  colMe:    { alignItems: 'flex-end' },
  senderName: { fontSize: 10.5, color: C.green, fontWeight: '700', marginBottom: 2, marginLeft: 4 },
  bubble:   { borderRadius: 18, paddingVertical: 10, paddingHorizontal: 14 },
  bubbleThem: { backgroundColor: C.card, borderWidth: 1, borderColor: C.border, borderBottomLeftRadius: 5 },
  bubbleMe:   { backgroundColor: C.green, borderBottomRightRadius: 5 },
  bubbleText: { fontSize: 14, lineHeight: 21, color: C.white },
  msgImg:   { width: 180, height: 200, borderRadius: 14 },
  uploadingOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center', justifyContent: 'center',
  },
  voiceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 160 },
  voiceBar: { flex: 1, height: 3, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 2 },
  voiceDur: { fontSize: 11, color: C.muted },
  reactRow:    { flexDirection: 'row', gap: 4, marginTop: 4, flexWrap: 'wrap' },
  reactRowMe:  { justifyContent: 'flex-end' },
  reactPill:   { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: C.card2, borderWidth: 1, borderColor: C.border, borderRadius: 20, paddingVertical: 2, paddingHorizontal: 6 },
  reactCount:  { fontSize: 10, color: C.white, fontWeight: '600' },
  time:     { fontSize: 10, color: C.muted2, marginLeft: 4 },
  timeMe:   { textAlign: 'right', marginRight: 4 },
});

const s = StyleSheet.create({
  safe:      { flex: 1, backgroundColor: C.black },
  header:    { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border },
  backBtn:   { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  groupAv:   { width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(0,230,118,0.1)', borderWidth: 1, borderColor: 'rgba(0,230,118,0.3)', alignItems: 'center', justifyContent: 'center' },
  groupName: { fontSize: 15, fontWeight: '700', color: C.white },
  memberCount: { fontSize: 11, color: C.muted, marginTop: 1 },
  infoBtn:   { padding: 8 },
  attachRow: { flexDirection: 'row', paddingHorizontal: 14, paddingVertical: 6, borderTopWidth: 1, borderTopColor: C.border, gap: 10 },
  attachBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.card, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center' },
  inputBar:  { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingBottom: Platform.OS === 'ios' ? 8 : 14, paddingTop: 6, borderTopWidth: 1, borderTopColor: C.border },
  micBtn:    { width: 40, height: 40, borderRadius: 20, backgroundColor: C.card, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center' },
  inputWrap: { flex: 1, backgroundColor: C.card, borderWidth: 1.5, borderColor: C.border, borderRadius: 22, paddingHorizontal: 12 },
  input:     { color: C.white, fontSize: 14, paddingVertical: 10, maxHeight: 100 },
  recordText:{ color: C.red, fontSize: 13, paddingVertical: 10 },
  sendBtn:   { width: 44, height: 44, borderRadius: 22, backgroundColor: C.green, alignItems: 'center', justifyContent: 'center' },
  reactOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  reactPicker:  { flexDirection: 'row', backgroundColor: C.card2, borderWidth: 1, borderColor: C.border, borderRadius: 28, paddingVertical: 10, paddingHorizontal: 14, gap: 12 },
  deleteBtn:    { flexDirection: 'row', alignItems: 'center', marginTop: 12, backgroundColor: C.card2, borderWidth: 1, borderColor: C.border, borderRadius: 20, paddingVertical: 10, paddingHorizontal: 20 },
}); 
