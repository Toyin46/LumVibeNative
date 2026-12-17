// src/chat/circle/CircleMore.tsx — Premiere Night, Time Capsule, Streaks, Inner Circle.
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, Modal, Image, Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ScreenCapture from 'expo-screen-capture';
import { useVideoPlayer, VideoView } from 'expo-video';
import { supabase } from '../../config/supabase';
import { uploadToCloudinary } from '../group/shared';

const white = { color: '#fff', fontSize: 15 } as const;
const green = { color: '#00ff88', fontWeight: '700' } as const;
const card = { backgroundColor: '#111', borderRadius: 14, padding: 14, gap: 8 } as const;
const NAMES = { premiere: '🎬 PREMIERE NIGHT', capsule: '⏳ TIME CAPSULE', inner: '💎 INNER CIRCLE' } as const;

// Everyone starts at the same point in the video; reactions are live and not stored.
function Premiere({ item }: { item: any }) {
  const player = useVideoPlayer(item.body, p => {
    p.currentTime = Math.max(0, (Date.now() - new Date(item.open_at).getTime()) / 1000); p.play();
  });
  const [last, setLast] = useState('');
  const channel = useRef<any>(null);
  useEffect(() => {
    channel.current = supabase.channel(`premiere-${item.id}`, { config: { broadcast: { self: true } } })
      .on('broadcast', { event: 'react' }, ({ payload }) => setLast(l => (payload.e + l).slice(0, 24))).subscribe();
    return () => { supabase.removeChannel(channel.current); };
  }, [item.id]);
  return (
    <>
      <VideoView player={player} style={{ width: '100%', height: '70%' }} contentFit="contain" />
      <Text style={{ fontSize: 22, textAlign: 'center', minHeight: 30 }}>{last}</Text>
      <View style={{ flexDirection: 'row', justifyContent: 'space-around' }}>
        {['🔥', '😂', '😍', '👏'].map(e => (
          <TouchableOpacity key={e} onPress={() => channel.current?.send({ type: 'broadcast', event: 'react', payload: { e } })}>
            <Text style={{ fontSize: 32 }}>{e}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </>
  );
}

function Video({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, p => { p.play(); });
  return <VideoView player={player} style={{ width: '100%', height: '80%' }} contentFit="contain" />;
}

export default function CircleMore({ circleId, owner }: { circleId: string; owner: boolean }) {
  const [data, setData] = useState<any>(null);
  const [type, setType] = useState<'premiere' | 'capsule' | 'inner'>('premiere');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [delay, setDelay] = useState('');
  const [price, setPrice] = useState('');
  const [viewing, setViewing] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const r = await supabase.rpc('circle_more', { p_circle: circleId });
    if (r.error) Alert.alert('Could not load', r.error.message); else setData(r.data);
    return r.data;
  };
  useEffect(() => { load(); }, [circleId]);

  const post = async (withMedia: boolean) => {
    const wait = type === 'inner' ? 0 : Number(delay);
    if (!title.trim() || (type !== 'inner' && !(wait > 0)) || (!withMedia && !text.trim())) { Alert.alert('Fill in every box'); return; }
    let media = 'text', body = text.trim();
    setBusy(true);
    if (withMedia) {
      const r = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: type === 'premiere' ? ImagePicker.MediaTypeOptions.Videos : ImagePicker.MediaTypeOptions.All, quality: 0.5 });
      if (r.canceled) { setBusy(false); return; }
      media = r.assets[0].type === 'video' ? 'video' : 'image';
      body = (await uploadToCloudinary(r.assets[0].uri, media as 'image' | 'video')) || '';
    }
    // premiere delay is in minutes, capsule delay in days
    const open_at = new Date(Date.now() + wait * (type === 'premiere' ? 60000 : 86400000)).toISOString();
    const error = !body ? { message: 'Upload failed.' }
      : (await supabase.from('circle_events').insert({ circle_id: circleId, type, media, body, title: title.trim(), open_at })).error;
    setBusy(false);
    if (error) { Alert.alert('Not posted', error.message); return; }
    setTitle(''); setText(''); setDelay(''); load();
  };

  const savePrice = async () => {
    const { error } = await supabase.from('circle_inner').upsert({ circle_id: circleId, price: Math.floor(Number(price)) });
    if (error) Alert.alert('Price must be 1 to 5000 coins'); else { setPrice(''); load(); }
  };

  const join = () => Alert.alert('Join Inner Circle', `${data.price} coins for 30 days. It does not renew by itself.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Pay', onPress: async () => {
      const { error } = await supabase.rpc('join_inner', { p_circle: circleId, p_price: data.price });
      if (error) Alert.alert('Not joined', error.message);
      load();
    } },
  ]);

  const openItem = async (e: any) => {
    const fresh = await load(); // so a just-opened post has its content
    e = fresh?.events.find((x: any) => x.id === e.id) || e;
    if (!e.body) return;
    try { await ScreenCapture.preventScreenCaptureAsync('circle'); } catch { return; }
    setViewing(e);
  };
  const close = () => { setViewing(null); ScreenCapture.allowScreenCaptureAsync('circle'); };

  if (!data) return null;
  const input = (value: string, set: (v: string) => void, hint: string, numeric = false) => (
    <TextInput value={value} onChangeText={set} placeholder={hint} placeholderTextColor="#777" style={white} keyboardType={numeric ? 'number-pad' : 'default'} />
  );

  return (
    <View style={{ gap: 12 }}>
      {!owner && <Text style={white}>🔥 {data.streak}-day streak {data.streak >= 30 ? '🥇' : data.streak >= 7 ? '🥈 capsules open a day early' : data.streak >= 3 ? '🥉' : ''}</Text>}
      {owner && (
        <View style={card}>
          <View style={{ flexDirection: 'row', gap: 14 }}>
            {(['premiere', 'capsule', 'inner'] as const).map(t => (
              <TouchableOpacity key={t} onPress={() => setType(t)}><Text style={type === t ? green : white}>{t}</Text></TouchableOpacity>
            ))}
          </View>
          {input(title, setTitle, 'Title')}
          {type !== 'inner' && input(delay, setDelay, type === 'premiere' ? 'Starts in how many minutes?' : 'Opens in how many days?', true)}
          {type !== 'premiere' && input(text, setText, 'Text (or pick media)')}
          {busy ? <Text style={white}>Uploading…</Text> : <>
            {type !== 'premiere' && <TouchableOpacity onPress={() => post(false)}><Text style={green}>Post text</Text></TouchableOpacity>}
            <TouchableOpacity onPress={() => post(true)}><Text style={green}>Pick {type === 'premiere' ? 'video' : 'media'} and post</Text></TouchableOpacity>
          </>}
          {input(price, setPrice, `Inner Circle price in coins (now: ${data.price ?? 'not set'})`, true)}
          <TouchableOpacity onPress={savePrice}><Text style={green}>Save price</Text></TouchableOpacity>
        </View>
      )}
      {!owner && !data.paid && !!data.price && <TouchableOpacity onPress={join} style={card}><Text style={green}>💎 Join Inner Circle · {data.price} coins / 30 days</Text></TouchableOpacity>}
      {(['premiere', 'capsule', 'inner'] as const).map(t => (
        <View key={t} style={{ gap: 8 }}>
          <Text style={green}>{NAMES[t]}</Text>
          {data.events.filter((e: any) => e.type === t).map((e: any) => (
            <TouchableOpacity key={e.id} style={card} onPress={() => openItem(e)}>
              <Text style={white}>{e.title}</Text>
              <Text style={{ color: '#888' }}>{e.body ? 'Tap to open' : t === 'inner' ? '🔒 Members only' : `🔒 ${new Date(e.open_at).toLocaleString()}`}</Text>
            </TouchableOpacity>
          ))}
        </View>
      ))}
      <Modal visible={!!viewing} onRequestClose={close}>
        <View style={{ flex: 1, backgroundColor: '#000', justifyContent: 'center', padding: 16 }}>
          {viewing?.media === 'text' && <Text style={[white, { fontSize: 20 }]}>{viewing.body}</Text>}
          {viewing?.media === 'image' && <Image source={{ uri: viewing.body }} style={{ width: '100%', height: '80%' }} resizeMode="contain" />}
          {viewing?.media === 'video' && (viewing.type === 'premiere' ? <Premiere item={viewing} /> : <Video uri={viewing.body} />)}
          <TouchableOpacity onPress={close} style={{ position: 'absolute', top: 48, right: 20 }}><Text style={{ color: '#fff', fontSize: 28 }}>✕</Text></TouchableOpacity>
        </View>
      </Modal>
    </View>
  );
}
