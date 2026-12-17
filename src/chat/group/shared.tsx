// src/chat/group/shared.tsx — copied from the one-to-one chat so both look and behave the same.
import React from 'react';
import { View, StyleSheet, Dimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { RecordingPresets } from 'expo-audio';

export const VOICE_PRESET = { ...RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, sampleRate: 22050, bitRate: 32000 };
export const CLOUD_NAME    = process.env.EXPO_PUBLIC_CLOUDINARY_CLOUD_NAME    || 'dvllxm0wg';
export const UPLOAD_PRESET = process.env.EXPO_PUBLIC_CLOUDINARY_UPLOAD_PRESET || 'Kinsta_unsigned';
export const GIFT_PACKAGES = [
  { id: 'spark',        name: 'Spark',        icon: '✨', coins: 1,   color: '#ffdd55' },
  { id: 'heart',        name: 'Heart',        icon: '❤️', coins: 3,   color: '#ff4757' },
  { id: 'smile',        name: 'Smile',        icon: '😊', coins: 5,   color: '#ffd93d' },
  { id: 'rose',         name: 'Rose',         icon: '🌹', coins: 10,  color: '#ff69b4' },
  { id: 'candy',        name: 'Candy',        icon: '🍬', coins: 15,  color: '#ff85c8' },
  { id: 'balloon',      name: 'Balloon',      icon: '🎈', coins: 20,  color: '#ff6b6b' },
  { id: 'star',         name: 'Star',         icon: '⭐', coins: 25,  color: '#ffd700' },
  { id: 'cupcake',      name: 'Cupcake',      icon: '🧁', coins: 30,  color: '#ffb6c1' },
  { id: 'bouquet',      name: 'Bouquet',      icon: '💐', coins: 40,  color: '#ff8fab' },
  { id: 'ice_cream',    name: 'Ice Cream',    icon: '🍦', coins: 50,  color: '#00bfff' },
  { id: 'gift_box',     name: 'Gift Box',     icon: '🎁', coins: 60,  color: '#ff4d6d' },
  { id: 'sparkler',     name: 'Sparkler',     icon: '🎇', coins: 70,  color: '#ffe066' },
  { id: 'diamond_ring', name: 'Diamond Ring', icon: '💍', coins: 80,  color: '#00e5ff' },
  { id: 'love_letter',  name: 'Love Letter',  icon: '💌', coins: 100, color: '#ff4d8f' },
  { id: 'crown',        name: 'Crown',        icon: '👑', coins: 150, color: '#ffd700' },
  { id: 'fireworks',    name: 'Fireworks',    icon: '🎆', coins: 200, color: '#ff6347' },
  { id: 'rocket',       name: 'Rocket',       icon: '🚀', coins: 250, color: '#00ff88' },
  { id: 'unicorn',      name: 'Unicorn',      icon: '🦄', coins: 300, color: '#c77dff' },
  { id: 'castle',       name: 'Castle',       icon: '🏰', coins: 400, color: '#9d4edd' },
  { id: 'trophy',       name: 'Trophy',       icon: '🏆', coins: 500, color: '#cd7f32' },
];
export function uploadToCloudinary(fileUri: string, type: 'voice' | 'image' | 'video', onProgress?: (pct: number) => void, handle?: { abort?: () => void }): Promise<string | null> {
  return new Promise(resolve => {
    try {
      const ext      = type === 'voice' ? 'm4a' : type === 'video' ? 'mp4' : 'jpg';
      const mime     = type === 'voice' ? 'audio/m4a' : type === 'video' ? 'video/mp4' : 'image/jpeg';
      const resType  = type === 'image' ? 'image' : 'video';
      const formData = new FormData();
      formData.append('file', { uri: fileUri, type: mime, name: `${type}_${Date.now()}.${ext}` } as any);
      formData.append('upload_preset', UPLOAD_PRESET);
      formData.append('folder', `lumvibe_chat/${type}s`);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/${resType}/upload`);
      xhr.timeout = type === 'video' ? 180000 : 90000;
      xhr.upload.onprogress = (e: any) => {
        if (onProgress && e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => {
        try {
          if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText).secure_url || null);
          else { console.warn('Cloudinary upload failed', xhr.status, (xhr.responseText || '').slice(0, 200)); resolve(null); }
        } catch { resolve(null); }
      };
      xhr.onerror   = () => { console.warn('Cloudinary upload network error'); resolve(null); };
      xhr.onabort   = () => resolve(null);
      if (handle) handle.abort = () => { try { xhr.abort(); } catch (_) {} };
      xhr.ontimeout = () => { console.warn('Cloudinary upload timed out'); resolve(null); };
      xhr.send(formData);
    } catch (error) { console.error('uploadToCloudinary error:', error); resolve(null); }
  });
}
export function videoPosterUrl(url?: string): string | undefined {
  if (!url || !url.includes('res.cloudinary.com') || !url.includes('/video/upload/')) return undefined;
  return url.replace('/video/upload/', '/video/upload/so_0,w_360,q_auto:low/').replace(/\.[a-z0-9]+(\?.*)?$/i, '.jpg');
}
export function lowDataImageUrl(url?: string): string | undefined {
  if (!url || !url.includes('res.cloudinary.com') || !url.includes('/image/upload/')) return url;
  if (/\/image\/upload\/[^/]*(w_|q_)/.test(url)) return url;
  return url.replace('/image/upload/', '/image/upload/w_320,q_auto:low,f_auto/');
}
export const DOODLES = [
  'chatbubble-outline', 'heart-outline', 'musical-notes-outline', 'gift-outline', 'star-outline',
  'videocam-outline', 'camera-outline', 'flash-outline', 'leaf-outline', 'call-outline',
  'happy-outline', 'flame-outline', 'diamond-outline', 'paw-outline', 'planet-outline',
] as const;
export const ChatWallpaper = React.memo(function ChatWallpaper() {
  const { width, height } = Dimensions.get('window');
  const size = 62;
  const cols = Math.ceil(width / size) + 1;
  const rows = Math.ceil(height / size) + 1;
  const items: React.ReactNode[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const name = DOODLES[(r * 4 + c * 7) % DOODLES.length];
      const x = c * size + (r % 2 ? size / 2 : 0) - 8;
      const y = r * size;
      const rot = (((r * 5 + c * 3) % 5) - 2) * 14;
      items.push(
        <Ionicons key={`${r}-${c}`} name={name as any} size={22 + ((r + c) % 3) * 2}
          color="#00ff88" style={{ position: 'absolute', left: x, top: y, opacity: 0.07, transform: [{ rotate: `${rot}deg` }] }} />
      );
    }
  }
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <LinearGradient colors={['#031a0f', '#020a06', '#000000']} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }}
        style={StyleSheet.absoluteFill} />
      {items}
    </View>
  );
});
