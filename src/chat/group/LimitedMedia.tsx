// src/chat/group/LimitedMedia.tsx — view once / twice / three times (chat and group).
// The content never travels with the message; open_limited() hands it out and counts.
import React, { useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, Modal, Image, Alert, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ScreenCapture from 'expo-screen-capture';
import * as ImagePicker from 'expo-image-picker';
import { useAudioRecorder, AudioModule, createAudioPlayer } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { supabase } from '../../config/supabase';
import { uploadToCloudinary, VOICE_PRESET } from './shared';

const sheet = { backgroundColor: '#111', padding: 20, gap: 14 } as const;
const white = { color: '#fff', fontSize: 16 } as const;

function Video({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, p => { p.play(); });
  return <VideoView player={player} style={{ width: '100%', height: '80%' }} contentFit="contain" />;
}

export function LimitedButton({ scope, targetId }: { scope: 'chat' | 'group' | 'circle'; targetId: string }) {
  const [open, setOpen] = useState(false);
  const [max, setMax] = useState(1);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useAudioRecorder(VOICE_PRESET);

  const send = async (kind: 'text' | 'image' | 'video' | 'audio', value: string) => {
    setBusy(true);
    const body = kind === 'text' ? value : await uploadToCloudinary(value, kind === 'audio' ? 'voice' : kind);
    const { error } = body
      ? await supabase.rpc('send_limited', { p_scope: scope, p_target: targetId, p_kind: kind, p_body: body, p_max: max })
      : { error: { message: 'Upload failed.' } };
    setBusy(false);
    if (error) { Alert.alert('Not sent', error.message); return; }
    setText(''); setOpen(false);
  };

  const pick = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.All, quality: 0.5, videoMaxDuration: 60 });
    if (!r.canceled) send(r.assets[0].type === 'video' ? 'video' : 'image', r.assets[0].uri);
  };

  const record = async () => {
    if (recording) {
      await recorder.stop(); setRecording(false);
      if (recorder.uri) send('audio', recorder.uri);
      return;
    }
    if (!(await AudioModule.requestRecordingPermissionsAsync()).granted) return;
    await AudioModule.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record(); setRecording(true);
  };

  const close = async () => {
    if (recording) { await recorder.stop(); setRecording(false); }
    setOpen(false);
  };

  return (
    <>
      <TouchableOpacity onPress={() => setOpen(true)} style={{ padding: 8 }}>
        <Ionicons name="eye-off-outline" size={20} color="#00ff88" />
      </TouchableOpacity>
      <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
        <View style={{ flex: 1, justifyContent: 'flex-end' }}>
          <View style={sheet}>
            <View style={{ flexDirection: 'row', gap: 20 }}>
              {[1, 2, 3].map(n => (
                <TouchableOpacity key={n} onPress={() => setMax(n)}>
                  <Text style={[white, max === n && { color: '#00ff88', fontWeight: '700' }]}>{['Once', 'Twice', '3 times'][n - 1]}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput value={text} onChangeText={setText} placeholder="Secret message…" placeholderTextColor="#777" multiline style={white} />
            {busy ? <ActivityIndicator color="#00ff88" /> : <>
              {!!text.trim() && <TouchableOpacity onPress={() => send('text', text.trim())}><Text style={white}>Send text</Text></TouchableOpacity>}
              <TouchableOpacity onPress={pick}><Text style={white}>Send photo or video</Text></TouchableOpacity>
              <TouchableOpacity onPress={record}><Text style={white}>{recording ? '■ Stop and send audio' : 'Record audio'}</Text></TouchableOpacity>
            </>}
            <TouchableOpacity onPress={close}><Text style={{ color: '#888' }}>Cancel</Text></TouchableOpacity>
          </View>
        </View>
      </Modal>
    </>
  );
}

export function LimitedBubble({ message, isMe }: { message: any; isMe: boolean }) {
  const [item, setItem] = useState<{ kind: string; body: string; left: number } | null>(null);
  const [status, setStatus] = useState('');
  const [player, setPlayer] = useState<any>(null);

  const open = async () => {
    if (isMe) return;
    // Block screenshots and recording BEFORE the content is fetched. If that fails, don't open.
    try { await ScreenCapture.preventScreenCaptureAsync('limited'); }
    catch { setStatus('This device cannot protect this message.'); return; }
    const { data, error } = await supabase.rpc('open_limited', { p_id: message.secret_id });
    if (error) { ScreenCapture.allowScreenCaptureAsync('limited'); setStatus(error.message); return; }
    setItem(data);
    setStatus(data.left ? `${data.left} view(s) left` : 'Opened');
    if (data.kind === 'audio') {
      await AudioModule.setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      const p = createAudioPlayer({ uri: data.body }); p.play(); setPlayer(p);
    }
  };
  const close = () => { player?.remove(); setPlayer(null); setItem(null); ScreenCapture.allowScreenCaptureAsync('limited'); };

  return (
    <View style={{ alignSelf: isMe ? 'flex-end' : 'flex-start', backgroundColor: '#14241c', borderRadius: 16, padding: 12, marginVertical: 3 }}>
      <TouchableOpacity onPress={open}>
        <Text style={white}>{message.content}</Text>
        {!!status && <Text style={{ color: '#888', fontSize: 11 }}>{status}</Text>}
      </TouchableOpacity>
      <Modal visible={!!item} onRequestClose={close}>
        <View style={{ flex: 1, backgroundColor: '#000', justifyContent: 'center', padding: 20 }}>
          {item?.kind === 'text' && <Text style={[white, { fontSize: 22 }]}>{item.body}</Text>}
          {item?.kind === 'image' && <Image source={{ uri: item.body }} style={{ width: '100%', height: '80%' }} resizeMode="contain" />}
          {item?.kind === 'video' && <Video uri={item.body} />}
          {item?.kind === 'audio' && <Text style={[white, { textAlign: 'center' }]}>🎧 Playing…</Text>}
          <TouchableOpacity onPress={close} style={{ position: 'absolute', top: 48, right: 20 }}>
            <Ionicons name="close" size={30} color="#fff" />
          </TouchableOpacity>
        </View>
      </Modal>
    </View>
  );
}
