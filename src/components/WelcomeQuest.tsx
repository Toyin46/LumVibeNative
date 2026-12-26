// src/components/WelcomeQuest.tsx
// Honest onboarding: a 3-step welcome quest for new people, plus a "question of the day".
// No coins, no fake accounts. Everything shown here is real data.
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, Modal, Image, Share, ScrollView } from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { supabase } from '../config/supabase';

const G = '#00ff88';
const post_link = (id: string) => `https://lively-sun-4c51.lumvibe86.workers.dev/p/${id}`;

export default function WelcomeQuest({ top }: { top: number }) {
  const navigation = useNavigation<any>();
  const [p, setP] = useState<any>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [following, setFollowing] = useState<string[]>([]);

  const load = useCallback(async () => {
    const { data } = await supabase.rpc('welcome_progress');
    if (data) setP(data);
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  useEffect(() => { setFollowing([]); }, [open]);

  if (!p || hidden) return null;
  const isNew = p.age_days < 14;
  const steps = [p.posts >= 1, p.follows >= 3, p.comments >= 1];
  const done = steps.filter(Boolean).length;
  const questEnded = !isNew || done === 3;
  if (questEnded && !p.question) return null;

  const follow = async (id: string) => {
    const { data: me } = await supabase.auth.getUser();
    if (!me.user) return;
    setFollowing(f => [...f, id]);
    const { error } = await supabase.from('follows').insert({ follower_id: me.user.id, following_id: id });
    if (error && error.code !== '23505') setFollowing(f => f.filter(x => x !== id));
    load();
  };

  const goCreate = () => { setOpen(false); navigation.navigate('Create', { prefillCaption: p.question || '' }); };
  const invite = () => Share.share({
    message: p.first_post
      ? `I just posted my first video on LumVibe! Watch it here:\n${post_link(p.first_post)}`
      : 'Come join me on LumVibe!',
  });

  const row = (ok: boolean, text: string) => (
    <Text style={{ color: ok ? G : '#fff', fontSize: 15 }}>{ok ? '✅' : '⬜'} {text}</Text>
  );

  return (
    <>
      <TouchableOpacity onPress={() => setOpen(true)} activeOpacity={0.85}
        style={{ position: 'absolute', top, left: 12, zIndex: 50, backgroundColor: 'rgba(0,0,0,0.65)', borderColor: G, borderWidth: 1, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 5 }}>
        <Text style={{ color: G, fontWeight: '700', fontSize: 12 }}>
          {questEnded ? '💬 Question of the day' : `🎯 Welcome quest ${done}/3`}
        </Text>
      </TouchableOpacity>

      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <ScrollView style={{ maxHeight: '80%', backgroundColor: '#111', borderTopLeftRadius: 22, borderTopRightRadius: 22 }} contentContainerStyle={{ padding: 20, gap: 14 }}>
            {!!p.question && (
              <View style={{ backgroundColor: '#1a1a1a', borderRadius: 14, padding: 14, gap: 8 }}>
                <Text style={{ color: G, fontWeight: '700' }}>💬 QUESTION OF THE DAY</Text>
                <Text style={{ color: '#fff', fontSize: 17 }}>{p.question}</Text>
                <TouchableOpacity onPress={goCreate}><Text style={{ color: G, fontWeight: '700' }}>Answer with a video →</Text></TouchableOpacity>
              </View>
            )}

            {isNew && (
              <>
                <Text style={{ color: G, fontWeight: '700' }}>🎯 WELCOME QUEST · {done}/3</Text>
                {row(steps[0], 'Post your first vibe (a 10-second clip is enough)')}
                {!steps[0] && <TouchableOpacity onPress={goCreate}><Text style={{ color: G, fontWeight: '700' }}>Open camera →</Text></TouchableOpacity>}
                {steps[0] && !!p.first_post && (
                  <TouchableOpacity onPress={invite}><Text style={{ color: G, fontWeight: '700' }}>Share your first post with friends →</Text></TouchableOpacity>
                )}

                {row(steps[1], `Follow 3 creators (${Math.min(p.follows, 3)}/3)`)}
                {!steps[1] && p.suggested.map((u: any) => (
                  <View key={u.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    {u.avatar ? <Image source={{ uri: u.avatar }} style={{ width: 36, height: 36, borderRadius: 18 }} /> : <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#222' }} />}
                    <Text style={{ color: '#fff', flex: 1 }} numberOfLines={1}>{u.name}</Text>
                    <TouchableOpacity disabled={following.includes(u.id)} onPress={() => follow(u.id)}>
                      <Text style={{ color: G, fontWeight: '700' }}>{following.includes(u.id) ? 'Following' : '+ Follow'}</Text>
                    </TouchableOpacity>
                  </View>
                ))}

                {row(steps[2], 'Say hi: comment on any video')}
                {!steps[2] && <TouchableOpacity onPress={() => setOpen(false)}><Text style={{ color: G, fontWeight: '700' }}>Back to videos, then tap 💬 →</Text></TouchableOpacity>}
              </>
            )}
            <TouchableOpacity onPress={() => { setOpen(false); setHidden(true); }}><Text style={{ color: '#777' }}>Hide for now</Text></TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}
