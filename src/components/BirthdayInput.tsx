// src/components/BirthdayInput.tsx — day / month / year boxes + validation. No extra packages needed.
import React from 'react';
import { View, Text, TextInput } from 'react-native';

export type BDay = { d: string; m: string; y: string };
export const emptyBDay: BDay = { d: '', m: '', y: '' };
export const isBDayEmpty = (b: BDay) => !b.d && !b.m && !b.y;

// Returns an error message, or null when the birthday is a real date and the person is at least 13.
export function birthdayError(b: BDay): string | null {
  const d = Number(b.d), m = Number(b.m), y = Number(b.y);
  if (!b.d || !b.m || b.y.length !== 4) return 'Please fill in day, month and a 4-digit year.';
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return 'That is not a real date.';
  const min = new Date(); min.setFullYear(min.getFullYear() - 13);
  if (y < 1920 || dt > min) return 'You must be at least 13 years old to use LumVibe.';
  return null;
}

const box = { backgroundColor: '#111', borderRadius: 12, borderWidth: 1, borderColor: '#222', color: '#fff', fontSize: 16, paddingVertical: 14, textAlign: 'center' } as const;

export default function BirthdayInput({ value, onChange }: { value: BDay; onChange: (b: BDay) => void }) {
  const digits = (t: string, max: number) => t.replace(/\D/g, '').slice(0, max);
  return (
    <View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <TextInput style={[box, { flex: 1 }]} placeholder="DD" placeholderTextColor="#666" keyboardType="number-pad" value={value.d} onChangeText={t => onChange({ ...value, d: digits(t, 2) })} />
        <TextInput style={[box, { flex: 1 }]} placeholder="MM" placeholderTextColor="#666" keyboardType="number-pad" value={value.m} onChangeText={t => onChange({ ...value, m: digits(t, 2) })} />
        <TextInput style={[box, { flex: 1.6 }]} placeholder="YYYY" placeholderTextColor="#666" keyboardType="number-pad" value={value.y} onChangeText={t => onChange({ ...value, y: digits(t, 4) })} />
      </View>
      <Text style={{ color: '#777', fontSize: 12, marginTop: 6 }}>🔒 Private. Only used to send you birthday wishes. Never shown to anyone.</Text>
    </View>
  );
}
