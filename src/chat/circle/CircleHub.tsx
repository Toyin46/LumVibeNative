// src/chat/circle/CircleHub.tsx — view limits, Unlock Together, Ask Me by Voice.
import React, { useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, Modal, ScrollView, Image, Alert, Linking } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useAudioRecorder, AudioModule, createAudioPlayer } from 'expo-audio';
import { supabase } from '../../config/supabase';
import { uploadToCloudinary, VOICE_PRESET } from '../group/shared';
import CircleMore from './CircleMore';
import { LimitedButton, LimitedBubble } from '../group/LimitedMedia';

const white = { color: '#fff', fontSize: 15 } as const;
const green = { color: '#00ff88', fontWeight: '700' } as const;
const card = { backgroundColor: '#111', borderRadius: 14, padding: 14, gap: 8 } as const;
let sound: any = null;
const play = async (uri: string) => {
  await AudioModule.setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
  sound?.remove(); sound = createAudioPlayer({ uri }); sound.play();
};

export default function CircleHub({ circleId }: { circleId: string }) {
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState(false);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [drops, setDrops] = useState<any[]>([]);
  const [questions, setQuestions] = useState<any[]>([]);
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('10');
  const [recFor, setRecFor] = useState<string | null>(null);   // 'ask' or a question id
  const [busy, setBusy] = useState(false);
  const recorder = useAudioRecorder(VOICE_PRESET);

  const load = async () => {
    const [{ data: me }, c, s, d, q] = await Promise.all([
      supabase.auth.getUser(),
      supabase.from('circles').select('owner_id').eq('id', circleId).single(),
      supabase.rpc('circle_limited', { p_circle: circleId }),
      supabase.rpc('list_drops', { p_circle: circleId }),
      supabase.from('circle_questions').select('*').eq('circle_id', circleId).order('created_at', { ascending: false }).limit(30),
    ]);
    setOwner(c.data?.owner_id === me.user?.id);
    setSecrets(s.data || []); setDrops(d.data || []); setQuestions(q.data || []);
  };
  const done = (error: any) => { if (error) Alert.alert('Not done', error.message); load(); };

  const createDrop = async () => {
    if (!title.trim() || !(Number(goal) > 0)) { Alert.alert('Add a title and a goal'); return; }
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.All, quality: 0.5 });
    if (r.canceled) return;
    setBusy(true);
    const kind = r.assets[0].type === 'video' ? 'video' : 'image';
    const url = await uploadToCloudinary(r.assets[0].uri, kind);
    const { error } = url
      ? await supabase.from('circle_drops').insert({ circle_id: circleId, title: title.trim(), goal: Math.floor(Number(goal)), kind, url })
      : { error: { message: 'Upload failed.' } };
    setBusy(false); setTitle(''); done(error);
  };

  const record = async (target: string) => {
    if (recFor) {
      await recorder.stop(); const forId = recFor; setRecFor(null);
      setBusy(true);
      const url = recorder.uri ? await uploadToCloudinary(recorder.uri, 'voice') : null;
      const { error } = !url ? { error: { message: 'Upload failed.' } }
        : forId === 'ask' ? await supabase.from('circle_questions').insert({ circle_id: circleId, question_url: url })
        : await supabase.from('circle_questions').update({ answer_url: url }).eq('id', forId);
      setBusy(false); done(error);
      return;
    }
    if (!(await AudioModule.requestRecordingPermissionsAsync()).granted) return;
    await AudioModule.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync(); recorder.record(); setRecFor(target);
  };

  const close = async () => {
    if (recFor) { await recorder.stop(); setRecFor(null); }
    sound?.remove(); sound = null; setOpen(false);
  };

  return (
    <>
      <TouchableOpacity onPress={() => { setOpen(true); load(); }} style={{ padding: 10, alignItems: 'center' }}>
        <Text style={green}>✨ Circle extras</Text>
      </TouchableOpacity>
      <Modal visible={open} animationType="slide" onRequestClose={close}>
        <ScrollView style={{ backgroundColor: '#000' }} contentContainerStyle={{ padding: 16, paddingTop: 50, gap: 12 }}>
          <TouchableOpacity onPress={close}><Text style={green}>‹ Back</Text></TouchableOpacity>
          {busy && <Text style={white}>Uploading…</Text>}

          <Text style={green}>VIEW-LIMITED POSTS</Text>
          {owner && <View style={{ flexDirection: 'row', alignItems: 'center' }}><LimitedButton scope="circle" targetId={circleId} /><Text style={white}>New secret post (then tap Refresh)</Text></View>}
          <TouchableOpacity onPress={load}><Text style={{ color: '#888' }}>Refresh</Text></TouchableOpacity>
          {secrets.map(x => <LimitedBubble key={x.secret_id} message={x} isMe={owner} />)}

          <Text style={green}>UNLOCK TOGETHER</Text>
          {owner && <View style={card}>
            <TextInput value={title} onChangeText={setTitle} placeholder="Title" placeholderTextColor="#777" style={white} />
            <TextInput value={goal} onChangeText={setGoal} keyboardType="number-pad" placeholder="Followers needed" placeholderTextColor="#777" style={white} />
            <TouchableOpacity onPress={createDrop} disabled={busy}><Text style={green}>Pick photo or video and post</Text></TouchableOpacity>
          </View>}
          {drops.map(d => (
            <View key={d.id} style={card}>
              <Text style={white}>{d.title} · {Math.min(d.taps, d.goal)}/{d.goal}</Text>
              {!d.url ? (
                <TouchableOpacity disabled={d.tapped} onPress={async () => done((await supabase.rpc('tap_drop', { p_drop: d.id })).error)}>
                  <Text style={green}>{d.tapped ? '🔒 You joined. Waiting for others' : '🔒 Help unlock'}</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity disabled={d.kind !== 'video'} onPress={() => Linking.openURL(d.url)}>
                  <Image source={{ uri: d.kind === 'video' ? d.url.replace(/\.\w+$/, '.jpg') : d.url }} style={{ height: 220, borderRadius: 10 }} />
                  {d.kind === 'video' && <Text style={green}>▶ Play video</Text>}
                </TouchableOpacity>
              )}
            </View>
          ))}

          <Text style={green}>ASK ME BY VOICE</Text>
          {!owner && <TouchableOpacity onPress={() => record('ask')} disabled={busy}><Text style={white}>{recFor === 'ask' ? '■ Stop and send' : '🎙 Record a question'}</Text></TouchableOpacity>}
          {questions.map(q => (
            <View key={q.id} style={card}>
              <TouchableOpacity onPress={() => play(q.question_url)}><Text style={white}>▶ Question</Text></TouchableOpacity>
              {q.answer_url
                ? <TouchableOpacity onPress={() => play(q.answer_url)}><Text style={green}>▶ Answer</Text></TouchableOpacity>
                : owner
                  ? <TouchableOpacity onPress={() => record(q.id)} disabled={busy}><Text style={green}>{recFor === q.id ? '■ Stop and publish' : '🎙 Answer'}</Text></TouchableOpacity>
                  : <Text style={{ color: '#888' }}>Waiting for an answer</Text>}
            </View>
          ))}
          <CircleMore circleId={circleId} owner={owner} />
        </ScrollView>
      </Modal>
    </>
  );
}
