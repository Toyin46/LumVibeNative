// src/components/BirthdayPrompt.tsx — asks people who have not added a birthday yet.
// Shows at most 3 times, 3 days apart (the database decides), and is always skippable.
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, Modal, Alert } from 'react-native';
import { supabase } from '../config/supabase';
import BirthdayInput, { BDay, emptyBDay, birthdayError } from './BirthdayInput';

export default function BirthdayPrompt() {
  const [open, setOpen] = useState(false);
  const [b, setB] = useState<BDay>(emptyBDay);
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) return; asked.current = true;
    const t = setTimeout(async () => {                       // let the feed appear first
      const { data } = await supabase.rpc('birthday_prompt_due');
      if (data === true) setOpen(true);
    }, 4000);
    return () => clearTimeout(t);
  }, []);

  const save = async () => {
    const err = birthdayError(b);
    if (err) { Alert.alert('Check your birthday', err); return; }
    setBusy(true);
    const { error } = await supabase.rpc('set_my_birthday', { p_day: Number(b.d), p_month: Number(b.m), p_year: Number(b.y) });
    setBusy(false);
    if (error) { Alert.alert('Could not save', error.message); return; }
    setOpen(false);
    Alert.alert('Thank you! 🎂', 'We will send you something special on your birthday.');
  };

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.7)' }}>
        <View style={{ backgroundColor: '#151515', borderRadius: 20, padding: 22, gap: 14 }}>
          <Text style={{ fontSize: 34, textAlign: 'center' }}>🎂</Text>
          <Text style={{ color: '#fff', fontSize: 19, fontWeight: '800', textAlign: 'center' }}>When is your birthday?</Text>
          <Text style={{ color: '#bbb', textAlign: 'center', lineHeight: 20 }}>Tell us and we will celebrate you with a special surprise on your day.</Text>
          <BirthdayInput value={b} onChange={setB} />
          <TouchableOpacity onPress={save} disabled={busy} style={{ backgroundColor: '#00ff88', borderRadius: 999, paddingVertical: 14, alignItems: 'center', opacity: busy ? 0.6 : 1 }}>
            <Text style={{ color: '#000', fontWeight: '800' }}>{busy ? 'Saving…' : 'Save my birthday'}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setOpen(false)}><Text style={{ color: '#777', textAlign: 'center' }}>Not now</Text></TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}
