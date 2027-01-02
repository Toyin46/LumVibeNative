// app/(tabs)/videos.tsx — LUMVIBE VIDEO FEED
// ✅ Bare workflow — react-native-video replaces expo-av Video
// ✅ Immerse mode removed completely
// ✅ Watermark + filters + effects baked server-side via Cloudinary eager transform (see create.tsx)
// ✅ Co-Watch button + AI Match Me entry added to right action bar
// ✅ Vibe Room tab + button added
// ✅ Ad + winner card double-injection fixed, badge multiplier fixed
// ✅ Both gift handlers do fresh DB read, loadVideos uses Promise.all
// ✅ ALGORITHM v2: saves, virality ratio, location boost, gentle decay
// ✅ FIXED: increment_coins RPC used for receiver
// ✅ FIXED: Replay uses react-native-video API (seek + setIsPlaying)
// ✅ ADDED: Three-dot menu with Report, Save, Share
// ✅ ADDED: Full report system with 9 categories saved to Supabase
// ✅ ADDED: Empty feed state (no blank black screen)
// ✅ FIXED: areEqual comparator cleaned up

import React, { useEffect, useState, useRef, useCallback, useMemo, memo } from 'react';
import {
  View, Text, StyleSheet, FlatList, Image, TouchableOpacity, Dimensions,
  ActivityIndicator, Alert, Modal, TextInput, Share, ScrollView, Animated,
  PanResponder, GestureResponderEvent, RefreshControl, Platform, Linking, Easing, ToastAndroid,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Video from 'react-native-video';
import { createAudioPlayer, AudioModule, useAudioRecorder, RecordingPresets, type AudioPlayer, type AudioStatus } from 'expo-audio';
import * as MediaLibrary from 'expo-media-library';
import * as FileSystem from 'expo-file-system/legacy';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { useAuthStore } from '../store/authStore';
import { supabase } from '../config/supabase';
import BoostSheet, { fetchBoosts, markBoostSeen } from '../boost/BoostSheet';   // 🚀 Boost post
import { notifyPostLike, notifyNewFollower, notifyPostComment } from '../utils/notificationHelpers';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import WelcomeQuest from '../components/WelcomeQuest';
import BirthdayPrompt from '../components/BirthdayPrompt';
//import { BannerAd, BannerAdSize, TestIds } from 'react-native-google-mobile-ads';
import { useTranslation } from '../locales/LanguageContext';
import AdSlot from '../components/AdSlot';  // ✅ NEW: real AdMob native ad in the feed
import ChallengeBanner, { EntryChip } from '../challenge/ChallengeBanner';
import { Asset } from 'expo-asset';
// ✅ NEW: same native module create.tsx already uses for effects baking —
// reusing it here for watermark baking adds nothing new to the native
// layer, so this stays a plain JS/TS change (no rebuild needed).
import { bakeVideo } from 'modules/video-baker/android/src/main/java/com/lumvibe/videobaker';

const { width, height } = Dimensions.get('window');

async function fetchWithTimeout(input: RequestInfo, init?: RequestInit, ms = 15000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(input, { ...init, signal: ctrl.signal });
    clearTimeout(timer); return res;
  } catch (e) { clearTimeout(timer); throw e; }
}

const FEED_POST_SELECT = 'id,user_id,caption,media_url,media_urls,shares_count,music_id,watermarked_url,media_type,views_count,coins_received,comments_count,likes_count,saved_by,liked_by,location,music_name,music_artist,music_url,music_volume,original_volume,music_start_offset_ms,music_end_offset_ms,voice_duration,created_at,has_watermark,applied_filter,video_effect,video_filter_tint,playback_rate,vibe_type,cloudinary_public_id,is_published,marketplace_listing_id,marketplace_price,marketplace_title';
const SEEN_BOOSTS = new Set<string>();   // boosted posts already counted for this person in this session

// ── Data saver ───────────────────────────────────────────────────────────
// On mobile data the app asks for a smaller picture (max 720px wide, lower bitrate); on Wi-Fi it keeps full quality
// (up to 1080px). c_limit never enlarges a small video. If the smaller version is ever unavailable the player falls
// back to the original file automatically (see raw_media_url / onError below), so nothing stops playing.
let NET_IS_CELLULAR = false;
let NET_IS_SLOW = false;      // 2G / 3G
const readNet = (s: any) => {
  NET_IS_CELLULAR = s.type === 'cellular';
  NET_IS_SLOW = s.type === 'cellular' && ['2g', '3g'].includes(String(s.details?.cellularGeneration || '').toLowerCase());
};
NetInfo.fetch().then(readNet).catch(() => {});
NetInfo.addEventListener(readNet);

function cdnVideoUrl(url: string | null | undefined): string {
  if (!url) return '';
  if (url.includes('cloudinary.com') && url.includes('/upload/') && !url.includes('q_auto')) {
    const idx = url.indexOf('/upload/');
    const isVideo = url.includes('/video/upload/');
    const t = !isVideo ? 'q_auto,vc_auto' : (NET_IS_SLOW ? 'q_auto:low,vc_auto,w_480,c_limit' : NET_IS_CELLULAR ? 'q_auto:eco,vc_auto,w_720,c_limit' : 'q_auto:good,vc_auto,w_1080,c_limit');
    return url.slice(0, idx + 8) + t + '/' + url.slice(idx + 8);
  }
  return url;
}

// ⚡ Small still picture of a video (its first frame), made by Cloudinary from the video link.
function videoPosterUrl(url: string | null | undefined): string {
  if (!url || !url.includes('cloudinary.com') || !url.includes('/video/upload/')) return '';
  return url.split('?')[0]
    .replace('/video/upload/', '/video/upload/so_0,w_360,c_limit,q_auto:low/')
    .replace(/\.(mp4|mov|webm|m4v|mkv|3gp|avi)$/i, '') + '.jpg';
}

// ── Warm-up ─────────────────────────────────────────────────────────────
// Asks for just the first 2 KB of the videos coming up. Cloudinary builds the smaller (data-saver) version the first
// time anyone asks for it, and that first request is the slow one. Doing it early means the video is ready when reached.
const WARMED = new Set<string>();
function warmVideo(url: string) {
  if (!url || WARMED.has(url) || !/^https?:/.test(url)) return;
  if (WARMED.size > 300) WARMED.clear();
  WARMED.add(url);
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => ctl?.abort(), 20000);
  fetch(url, { headers: { Range: 'bytes=0-2047' }, signal: ctl?.signal as any }).catch(() => {}).finally(() => clearTimeout(timer));
}

// ── Video disk cache ────────────────────────────────────────────────────
// ✅ NEW: once a video has actually finished loading over the network, it
// gets saved to disk so re-opening it later — even fully offline — plays
// instantly from the local copy instead of needing network again. This is
// module-level (not component state), so it survives every VideoPost
// mount/unmount as items scroll on/off screen in the FlatList, for as long
// as the app process stays alive — exactly "watch it as many times as they
// want, as long as they're still in the app" per how this was asked for.
// Pull-to-refresh (loadVideos(true)) never touches this cache — it only
// replaces which POSTS are shown, not any already-downloaded video files.
const videoDownloadsInFlight: Map<string, Promise<void>> = new Map(); // de-dupes concurrent downloads of the same url

function cacheFilenameForUrl(url: string): string {
  // Simple stable hash for a filesystem-safe filename — doesn't need to be
  // cryptographically strong, just consistent for the same URL.
  let hash = 0;
  for (let i = 0; i < url.length; i++) hash = (hash * 31 + url.charCodeAt(i)) | 0;
  return `vid_${Math.abs(hash)}.mp4`;
}

// ⚡ Saved videos now survive closing the app. A file gets its real name only after a COMPLETE download.
const VIDEO_CACHE_DIR = FileSystem.cacheDirectory + 'video-cache-v2/';
const VIDEO_MAX_FILES = 20;
const VIDEO_FILES = new Set<string>();                          // names of videos saved on the phone
const localVideoUri = (url: string): string | null => {
  const n = cacheFilenameForUrl(url);
  return VIDEO_FILES.has(n) ? VIDEO_CACHE_DIR + n : null;
};
const VIDEO_FILES_READY: Promise<void> = (async () => {         // learn what is already saved, as the app starts
  try {
    FileSystem.deleteAsync(FileSystem.cacheDirectory + 'video-cache/', { idempotent: true }).catch(() => {});  // old folder
    await FileSystem.makeDirectoryAsync(VIDEO_CACHE_DIR, { intermediates: true }).catch(() => {});
    for (const n of await FileSystem.readDirectoryAsync(VIDEO_CACHE_DIR)) {
      if (n.endsWith('.part')) FileSystem.deleteAsync(VIDEO_CACHE_DIR + n, { idempotent: true }).catch(() => {});
      else VIDEO_FILES.add(n);
    }
  } catch {}
})();
async function trimVideoCache() {
  try {
    const names = (await FileSystem.readDirectoryAsync(VIDEO_CACHE_DIR)).filter(n => !n.endsWith('.part'));
    if (names.length <= VIDEO_MAX_FILES) return;
    const infos = await Promise.all(names.map(async n => ({ n, t: ((await FileSystem.getInfoAsync(VIDEO_CACHE_DIR + n)) as any).modificationTime || 0 })));
    infos.sort((a, b) => a.t - b.t);                            // oldest first
    for (const x of infos.slice(0, names.length - VIDEO_MAX_FILES)) {
      VIDEO_FILES.delete(x.n);
      await FileSystem.deleteAsync(VIDEO_CACHE_DIR + x.n, { idempotent: true });
    }
  } catch {}
}
function forgetVideo(url: string) {                             // a saved file that will not play
  const n = cacheFilenameForUrl(url);
  VIDEO_FILES.delete(n);
  FileSystem.deleteAsync(VIDEO_CACHE_DIR + n, { idempotent: true }).catch(() => {});
}

// ✅ NEW: sound that starts INSTANTLY. Songs of the posts you are about to see are loaded ahead of time and kept
// ready in a small pool, so when a post appears its song just starts — before, the song only began downloading
// after the post was already on screen (that was the few seconds of waiting).
// ✅ NEW: songs are SAVED on the phone the first time they play. Come back to the post later — even with the
// internet off — and the song starts instantly from the saved file. (Keeps the newest 60 songs, max 15 MB each.)
const MUSIC_CACHE_DIR  = FileSystem.cacheDirectory + 'music-cache/';
const MUSIC_MAX_FILES  = 60;
const MUSIC_MAX_BYTES  = 15 * 1024 * 1024;
const MUSIC_FILES      = new Set<string>();                  // names of songs saved on the phone
const musicDownloads   = new Map<string, Promise<void>>();   // downloads running right now
const musicFileName = (url: string) => {
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = ((h << 5) + h + url.charCodeAt(i)) | 0;
  const m = url.split('?')[0].match(/\.(mp3|m4a|aac|wav|ogg|mp4)$/i);
  return `${(h >>> 0).toString(36)}_${url.length.toString(36)}.${(m ? m[1] : 'mp3').toLowerCase()}`;
};
const cachedMusicUri = (url: string): string | null => {
  const n = musicFileName(url);
  return MUSIC_FILES.has(n) ? MUSIC_CACHE_DIR + n : null;
};
(async () => {                                               // learn what is already saved, as the app starts
  try {
    await FileSystem.makeDirectoryAsync(MUSIC_CACHE_DIR, { intermediates: true }).catch(() => {});
    for (const n of await FileSystem.readDirectoryAsync(MUSIC_CACHE_DIR)) {
      if (n.endsWith('.part')) FileSystem.deleteAsync(MUSIC_CACHE_DIR + n, { idempotent: true }).catch(() => {});
      else MUSIC_FILES.add(n);
    }
  } catch {}
})();
async function trimMusicCache() {
  try {
    const names = (await FileSystem.readDirectoryAsync(MUSIC_CACHE_DIR)).filter(n => !n.endsWith('.part'));
    if (names.length <= MUSIC_MAX_FILES) return;
    const infos = await Promise.all(names.map(async n => ({ n, t: ((await FileSystem.getInfoAsync(MUSIC_CACHE_DIR + n)) as any).modificationTime || 0 })));
    infos.sort((a, b) => a.t - b.t);                          // oldest first
    for (const x of infos.slice(0, names.length - MUSIC_MAX_FILES)) {
      await FileSystem.deleteAsync(MUSIC_CACHE_DIR + x.n, { idempotent: true });
      MUSIC_FILES.delete(x.n);
    }
  } catch {}
}
function cacheMusic(url: string): Promise<void> {
  if (cachedMusicUri(url)) return Promise.resolve();
  const running = musicDownloads.get(url);
  if (running) return running;
  const name = musicFileName(url), path = MUSIC_CACHE_DIR + name, tmp = path + '.part';
  const job = (async () => {
    try {
      await FileSystem.makeDirectoryAsync(MUSIC_CACHE_DIR, { intermediates: true }).catch(() => {});
      const r = await FileSystem.downloadAsync(url, tmp);
      if (r.status !== 200) { await FileSystem.deleteAsync(tmp, { idempotent: true }); return; }
      const info: any = await FileSystem.getInfoAsync(tmp);
      if (!info.exists || (info.size && info.size > MUSIC_MAX_BYTES)) { await FileSystem.deleteAsync(tmp, { idempotent: true }); return; }
      await FileSystem.moveAsync({ from: tmp, to: path });    // only a COMPLETE file ever gets its real name
      MUSIC_FILES.add(name);
      trimMusicCache();
    } catch { try { await FileSystem.deleteAsync(tmp, { idempotent: true }); } catch {} }
    finally { musicDownloads.delete(url); }
  })();
  musicDownloads.set(url, job);
  return job;
}

const MUSIC_POOL = new Map<string, AudioPlayer>();       // url → player that is already loading / loaded
const MUSIC_POOL_LOCAL = new Set<string>();              // pool players that play the SAVED file (not the internet)
function acquireMusicPlayer(url: string): AudioPlayer {
  const ready = MUSIC_POOL.get(url);
  if (ready) {
    // this player was started from the internet, but the song has been saved since → switch to the saved file,
    // so it keeps working with no internet and starts instantly
    if (!MUSIC_POOL_LOCAL.has(url) && cachedMusicUri(url)) {
      let busy = false; try { busy = !!(ready as any).playing; } catch {}
      if (!busy) {
        try { ready.pause(); ready.remove(); } catch {}
        MUSIC_POOL.delete(url);
      } else { MUSIC_POOL.delete(url); MUSIC_POOL.set(url, ready); return ready; }
    } else { MUSIC_POOL.delete(url); MUSIC_POOL.set(url, ready); return ready; }   // most-recent last
  }
  // ✅ if this song is already saved on the phone, play the SAVED file (instant, works with no internet);
  // otherwise stream it now and save it in the background for next time
  const local = cachedMusicUri(url);
  const player = createAudioPlayer({ uri: local || url });
  if (!local) cacheMusic(url);
  if (local) MUSIC_POOL_LOCAL.add(url); else MUSIC_POOL_LOCAL.delete(url);
  MUSIC_POOL.set(url, player);
  while (MUSIC_POOL.size > 5) {                                  // keep only a few (they hold phone resources)
    const oldest = MUSIC_POOL.keys().next().value as string;
    try { MUSIC_POOL.get(oldest)?.pause(); MUSIC_POOL.get(oldest)?.remove(); } catch {}
    MUSIC_POOL.delete(oldest); MUSIC_POOL_LOCAL.delete(oldest);
  }
  return player;
}
function releaseMusicPlayer(player: AudioPlayer | null) {        // stop it but keep it ready for a quick return
  try { player?.pause(); } catch {}
}
function prefetchMusic(urls: string[]) {
  urls.forEach(u => {
    if (!u) return;
    if (cachedMusicUri(u)) { try { acquireMusicPlayer(u); } catch {} return; }          // saved → get its player ready
    if (NET_IS_SLOW) return;                                                              // 2G/3G: don't pre-download
    // not saved yet → download it to the phone (no second streaming copy), then build the ready player from the file
    cacheMusic(u).then(() => { if (cachedMusicUri(u) && !MUSIC_POOL.has(u)) { try { acquireMusicPlayer(u); } catch {} } });
  });
}
// smaller read-ahead on mobile data (Android); a bit more on Wi-Fi
const videoBufferConfig = () => NET_IS_SLOW
  ? { minBufferMs: 1500, maxBufferMs: 4000, bufferForPlaybackMs: 1000, bufferForPlaybackAfterRebufferMs: 2500 }
  : NET_IS_CELLULAR
    ? { minBufferMs: 2000, maxBufferMs: 6000, bufferForPlaybackMs: 700, bufferForPlaybackAfterRebufferMs: 2500 }
    : { minBufferMs: 3000, maxBufferMs: 10000, bufferForPlaybackMs: 500, bufferForPlaybackAfterRebufferMs: 3000 };

// Returns the best URI to play RIGHT NOW (local if already cached, remote
// otherwise) and kicks off a background download to populate the cache for
// next time if it isn't cached yet. Never blocks or delays the caller —
// playback always starts immediately from whichever URI is returned.
function getInitialPlayableUri(remoteUrl: string): string {
  return localVideoUri(remoteUrl) || remoteUrl;
}

async function ensureVideoCached(remoteUrl: string): Promise<string | null> {
  if (!remoteUrl || !/^https?:/.test(remoteUrl)) return null;
  await VIDEO_FILES_READY;
  const existing = localVideoUri(remoteUrl);
  if (existing) {
    try { const info = await FileSystem.getInfoAsync(existing); if (info.exists) return existing; } catch {}
    VIDEO_FILES.delete(cacheFilenameForUrl(remoteUrl)); // file vanished (OS cache pressure) — re-download below
  }

  if (NET_IS_CELLULAR) return null;   // data saver: don't download a second copy of the video over mobile data (it still plays normally)

  const running = videoDownloadsInFlight.get(remoteUrl);
  if (running) { await running; return localVideoUri(remoteUrl); }

  const name = cacheFilenameForUrl(remoteUrl);
  const localPath = VIDEO_CACHE_DIR + name, tmp = localPath + '.part';
  const download = (async () => {
    try {
      await FileSystem.makeDirectoryAsync(VIDEO_CACHE_DIR, { intermediates: true }).catch(() => {});
      const result = await FileSystem.downloadAsync(remoteUrl, tmp);
      if (result.status === 200) {
        await FileSystem.moveAsync({ from: tmp, to: localPath });
        VIDEO_FILES.add(name);
        trimVideoCache();
      } else await FileSystem.deleteAsync(tmp, { idempotent: true });
    } catch (e) {
      console.warn('[LumVibe] background video cache failed for', remoteUrl, e);
    } finally {
      videoDownloadsInFlight.delete(remoteUrl);
    }
  })();
  videoDownloadsInFlight.set(remoteUrl, download);
  await download;
  return localVideoUri(remoteUrl);
}

// ⚡ Save the coming videos to the phone one at a time, in order. A newer call replaces the older queue.
let VIDEO_QUEUE_ID = 0;
async function saveVideosInOrder(urls: string[]) {
  const id = ++VIDEO_QUEUE_ID;
  for (const u of urls) {
    if (id !== VIDEO_QUEUE_ID || NET_IS_CELLULAR) return;
    await ensureVideoCached(u);
  }
}

// ⚡ The last feed, saved on the phone, so videos can show the moment the app opens.
const FEED_SNAPSHOT_FILE = FileSystem.cacheDirectory + 'feed-snapshot-v2.json';
const FEED_SNAPSHOT_ITEMS = 12;

export const PAYSTACK_PUBLIC_KEY = 'pk_test_e621a586c2029ce1345fd07fcb8d454882a4098c';
export const PAYSTACK_TEST_MODE  = true;

const POINTS_PER_VIEW    = 2;
const POINTS_PER_LIKE    = 10;
const POINTS_PER_COMMENT = 15;
const POINTS_PER_SHARE   = 30;

const FEED_SETTINGS = {
  windowSize: 2,
  maxToRenderPerBatch: 1,
  initialNumToRender: 1,
  updateCellsBatchingPeriod: 200,
  itemVisiblePercentThreshold: 60,
};

async function getOwnerBadgeMultipliers(ownerId: string) {
  try {
    const { data } = await supabase.from('user_badges').select('badge_id').eq('user_id', ownerId);
    const badges = new Set(data?.map((b: any) => b.badge_id) || []);
    return {
      viewPoints:    badges.has('early_adopter') ? 4  : 2,
      likePoints:    badges.has('followers_100') ? 15 : 10,
      commentPoints: badges.has('streak_30')     ? 20 : 15,
      sharePoints:   badges.has('posts_10')      ? 40 : 30,
    };
  } catch {
    return { viewPoints: 2, likePoints: 10, commentPoints: 15, sharePoints: 30 };
  }
}

const COIN_TO_NGN = 150;
function coinsToNGN(coins: number): string {
  return `₦${(coins * COIN_TO_NGN).toLocaleString('en-NG')}`;
}

const CURRENCY_BY_TIMEZONE: Record<string, { code: string; symbol: string; rateFromNgn: number; decimals: number }> = {
  'Africa/Lagos':        { code: 'NGN', symbol: '₦',   rateFromNgn: 1,        decimals: 0 },
  'Africa/Abuja':        { code: 'NGN', symbol: '₦',   rateFromNgn: 1,        decimals: 0 },
  'Africa/Accra':        { code: 'GHS', symbol: 'GH₵', rateFromNgn: 0.0067,   decimals: 2 },
  'Africa/Nairobi':      { code: 'KES', symbol: 'KSh', rateFromNgn: 0.087,    decimals: 0 },
  'Africa/Johannesburg': { code: 'ZAR', symbol: 'R',   rateFromNgn: 0.012,    decimals: 2 },
  'Africa/Cairo':        { code: 'EGP', symbol: 'E£',  rateFromNgn: 0.033,    decimals: 2 },
  'Europe/London':       { code: 'GBP', symbol: '£',   rateFromNgn: 0.000533, decimals: 2 },
  'Europe/Paris':        { code: 'EUR', symbol: '€',   rateFromNgn: 0.000617, decimals: 2 },
  'Europe/Berlin':       { code: 'EUR', symbol: '€',   rateFromNgn: 0.000617, decimals: 2 },
  'America/New_York':    { code: 'USD', symbol: '$',   rateFromNgn: 0.000667, decimals: 2 },
  'America/Chicago':     { code: 'USD', symbol: '$',   rateFromNgn: 0.000667, decimals: 2 },
  'America/Los_Angeles': { code: 'USD', symbol: '$',   rateFromNgn: 0.000667, decimals: 2 },
  'America/Toronto':     { code: 'CAD', symbol: 'CA$', rateFromNgn: 0.000917, decimals: 2 },
  'Asia/Dubai':          { code: 'AED', symbol: 'د.إ', rateFromNgn: 0.00245,  decimals: 2 },
  'Asia/Kolkata':        { code: 'INR', symbol: '₹',   rateFromNgn: 0.0557,   decimals: 0 },
  'Asia/Tokyo':          { code: 'JPY', symbol: '¥',   rateFromNgn: 0.10,     decimals: 0 },
  'Asia/Shanghai':       { code: 'CNY', symbol: '¥',   rateFromNgn: 0.00484,  decimals: 2 },
  'Asia/Singapore':      { code: 'SGD', symbol: 'S$',  rateFromNgn: 0.000894, decimals: 2 },
  'Australia/Sydney':    { code: 'AUD', symbol: 'A$',  rateFromNgn: 0.001033, decimals: 2 },
};
const DEFAULT_GIFT_CURRENCY = { code: 'USD', symbol: '$', rateFromNgn: 0.000667, decimals: 2 };

function detectGiftCurrency() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (CURRENCY_BY_TIMEZONE[tz]) return CURRENCY_BY_TIMEZONE[tz];
    const continent = tz.split('/')[0];
    const match = Object.entries(CURRENCY_BY_TIMEZONE).find(([key]) => key.startsWith(continent));
    if (match) return match[1];
  } catch {}
  return DEFAULT_GIFT_CURRENCY;
}

function giftLocalPrice(ngnAmount: number): string {
  const cur = detectGiftCurrency();
  const localAmount = ngnAmount * cur.rateFromNgn;
  if (cur.decimals === 0) return `${cur.symbol}${Math.round(localAmount).toLocaleString()}`;
  return `${cur.symbol}${localAmount.toLocaleString(undefined, { minimumFractionDigits: cur.decimals, maximumFractionDigits: cur.decimals })}`;
}

//const BANNER_AD_UNIT_ID = __DEV__ ? TestIds.BANNER : 'ca-app-pub-8235065812461074/4176727692';

// ✅ CHANGED: gifts are spent from coins you already own — sendGift() below
// deducts pkg.coins from the balance directly, it never looks at a naira
// price. So gifts no longer carry one: just an icon, a name, and a coin
// cost, exactly like TikTok/Instagram/Bigo do it. Naira only ever appears on
// the Buy Coins screen, where the coins themselves are purchased.
const GIFT_PACKAGES = [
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

const VIDEO_EFFECTS: Record<string, { label: string; tint?: string; badge?: string; badgeColor?: string; rate?: number }> = {
  none:      { label: 'Normal' },
  slow_025:  { label: '0.25x Slow',  badge: '🐌 0.25x',     badgeColor: '#00bfff', rate: 0.25 },
  slow_05:   { label: '0.5x Slow',   badge: '🐢 0.5x',      badgeColor: '#00bfff', rate: 0.5  },
  fast_15:   { label: '1.5x Fast',   badge: '⚡ 1.5x',      badgeColor: '#ffd700', rate: 1.5  },
  fast_2:    { label: '2x Fast',     badge: '🚀 2x',        badgeColor: '#ff4444', rate: 2.0  },
  blur:      { label: 'Blur',        tint: 'rgba(255,255,255,0.12)', badge: '🌫️ Blur',     badgeColor: '#aaa'    },
  beauty:    { label: 'Beauty',      tint: 'rgba(255,200,200,0.18)', badge: '✨ Beauty',   badgeColor: '#ff69b4' },
  vintage:   { label: 'Vintage',     tint: 'rgba(180,120,60,0.25)',  badge: '📷 Vintage',  badgeColor: '#cd7f32' },
  cool:      { label: 'Cool',        tint: 'rgba(100,180,255,0.22)', badge: '❄️ Cool',     badgeColor: '#00bfff' },
  warm:      { label: 'Warm',        tint: 'rgba(255,160,50,0.22)',  badge: '🔥 Warm',     badgeColor: '#ff8c00' },
  dramatic:  { label: 'Dramatic',    tint: 'rgba(0,0,0,0.35)',       badge: '🎭 Dramatic', badgeColor: '#888'    },
  bright:    { label: 'Bright',      tint: 'rgba(255,255,200,0.18)', badge: '☀️ Bright',   badgeColor: '#ffd700' },
  noir:      { label: 'Noir',        tint: 'rgba(0,0,0,0.5)',        badge: '🖤 Noir',     badgeColor: '#fff'    },
  neon:      { label: 'Neon',        tint: 'rgba(0,255,136,0.2)',    badge: '💚 Neon',     badgeColor: '#00ff88' },
  sunset:    { label: 'Sunset',      tint: 'rgba(255,80,80,0.25)',   badge: '🌅 Sunset',   badgeColor: '#ff6b35' },
  cinematic: { label: 'Cinematic',   tint: 'rgba(20,10,40,0.45)',    badge: '🎬 Cinematic',badgeColor: '#9b59b6' },
  golden:    { label: 'Golden',      tint: 'rgba(255,200,50,0.28)',  badge: '✨ Golden',   badgeColor: '#ffd700' },
  rose:      { label: 'Rose',        tint: 'rgba(255,80,120,0.25)',  badge: '🌸 Rose',     badgeColor: '#ff4d8f' },
  matrix:    { label: 'Matrix',      tint: 'rgba(0,80,20,0.4)',      badge: '💻 Matrix',   badgeColor: '#00ff00' },
  midnight:  { label: 'Midnight',    tint: 'rgba(10,10,60,0.45)',    badge: '🌙 Midnight', badgeColor: '#4444ff' },
  desert:    { label: 'Desert',      tint: 'rgba(200,120,30,0.3)',   badge: '🏜️ Desert',   badgeColor: '#e67e22' },
};

const VIBE_TYPES: Record<string, { label: string; emoji: string; color: string }> = {
  fire:     { label: 'Fire',       emoji: '🔥', color: '#ff4500' },
  funny:    { label: 'Funny',      emoji: '😂', color: '#ffd700' },
  shocking: { label: 'Shocking',   emoji: '😱', color: '#ff6b35' },
  love:     { label: 'Love',       emoji: '❤️', color: '#ff1744' },
  mindblow: { label: 'Mind-blown', emoji: '🤯', color: '#aa00ff' },
  dead:     { label: 'Dead 💀',    emoji: '💀', color: '#00e5ff' },
  hype:     { label: 'Hype',       emoji: '🚀', color: '#00ff88' },
  sad:      { label: 'Sad',        emoji: '😢', color: '#448aff' },
};

// ─── REPORT CATEGORIES ────────────────────────────────────────────────────────
const REPORT_CATEGORIES = [
  { id: 'spam',        label: 'Spam or Misleading',              icon: '🚫' },
  { id: 'nudity',      label: 'Nudity or Sexual Content',        icon: '🔞' },
  { id: 'hate',        label: 'Hate Speech or Discrimination',   icon: '💢' },
  { id: 'violence',    label: 'Violence or Dangerous Acts',      icon: '⚠️' },
  { id: 'harassment',  label: 'Harassment or Bullying',          icon: '👤' },
  { id: 'copyright',   label: 'Copyright Violation',             icon: '©️' },
  { id: 'minor',       label: 'Involves a Minor Inappropriately',icon: '🧒' },
  { id: 'illegal',     label: 'Illegal Activity',                icon: '🔫' },
  { id: 'other',       label: 'Other',                           icon: '📋' },
];

// ─── INTERFACES ───────────────────────────────────────────────────────────────
interface Post {
  id: string; user_id: string; username: string; display_name: string;
  user_photo_url?: string; media_url?: string; raw_media_url?: string; boost_id?: string; caption: string;
  media_type?: string | null;   // 'video' | 'image' | 'voice' | 'text' | null — the feed now shows every post type
  likes_count: number; comments_count: number; views_count: number;
  coins_received: number; liked_by: string[]; location?: string;
  music_name?: string; music_artist?: string;
  music_url?: string | null; voice_duration?: number | null;
  music_volume?: number | null; original_volume?: number | null;
  music_start_offset_ms?: number | null;
  music_end_offset_ms?: number | null;
  applied_filter?: string;
  created_at: string; has_watermark?: boolean; watermarked_url?: string | null; _score?: number;
  video_effect?: string; video_filter_tint?: string; playback_rate?: number;
  vibe_type?: string | null;
  vibe_room_id?: string | null;
  // ✅ NEW
  media_urls?: string[] | null;          // every photo of a multi-photo post
  shares_count?: number;                 // successful shares, one per account
  music_id?: string | null; music_cover?: string | null;
  reposts_count?: number; reposted_by_me?: boolean; reposted_by_name?: string | null;
}

interface VibeRoomPreview {
  id: string;
  post_id: string;
  title: string;
  status: 'scheduled' | 'live' | 'ended';
  scheduled_for: string;
  viewer_count: number;
}
interface Comment {
  id: string; post_id: string; user_id: string; username: string;
  display_name: string; user_photo_url?: string; text: string;
  likes_count: number; replies_count: number; liked_by: string[];
  parent_comment_id?: string; created_at: string;
  audio_url?: string | null; audio_duration?: number | null;
  parent_comment?: { username: string; display_name: string; text: string };
}
interface AdItem        { id: string; isAd: true; adIndex: number }
interface WeeklyWinner  { rank: 1|2|3; user_id: string; username: string; display_name: string; avatar_url?: string; weekly_points: number; unit?: 'pts' | 'votes'; week_start: string }
interface WinnerCardItem { id: string; isWinnerCard: true; winners: WeeklyWinner[] }
type FeedItem = Post | AdItem | WinnerCardItem;
function isAd(item: FeedItem): item is AdItem { return 'isAd' in item && (item as AdItem).isAd === true; }
function isWinnerCard(item: FeedItem): item is WinnerCardItem { return 'isWinnerCard' in item && (item as WinnerCardItem).isWinnerCard === true; }

// ─── ALGORITHM v2 ─────────────────────────────────────────────────────────────
function computeVideoScore(
  post: Post,
  followingSet: Set<string>,
  authorFollowers: number,
  viewerCity?: string,
): number {
  const ageHours    = (Date.now() - new Date(post.created_at).getTime()) / (1000 * 60 * 60);
  const decayFactor = 1 / (1 + Math.pow(ageHours, 0.8) * 0.08);
  const rawEngagement =
    post.coins_received * 50 +
    post.comments_count * 5  +
    post.likes_count    * 2  +
    post.views_count    * 0.5;
  const effectiveViews    = Math.max(post.views_count, 10);
  const engagementActions = post.likes_count + post.comments_count + (post.coins_received > 0 ? 1 : 0);
  const viralityRatio     = engagementActions / effectiveViews;
  const viralityBoost     = 1 + Math.min(viralityRatio * 8, 1.0);
  const freshnessBurst = ageHours < 1 ? 35 : ageHours < 2 ? 25 : ageHours < 3 ? 15 : 0;
  const followingBoost = followingSet.has(post.user_id) ? 1.6 : 1.0;
  const newCreatorBoost = authorFollowers < 500
    ? 1.0 + (0.5 * (1 - authorFollowers / 500))
    : 1.0;
  let locationBoost = 1.0;
  if (viewerCity && post.location) {
    const vc = viewerCity.toLowerCase();
    const pl = post.location.toLowerCase();
    if (pl.includes(vc) || vc.includes(pl)) locationBoost = 1.4;
  }
  const giftAuthorityBoost = post.coins_received > 0
    ? 1.0 + Math.min(Math.log10(post.coins_received + 1) * 0.15, 0.4)
    : 1.0;
  return (
    (rawEngagement * decayFactor + freshnessBurst)
    * viralityBoost
    * followingBoost
    * newCreatorBoost
    * locationBoost
    * giftAuthorityBoost
  );
}

const RANK_CONFIG = {
  1: { emoji: '🥇', color: '#FFD700', label: '1st Place', glow: '#FFD70044' },
  2: { emoji: '🥈', color: '#C0C0C0', label: '2nd Place', glow: '#C0C0C044' },
  3: { emoji: '🥉', color: '#CD7F32', label: '3rd Place', glow: '#CD7F3244' },
};

// ─── SEEK BAR ─────────────────────────────────────────────────────────────────
function VideoSeekBar({ positionMs, durationMs, onSeek, isVisible }: {
  positionMs: number; durationMs: number; onSeek: (ms: number) => void; isVisible: boolean;
}) {
  const BAR_PADDING = 16;
  const BAR_WIDTH   = width - BAR_PADDING * 2;
  const THUMB_HALF  = 8;
  const [dragging,     setDragging]     = useState(false);
  const [dragProgress, setDragProgress] = useState(0);
  const barOriginX = useRef(BAR_PADDING);
  const barRef     = useRef<View>(null);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const pageXToProgress = (pageX: number) => { const x = clamp(pageX - barOriginX.current, 0, BAR_WIDTH); return x / BAR_WIDTH; };
  const panResponder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder:  () => true,
    onPanResponderGrant: (e: GestureResponderEvent) => {
      barRef.current?.measureInWindow((x: number) => { barOriginX.current = x; });
      const p = pageXToProgress(e.nativeEvent.pageX); setDragging(true); setDragProgress(p);
    },
    onPanResponderMove: (e: GestureResponderEvent) => { setDragProgress(pageXToProgress(e.nativeEvent.pageX)); },
    onPanResponderRelease: (e: GestureResponderEvent) => {
      const p = pageXToProgress(e.nativeEvent.pageX); setDragging(false); setDragProgress(p); onSeek(p * durationMs);
    },
    onPanResponderTerminate: () => { setDragging(false); },
  })).current;
  if (!isVisible) return null;
  const liveProgress = durationMs > 0 ? clamp(positionMs / durationMs, 0, 1) : 0;
  const displayProg  = dragging ? dragProgress : liveProgress;
  const thumbLeft    = displayProg * BAR_WIDTH - THUMB_HALF;
  const formatTime = (ms: number) => {
    if (!ms || isNaN(ms) || ms < 0) return '0:00';
    const totalSec = Math.floor(ms / 1000);
    return `${Math.floor(totalSec / 60)}:${(totalSec % 60).toString().padStart(2, '0')}`;
  };
  const remainingMs = Math.max(0, durationMs - positionMs);
  return (
    <View style={seekStyles.container}>
      <View style={seekStyles.timeRow}>
        <Text style={seekStyles.timeText}>{formatTime(positionMs)}</Text>
        <Text style={seekStyles.timeText}>-{formatTime(remainingMs)}</Text>
      </View>
      <View ref={barRef} style={seekStyles.barHitArea} onLayout={() => { barRef.current?.measureInWindow((x: number) => { barOriginX.current = x; }); }} {...panResponder.panHandlers}>
        <View style={seekStyles.track} />
        <View style={[seekStyles.fill, { width: clamp(displayProg * BAR_WIDTH, 0, BAR_WIDTH), backgroundColor: '#00ff88' }]} />
        <View style={[seekStyles.thumb, { left: clamp(thumbLeft, -THUMB_HALF, BAR_WIDTH - THUMB_HALF), backgroundColor: '#ffffff' }]} />
      </View>
    </View>
  );
}

const seekStyles = StyleSheet.create({
  container:  { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 16, paddingBottom: 14, paddingTop: 6, backgroundColor: 'rgba(0,0,0,0.4)', zIndex: 20 },
  timeRow:    { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  timeText:   { color: 'rgba(255,255,255,0.85)', fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
  barHitArea: { height: 28, justifyContent: 'center' },
  track:      { position: 'absolute', left: 0, right: 0, height: 3, backgroundColor: 'rgba(255,255,255,0.3)', borderRadius: 2 },
  fill:       { position: 'absolute', left: 0, height: 3, borderRadius: 2 },
  thumb:      { position: 'absolute', width: 16, height: 16, borderRadius: 8, top: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.6, shadowRadius: 3, elevation: 5 },
});

// ─── WEEKLY WINNERS ───────────────────────────────────────────────────────────
const WinnersVideoOverlay = memo(function WinnersVideoOverlay({ winners, onUserPress, onDismiss }: { winners: WeeklyWinner[]; onUserPress: (id: string) => void; onDismiss: () => void }) {
  if (winners.length === 0) return null;
  return (
    <View style={winnerStyles.overlay}>
      <LinearGradient colors={['rgba(0,0,0,0.92)', 'rgba(26,18,0,0.96)', 'rgba(0,0,0,0.92)']} style={winnerStyles.overlayGradient}>
        <View style={winnerStyles.overlayHeader}>
          <Text style={winnerStyles.overlayTitle}>🏆 This Week's Top Creators</Text>
          <TouchableOpacity onPress={onDismiss} style={winnerStyles.dismissBtn}><Feather name="x" size={18} color="#888" /></TouchableOpacity>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={winnerStyles.overlayScroll}>
          {winners.map((winner) => {
            const cfg = RANK_CONFIG[winner.rank];
            return (
              <TouchableOpacity key={winner.user_id} style={[winnerStyles.overlayWinner, { borderColor: cfg.color }]} onPress={() => onUserPress(winner.user_id)} activeOpacity={0.8}>
                <View style={[winnerStyles.rankBadge, { backgroundColor: cfg.color }]}><Text style={winnerStyles.rankBadgeText}>{cfg.emoji}</Text></View>
                {winner.avatar_url ? <Image source={{ uri: winner.avatar_url }} style={[winnerStyles.overlayAvatar, { borderColor: cfg.color }]} /> : <View style={[winnerStyles.overlayAvatar, winnerStyles.avatarFallback, { borderColor: cfg.color }]}><Feather name="user" size={20} color={cfg.color} /></View>}
                <Text style={[winnerStyles.overlayName, { color: cfg.color }]} numberOfLines={1}>{winner.display_name}</Text>
                <Text style={winnerStyles.overlayUsername} numberOfLines={1}>@{winner.username}</Text>
                <Text style={winnerStyles.overlayPoints}>{winner.weekly_points.toLocaleString()} {winner.unit || 'pts'}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        <Text style={winnerStyles.overlayFooter}>Post +10 · Like +1 · Comment +3 · Share +2 · Resets Sunday</Text>
      </LinearGradient>
    </View>
  );
});

const WinnerCardVideo = memo(function WinnerCardVideo({ winners, onUserPress }: { winners: WeeklyWinner[]; onUserPress: (id: string) => void }) {
  const { t } = useTranslation();
  if (winners.length === 0) return null;
  return (
    <View style={[styles.videoContainer, { backgroundColor: '#050505' }]}>
      <LinearGradient colors={['#0d0d0d', '#1a1200', '#0d0d0d']} style={winnerStyles.cardGradient}>
        <View style={winnerStyles.cardHeader}>
          <Text style={winnerStyles.cardTitle}>🏆 {t.videos.weeklyChampions}</Text>
          <Text style={winnerStyles.cardSub}>{t.videos.weeklyChampionsSub}</Text>
        </View>
        {winners.map((winner) => {
          const cfg = RANK_CONFIG[winner.rank];
          return (
            <TouchableOpacity key={winner.user_id} style={[winnerStyles.cardRow, { backgroundColor: cfg.glow }]} onPress={() => onUserPress(winner.user_id)} activeOpacity={0.8}>
              <Text style={[winnerStyles.cardRank, { color: cfg.color }]}>{cfg.emoji}</Text>
              {winner.avatar_url ? <Image source={{ uri: winner.avatar_url }} style={[winnerStyles.cardAvatar, { borderColor: cfg.color }]} /> : <View style={[winnerStyles.cardAvatar, winnerStyles.avatarFallback, { borderColor: cfg.color }]}><Feather name="user" size={16} color={cfg.color} /></View>}
              <View style={{ flex: 1 }}>
                <Text style={winnerStyles.cardName} numberOfLines={1}>{winner.display_name}</Text>
                <Text style={winnerStyles.cardUsername}>@{winner.username}</Text>
              </View>
              <View style={[winnerStyles.cardPoints, { borderColor: cfg.color }]}>
                <Text style={[winnerStyles.cardPointsNum, { color: cfg.color }]}>{winner.weekly_points.toLocaleString()}</Text>
                <Text style={winnerStyles.cardPointsLabel}>{winner.unit || 'pts'}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
        <Text style={winnerStyles.cardFooter}>🔄 {t.videos.resetsInfo}</Text>
      </LinearGradient>
    </View>
  );
});

const winnerStyles = StyleSheet.create({
  overlay:         { position: 'absolute', top: 80, left: 0, right: 0, zIndex: 100 },
  overlayGradient: { paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#FFD70033' },
  overlayHeader:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, marginBottom: 12 },
  overlayTitle:    { color: '#FFD700', fontSize: 14, fontWeight: 'bold' },
  dismissBtn:      { padding: 4 },
  overlayScroll:   { paddingHorizontal: 16, gap: 12 },
  overlayWinner:   { alignItems: 'center', width: 90, backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 14, padding: 10, borderWidth: 1.5 },
  rankBadge:       { position: 'absolute', top: -10, right: -6, width: 24, height: 24, borderRadius: 12, justifyContent: 'center', alignItems: 'center', zIndex: 10 },
  rankBadgeText:   { fontSize: 12 },
  overlayAvatar:   { width: 50, height: 50, borderRadius: 25, borderWidth: 2, marginBottom: 6 },
  avatarFallback:  { backgroundColor: '#222', justifyContent: 'center', alignItems: 'center' },
  overlayName:     { fontSize: 11, fontWeight: 'bold', textAlign: 'center', maxWidth: 80 },
  overlayUsername: { color: '#888', fontSize: 10, textAlign: 'center', marginTop: 2 },
  overlayPoints:   { color: '#00ff88', fontSize: 10, fontWeight: '600', marginTop: 4 },
  overlayFooter:   { color: '#00ff8866', fontSize: 10, textAlign: 'center', marginTop: 12, paddingHorizontal: 16, fontWeight: '600' },
  cardGradient:    { flex: 1, justifyContent: 'center', padding: 24, borderWidth: 1, borderColor: '#FFD70022' },
  cardHeader:      { marginBottom: 24, alignItems: 'center' },
  cardTitle:       { color: '#FFD700', fontSize: 22, fontWeight: 'bold' },
  cardSub:         { color: '#666', fontSize: 13, marginTop: 6, textAlign: 'center' },
  cardRow:         { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 14, marginBottom: 10 },
  cardRank:        { fontSize: 28, width: 36, textAlign: 'center' },
  cardAvatar:      { width: 52, height: 52, borderRadius: 26, borderWidth: 2 },
  cardName:        { color: '#fff', fontSize: 15, fontWeight: '700' },
  cardUsername:    { color: '#666', fontSize: 13, marginTop: 2 },
  cardPoints:      { alignItems: 'center', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, borderWidth: 1.5 },
  cardPointsNum:   { fontSize: 15, fontWeight: 'bold' },
  cardPointsLabel: { color: '#888', fontSize: 9, marginTop: 1 },
  cardFooter:      { color: '#00ff8866', fontSize: 10, textAlign: 'center', marginTop: 20, fontWeight: '600' },
});

// ─── AD POST ──────────────────────────────────────────────────────────────────
const NATIVE_AD_SLOTS = [
  {
    advertiser: 'LumVibe Weekly',
    username:   'lumvibe',
    avatar:     null as null,
    caption:    '🏆 Post this week to make Thursday\'s Top 10 and win the Weekly Champion badge. Invite your friends to vote for you!',
    gradient:   ['#0d0d0d', '#001a0d', '#0d0d0d'] as const,
    accentColor:'#00ff88',
    ctaLabel:   'See the Top 10',
    ctaRoute:   '/Weekly',
    bgEmoji:    '🏆',
  },
  {
    advertiser: 'LumVibe Coins',
    username:   'lumvibe',
    avatar:     null as null,
    caption:    '🎁 Top up your coins and send gifts to your favourite creators!',
    gradient:   ['#0d0d0d', '#1a0d00', '#0d0d0d'] as const,
    accentColor:'#ffd700',
    ctaLabel:   'Buy Coins',
    ctaRoute:   '/buy-coins',
    bgEmoji:    '🪙',
  },
  {
    advertiser: 'LumVibe Creator Fund',
    username:   'lumvibe',
    avatar:     null as null,
    caption:    '✨ Join thousands of creators earning real money on LumVibe. Start posting now!',
    gradient:   ['#0d0d0d', '#0d001a', '#0d0d0d'] as const,
    accentColor:'#a855f7',
    ctaLabel:   'Start Creating',
    ctaRoute:   '/(tabs)/create',
    bgEmoji:    '🎬',
  },
];

function NativeAdPost({ adIndex }: { adIndex: number }) {
  const navigation = useNavigation<any>();
  const slot    = NATIVE_AD_SLOTS[adIndex % NATIVE_AD_SLOTS.length];
  const [adLoaded, setAdLoaded] = useState(false);
  const [adError,  setAdError]  = useState(false);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.05, duration: 900, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1,    duration: 900, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, []);

  return (
    <View style={styles.videoContainer}>
      <LinearGradient colors={slot.gradient} style={StyleSheet.absoluteFillObject} />
      <View style={nativeAdStyles.bgEmojiWrap} pointerEvents="none">
        <Animated.Text style={[nativeAdStyles.bgEmoji, { transform: [{ scale: pulseAnim }] }]}>
          {slot.bgEmoji}
        </Animated.Text>
      </View>
      <View style={nativeAdStyles.bannerAdContainer}>
        <Text style={nativeAdStyles.bannerAdLabel}>Advertisement</Text>
        
        {adError && <Text style={nativeAdStyles.adErrorText}>Ad unavailable</Text>}
      </View>
      <View style={nativeAdStyles.sponsoredPill}>
        <Text style={nativeAdStyles.sponsoredText}>📢 Promoted by LumVibe</Text>
      </View>
      <View style={nativeAdStyles.promoCentre}>
        <Text style={nativeAdStyles.promoEmoji}>{slot.bgEmoji}</Text>
        <Text style={nativeAdStyles.promoTitle}>{slot.advertiser}</Text>
        <Text style={nativeAdStyles.promoCaption}>{slot.caption}</Text>
        <TouchableOpacity
          style={[nativeAdStyles.ctaButton, { backgroundColor: slot.accentColor }]}
          onPress={() => navigation.navigate(slot.ctaRoute.replace('/(tabs)/', '').replace('/', '') as any)}
          activeOpacity={0.8}
        >
          <Text style={nativeAdStyles.ctaButtonText}>{slot.ctaLabel} →</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.videoInfo}>
        <View style={styles.userInfoOverlay}>
          <View style={styles.userInfoContent}>
            <View style={[styles.videoUserAvatar, styles.avatarPlaceholder, { borderColor: slot.accentColor }]}>
              <MaterialCommunityIcons name="storefront-outline" size={20} color={slot.accentColor} />
            </View>
            <View style={styles.videoUserDetails}>
              <Text style={styles.videoDisplayName}>{slot.advertiser}</Text>
              <Text style={styles.videoUsername}>@{slot.username}</Text>
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

const nativeAdStyles = StyleSheet.create({
  bgEmojiWrap:       { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center' },
  bgEmoji:           { fontSize: 160, opacity: 0.10 },
  bannerAdContainer: { position: 'absolute', top: 52, left: 0, right: 0, alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.7)', paddingVertical: 8, zIndex: 20, borderBottomWidth: 1, borderBottomColor: '#222' },
  bannerAdLabel:     { color: 'rgba(255,255,255,0.55)', fontSize: 10, marginBottom: 4, letterSpacing: 0.5, fontWeight: '600' },
  adErrorText:       { color: '#555', fontSize: 10, marginTop: 4 },
  sponsoredPill:     { position: 'absolute', top: 140, left: 16, zIndex: 15, backgroundColor: 'rgba(0,0,0,0.75)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 5, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.4)' },
  sponsoredText:     { color: '#fff', fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  promoCentre:       { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32, paddingTop: 40 },
  promoEmoji:        { fontSize: 64, marginBottom: 16 },
  promoTitle:        { color: '#fff', fontSize: 22, fontWeight: '800', textAlign: 'center', marginBottom: 10 },
  promoCaption:      { color: 'rgba(255,255,255,0.75)', fontSize: 14, textAlign: 'center', lineHeight: 22, marginBottom: 28 },
  ctaButton:         { paddingHorizontal: 28, paddingVertical: 14, borderRadius: 24 },
  ctaButtonText:     { color: '#000', fontSize: 15, fontWeight: '800' },
});

// ─── VIDEO POST ───────────────────────────────────────────────────────────────
// ═════════ ✅ NEW: sound disc, scrolling song name, repost chip, photo carousel ═════════
const fmtCount = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(n);

// TikTok-style round record that spins while the post plays. Centre picture =
// the song's own banner → else the poster's profile picture → else a plain black record.
const SpinningDisc = memo(function SpinningDisc({ cover, avatar, spinning, size = 46, onPress }: {
  cover?: string | null; avatar?: string | null; spinning: boolean; size?: number; onPress?: () => void;
}) {
  const rot = useRef(new Animated.Value(0)).current;
  const loop = useRef<Animated.CompositeAnimation | null>(null);
  useEffect(() => {
    if (spinning) {
      loop.current = Animated.loop(Animated.timing(rot, { toValue: 1, duration: 4500, easing: Easing.linear, useNativeDriver: true }));
      loop.current.start();
    } else { loop.current?.stop(); }
    return () => { loop.current?.stop(); };
  }, [spinning]);
  const spin = rot.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const pic = cover || avatar || null;
  const inner = size * 0.6;
  return (
    <TouchableOpacity activeOpacity={0.85} onPress={onPress} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
      <Animated.View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#0a0a0a', borderWidth: 2, borderColor: '#2a2a2a', alignItems: 'center', justifyContent: 'center', transform: [{ rotate: spin }] }}>
        <View style={{ position: 'absolute', width: size - 8, height: size - 8, borderRadius: (size - 8) / 2, borderWidth: 1, borderColor: '#1c1c1c' }} />
        <View style={{ width: inner, height: inner, borderRadius: inner / 2, overflow: 'hidden', backgroundColor: '#111', alignItems: 'center', justifyContent: 'center' }}>
          {pic ? <Image source={{ uri: pic }} style={{ width: inner, height: inner }} /> : <Feather name="music" size={inner * 0.5} color="#00ff88" />}
        </View>
        <View style={{ position: 'absolute', width: 6, height: 6, borderRadius: 3, backgroundColor: '#000', borderWidth: 1, borderColor: '#333' }} />
      </Animated.View>
    </TouchableOpacity>
  );
});

// song name that scrolls sideways when it is too long for the space
const MarqueeText = memo(function MarqueeText({ text, style }: { text: string; style?: any }) {
  const x = useRef(new Animated.Value(0)).current;
  const [tw, setTw] = useState(0);
  const [cw, setCw] = useState(0);
  useEffect(() => {
    x.setValue(0);
    if (!tw || !cw || tw <= cw + 2) return;
    const dist = tw + 28;
    const anim = Animated.loop(Animated.sequence([
      Animated.delay(900),
      Animated.timing(x, { toValue: -dist, duration: dist * 26, easing: Easing.linear, useNativeDriver: true }),
      Animated.timing(x, { toValue: 0, duration: 0, useNativeDriver: true }),
    ]));
    anim.start();
    return () => anim.stop();
  }, [tw, cw, text]);
  return (
    <View style={{ overflow: 'hidden', flex: 1 }} onLayout={e => setCw(e.nativeEvent.layout.width)}>
      <Animated.View style={{ flexDirection: 'row', alignSelf: 'flex-start', transform: [{ translateX: x }] }}>
        <Text style={[style, { flexShrink: 0 }]} numberOfLines={1} onLayout={e => setTw(e.nativeEvent.layout.width)}>{text}</Text>
        {tw > cw + 2 && <Text style={[style, { flexShrink: 0, marginLeft: 28 }]} numberOfLines={1}>{text}</Text>}
      </Animated.View>
    </View>
  );
});

// "♪ song — artist" under the caption. Tap = use this sound for your own post.
const SoundRow = memo(function SoundRow({ item, onUseSound }: { item: Post; onUseSound: (p: Post) => void }) {
  return (
    <TouchableOpacity activeOpacity={0.8} onPress={() => onUseSound(item)} style={soundStyles.row}>
      <Feather name="music" size={13} color="#fff" />
      <MarqueeText text={`${item.music_name}${item.music_artist ? '  ·  ' + item.music_artist : ''}`} style={soundStyles.text} />
      <View style={soundStyles.useTag}><Text style={soundStyles.useTagText}>Use</Text></View>
    </TouchableOpacity>
  );
});

// "Repost to followers" pill (and "Reposted by …" when it came to you through someone you follow)
const RepostChip = memo(function RepostChip({ item, isOwnPost, onRepost }: { item: Post; isOwnPost: boolean; onRepost: (p: Post) => void }) {
  const mine = !!item.reposted_by_me;
  const n = item.reposts_count || 0;
  return (
    <View style={{ marginBottom: 10, alignItems: 'flex-start', gap: 6 }}>
      {!!item.reposted_by_name && (
        <View style={soundStyles.by}><MaterialCommunityIcons name="repeat" size={13} color="#00ff88" /><Text style={soundStyles.byText}>Reposted by {item.reposted_by_name}</Text></View>
      )}
      {!isOwnPost ? (
        <TouchableOpacity activeOpacity={0.8} onPress={() => onRepost(item)} style={[soundStyles.chip, mine && soundStyles.chipOn]}>
          <MaterialCommunityIcons name="repeat" size={16} color={mine ? '#00ff88' : '#fff'} />
          <Text style={[soundStyles.chipText, mine && { color: '#00ff88' }]}>{mine ? 'Reposted' : 'Repost to followers'}{n > 0 ? `  ·  ${fmtCount(n)}` : ''}</Text>
        </TouchableOpacity>
      ) : n > 0 ? (
        <View style={soundStyles.chip}><MaterialCommunityIcons name="repeat" size={16} color="#fff" /><Text style={soundStyles.chipText}>{fmtCount(n)} reposts</Text></View>
      ) : null}
    </View>
  );
});

// a post with several photos: swipe sideways through ALL of them (like TikTok photo mode)
function PhotoCarousel({ urls, topOffset, onIndexChange }: { urls: string[]; topOffset: number; onIndexChange?: (i: number) => void }) {
  const W = Dimensions.get('window').width;
  const [idx, setIdx] = useState(0);
  const settle = (e: any) => {
    const i = Math.max(0, Math.min(urls.length - 1, Math.round(e.nativeEvent.contentOffset.x / W)));
    if (i !== idx) { setIdx(i); onIndexChange?.(i); }
  };
  const current = urls[idx] || urls[0];
  return (
    <View style={StyleSheet.absoluteFill}>
      <Image source={{ uri: current }} style={StyleSheet.absoluteFill} resizeMode="cover" blurRadius={28} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.35)' }]} />
      {urls.length > 1 ? (
        <FlatList
          data={urls} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
          keyExtractor={(u, i) => `${i}-${u}`} onMomentumScrollEnd={settle}
          getItemLayout={(_, i) => ({ length: W, offset: W * i, index: i })}
          initialNumToRender={2} windowSize={3} nestedScrollEnabled
          renderItem={({ item: u }) => <Image source={{ uri: u }} style={{ width: W, height: '100%' }} resizeMode="contain" />}
        />
      ) : (
        <Image source={{ uri: urls[0] }} style={StyleSheet.absoluteFill} resizeMode="contain" />
      )}
      {urls.length > 1 && (
        <>
          <View pointerEvents="none" style={[soundStyles.counter, { top: topOffset + 44 }]}><Text style={soundStyles.counterText}>{idx + 1}/{urls.length}</Text></View>
          <View pointerEvents="none" style={[soundStyles.dots, { top: topOffset + 78 }]}>
            {urls.map((_, i) => <View key={i} style={[soundStyles.dot, i === idx && soundStyles.dotOn]} />)}
          </View>
        </>
      )}
    </View>
  );
}

const soundStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, alignSelf: 'flex-start', maxWidth: '100%', backgroundColor: 'rgba(0,0,0,0.38)', borderRadius: 16, paddingLeft: 10, paddingRight: 6, paddingVertical: 6 },
  text: { color: '#fff', fontSize: 13, fontWeight: '600' },
  useTag: { backgroundColor: 'rgba(0,255,136,0.2)', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  useTagText: { color: '#00ff88', fontSize: 11, fontWeight: '800' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: 'rgba(0,0,0,0.42)', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
  chipOn: { borderWidth: 1, borderColor: '#00ff88' },
  chipText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  by: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  byText: { color: '#d8ffe9', fontSize: 12.5, fontWeight: '700' },
  counter: { position: 'absolute', alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3 },
  counterText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  dots: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.4)' },
  dotOn: { backgroundColor: '#00ff88', width: 16 },
});

const VideoPost = memo(function VideoPost({
  item, activePostId, onLike, onComment, onGift, onFollow, onUserPress, onShare, onSaveMedia, onDelete, onReport, user, onView, followStatusMap,
  vibeRoomMap, topOffset, isOffline, onRepost, onUseSound, preload = false, preloadDelay = 0, keepPrev = false,
}: {
  preload?: boolean; preloadDelay?: number; keepPrev?: boolean;
  item: Post; activePostId: string | null; onLike: (post: Post) => void; onComment: (post: Post) => void;
  onGift: (post: Post) => void; onFollow: (userId: string, isFollowing: boolean) => Promise<void>;
  onUserPress: (userId: string) => void; onShare: (post: Post) => void; onSaveMedia: (post: Post) => void;
  onDelete: (post: Post) => void; onReport: (post: Post) => void;
  user: any; onView: (postId: string) => void; followStatusMap: Map<string, boolean>;
  vibeRoomMap: Map<string, VibeRoomPreview>; topOffset: number; isOffline: boolean;
  onRepost: (post: Post) => void; onUseSound: (post: Post) => void;
}) {
  const { t } = useTranslation();
  const navigation = useNavigation<any>();
  const isActive  = activePostId === item.id;
  const [isPlaying,        setIsPlaying]        = useState(false);
  const [isMuted,          setIsMuted]          = useState(false);
  const [checkingFollow,   setCheckingFollow]   = useState(false);
  const [positionMs,       setPositionMs]       = useState(0);
  const [durationMs,       setDurationMs]       = useState(0);
  const [shouldLoad,       setShouldLoad]       = useState(false);
  const [preloadVideo,     setPreloadVideo]     = useState(false);   // buffering quietly while waiting its turn
  const [showEndScreen,    setShowEndScreen]    = useState(false);
  // ✅ NEW: local-vs-remote playable URI (disk cache) + per-video error
  // state, so a failed/offline video shows a clear message instead of a
  // silent black screen or a raw console-only error.
  const [playableUri, setPlayableUri] = useState<string>(() => getInitialPlayableUri(item.media_url || ''));
  const [usedRawFallback, setUsedRawFallback] = useState(false);
  const [videoError,  setVideoError]  = useState(false);
  const [retryKey,    setRetryKey]    = useState(0);         // changing it reloads the player
  const [reconnecting, setReconnecting] = useState(false);   // 'poor connection' — we are retrying quietly
  const [buffering,   setBuffering]   = useState(false);
  const [hasFrame,    setHasFrame]    = useState(false);   // ⚡ false = the video has nothing on screen yet
  const posterUri = videoPosterUrl(item.raw_media_url || item.media_url);
  const failCountRef  = useRef(0);
  // ✅ NEW: three-dot menu state
  const [menuVisible,      setMenuVisible]      = useState(false);
  const [boostVisible,     setBoostVisible]     = useState(false);
  // ✅ NEW: Co-Watch / Watch Together bottom-sheet state
  const [cowatchModalVisible, setCowatchModalVisible] = useState(false);

  const isFollowing  = followStatusMap.get(item.user_id) || false;
  const videoRef     = useRef<any>(null);
  const viewedRef    = useRef(false);
  // 🆕 Separate audio player for item.music_url (background music added in
  // create.tsx). This was fetched from the DB but never actually played
  // anywhere — the video posted fine, the music just never started. There's
  // no native muxing step baking music into the video file itself (see
  // create.tsx's postData.music_url — it's saved as its own field, not
  // merged into media_url), so this plays it as a second, synced track
  // client-side instead.
  const musicPlayerRef = useRef<AudioPlayer | null>(null);
  const userId       = user?.id || (user as any)?.id;
  const isLiked      = userId ? item.liked_by?.includes(userId) : false;
  const isOwnPost    = userId === item.user_id;

  const vibeRoom = vibeRoomMap.get(item.id) || null;

  const effectKey        = item.video_effect || 'none';
  const effectInfo       = VIDEO_EFFECTS[effectKey] || VIDEO_EFFECTS['none'];
  const FILTER_TINT_MAP: Record<string, string> = {
    beauty: 'rgba(255,200,200,0.18)', vintage: 'rgba(180,120,60,0.25)',
    cool: 'rgba(100,180,255,0.22)',   warm: 'rgba(255,160,50,0.22)',
    dramatic: 'rgba(0,0,0,0.35)',     bright: 'rgba(255,255,200,0.18)',
    noir: 'rgba(0,0,0,0.5)',          neon: 'rgba(0,255,136,0.2)',
    sunset: 'rgba(255,80,80,0.25)',   cinematic: 'rgba(20,10,40,0.45)',
    golden: 'rgba(255,200,50,0.22)',  rose: 'rgba(255,100,150,0.22)',
    glitch: 'rgba(255,0,80,0.15)',
  };
  const tintColor =
    item.video_filter_tint ||
    effectInfo.tint ||
    (item.applied_filter && item.applied_filter !== 'original' ? FILTER_TINT_MAP[item.applied_filter] || null : null) ||
    null;
  const playbackRate     = item.playback_rate ?? effectInfo.rate ?? 1.0;
  const effectBadge      = effectInfo.badge || null;
  const effectBadgeColor = effectInfo.badgeColor || '#fff';

  // ✅ REMOVED: the animated "moves to 4 corners" watermark overlay that
  // used to render here. It was showing on top of the baked-in watermark
  // at the same time (see create.tsx's move of watermark baking to
  // download-time) — genuinely redundant and the actual cause of the
  // "two watermarks" duplication. In-feed playback is now always the
  // clean version; the watermark only ever appears on a downloaded copy.

  useEffect(() => {
    if (isActive) {
      // ⚡ pick saved file or internet only if no player exists yet — switching later would restart the video
      if (!shouldLoad && !preloadVideo) setPlayableUri(getInitialPlayableUri(item.media_url || ''));
      setShouldLoad(true);
      if (!viewedRef.current) { viewedRef.current = true; onView(item.id); }
      const t = setTimeout(() => { setIsPlaying(true); }, 50);
      return () => clearTimeout(t);
    } else {
      setIsPlaying(false);
      setShowEndScreen(false);
    }
  }, [isActive]);

  // ✅ NEW: videos coming up start buffering (paused, silent) BEFORE they are reached, one after another, so the
  // video being watched gets the internet first. Swiping to them is then instant.
  useEffect(() => {
    if (isActive || !preload) return;
    const tm = setTimeout(() => {
      if (!shouldLoad && !preloadVideo) setPlayableUri(getInitialPlayableUri(item.media_url || ''));
      setPreloadVideo(true);
    }, preloadDelay);
    return () => clearTimeout(tm);
  }, [isActive, preload, preloadDelay]);

  // ✅ NEW: let go of videos that are no longer close, to free memory and the phone's video decoders.
  useEffect(() => {
    if (!isActive && !preload && !keepPrev) { setShouldLoad(false); setPreloadVideo(false); }
  }, [isActive, preload, keepPrev]);

  // ⚡ a new or removed player has drawn nothing yet → show the picture again
  useEffect(() => { setHasFrame(false); }, [playableUri, retryKey]);
  useEffect(() => { if (!shouldLoad && !preloadVideo) setHasFrame(false); }, [shouldLoad, preloadVideo]);

  // ⚡ only a changed video link replaces what the player is using
  useEffect(() => {
    setVideoError(false);
    setPlayableUri(getInitialPlayableUri(item.media_url || ''));
  }, [item.media_url]);

  // ✅ NEW: internet is back → try again straight away
  useEffect(() => {
    if (!isOffline && (videoError || reconnecting)) {
      failCountRef.current = 0; setVideoError(false); setReconnecting(true); setRetryKey(k => k + 1);
    }
  }, [isOffline]);

  // 🆕 Load the background-music track for this post (if any) once it's
  // actually going to be shown, and unload it when this item is done being
  // relevant (unmounted, or the post scrolls fully out and music_url
  // changes on remount) — AudioPlayer instances hold real native resources,
  // so leaving them loaded for every post in a long feed would leak memory.
  // ✅ Uses expo-audio (createAudioPlayer), NOT expo-av — expo-av isn't
  // installed in this project and Audio.Sound.createAsync doesn't exist
  // here. createAudioPlayer is synchronous (returns the player immediately,
  // no await), unlike expo-av's async createAsync.
  const playStateRef = useRef({ isPlaying: false, isMuted: false });
  playStateRef.current = { isPlaying, isMuted };
  useEffect(() => {
    if (!shouldLoad || !item.music_url) return;
    let cancelled = false;
    const startMs = item.music_start_offset_ms ?? 0;
    const endMs = item.music_end_offset_ms ?? 0;
    let player: AudioPlayer | null = null;
    let sub: { remove: () => void } | null = null;
    try {
      player = acquireMusicPlayer(item.music_url);      // already loading / loaded → starts instantly
      player.volume = Math.min(Math.max(item.music_volume ?? 0.85, 0), 1);
      try { player.seekTo(startMs / 1000); } catch {}
      musicPlayerRef.current = player;
      // Start right away if the video is already playing (the sync effect below only
      // re-runs when isPlaying/isMuted change, so a player created AFTER that never got play()).
      if (playStateRef.current.isPlaying && !playStateRef.current.isMuted) { try { player.play(); } catch {} }
      // ✅ FIX: looping the whole track back to position 0 would undo the
      // trim on every repeat (the user picked a specific point in the song,
      // not "the beginning"). Looping is handled manually here instead — on
      // finish, seek back to the SAME trim point and keep playing, so the
      // chosen segment is what actually repeats.
      // 🆕 Also loops back once playback crosses music_end_offset_ms
      // (checked on the same status updates, which already fire
      // periodically during playback — no separate poll needed), so a
      // trimmed segment mid-song actually loops at its own end instead of
      // playing on into the rest of the track.
      sub = player.addListener('playbackStatusUpdate', (status: AudioStatus) => {
        if (!player || cancelled) return;
        const currentMs = ((status as any).currentTime || 0) * 1000;
        const hitEnd = endMs > startMs && currentMs >= endMs;
        if ((status as any).didJustFinish || hitEnd) {
          try { player.seekTo(startMs / 1000); player.play(); } catch (e) { /* player may have just been removed */ }
        }
      });
    } catch (e) {
      console.warn('Background music failed to load:', e);
    }
    return () => {
      cancelled = true;
      try { sub?.remove(); } catch {}
      releaseMusicPlayer(player);
      musicPlayerRef.current = null;
    };
  }, [shouldLoad, item.music_url]);

  // 🆕 Keep the music track in sync with the video's own play/pause/mute
  // state. This is client-side dual-track sync, not frame-perfect muxed
  // audio — good enough to make the music actually play in time with the
  // video, which is the actual bug (it wasn't playing AT ALL before this).
  useEffect(() => {
    const player = musicPlayerRef.current;
    if (!player) return;
    try {
      if (isPlaying && !isMuted) {
        player.play();
      } else {
        player.pause();
      }
    } catch (e) { /* player may have just been removed mid-toggle — safe to ignore */ }
  }, [isPlaying, isMuted, musicPlayerRef.current]);

  // ✅ react-native-video callbacks
  const handleLoad = useCallback((data: any) => {
    if (data?.duration) setDurationMs(data.duration * 1000);
  }, []);

  const lastStatusUpdate = useRef(0);
  const handleProgress = useCallback((data: { currentTime: number; playableDuration: number; seekableDuration: number }) => {
    const now = Date.now();
    if (now - lastStatusUpdate.current < 500) return;
    lastStatusUpdate.current = now;
    setPositionMs(data.currentTime * 1000);
  }, []);

  const handleEnd = useCallback(() => {
    setIsPlaying(false);
    setShowEndScreen(true);
  }, []);

  // ✅ FIXED: react-native-video seek uses seconds, not milliseconds
  const handleSeek = useCallback((ms: number) => {
    videoRef.current?.seek(ms / 1000);
    setPositionMs(ms);
  }, []);

  const handleFollow = async () => {
    if (checkingFollow || !userId) return;
    setCheckingFollow(true);
    try { await onFollow(item.user_id, isFollowing); }
    catch (e) { Alert.alert('Error', 'Follow update failed'); }
    finally { setCheckingFollow(false); }
  };

  const togglePlay = () => { setIsPlaying(prev => !prev); };
  const toggleMute = () => { setIsMuted(prev => !prev); };

  // ✅ NEW: Watch Together bottom-sheet handlers
  // FIX: 'Cowatch' is registered inside the nested ChatStack (the
  // "Messages" tab), not as a direct route of the tab navigator that
  // VideosScreen belongs to — so it must be reached with the nested
  // navigator syntax below, and the name must match ChatStack.tsx's
  // registration exactly ('Cowatch', not 'CoWatch').
  const handleAiMatchMe = useCallback(() => {
    setCowatchModalVisible(false);
    navigation.navigate('Messages', {
      screen: 'Cowatch',
      params: { conversationId: '', otherName: '', otherPhoto: '', isAiMatch: 'true' },
    });
  }, [navigation]);

  const handleWatchWithFriends = useCallback(() => {
    setCowatchModalVisible(false);
    navigation.navigate('Messages', { screen: 'MessagesHome' });
  }, [navigation]);

  const videoStyle = { width, height };
  const { heart, pop } = useHeartPop();
  const gestures = usePostGestures({
    onSingle: togglePlay,
    onDouble: () => { pop(!isLiked); onLike(item); },
    onSwipeLeft: () => onComment(item),
  });

  return (
    <View style={styles.videoContainer}>
      <View style={styles.videoBackground} />

      {/* the View listens for taps and swipes (TouchableOpacity does not pass touch events on) */}
      <View style={styles.videoTouchable} collapsable={false} {...gestures}>
      <TouchableOpacity style={styles.videoTouchable} onLongPress={() => onSaveMedia(item)} delayLongPress={500} activeOpacity={0.9}>
        {(shouldLoad || preloadVideo) && !videoError ? (
          <Video
            key={retryKey}
            ref={videoRef}
            source={{ uri: playableUri || item.media_url || '' }}
            {...({ bufferConfig: { minBufferMs: 2000, maxBufferMs: 12000, bufferForPlaybackMs: 1000, bufferForPlaybackAfterRebufferMs: 2000 } } as any)}
            style={videoStyle}
            resizeMode="contain"
            repeat
            muted={isMuted}
            paused={!isPlaying}
            rate={playbackRate}
            volume={item.original_volume ?? 1}
            onLoad={handleLoad}
            onProgress={(p: any) => { if (!hasFrame && p?.currentTime > 0) setHasFrame(true); handleProgress(p); }}
            onEnd={handleEnd}
            onError={(err) => {
              console.log('Video error:', err);
              const remote = item.media_url || '';
              // ⚡ a damaged saved file → delete it and play from the internet
              if (playableUri.startsWith('file') && /^https?:/.test(remote)) { forgetVideo(remote); setPlayableUri(remote); return; }
              // ⚡ internet dropped but this video is saved → play the saved copy
              if (isOffline && localVideoUri(remote) && playableUri !== localVideoUri(remote)) { setPlayableUri(localVideoUri(remote)!); return; }
              // Data saver safety net: if the smaller version isn't ready/available, play the original file instead of failing.
              if (!usedRawFallback && item.raw_media_url && item.raw_media_url !== item.media_url && playableUri === item.media_url) {
                setUsedRawFallback(true); setPlayableUri(item.raw_media_url); return;
              }
              // ✅ FIX: this only logged before — a failed video (no
              // internet, bad cache, expired URL, etc.) just showed a
              // silent black screen forever with zero indication of what
              // went wrong. Now shows a clear, dedicated overlay below.
              // ✅ CHANGED: a failed load on a weak network is retried quietly (a few times, waiting a little
              // longer each time) while the top banner says the connection is poor. Only a video that
              // keeps failing on a GOOD connection shows the error card.
              if (failCountRef.current < 6) {
                failCountRef.current += 1;
                setReconnecting(true);
                setTimeout(() => setRetryKey(k => k + 1), Math.min(1500 * Math.pow(2, failCountRef.current - 1), 12000));
                return;
              }
              setReconnecting(false);
              setVideoError(true);
            }}
            onBuffer={({ isBuffering }: any) => setBuffering(!!isBuffering)}
            onReadyForDisplay={() => { setHasFrame(true); failCountRef.current = 0; setReconnecting(false); }}
            ignoreSilentSwitch="ignore"
            disableFocus
            mixWithOthers="mix"
            playInBackground={false}
            playWhenInactive={false}
            bufferConfig={videoBufferConfig()}
          />
        ) : (reconnecting && !videoError) ? (
          <View style={[videoStyle, { backgroundColor: '#0b0b0b', justifyContent: 'center', alignItems: 'center' }]}>
            <ActivityIndicator size="large" color="#00ff88" />
            <Text style={{ color: '#9a9a9a', fontSize: 12, marginTop: 10 }}>Poor connection — retrying…</Text>
          </View>
        ) : videoError ? (
          // ✅ NEW: clear, specific message instead of a black screen or a
          // raw error — distinguishes "no internet" from any other failure,
          // and offers a retry that re-checks the cache/re-downloads.
          <View style={[videoStyle, { backgroundColor: '#111', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 40 }]}>
            <Feather name={isOffline ? 'wifi-off' : 'alert-circle'} size={40} color="#666" />
            <Text style={{ color: '#fff', fontSize: 15, fontWeight: '700', marginTop: 14, textAlign: 'center' }}>
              {isOffline ? 'No internet connection' : "Couldn't load this video"}
            </Text>
            <Text style={{ color: '#888', fontSize: 13, marginTop: 6, textAlign: 'center' }}>
              {isOffline ? 'Please connect to Wi-Fi or mobile data.' : 'Check your connection and try again.'}
            </Text>
            <View {...stopTouch}>
            <TouchableOpacity
              style={{ marginTop: 16, backgroundColor: '#00ff88', paddingHorizontal: 20, paddingVertical: 8, borderRadius: 20 }}
              onPress={() => {
                failCountRef.current = 0; setReconnecting(true); setRetryKey(k => k + 1);
                setVideoError(false);
                setPlayableUri(getInitialPlayableUri(item.media_url || ''));
                ensureVideoCached(item.media_url || '').then(localUri => {
                  if (localUri) setPlayableUri(localUri);
                  else if (isOffline) setVideoError(true);
                });
              }}
            >
              <Text style={{ color: '#000', fontWeight: '700', fontSize: 13 }}>Retry</Text>
            </TouchableOpacity>
            </View>
          </View>
        ) : (
          <View style={[videoStyle, { backgroundColor: '#111', justifyContent: 'center', alignItems: 'center' }]}>
            <ActivityIndicator size="large" color="#00ff88" />
          </View>
        )}
        {/* ⚡ until the video appears: show the post's picture with a loading circle instead of black */}
        {!hasFrame && !videoError && (
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, width, height, justifyContent: 'center', alignItems: 'center' }}>
            {!!posterUri && <Image source={{ uri: posterUri }} style={{ position: 'absolute', width, height }} resizeMode="contain" blurRadius={2} fadeDuration={0} />}
            <ActivityIndicator size="large" color="#ffffff" />
            {reconnecting && <Text style={{ color: '#ffffff', fontSize: 12, marginTop: 10 }}>Poor connection — retrying…</Text>}
          </View>
        )}
        {hasFrame && buffering && shouldLoad && !videoError && !reconnecting && (
          <View pointerEvents="none" style={{ position: 'absolute', alignSelf: 'center', top: '46%' }}>
            <ActivityIndicator size="small" color="#ffffff" />
          </View>
        )}

        {tintColor && (<View style={[styles.filterTintOverlay, { backgroundColor: tintColor }]} pointerEvents="none" />)}

        {item.vibe_type && VIBE_TYPES[item.vibe_type] && (
          <View pointerEvents="none" style={[styles.vibeBadge, { top: topOffset + 40, backgroundColor: VIBE_TYPES[item.vibe_type].color + '22', borderColor: VIBE_TYPES[item.vibe_type].color }]}>
            <Text style={styles.vibeBadgeEmoji}>{VIBE_TYPES[item.vibe_type].emoji}</Text>
            <Text style={[styles.vibeBadgeText, { color: VIBE_TYPES[item.vibe_type].color }]}>{VIBE_TYPES[item.vibe_type].label.toUpperCase()}</Text>
          </View>
        )}

        {effectBadge && (
          <View style={[styles.effectBadge, { backgroundColor: `${effectBadgeColor}22`, borderColor: effectBadgeColor }]}>
            <Text style={[styles.effectBadgeText, { color: effectBadgeColor }]}>{effectBadge}</Text>
          </View>
        )}

        {/* ✅ REMOVED: floating watermark overlay — see the removal note
            near wmX/wmY above for why. */}

        {!isPlaying && (
          <View style={styles.playOverlay}>
            <View style={styles.playButton}>
              <Feather name="play" size={64} color="#00ff88" />
            </View>
          </View>
        )}
      </TouchableOpacity>
      </View>
      {heart}

      <EntryChip postId={String(item.id)} top={topOffset + 6} left={72} />

      {/* ✅ NEW: Three-dot menu button — top right */}
      <TouchableOpacity
        style={[styles.menuDotBtn, { top: topOffset }]}
        onPress={() => setMenuVisible(true)}
        activeOpacity={0.8}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <Feather name="more-vertical" size={22} color="#fff" />
      </TouchableOpacity>

      {/* ✅ NEW: standalone download button — always visible, single tap, no menu needed */}
      <TouchableOpacity
        style={[styles.downloadBtn, { top: topOffset }]}
        onPress={() => onSaveMedia(item)}
        activeOpacity={0.8}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <Feather name="download" size={20} color="#fff" />
      </TouchableOpacity>

      <BoostSheet visible={boostVisible} postId={item.id} onClose={() => setBoostVisible(false)} />

      {/* ✅ NEW: Three-dot menu modal */}
      <Modal
        visible={menuVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setMenuVisible(false)}
      >
        <TouchableOpacity
          style={menuStyles.backdrop}
          activeOpacity={1}
          onPress={() => setMenuVisible(false)}
        >
          <View style={menuStyles.sheet}>
            <View style={menuStyles.handle} />

            {/* Save Video */}
            <TouchableOpacity
              style={menuStyles.row}
              activeOpacity={0.7}
              onPress={() => {
                setMenuVisible(false);
                setTimeout(() => onSaveMedia(item), 200);
              }}
            >
              <View style={menuStyles.iconWrap}>
                <Feather name="download" size={20} color="#00ff88" />
              </View>
              <View style={menuStyles.rowText}>
                <Text style={menuStyles.rowTitle}>Save Video</Text>
                <Text style={menuStyles.rowSub}>Download with watermark & effects</Text>
              </View>
            </TouchableOpacity>

            {/* Share */}
            <TouchableOpacity
              style={menuStyles.row}
              activeOpacity={0.7}
              onPress={() => {
                setMenuVisible(false);
                setTimeout(() => onShare(item), 200);
              }}
            >
              <View style={menuStyles.iconWrap}>
                <Feather name="share-2" size={20} color="#fff" />
              </View>
              <View style={menuStyles.rowText}>
                <Text style={menuStyles.rowTitle}>Share</Text>
                <Text style={menuStyles.rowSub}>Share this video with friends</Text>
              </View>
            </TouchableOpacity>

            {/* Report — only shown for other people's posts */}
            {!isOwnPost && (
              <TouchableOpacity
                style={menuStyles.row}
                activeOpacity={0.7}
                onPress={() => {
                  setMenuVisible(false);
                  setTimeout(() => onReport(item), 200);
                }}
              >
                <View style={menuStyles.iconWrap}>
                  <Feather name="flag" size={20} color="#ff4444" />
                </View>
                <View style={menuStyles.rowText}>
                  <Text style={[menuStyles.rowTitle, { color: '#ff4444' }]}>Report</Text>
                  <Text style={menuStyles.rowSub}>Let us know what's wrong</Text>
                </View>
              </TouchableOpacity>
            )}

            {/* Delete — only shown for own posts */}
            {isOwnPost && (
              <TouchableOpacity style={menuStyles.row} activeOpacity={0.7} onPress={() => { setMenuVisible(false); setTimeout(() => setBoostVisible(true), 200); }}>
                <View style={menuStyles.iconWrap}><Feather name="zap" size={20} color="#00ff88" /></View>
                <View style={menuStyles.rowText}>
                  <Text style={menuStyles.rowTitle}>Boost post</Text>
                  <Text style={menuStyles.rowSub}>Show it to more people for 24 hours</Text>
                </View>
              </TouchableOpacity>
            )}

            {isOwnPost && (
              <TouchableOpacity
                style={menuStyles.row}
                activeOpacity={0.7}
                onPress={() => {
                  setMenuVisible(false);
                  setTimeout(() => {
                    Alert.alert('Delete Video', 'Permanently delete this video? This cannot be undone.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Delete', style: 'destructive', onPress: () => onDelete(item) },
                    ]);
                  }, 200);
                }}
              >
                <View style={menuStyles.iconWrap}>
                  <Feather name="trash-2" size={20} color="#ff4444" />
                </View>
                <View style={menuStyles.rowText}>
                  <Text style={[menuStyles.rowTitle, { color: '#ff4444' }]}>Delete Video</Text>
                  <Text style={menuStyles.rowSub}>Permanently remove this video</Text>
                </View>
              </TouchableOpacity>
            )}

            <TouchableOpacity style={menuStyles.cancelBtn} onPress={() => setMenuVisible(false)} activeOpacity={0.7}>
              <Text style={menuStyles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ✅ NEW: Watch Together bottom sheet — replaces the old Alert.alert.
          FIX: this must live in VideoPost's own return (same scope as the
          Co-Watch button and its state/handlers above) — it was previously
          pasted after the shared report modal in VideosScreen, a different
          component, which is why cowatchModalVisible/handleAiMatchMe etc.
          weren't in scope there. */}
      <Modal visible={cowatchModalVisible} transparent animationType="slide" onRequestClose={() => setCowatchModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={cowatchStyles.sheet}>
            <View style={cowatchStyles.handle} />

            <View style={cowatchStyles.header}>
              <View style={cowatchStyles.headerIcon}>
                <Feather name="users" size={22} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={cowatchStyles.title}>Watch Together</Text>
                <Text style={cowatchStyles.subtitle}>Choose how you'd like to co-watch this video</Text>
              </View>
            </View>

            <TouchableOpacity style={[cowatchStyles.option, cowatchStyles.optionFriends]} onPress={handleWatchWithFriends} activeOpacity={0.8}>
              <View style={[cowatchStyles.optionIcon, cowatchStyles.optionIconFriends]}>
                <Feather name="users" size={20} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={cowatchStyles.optionTitle}>Watch with Friends</Text>
                <Text style={cowatchStyles.optionSubtitle}>Invite your friends to join and watch together in real-time.</Text>
              </View>
              <Feather name="chevron-right" size={20} color="#00ff88" />
            </TouchableOpacity>

            <TouchableOpacity style={[cowatchStyles.option, cowatchStyles.optionAi]} onPress={handleAiMatchMe} activeOpacity={0.8}>
              <View style={[cowatchStyles.optionIcon, cowatchStyles.optionIconAi]}>
                <Feather name="cpu" size={20} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={cowatchStyles.optionTitle}>AI Match Me</Text>
                <Text style={cowatchStyles.optionSubtitle}>Let AI find someone with similar vibes to watch with.</Text>
              </View>
              <Feather name="chevron-right" size={20} color="#a78bfa" />
            </TouchableOpacity>

            <TouchableOpacity style={cowatchStyles.cancelBtn} onPress={() => setCowatchModalVisible(false)} activeOpacity={0.7}>
              <Text style={cowatchStyles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <View style={styles.videoInfo}>
        <RepostChip item={item} isOwnPost={isOwnPost} onRepost={onRepost} />
        <View style={styles.userInfoOverlay}>
          <TouchableOpacity style={styles.userInfoContent} onPress={() => onUserPress(item.user_id)} activeOpacity={0.7}>
            {item.user_photo_url ? <Image source={{ uri: item.user_photo_url }} style={styles.videoUserAvatar} /> : <View style={[styles.videoUserAvatar, styles.avatarPlaceholder]}><Feather name="user" size={20} color="#00ff88" /></View>}
            <View style={styles.videoUserDetails}>
              <Text style={styles.videoDisplayName}>{item.display_name}</Text>
              <Text style={styles.videoUsername}>@{item.username}</Text>
            </View>
          </TouchableOpacity>
          {!isOwnPost && (
            <TouchableOpacity style={[styles.followButtonVideo, isFollowing && styles.followingButtonVideo, checkingFollow && styles.disabled]} onPress={handleFollow} disabled={checkingFollow} activeOpacity={0.7}>
              <Text style={[styles.followButtonTextVideo, isFollowing && styles.followingButtonTextVideo]}>{checkingFollow ? '...' : isFollowing ? t.common.following : t.common.follow}</Text>
            </TouchableOpacity>
          )}
        </View>
        {(item.caption || (item as any).boost_id) && <Text style={styles.videoCaption} numberOfLines={3}>{(item as any).boost_id ? '🚀 Boosted · ' : ''}{item.caption}</Text>}
        {item.location && (<View style={styles.locationContainer}><Feather name="map-pin" size={12} color="#00ff88" /><Text style={styles.locationText}>{item.location}</Text></View>)}

        {!!item.music_name && item.media_type !== 'voice' && <SoundRow item={item} onUseSound={onUseSound} />}

        {item.vibe_type === 'marketplace' && (() => {
          const listingIdFromColumn = (item as any).marketplace_listing_id as string | null | undefined;
          const listingIdFromPublicId = (item as any).cloudinary_public_id?.startsWith('marketplace_listing_')
            ? (item as any).cloudinary_public_id.replace('marketplace_listing_', '')
            : null;
          const listingId = listingIdFromColumn || listingIdFromPublicId;
          if (!listingId) return null;
          const price = (item as any).marketplace_price
            || item.caption?.match(/(\d+) coins/)?.[1]
            || '';
          return (
            <TouchableOpacity
              style={videoShopStyles.shopBtn}
              onPress={() => navigation.navigate('MarketplaceListing', { listingId })}
              activeOpacity={0.85}
            >
              <Text style={videoShopStyles.shopBtnIcon}>🛍️</Text>
              <Text style={videoShopStyles.shopBtnText}>
                Shop Now{price ? ` — ${price} coins` : ''}
              </Text>
              <Feather name="chevron-right" size={14} color="#000" />
            </TouchableOpacity>
          );
        })()}
      </View>

      <View style={styles.actionsRight}>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onLike(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}>
            <MaterialCommunityIcons name={isLiked ? 'heart' : 'heart-outline'} size={32} color="#00ff88" />
          </View>
          <Text style={[styles.actionTextRight, { color: '#00ff88' }]}>{item.likes_count}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onComment(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><Feather name="message-circle" size={30} color="#00ff88" /></View>
          <Text style={[styles.actionTextRight, { color: '#00ff88' }]}>{item.comments_count}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onShare(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><Feather name="share" size={28} color="#00ff88" /></View>
          <Text style={[styles.actionTextRight, { color: '#00ff88' }]}>{(item.shares_count || 0) > 0 ? fmtCount(item.shares_count || 0) : 'Share'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onGift(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><MaterialCommunityIcons name="gift-outline" size={32} color="#ffd700" /></View>
          <Text style={styles.actionTextRightGold}>{item.coins_received > 0 ? item.coins_received.toFixed(0) : 'Gift'}</Text>
        </TouchableOpacity>

        {/* Co-Watch button */}
        <TouchableOpacity
          style={styles.actionButtonRight}
          onPress={() => setCowatchModalVisible(true)}
          activeOpacity={0.7}
        >
          <View style={styles.iconContainer}>
            <Feather name="users" size={28} color="#fff" />
          </View>
          <Text style={styles.actionTextRight}>Watch</Text>
        </TouchableOpacity>

        {/* Vibe Room button */}
        {vibeRoom && vibeRoom.status !== 'ended' && (
          <TouchableOpacity
            style={styles.actionButtonRight}
            onPress={() => navigation.navigate('VibeRoom', { id: vibeRoom.id })}
            activeOpacity={0.7}
          >
            <View style={[styles.iconContainer, { position: 'relative' }]}>
              <MaterialCommunityIcons name="television-play" size={28} color={vibeRoom.status === 'live' ? '#ff4444' : '#00ff88'} />
              {vibeRoom.status === 'live' && (
                <View style={{ position: 'absolute', top: 0, right: 0, width: 8, height: 8, borderRadius: 4, backgroundColor: '#ff4444' }} />
              )}
            </View>
            <Text style={[styles.actionTextRight, { color: vibeRoom.status === 'live' ? '#ff4444' : '#00ff88', fontSize: 9 }]}>
              {vibeRoom.status === 'live' ? '🔴 LIVE' : '⏰ Soon'}
            </Text>
          </TouchableOpacity>
        )}

        {/* ✅ REMOVED: manual mute button. isMuted/toggleMute are kept (still
            drive the actual <Video muted={isMuted}/> prop above) — just no
            visible control, so sound always plays by default now. */}
        {/* ✅ REMOVED: public view-count badge — views_count is still tracked
            (below) for the ranking algorithm, just no longer shown on the post. */}
        {!!item.music_name && item.media_type !== 'voice' && (
          <View style={{ marginTop: 6 }}>
            <SpinningDisc cover={item.music_cover} avatar={item.user_photo_url} spinning={activePostId === item.id} onPress={() => onUseSound(item)} />
          </View>
        )}

        {item.coins_received > 0 && (<View style={styles.coinsOverlay}><MaterialCommunityIcons name="diamond" size={20} color="#ffd700" /><Text style={styles.coinsOverlayText}>{item.coins_received.toFixed(2)}</Text></View>)}
      </View>

      <VideoSeekBar positionMs={positionMs} durationMs={durationMs} onSeek={handleSeek} isVisible={isActive && durationMs > 0} />

      {/* End screen */}
      {showEndScreen && isActive && (
        <View style={endScreenStyles.overlay}>
          <View style={endScreenStyles.bg} />
          <View style={endScreenStyles.watermarkBlock} pointerEvents="none">
            <Image source={require('../assets/images/adaptive-icon.png')} style={endScreenStyles.watermarkIcon} resizeMode="contain" />
            <Text style={endScreenStyles.watermarkTitle}>LumVibe</Text>
            <Text style={endScreenStyles.watermarkSub}>Discover more creators on LumVibe</Text>
          </View>
          <View style={endScreenStyles.divider} />
          <View style={endScreenStyles.statsRow}>
            <View style={endScreenStyles.statItem}>
              <Feather name="heart" size={18} color="#00ff88" />
              <Text style={endScreenStyles.statValue}>{item.likes_count.toLocaleString()}</Text>
              <Text style={endScreenStyles.statLabel}>Likes</Text>
            </View>
            <View style={endScreenStyles.statDivider} />
            <View style={endScreenStyles.statItem}>
              <Feather name="message-circle" size={18} color="#00ff88" />
              <Text style={endScreenStyles.statValue}>{item.comments_count.toLocaleString()}</Text>
              <Text style={endScreenStyles.statLabel}>Comments</Text>
            </View>
            <View style={endScreenStyles.statDivider} />
            <View style={endScreenStyles.statItem}>
              <MaterialCommunityIcons name="gift-outline" size={18} color="#ffd700" />
              <Text style={[endScreenStyles.statValue, { color: '#ffd700' }]}>{item.coins_received > 0 ? item.coins_received.toFixed(0) : '0'}</Text>
              <Text style={endScreenStyles.statLabel}>Gifts</Text>
            </View>
            <View style={endScreenStyles.statDivider} />
            <View style={endScreenStyles.statItem}>
              <Feather name="eye" size={18} color="#00ff88" />
              <Text style={endScreenStyles.statValue}>{item.views_count.toLocaleString()}</Text>
              <Text style={endScreenStyles.statLabel}>Views</Text>
            </View>
          </View>
          <View style={endScreenStyles.creatorRow}>
            {item.user_photo_url
              ? <Image source={{ uri: item.user_photo_url }} style={endScreenStyles.creatorAvatar} />
              : <View style={[endScreenStyles.creatorAvatar, endScreenStyles.avatarFallback]}><Feather name="user" size={18} color="#00ff88" /></View>
            }
            <View style={{ flex: 1 }}>
              <Text style={endScreenStyles.creatorName}>{item.display_name}</Text>
              <Text style={endScreenStyles.creatorUsername}>@{item.username}</Text>
            </View>
            {!isOwnPost ? (
              <TouchableOpacity
                style={[endScreenStyles.followBtn, isFollowing && endScreenStyles.followingBtn]}
                onPress={handleFollow}
                activeOpacity={0.8}
              >
                <Text style={[endScreenStyles.followBtnText, isFollowing && endScreenStyles.followingBtnText]}>
                  {isFollowing ? 'Following' : '+ Follow'}
                </Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={endScreenStyles.deleteBtn}
                onPress={() => {
                  setShowEndScreen(false);
                  Alert.alert('Delete Post', 'Permanently delete this video? This cannot be undone.', [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Delete', style: 'destructive', onPress: () => onDelete(item) },
                  ]);
                }}
                activeOpacity={0.8}
              >
                <Feather name="trash-2" size={14} color="#ff4444" />
                <Text style={endScreenStyles.deleteBtnText}>Delete</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* ✅ FIXED: Replay uses react-native-video API — seek(0) + setIsPlaying */}
          <TouchableOpacity
            style={endScreenStyles.replayBtn}
            activeOpacity={0.85}
            onPress={() => {
              setShowEndScreen(false);
              setPositionMs(0);
              videoRef.current?.seek(0);
              try { musicPlayerRef.current?.seekTo((item.music_start_offset_ms ?? 0) / 1000); } catch {}
              setIsPlaying(true);
            }}
          >
            <Feather name="rotate-ccw" size={22} color="#000" />
            <Text style={endScreenStyles.replayBtnText}>Replay</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
// ✅ FIXED: areEqual only checks real props — isMuted removed (it's internal state, not a prop)
}, (prev, next) =>
  prev.item.id              === next.item.id &&
  prev.item.likes_count     === next.item.likes_count &&
  prev.item.liked_by?.length === next.item.liked_by?.length &&
  prev.item.comments_count  === next.item.comments_count &&
  prev.item.coins_received  === next.item.coins_received &&
  prev.item.shares_count    === next.item.shares_count &&
  prev.item.reposts_count   === next.item.reposts_count &&
  prev.item.reposted_by_me  === next.item.reposted_by_me &&
  prev.item.reposted_by_name === next.item.reposted_by_name &&
  prev.activePostId         === next.activePostId
);

// ─── (FFmpeg tint filter builder removed — watermark/filter baking now happens
// server-side via Cloudinary eager transform at upload time. See create.tsx
// uploadVideoToCloudinary(). handleSaveMedia below just downloads the
// pre-baked watermarked_url when available.) ────────────────────────────────

// ─── FLOATING CHAMPION (moved here from the old Home feed) ───────────────────
// ⚡ Screen gestures. Uses plain touch events, so scrolling up/down and photo sliding still work.
function usePostGestures(actions: { onSingle?: () => void; onDouble: () => void; onSwipeLeft?: () => void }) {
  const act = useRef(actions); act.current = actions;
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const lastTap = useRef(0);
  const timer = useRef<any>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    onTouchStart: (e: any) => {
      const n = e.nativeEvent;
      start.current = n.touches.length === 1 ? { x: n.pageX, y: n.pageY, t: Date.now() } : null;
    },
    onTouchCancel: () => { start.current = null; },
    onTouchEnd: (e: any) => {
      const a = start.current; start.current = null;
      if (!a) return;
      const dx = e.nativeEvent.pageX - a.x, dy = e.nativeEvent.pageY - a.y, now = Date.now();
      if (dx < -70 && Math.abs(dx) > Math.abs(dy) * 2) { act.current.onSwipeLeft?.(); return; }
      if (Math.abs(dx) > 12 || Math.abs(dy) > 12 || now - a.t > 300) return;   // a scroll or a long press
      clearTimeout(timer.current);
      if (now - lastTap.current < 280) { lastTap.current = 0; act.current.onDouble(); return; }
      lastTap.current = now;
      timer.current = setTimeout(() => act.current.onSingle?.(), 280);          // wait to see if a 2nd tap comes
    },
  };
}
const stopTouch = { onTouchStart: (e: any) => e.stopPropagation(), onTouchEnd: (e: any) => e.stopPropagation() };

function useHeartPop() {
  const anim = useRef(new Animated.Value(0)).current;
  const [liked, setLiked] = useState(true);
  const pop = (nowLiked: boolean) => {
    setLiked(nowLiked); anim.setValue(0);
    Animated.timing(anim, { toValue: 1, duration: 700, useNativeDriver: true }).start();
  };
  const heart = (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
      <Animated.Text style={{ fontSize: 96, opacity: anim.interpolate({ inputRange: [0, 0.1, 0.7, 1], outputRange: [0, 1, 1, 0] }),
        transform: [{ scale: anim.interpolate({ inputRange: [0, 0.25, 0.4, 1], outputRange: [0.3, 1.2, 1, 1] }) }] }}>
        {liked ? '💚' : '💔'}
      </Animated.Text>
    </View>
  );
  return { heart, pop };
}

function FloatingChampion({ winner, onPress, isOfficial, top }: { winner: WeeklyWinner; onPress: () => void; isOfficial: boolean; top: number }) {
  const pulse     = useRef(new Animated.Value(0)).current;
  const ringScale = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 1000, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 1000, useNativeDriver: true }),
    ])).start();
    Animated.loop(Animated.sequence([
      Animated.timing(ringScale, { toValue: 1.55, duration: 1400, useNativeDriver: true }),
      Animated.timing(ringScale, { toValue: 1,    duration: 0,    useNativeDriver: true }),
    ])).start();
  }, []);
  // ⚡ the circle can be dragged anywhere; the phone remembers where it was left
  const pos = useRef(new Animated.ValueXY()).current;
  const saved = useRef({ x: 0, y: 0 });
  const topRef = useRef(top); topRef.current = top;
  const POS_FILE = FileSystem.documentDirectory + 'champion-pos.json';
  const keepInside = (x: number, y: number) => ({
    x: Math.max(-(width - 90), Math.min(6, x)),
    y: Math.max(50 - topRef.current, Math.min(height - topRef.current - 240, y)),
  });
  useEffect(() => {
    FileSystem.readAsStringAsync(POS_FILE).then(text => {
      const p = JSON.parse(text);
      saved.current = keepInside(p.x, p.y);
      pos.setValue(saved.current);
    }).catch(() => {});
  }, []);
  const drop = (dx: number, dy: number) => {
    saved.current = keepInside(saved.current.x + dx, saved.current.y + dy);
    pos.setValue(saved.current);
    FileSystem.writeAsStringAsync(POS_FILE, JSON.stringify(saved.current)).catch(() => {});
  };
  const drag = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 6 || Math.abs(g.dy) > 6,   // a simple tap still opens the profile
    onPanResponderMove: (_, g) => pos.setValue(keepInside(saved.current.x + g.dx, saved.current.y + g.dy)),
    onPanResponderRelease: (_, g) => drop(g.dx, g.dy),
    onPanResponderTerminate: (_, g) => drop(g.dx, g.dy),
    onPanResponderTerminationRequest: () => false,
  })).current;
  const glowOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] });
  const ringOpacity = ringScale.interpolate({ inputRange: [1, 1.55], outputRange: [0.7, 0] });
  return (
    <Animated.View {...drag.panHandlers} style={[floatStyles.container, { top, transform: pos.getTranslateTransform() }]}>
    <TouchableOpacity style={{ alignItems: 'center', width: 62 }} onPress={onPress} activeOpacity={0.85}>
      <Animated.View style={[floatStyles.ring, { transform: [{ scale: ringScale }], opacity: ringOpacity }]} pointerEvents="none" />
      <Animated.View style={[floatStyles.halo, { opacity: glowOpacity }]} pointerEvents="none" />
      <LinearGradient colors={['#FFD700', '#FFA500', '#FFD700']} style={floatStyles.avatarBorder}>
        {winner.avatar_url
          ? <Image source={{ uri: winner.avatar_url }} style={floatStyles.avatar} />
          : <View style={[floatStyles.avatar, floatStyles.avatarFallback]}><Feather name="user" size={18} color="#FFD700" /></View>}
      </LinearGradient>
      <View style={floatStyles.crownWrap} pointerEvents="none"><Text style={floatStyles.crownText}>👑</Text></View>
      <View style={floatStyles.label}>
        <Text style={floatStyles.labelTop}>{isOfficial ? '#1 Champion' : 'Current Leader'}</Text>
        <Text style={floatStyles.labelName} numberOfLines={1}>{winner.display_name.length > 10 ? winner.display_name.slice(0, 10) + '…' : winner.display_name}</Text>
      </View>
    </TouchableOpacity>
    </Animated.View>
  );
}

const floatStyles = StyleSheet.create({
  container:      { position: 'absolute', right: 14, alignItems: 'center', zIndex: 60, width: 62 },
  ring:           { position: 'absolute', width: 62, height: 62, borderRadius: 31, borderWidth: 2, borderColor: '#FFD700', top: 0 },
  halo:           { position: 'absolute', width: 62, height: 62, borderRadius: 31, backgroundColor: '#FFD700', top: 0, shadowColor: '#FFD700', shadowOffset: { width: 0, height: 0 }, shadowOpacity: 1, shadowRadius: 18, elevation: 2 },
  avatarBorder:   { width: 62, height: 62, borderRadius: 31, padding: 2.5, justifyContent: 'center', alignItems: 'center' },
  avatar:         { width: 54, height: 54, borderRadius: 27, backgroundColor: '#111' },
  avatarFallback: { justifyContent: 'center', alignItems: 'center', backgroundColor: '#1a1a1a' },
  crownWrap:      { position: 'absolute', top: -13, alignSelf: 'center' },
  crownText:      { fontSize: 20 },
  label:          { marginTop: 5, backgroundColor: 'rgba(0,0,0,0.82)', borderRadius: 8, paddingHorizontal: 6, paddingVertical: 3, alignItems: 'center', borderWidth: 1, borderColor: '#FFD70055', width: 72, marginLeft: -5 },
  labelTop:       { color: '#FFD700', fontSize: 8, fontWeight: '800', letterSpacing: 0.4, textTransform: 'uppercase' },
  labelName:      { color: '#fff', fontSize: 10, fontWeight: '700', marginTop: 1 },
});

// ─── MEDIA POST: full-screen page for photo / voice / text posts ─────────────
// Video posts keep using VideoPost (unchanged). Everything else in the one
// combined feed uses this page, with the same like / comment / gift / share /
// follow controls and the same one-view-per-account counting (onView).
const TEXT_GRADIENTS: [string, string][] = [
  ['#0f2027', '#2c5364'], ['#41295a', '#2f0743'], ['#134e5e', '#71b280'],
  ['#8e2de2', '#4a00e0'], ['#c31432', '#240b36'], ['#1d976c', '#093028'], ['#f12711', '#b0480a'],
];
function hashStr(str: string): number { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0; return h; }
function fmtClock(sec: number): string { const s = Math.max(0, Math.floor(sec)); return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`; }

// Only one photo/voice/text-post sound may play at any moment: a new one stops the previous.
let stopCurrentPostAudio: (() => void) | null = null;

// ─── VOICE COMMENTS ─────────────────────────────────────────────────────────
const VOICE_MAX_SECONDS = 60;
let stopCurrentVoice: (() => void) | null = null;   // only one voice comment plays at a time
const playbackAudioMode = () => AudioModule.setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false, shouldPlayInBackground: false, interruptionMode: 'mixWithOthers' } as any).catch(() => {});

function VoiceBubble({ url, seconds, onStart }: { url: string; seconds: number; onStart: () => void }) {
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const player = useRef<AudioPlayer | null>(null);
  const sub = useRef<any>(null);
  const stop = useRef(() => {
    try { sub.current?.remove(); player.current?.pause(); player.current?.remove(); } catch {}
    sub.current = null; player.current = null; setPlaying(false); setPos(0);
  }).current;
  useEffect(() => () => stop(), []);
  const toggle = () => {
    const p = player.current;
    if (p) { if (playing) { p.pause(); setPlaying(false); } else { p.play(); setPlaying(true); } return; }
    stopCurrentVoice?.(); stopCurrentVoice = stop; onStart();
    try {
      const np = createAudioPlayer({ uri: url });
      player.current = np;
      sub.current = np.addListener('playbackStatusUpdate', (st: AudioStatus) => {
        setPos(st.currentTime || 0);
        if (st.didJustFinish) stop();
      });
      np.play(); setPlaying(true);
    } catch { stop(); }
  };
  return (
    <TouchableOpacity onPress={toggle} activeOpacity={0.8} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start', backgroundColor: '#1a1a1a', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, marginTop: 6 }}>
      <Feather name={playing ? 'pause' : 'play'} size={18} color="#00ff88" />
      <View style={{ width: 120, height: 4, borderRadius: 2, backgroundColor: '#333' }}>
        <View style={{ width: `${Math.min(100, (pos / (seconds || 1)) * 100)}%`, height: 4, borderRadius: 2, backgroundColor: '#00ff88' }} />
      </View>
      <Text style={{ color: '#aaa', fontSize: 12 }}>{fmtClock(playing ? pos : seconds)}</Text>
    </TouchableOpacity>
  );
}

// Mic button. Tap to record, then send or delete.
function VoiceRecorder({ onStart, onSend }: { onStart: () => void; onSend: (uri: string, seconds: number) => Promise<boolean> }) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [stage, setStage] = useState<'idle' | 'recording' | 'ready' | 'sending'>('idle');
  const [secs, setSecs] = useState(0);
  const began = useRef(0);
  const file = useRef('');
  const busy = useRef(false);

  const start = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const perm = await AudioModule.requestRecordingPermissionsAsync();
      if (!perm.granted) { Alert.alert('Microphone', 'Please allow the microphone to record a voice comment.'); return; }
      stopCurrentVoice?.(); onStart();
      await AudioModule.setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true } as any);
      await recorder.prepareToRecordAsync();
      recorder.record();
      began.current = Date.now(); setSecs(0); setStage('recording');
    } catch (e) { console.warn('Record failed:', e); Alert.alert('Error', 'Could not start recording.'); playbackAudioMode(); }
    finally { busy.current = false; }
  };
  const finish = async () => {
    try { await recorder.stop(); file.current = recorder.uri || ''; } catch {}
    await playbackAudioMode();
  };
  useEffect(() => {
    if (stage !== 'recording') return;
    const tick = setInterval(() => {
      const n = Math.floor((Date.now() - began.current) / 1000);
      setSecs(Math.min(n, VOICE_MAX_SECONDS));
      if (n >= VOICE_MAX_SECONDS) { clearInterval(tick); setStage('ready'); finish(); }
    }, 250);
    return () => clearInterval(tick);
  }, [stage]);
  useEffect(() => () => { playbackAudioMode(); }, []);   // closing the screen ends recording

  const remove = async () => { if (stage === 'recording') await finish(); file.current = ''; setStage('idle'); };
  const send = async () => {
    const length = Math.max(1, secs);
    const wasRecording = stage === 'recording';
    setStage('sending');
    if (wasRecording) await finish();
    const ok = !!file.current && await onSend(file.current, length);
    setStage(ok ? 'idle' : 'ready');
  };

  return (
    <>
      <TouchableOpacity onPress={start} activeOpacity={0.7} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#00ff88', alignItems: 'center', justifyContent: 'center' }}>
        <Feather name="mic" size={20} color="#000" />
      </TouchableOpacity>
      {stage !== 'idle' && (
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#0a0a0a', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
          <TouchableOpacity onPress={remove} disabled={stage === 'sending'} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <Feather name="trash-2" size={22} color="#ff4444" />
          </TouchableOpacity>
          <Text style={{ color: '#fff', fontSize: 14 }}>{stage === 'recording' ? '🔴 Recording ' : '🎤 Ready to send '}{fmtClock(secs)}</Text>
          <TouchableOpacity onPress={send} disabled={stage === 'sending'} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#00ff88', alignItems: 'center', justifyContent: 'center' }}>
            {stage === 'sending' ? <ActivityIndicator size="small" color="#000" /> : <Feather name="send" size={20} color="#000" />}
          </TouchableOpacity>
        </View>
      )}
    </>
  );
}

const MediaPost = memo(function MediaPost({
  item, activePostId, onLike, onComment, onGift, onFollow, onUserPress, onShare, onDelete, onReport, user, onView, followStatusMap, vibeRoomMap, topOffset, onRepost, onUseSound,
}: {
  item: Post; activePostId: string | null; onLike: (post: Post) => void; onComment: (post: Post) => void;
  onGift: (post: Post) => void; onFollow: (userId: string, isFollowing: boolean) => Promise<void>;
  onUserPress: (userId: string) => void; onShare: (post: Post) => void;
  onDelete: (post: Post) => void; onReport: (post: Post) => void;
  user: any; onView: (postId: string) => void; followStatusMap: Map<string, boolean>; vibeRoomMap: Map<string, VibeRoomPreview>; topOffset: number;
  onRepost: (post: Post) => void; onUseSound: (post: Post) => void;
}) {
  const { t } = useTranslation();
  const navigation = useNavigation<any>();
  const [menuVisible, setMenuVisible] = useState(false);
  const [boostVisible, setBoostVisible] = useState(false);
  const [cowatchModalVisible, setCowatchModalVisible] = useState(false);
  const vibeRoom = vibeRoomMap.get(item.id) || null;
  const isActive    = activePostId === item.id;
  const userId      = user?.id || (user as any)?.id;
  const isLiked     = userId ? item.liked_by?.includes(userId) : false;
  const isOwnPost   = userId === item.user_id;
  const isFollowing = followStatusMap.get(item.user_id) || false;
  const [checkingFollow, setCheckingFollow] = useState(false);
  const viewedRef = useRef(false);

  const kind: 'voice' | 'image' | 'text' =
    item.media_type === 'voice' ? 'voice'
    : (item.media_url && item.media_type !== 'text') ? 'image'
    : 'text';

  // ✅ NEW: all photos of the post (the cover first), not only the first one
  const photoUrls = useMemo(() => {
    const list = Array.isArray(item.media_urls) ? item.media_urls.filter(Boolean) : [];
    if (list.length) return list;
    return item.media_url ? [item.media_url] : [];
  }, [item.media_urls, item.media_url]);
  const [photoIdx, setPhotoIdx] = useState(0);

  // voice posts play their recording; photo/text posts play their background music (if any)
  const audioUrl = kind === 'voice' ? item.media_url : (item.music_url || null);
  const [playing, setPlaying] = useState(false);
  const [posSec,  setPosSec]  = useState(0);
  const [durSec,  setDurSec]  = useState(item.voice_duration || 0);
  const playerRef = useRef<AudioPlayer | null>(null);

  useEffect(() => {
    if (isActive && !viewedRef.current) { viewedRef.current = true; onView(item.id); }
  }, [isActive]);

  useEffect(() => {
    if (!isActive || !audioUrl) return;
    let cancelled = false;
    let player: AudioPlayer | null = null;
    let sub: { remove: () => void } | null = null;
    try {
      stopCurrentPostAudio?.();                       // stop whatever other post is still playing
      const myStop = () => { try { sub?.remove(); } catch {} releaseMusicPlayer(player); };
      stopCurrentPostAudio = myStop;
      player = acquireMusicPlayer(audioUrl);
      try { player.seekTo(0); } catch {}
      if (kind !== 'voice') player.volume = Math.min(Math.max(item.music_volume ?? 0.85, 0), 1);
      playerRef.current = player;
      sub = player.addListener('playbackStatusUpdate', (status: AudioStatus) => {
        if (!player || cancelled) return;
        const st: any = status;
        setPosSec(st.currentTime || 0);
        if (st.duration) setDurSec(st.duration);
        if (st.isLoaded !== false) setPlaying(!!st.playing);   // ignore the not-yet-loaded 'playing: false' blips
        if (st.didJustFinish) {
          try { player.seekTo(0); if (kind !== 'voice') player.play(); else setPlaying(false); } catch {}
        }
      });
      player.play(); setPlaying(true);
    } catch (e) { console.warn('Post audio failed to load:', e); }
    return () => {
      cancelled = true;
      try { sub?.remove(); } catch {}
      releaseMusicPlayer(player);
      if (playerRef.current === player) playerRef.current = null;
      stopCurrentPostAudio = null;
      setPlaying(false); setPosSec(0);
    };
  }, [isActive, audioUrl]);

  const togglePlay = () => {
    const p = playerRef.current; if (!p) return;
    try { if ((p as any).playing) { p.pause(); setPlaying(false); } else { p.play(); setPlaying(true); } } catch {}   // use the player's REAL state, never start a second copy
  };

  const handleFollowPress = async () => {
    if (checkingFollow) return;
    setCheckingFollow(true);
    try { await onFollow(item.user_id, isFollowing); } finally { setCheckingFollow(false); }
  };

  // Same Watch Together handlers as the video page
  const handleAiMatchMe = useCallback(() => {
    setCowatchModalVisible(false);
    navigation.navigate('Messages', { screen: 'Cowatch', params: { conversationId: '', otherName: '', otherPhoto: '', isAiMatch: 'true' } });
  }, [navigation]);
  const handleWatchWithFriends = useCallback(() => {
    setCowatchModalVisible(false);
    navigation.navigate('Messages', { screen: 'MessagesHome' });
  }, [navigation]);

  // Save a photo post to the gallery (videos have their own watermark-aware saver)
  const saveImage = () => {
    if (!item.media_url) return;
    Alert.alert('Save Photo', photoUrls.length > 1 ? `Save photo ${photoIdx + 1} of ${photoUrls.length} to your gallery?` : 'Save this photo to your gallery?', [
      { text: t.common.cancel, style: 'cancel' },
      { text: t.common.save, onPress: async () => {
        try {
          const { status } = await MediaLibrary.requestPermissionsAsync();
          if (status !== 'granted') { Alert.alert(t.videos.permissionDenied, t.videos.permissionMsg); return; }
          const cacheDir = (FileSystem as any).cacheDirectory ?? (FileSystem as any).documentDirectory ?? '';
          const dest = `${cacheDir}lumvibe_${item.id}_${Date.now()}.jpg`;
          const r = await FileSystem.downloadAsync((photoUrls[photoIdx] || item.media_url)!, dest);
          if (r.status !== 200) { Alert.alert('Error', 'Download failed. Please try again.'); return; }
          const asset = await MediaLibrary.createAssetAsync(dest);
          await MediaLibrary.createAlbumAsync('LumVibe', asset, false);
          await FileSystem.deleteAsync(dest, { idempotent: true });
          Alert.alert('✅ Saved!', 'Photo saved to your LumVibe gallery.');
        } catch (e: any) { Alert.alert('Error', 'Failed to save photo: ' + (e.message || 'Unknown error')); }
      } },
    ]);
  };
  // Voice / text posts have no file to save, so the download button opens Share instead
  const handleDownloadPress = () => { if (kind === 'image') saveImage(); else onShare(item); };

  const { heart, pop } = useHeartPop();
  const gestures = usePostGestures({
    onDouble: () => { pop(!isLiked); onLike(item); },
    // posts with several photos keep sideways sliding for the photos
    onSwipeLeft: kind === 'image' && photoUrls.length > 1 ? undefined : () => onComment(item),
  });

  const grad = TEXT_GRADIENTS[hashStr(item.id) % TEXT_GRADIENTS.length];
  const bars = useMemo(() => Array.from({ length: 36 }, (_, i) => 14 + ((hashStr(item.id + i) % 100) / 100) * 56), [item.id]);
  const progress = durSec > 0 ? Math.min(1, posSec / durSec) : 0;

  return (
    <View style={styles.videoContainer}>
      {item.vibe_type && VIBE_TYPES[item.vibe_type] && (
        <View pointerEvents="none" style={[styles.vibeBadge, { top: topOffset + 40, backgroundColor: VIBE_TYPES[item.vibe_type].color + '22', borderColor: VIBE_TYPES[item.vibe_type].color }]}>
          <Text style={styles.vibeBadgeEmoji}>{VIBE_TYPES[item.vibe_type].emoji}</Text>
          <Text style={[styles.vibeBadgeText, { color: VIBE_TYPES[item.vibe_type].color }]}>{VIBE_TYPES[item.vibe_type].label.toUpperCase()}</Text>
        </View>
      )}

      {/* ── page background, by post type ── */}
      <View style={StyleSheet.absoluteFill} collapsable={false} {...gestures}>
      {kind === 'image' && <PhotoCarousel urls={photoUrls} topOffset={topOffset} onIndexChange={setPhotoIdx} />}
      {kind === 'text' && (
        <LinearGradient colors={grad} style={StyleSheet.absoluteFill}>
          <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 28, paddingTop: topOffset, paddingBottom: 170 }}>
            <Text style={{ color: '#fff', fontSize: item.caption.length > 140 ? 20 : item.caption.length > 60 ? 26 : 32, fontWeight: '800', textAlign: 'center', lineHeight: item.caption.length > 140 ? 28 : item.caption.length > 60 ? 35 : 42 }}>
              {item.caption}
            </Text>
          </View>
        </LinearGradient>
      )}
      {kind === 'voice' && (
        <LinearGradient colors={['#0b1f17', '#06110d', '#000']} style={StyleSheet.absoluteFill}>
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: topOffset, paddingBottom: 150 }}>
            {item.user_photo_url
              ? <Image source={{ uri: item.user_photo_url }} style={{ width: 132, height: 132, borderRadius: 66, borderWidth: 3, borderColor: '#00ff88' }} />
              : <View style={{ width: 132, height: 132, borderRadius: 66, borderWidth: 3, borderColor: '#00ff88', backgroundColor: '#1a1a1a', alignItems: 'center', justifyContent: 'center' }}><Feather name="user" size={56} color="#00ff88" /></View>}
            <Text style={{ color: '#00ff88', fontSize: 12, fontWeight: '800', letterSpacing: 1.2, marginTop: 18 }}>🎙️ VOICE NOTE</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', height: 76, marginTop: 22, gap: 3 }}>
              {bars.map((h, i) => (
                <View key={i} style={{ width: 4, height: h, borderRadius: 2, backgroundColor: i / bars.length <= progress ? '#00ff88' : '#2e4a3f' }} />
              ))}
            </View>
            <Text style={{ color: '#9fb8ad', fontSize: 13, marginTop: 10 }}>{fmtClock(posSec)} / {fmtClock(durSec)}</Text>
            <View {...stopTouch}>
            <TouchableOpacity onPress={togglePlay} activeOpacity={0.8}
              style={{ marginTop: 20, width: 68, height: 68, borderRadius: 34, backgroundColor: '#00ff88', alignItems: 'center', justifyContent: 'center' }}>
              <Feather name={playing ? 'pause' : 'play'} size={30} color="#000" />
            </TouchableOpacity>
            </View>
          </View>
        </LinearGradient>
      )}

      </View>
      {heart}

      {kind !== 'text' && (
        <LinearGradient colors={['transparent', 'rgba(0,0,0,0.75)']} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 320 }} pointerEvents="none" />
      )}

      <EntryChip postId={String(item.id)} top={topOffset + 6} left={72} />

      <TouchableOpacity style={[styles.menuDotBtn, { top: topOffset }]} onPress={() => setMenuVisible(true)} activeOpacity={0.8} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
        <Feather name="more-vertical" size={22} color="#fff" />
      </TouchableOpacity>
      <TouchableOpacity style={[styles.downloadBtn, { top: topOffset }]} onPress={handleDownloadPress} activeOpacity={0.8} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
        <Feather name="download" size={20} color="#fff" />
      </TouchableOpacity>

      <BoostSheet visible={boostVisible} postId={item.id} onClose={() => setBoostVisible(false)} />

      {/* ✅ NEW: Three-dot menu modal */}
      <Modal
        visible={menuVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setMenuVisible(false)}
      >
        <TouchableOpacity
          style={menuStyles.backdrop}
          activeOpacity={1}
          onPress={() => setMenuVisible(false)}
        >
          <View style={menuStyles.sheet}>
            <View style={menuStyles.handle} />

            {kind === 'image' && (
            <TouchableOpacity
              style={menuStyles.row}
              activeOpacity={0.7}
              onPress={() => {
                setMenuVisible(false);
                setTimeout(() => saveImage(), 200);
              }}
            >
              <View style={menuStyles.iconWrap}>
                <Feather name="download" size={20} color="#00ff88" />
              </View>
              <View style={menuStyles.rowText}>
                <Text style={menuStyles.rowTitle}>Save Photo</Text>
                <Text style={menuStyles.rowSub}>Download to your gallery</Text>
              </View>
            </TouchableOpacity>
            )}

            {/* Share */}
            <TouchableOpacity
              style={menuStyles.row}
              activeOpacity={0.7}
              onPress={() => {
                setMenuVisible(false);
                setTimeout(() => onShare(item), 200);
              }}
            >
              <View style={menuStyles.iconWrap}>
                <Feather name="share-2" size={20} color="#fff" />
              </View>
              <View style={menuStyles.rowText}>
                <Text style={menuStyles.rowTitle}>Share</Text>
                <Text style={menuStyles.rowSub}>Share this post with friends</Text>
              </View>
            </TouchableOpacity>

            {/* Report — only shown for other people's posts */}
            {!isOwnPost && (
              <TouchableOpacity
                style={menuStyles.row}
                activeOpacity={0.7}
                onPress={() => {
                  setMenuVisible(false);
                  setTimeout(() => onReport(item), 200);
                }}
              >
                <View style={menuStyles.iconWrap}>
                  <Feather name="flag" size={20} color="#ff4444" />
                </View>
                <View style={menuStyles.rowText}>
                  <Text style={[menuStyles.rowTitle, { color: '#ff4444' }]}>Report</Text>
                  <Text style={menuStyles.rowSub}>Let us know what's wrong</Text>
                </View>
              </TouchableOpacity>
            )}

            {/* Delete — only shown for own posts */}
            {isOwnPost && (
              <TouchableOpacity style={menuStyles.row} activeOpacity={0.7} onPress={() => { setMenuVisible(false); setTimeout(() => setBoostVisible(true), 200); }}>
                <View style={menuStyles.iconWrap}><Feather name="zap" size={20} color="#00ff88" /></View>
                <View style={menuStyles.rowText}>
                  <Text style={menuStyles.rowTitle}>Boost post</Text>
                  <Text style={menuStyles.rowSub}>Show it to more people for 24 hours</Text>
                </View>
              </TouchableOpacity>
            )}

            {isOwnPost && (
              <TouchableOpacity
                style={menuStyles.row}
                activeOpacity={0.7}
                onPress={() => {
                  setMenuVisible(false);
                  setTimeout(() => {
                    Alert.alert('Delete Post', 'Permanently delete this post? This cannot be undone.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Delete', style: 'destructive', onPress: () => onDelete(item) },
                    ]);
                  }, 200);
                }}
              >
                <View style={menuStyles.iconWrap}>
                  <Feather name="trash-2" size={20} color="#ff4444" />
                </View>
                <View style={menuStyles.rowText}>
                  <Text style={[menuStyles.rowTitle, { color: '#ff4444' }]}>Delete Post</Text>
                  <Text style={menuStyles.rowSub}>Permanently remove this post</Text>
                </View>
              </TouchableOpacity>
            )}

            <TouchableOpacity style={menuStyles.cancelBtn} onPress={() => setMenuVisible(false)} activeOpacity={0.7}>
              <Text style={menuStyles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ✅ NEW: Watch Together bottom sheet — replaces the old Alert.alert.
          FIX: this must live in VideoPost's own return (same scope as the
          Co-Watch button and its state/handlers above) — it was previously
          pasted after the shared report modal in VideosScreen, a different
          component, which is why cowatchModalVisible/handleAiMatchMe etc.
          weren't in scope there. */}
      <Modal visible={cowatchModalVisible} transparent animationType="slide" onRequestClose={() => setCowatchModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={cowatchStyles.sheet}>
            <View style={cowatchStyles.handle} />

            <View style={cowatchStyles.header}>
              <View style={cowatchStyles.headerIcon}>
                <Feather name="users" size={22} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={cowatchStyles.title}>Watch Together</Text>
                <Text style={cowatchStyles.subtitle}>Choose how you'd like to co-watch this post</Text>
              </View>
            </View>

            <TouchableOpacity style={[cowatchStyles.option, cowatchStyles.optionFriends]} onPress={handleWatchWithFriends} activeOpacity={0.8}>
              <View style={[cowatchStyles.optionIcon, cowatchStyles.optionIconFriends]}>
                <Feather name="users" size={20} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={cowatchStyles.optionTitle}>Watch with Friends</Text>
                <Text style={cowatchStyles.optionSubtitle}>Invite your friends to join and watch together in real-time.</Text>
              </View>
              <Feather name="chevron-right" size={20} color="#00ff88" />
            </TouchableOpacity>

            <TouchableOpacity style={[cowatchStyles.option, cowatchStyles.optionAi]} onPress={handleAiMatchMe} activeOpacity={0.8}>
              <View style={[cowatchStyles.optionIcon, cowatchStyles.optionIconAi]}>
                <Feather name="cpu" size={20} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={cowatchStyles.optionTitle}>AI Match Me</Text>
                <Text style={cowatchStyles.optionSubtitle}>Let AI find someone with similar vibes to watch with.</Text>
              </View>
              <Feather name="chevron-right" size={20} color="#a78bfa" />
            </TouchableOpacity>

            <TouchableOpacity style={cowatchStyles.cancelBtn} onPress={() => setCowatchModalVisible(false)} activeOpacity={0.7}>
              <Text style={cowatchStyles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ── user + caption ── */}
      <View style={styles.videoInfo}>
        <RepostChip item={item} isOwnPost={isOwnPost} onRepost={onRepost} />
        <View style={styles.userInfoOverlay}>
          <TouchableOpacity style={styles.userInfoContent} onPress={() => onUserPress(item.user_id)} activeOpacity={0.7}>
            {item.user_photo_url ? <Image source={{ uri: item.user_photo_url }} style={styles.videoUserAvatar} /> : <View style={[styles.videoUserAvatar, styles.avatarPlaceholder]}><Feather name="user" size={20} color="#00ff88" /></View>}
            <View style={styles.videoUserDetails}>
              <Text style={styles.videoDisplayName}>{item.display_name}</Text>
              <Text style={styles.videoUsername}>@{item.username}</Text>
            </View>
          </TouchableOpacity>
          {!isOwnPost && (
            <TouchableOpacity style={[styles.followButtonVideo, isFollowing && styles.followingButtonVideo, checkingFollow && styles.disabled]} onPress={handleFollowPress} disabled={checkingFollow} activeOpacity={0.7}>
              <Text style={[styles.followButtonTextVideo, isFollowing && styles.followingButtonTextVideo]}>{checkingFollow ? '...' : isFollowing ? t.common.following : t.common.follow}</Text>
            </TouchableOpacity>
          )}
        </View>
        {((kind !== 'text' && !!item.caption) || (item as any).boost_id) && <Text style={styles.videoCaption} numberOfLines={3}>{(item as any).boost_id ? '🚀 Boosted · ' : ''}{kind !== 'text' ? item.caption : ''}</Text>}
        {item.location && (<View style={styles.locationContainer}><Feather name="map-pin" size={12} color="#00ff88" /><Text style={styles.locationText}>{item.location}</Text></View>)}

        {!!item.music_name && item.media_type !== 'voice' && <SoundRow item={item} onUseSound={onUseSound} />}

        {item.vibe_type === 'marketplace' && (() => {
          const listingIdFromColumn = (item as any).marketplace_listing_id as string | null | undefined;
          const listingIdFromPublicId = (item as any).cloudinary_public_id?.startsWith('marketplace_listing_')
            ? (item as any).cloudinary_public_id.replace('marketplace_listing_', '')
            : null;
          const listingId = listingIdFromColumn || listingIdFromPublicId;
          if (!listingId) return null;
          const price = (item as any).marketplace_price
            || item.caption?.match(/(\d+) coins/)?.[1]
            || '';
          return (
            <TouchableOpacity
              style={videoShopStyles.shopBtn}
              onPress={() => navigation.navigate('MarketplaceListing', { listingId })}
              activeOpacity={0.85}
            >
              <Text style={videoShopStyles.shopBtnIcon}>🛍️</Text>
              <Text style={videoShopStyles.shopBtnText}>
                Shop Now{price ? ` — ${price} coins` : ''}
              </Text>
              <Feather name="chevron-right" size={14} color="#000" />
            </TouchableOpacity>
          );
        })()}
      </View>

      {/* ── actions ── */}
      <View style={styles.actionsRight}>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onLike(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><MaterialCommunityIcons name={isLiked ? 'heart' : 'heart-outline'} size={32} color="#00ff88" /></View>
          <Text style={[styles.actionTextRight, { color: '#00ff88' }]}>{item.likes_count}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onComment(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><Feather name="message-circle" size={30} color="#00ff88" /></View>
          <Text style={[styles.actionTextRight, { color: '#00ff88' }]}>{item.comments_count}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onShare(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><Feather name="share" size={28} color="#00ff88" /></View>
          <Text style={[styles.actionTextRight, { color: '#00ff88' }]}>{(item.shares_count || 0) > 0 ? fmtCount(item.shares_count || 0) : 'Share'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => onGift(item)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><MaterialCommunityIcons name="gift-outline" size={32} color="#ffd700" /></View>
          <Text style={styles.actionTextRightGold}>{item.coins_received > 0 ? item.coins_received.toFixed(0) : 'Gift'}</Text>
        </TouchableOpacity>

        {/* Co-Watch button */}
        <TouchableOpacity style={styles.actionButtonRight} onPress={() => setCowatchModalVisible(true)} activeOpacity={0.7}>
          <View style={styles.iconContainer}><Feather name="users" size={28} color="#fff" /></View>
          <Text style={styles.actionTextRight}>Watch</Text>
        </TouchableOpacity>

        {/* Vibe Room button */}
        {vibeRoom && vibeRoom.status !== 'ended' && (
          <TouchableOpacity
            style={styles.actionButtonRight}
            onPress={() => navigation.navigate('VibeRoom', { id: vibeRoom.id })}
            activeOpacity={0.7}
          >
            <View style={[styles.iconContainer, { position: 'relative' }]}>
              <MaterialCommunityIcons name="television-play" size={28} color={vibeRoom.status === 'live' ? '#ff4444' : '#00ff88'} />
              {vibeRoom.status === 'live' && (
                <View style={{ position: 'absolute', top: 0, right: 0, width: 8, height: 8, borderRadius: 4, backgroundColor: '#ff4444' }} />
              )}
            </View>
            <Text style={[styles.actionTextRight, { color: vibeRoom.status === 'live' ? '#ff4444' : '#00ff88', fontSize: 9 }]}>
              {vibeRoom.status === 'live' ? '🔴 LIVE' : '⏰ Soon'}
            </Text>
          </TouchableOpacity>
        )}

        {!!item.music_name && item.media_type !== 'voice' && (
          <View style={{ marginTop: 6 }}>
            <SpinningDisc cover={item.music_cover} avatar={item.user_photo_url} spinning={activePostId === item.id} onPress={() => onUseSound(item)} />
          </View>
        )}

        {item.coins_received > 0 && (<View style={styles.coinsOverlay}><MaterialCommunityIcons name="diamond" size={20} color="#ffd700" /><Text style={styles.coinsOverlayText}>{item.coins_received.toFixed(2)}</Text></View>)}
      </View>
    </View>
  );
}, (prev, next) =>
  prev.item.id             === next.item.id &&
  prev.item.likes_count    === next.item.likes_count &&
  prev.item.liked_by?.length === next.item.liked_by?.length &&
  prev.item.comments_count === next.item.comments_count &&
  prev.item.coins_received === next.item.coins_received &&
  prev.activePostId        === next.activePostId &&
  prev.followStatusMap     === next.followStatusMap
);

// ─── MAIN SCREEN ──────────────────────────────────────────────────────────────
export default function VideosScreen() {
  const { userProfile, user, loadProfile } = useAuthStore();
  const { t } = useTranslation();
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const userId = user?.id || (user as any)?.id;

  // ✅ NEW: Vibe / Following feed tabs — header height scales with device safe-area
  const [activeFeedTab, setActiveFeedTab] = useState<'vibe' | 'following'>('vibe');
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);
  const HEADER_HEIGHT = insets.top + 96;

  // Unread notifications: same behaviour as the old Home header — a numbered badge that updates
  // live (realtime) and refreshes whenever this screen comes back into focus (e.g. after reading them).
  const loadUnreadNotifications = useCallback(async () => {
    if (!userId) return;
    try {
      const { count, error } = await supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('is_read', false);
      if (!error) setUnreadNotifCount(count || 0);
    } catch {}
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    loadUnreadNotifications();
    const mountId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ch = supabase.channel(`feed-notifications-${mountId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, () => { loadUnreadNotifications(); })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [userId, loadUnreadNotifications]);
  useFocusEffect(useCallback(() => { loadUnreadNotifications(); }, [loadUnreadNotifications]));

  const [posts,               setPosts]               = useState<Post[]>([]);
  const [feedItems,           setFeedItems]           = useState<FeedItem[]>([]);
  const [loading,             setLoading]             = useState(true);
  const [error,               setError]               = useState<string | null>(null);
  const [refreshing,          setRefreshing]          = useState(false);
  const [activePostId,        setActivePostId]        = useState<string | null>(null);
  const [selectedPost,        setSelectedPost]        = useState<Post | null>(null);
  const [comments,            setComments]            = useState<Comment[]>([]);
  const [commentText,         setCommentText]         = useState('');
  const [commentModalVisible, setCommentModalVisible] = useState(false);
  const [loadingComments,     setLoadingComments]     = useState(false);
  const [submittingComment,   setSubmittingComment]   = useState(false);
  const [replyingTo,          setReplyingTo]          = useState<Comment | null>(null);
  const [followStatusMap,     setFollowStatusMap]     = useState<Map<string, boolean>>(new Map());
  const [weeklyWinners,       setWeeklyWinners]       = useState<WeeklyWinner[]>([]);
  const [showWinnersOverlay,  setShowWinnersOverlay]  = useState(true);
  const [winnersAreOfficial, setWinnersAreOfficial]  = useState(false);
  const [giftModalVisible,    setGiftModalVisible]    = useState(false);
  const [customGiftMode,      setCustomGiftMode]      = useState(false);
  const [customGiftAmount,    setCustomGiftAmount]    = useState('');
  const [giftRecipientPost,   setGiftRecipientPost]   = useState<Post | null>(null);
  const [vibeRoomMap,         setVibeRoomMap]         = useState<Map<string, VibeRoomPreview>>(new Map());
  // ✅ NEW: Report modal state
  const [reportModalVisible,  setReportModalVisible]  = useState(false);
  const [reportPost,          setReportPost]          = useState<Post | null>(null);
  const [reportSubmitting,    setReportSubmitting]    = useState(false);

  const [isOffline, setIsOffline] = useState(false);
  const [isSlow, setIsSlow]       = useState(false);
  useEffect(() => {
    const unsub = NetInfo.addEventListener(state => {
      // ✅ CHANGED: only call it offline when the phone really says so. "Not sure yet" (null) is NOT offline —
      // that is why the red banner used to flash while the internet was fine.
      setIsOffline(state.isConnected === false || state.isInternetReachable === false);
      setIsSlow(state.type === 'cellular' && ['2g', '3g'].includes(String((state.details as any)?.cellularGeneration || '').toLowerCase()));
    });
    return () => unsub();
  }, []);

  const isLoadingRef     = useRef(false);
  const flatListRef      = useRef<FlatList>(null);
  const weeklyWinnersRef = useRef<WeeklyWinner[]>([]);

  const videoCacheRef        = useRef<{ data: FeedItem[]; timestamp: number } | null>(null);
  const freshArrivedRef      = useRef(false);   // the real feed has come from the server
  const showingSnapshotRef   = useRef(false);   // the saved feed is on screen, waiting to be refreshed
  const VIDEO_CACHE_DURATION = 90000;

  const viewerCity = useMemo(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone.split('/')[1]?.replace(/_/g, ' ') || ''; }
    catch { return ''; }
  }, []);

  useEffect(() => {
    Promise.all([loadVideos(), loadWeeklyWinners()]);
    const videosChannel = supabase.channel('videos-changes')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'posts' }, (payload) => {
        if (payload.new?.is_published !== false) {
          videoCacheRef.current = null;
          loadVideos(true);
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'posts' }, () => {
        if (!isLoadingRef.current) loadVideos(true);
      })
      .subscribe();
    return () => { supabase.removeChannel(videosChannel); };
  }, []);

  // ⚡ show the last saved feed at once, while the new one loads behind it
  useEffect(() => {
    if (!userId) return;
    (async () => {
      try {
        const [text] = await Promise.all([FileSystem.readAsStringAsync(FEED_SNAPSHOT_FILE), VIDEO_FILES_READY]);
        const snap = JSON.parse(text);
        if (freshArrivedRef.current || snap.userId !== userId || !snap.items?.length) return;
        showingSnapshotRef.current = true;
        setFollowStatusMap(new Map<string, boolean>(snap.follows));
        setPosts(snap.items.filter((i: FeedItem) => !isAd(i) && !isWinnerCard(i)));
        setFeedItems(snap.items);
        setLoading(false);
      } catch { /* nothing saved yet */ }
    })();
  }, [userId]);

  // ⚡ new feed arrives: keep the video being watched (and those above it) in place, put the new ones after it
  const showFreshFeed = (fresh: FeedItem[]) => {
    const merge = showingSnapshotRef.current;
    showingSnapshotRef.current = false;
    freshArrivedRef.current = true;
    if (!merge) { setFeedItems(fresh); return; }
    const watching = lastActivePostRef.current;
    setFeedItems(prev => {
      const at = prev.findIndex(i => i.id === watching);
      if (at < 0) return fresh;
      const byId = new Map(fresh.map(i => [i.id, i]));
      const head = prev.slice(0, at + 1).map(old => {
        const next: any = byId.get(old.id);
        if (!next) return old;
        return isAd(next) || isWinnerCard(next) ? next : { ...next, media_url: (old as Post).media_url };
      });
      const kept = new Set(head.map(i => i.id));
      return [...head, ...fresh.filter(i => !kept.has(i.id))];
    });
  };

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    showingSnapshotRef.current = false;   // pull-to-refresh always shows the newest order
    videoCacheRef.current = null;
    await Promise.all([loadVideos(true), loadWeeklyWinners()]);
    setRefreshing(false);
  }, []);

  // Let the video's own sound and the added music/voice play together (Android audio focus /
  // iOS session), and make sure a leftover "recording" audio mode from Create can't muffle playback.
  useEffect(() => {
    AudioModule.setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false, shouldPlayInBackground: false, interruptionMode: 'mixWithOthers' } as any).catch(() => {});
  }, []);
  // Remember the post that was playing so coming back to this tab resumes it (the feed is now the Home tab).
  const lastActivePostRef = useRef<string | null>(null);
  useEffect(() => { if (activePostId) lastActivePostRef.current = activePostId; }, [activePostId]);
  useFocusEffect(useCallback(() => {
    if (lastActivePostRef.current) setActivePostId(lastActivePostRef.current);
    return () => { setActivePostId(null); };
  }, []));

  const loadWeeklyWinners = async () => {
    try {
      const now = new Date(); const dayOfWeek = now.getDay();
      const weekStart = new Date(now); weekStart.setDate(now.getDate() - dayOfWeek); weekStart.setHours(0, 0, 0, 0);
      const { data: savedWinners } = await supabase.from('weekly_winners').select('*').gte('week_start', weekStart.toISOString()).order('rank', { ascending: true }).limit(3);
      if (savedWinners && savedWinners.length >= 1) {
        const winnerUserIds = savedWinners.map((w: any) => w.user_id);
        const { data: winnerUsers } = await supabase.from('users').select('id, username, display_name, avatar_url').in('id', winnerUserIds);
        const userMap = new Map(winnerUsers?.map((u: any) => [u.id, u]) || []);
        const hydrated: WeeklyWinner[] = savedWinners.map((w: any) => { const u: any = userMap.get(w.user_id) || {}; return { rank: w.rank, user_id: w.user_id, username: u.username || w.username || 'unknown', display_name: u.display_name || w.display_name || 'Unknown', avatar_url: u.avatar_url || w.avatar_url, weekly_points: w.weekly_points || 0, week_start: w.week_start }; });
        setWeeklyWinners(hydrated);
        weeklyWinnersRef.current = hydrated;
        setWinnersAreOfficial(true);
        return;
      }
      // Same weekly board as the Leaderboard and Weekly screens: weekly points, then votes during Top 10 voting week.
      const { data: board } = await supabase.rpc('get_weekly_board');
      const boardRows: any[] = (board as any)?.rows || [];
      if (boardRows.length > 0) {
        const byVotes = (board as any).phase !== 'points';
        const derived: WeeklyWinner[] = boardRows.slice(0, 3).map((u: any, idx: number) => ({ rank: (idx + 1) as 1|2|3, user_id: u.user_id, username: u.username || 'unknown', display_name: u.display_name || u.username || 'Unknown', avatar_url: u.avatar_url, weekly_points: (byVotes ? u.votes : u.points) || 0, unit: byVotes ? 'votes' as const : 'pts' as const, week_start: (board as any).week_start }));
        setWeeklyWinners(derived);
        weeklyWinnersRef.current = derived;
        setWinnersAreOfficial(false);
      } else if (board) { setWeeklyWinners([]); weeklyWinnersRef.current = []; }
    } catch (e) { console.error('Error loading weekly winners:', e); }
  };

  const loadFollowStatus = async (userIds: string[]) => {
    if (!userId || userIds.length === 0) return;
    try {
      const uniqueUserIds = [...new Set(userIds)].filter(id => id !== userId);
      if (uniqueUserIds.length === 0) return;
      const { data: followsData, error } = await supabase.from('follows').select('following_id').eq('follower_id', userId).in('following_id', uniqueUserIds);
      if (error) return;
      const newFollowMap = new Map<string, boolean>();
      uniqueUserIds.forEach(targetUserId => { newFollowMap.set(targetUserId, followsData?.some(f => f.following_id === targetUserId) || false); });
      setFollowStatusMap(newFollowMap);
    } catch (error) { console.error('Error in loadFollowStatus:', error); }
  };

  const loadVideos = async (forceRefresh = false) => {
    if (!forceRefresh && videoCacheRef.current && Date.now() - videoCacheRef.current.timestamp < VIDEO_CACHE_DURATION) {
      setFeedItems(videoCacheRef.current.data); setLoading(false); return;
    }
    if (isLoadingRef.current) return;
    isLoadingRef.current = true;

    const loadTimeout = setTimeout(() => {
      if (isLoadingRef.current) {
        isLoadingRef.current = false;
        setLoading(false);
        if (feedItems.length === 0) setError('Connection timed out. Pull down to retry.');
      }
    }, 15000);

    try {
      const { data: postsData, error: postsError } = await supabase
        .from('posts')
        .select(FEED_POST_SELECT)
        .or('is_published.is.null,is_published.eq.true')
        .order('created_at', { ascending: false })
        .limit(50);

      if (postsError) throw postsError;

      // 🚀 Boost: mix in videos other creators have boosted (the database decides who may see what; never your own posts)
      const boostedIds = new Set<string>(); const boostMap = new Map<string, string>();
      try {
        const boosts = await fetchBoosts(2);
        if (boosts.length && postsData) {
          boosts.forEach(b => { boostedIds.add(b.post_id); boostMap.set(b.post_id, b.boost_id); });
          const have = new Set((postsData as any[]).map((p: any) => p.id));
          const need = boosts.map(b => b.post_id).filter(id => !have.has(id));
          if (need.length) {
            const { data: extra } = await supabase.from('posts').select(FEED_POST_SELECT).in('id', need);
            if (extra && extra.length) (postsData as any[]).push(...(extra as any[]));
          }
        }
      } catch { /* boosts are a bonus: never block the feed */ }

      // ✅ NEW: posts that people I follow reposted — they appear in my Following tab ("Reposted by …")
      const repostedByMap = new Map<string, string>();
      try {
        const { data: rps } = await supabase.rpc('get_followed_reposts', { p_limit: 30 });
        if (Array.isArray(rps) && rps.length && postsData) {
          rps.forEach((r: any) => repostedByMap.set(r.post_id, r.reposter_name || r.reposter_username || 'someone'));
          const have = new Set((postsData as any[]).map((p: any) => p.id));
          const need = rps.map((r: any) => r.post_id).filter((id: string) => !have.has(id));
          if (need.length) {
            const { data: extra } = await supabase.from('posts').select(FEED_POST_SELECT).in('id', need);
            if (extra && extra.length) (postsData as any[]).push(...(extra as any[]));
          }
        }
      } catch { /* reposts are a bonus: never block the feed */ }

      if (!postsData || postsData.length === 0) { setPosts([]); setFeedItems([]); setLoading(false); isLoadingRef.current = false; return; }

      const userIds = [...new Set(postsData.map(p => p.user_id))];
      const postIds = postsData.map(p => p.id);

      // ✅ NEW: repost counts, and the song banner when the sound has one
      const repostInfo = new Map<string, { count: number; mine: boolean }>();
      const coverMap = new Map<string, string>();
      try {
        const { data: ri } = await supabase.rpc('get_repost_info', { p_post_ids: postIds });
        if (Array.isArray(ri)) ri.forEach((r: any) => repostInfo.set(r.post_id, { count: r.count || 0, mine: !!r.mine }));
        const musicIds = [...new Set(postsData.map((p: any) => p.music_id).filter((m: any) => typeof m === 'string' && /^[0-9a-f-]{36}$/i.test(m)))];
        if (musicIds.length) {
          const { data: covers } = await supabase.from('music_tracks').select('id, cover_image').in('id', musicIds as string[]);
          covers?.forEach((c: any) => { if (c.cover_image) coverMap.set(c.id, c.cover_image); });
        }
      } catch { /* optional extras */ }

      const [usersResult, likesResult, commentsResult, followingResult] = await Promise.all([
        supabase.from('users').select('id, username, display_name, avatar_url, followers_count').in('id', userIds),
        userId ? supabase.from('likes').select('post_id').eq('user_id', userId).in('post_id', postIds) : Promise.resolve({ data: [] as any[], error: null }),   // which of these I liked
        supabase.from('comments').select('post_id').in('post_id', postIds).is('parent_comment_id', null),
        userId ? supabase.from('follows').select('following_id').eq('follower_id', userId) : Promise.resolve({ data: [] }),
      ]);

      // ⚡ a failed request must never look like "0 likes": keep what is on screen and try again later
      const failed = (usersResult as any).error || (likesResult as any).error || (followingResult as any).error;
      if (failed) throw failed;

      const usersMap = new Map<string, any>(); usersResult.data?.forEach(u => usersMap.set(u.id, u));
      const myLikes = new Set<string>((likesResult.data || []).map((l: any) => l.post_id));
      const commentsMap = new Map<string, number>();
      commentsResult.data?.forEach(c => { commentsMap.set(c.post_id, (commentsMap.get(c.post_id) || 0) + 1); });
      const followingSet = new Set<string>();
      (followingResult as any).data?.forEach((f: any) => followingSet.add(f.following_id));

      const formattedPosts: Post[] = postsData.map((p: any) => {
        const postUser = usersMap.get(p.user_id);
        return {
          id: p.id, user_id: p.user_id,
          username: postUser?.username || 'unknown', display_name: postUser?.display_name || 'Unknown',
          user_photo_url: postUser?.avatar_url, media_type: p.media_type ?? null,
          media_url: p.media_type === 'video' ? cdnVideoUrl(p.media_url) : p.media_url, raw_media_url: p.media_url, caption: p.caption || '',
          likes_count: p.likes_count || 0, comments_count: p.comments_count ?? commentsMap.get(p.id) ?? 0,
          views_count: p.views_count || 0, coins_received: p.coins_received || 0,
          liked_by: userId && myLikes.has(p.id) ? [userId] : [], location: p.location,
          music_name: p.music_name, music_artist: p.music_artist,
          music_url: p.music_url || null,
          music_volume: p.music_volume ?? null,
          original_volume: p.original_volume ?? null,
          music_start_offset_ms: p.music_start_offset_ms ?? null,
          music_end_offset_ms: p.music_end_offset_ms ?? null,
          voice_duration: p.voice_duration || null,
          applied_filter: p.applied_filter || 'original',
          created_at: p.created_at, has_watermark: p.has_watermark || false,
          watermarked_url: p.media_type === 'video' ? (cdnVideoUrl(p.watermarked_url) || null) : null,
          video_effect: p.video_effect || 'none', video_filter_tint: p.video_filter_tint || null,
          playback_rate: p.playback_rate || null,
          vibe_type: p.vibe_type ?? null,
          vibe_room_id: null,
          media_urls: Array.isArray(p.media_urls) ? p.media_urls : null,
          shares_count: p.shares_count || 0,
          music_id: p.music_id ?? null,
          music_cover: p.music_id ? (coverMap.get(p.music_id) || null) : null,
          reposts_count: repostInfo.get(p.id)?.count || 0,
          reposted_by_me: repostInfo.get(p.id)?.mine || false,
          reposted_by_name: repostedByMap.get(p.id) || null,
        };
      });

      const newVibeRoomMap = new Map<string, VibeRoomPreview>();
      try {
        const { data: vibeRoomsData } = await supabase
          .from('vibe_rooms')
          .select('id, post_id, title, status, scheduled_for, viewer_count')
          .in('post_id', postIds)
          .neq('status', 'ended');
        vibeRoomsData?.forEach((vr: any) => {
          newVibeRoomMap.set(vr.post_id, {
            id: vr.id, post_id: vr.post_id, title: vr.title,
            status: vr.status, scheduled_for: vr.scheduled_for,
            viewer_count: vr.viewer_count || 0,
          });
        });
      } catch { /* vibe_rooms table may not exist yet */ }
      setVibeRoomMap(newVibeRoomMap);

      const scoredPosts = formattedPosts.map(post => ({
        ...post,
        _score: computeVideoScore(post, followingSet, usersMap.get(post.user_id)?.followers_count || 0, viewerCity)
      }));
      scoredPosts.sort((a, b) => (b._score || 0) - (a._score || 0));
      let topPosts = scoredPosts.slice(0, 50);
      if (boostedIds.size) {   // boosted videos jump out of the ranking and show near the top, labelled "Boosted"
        const boosted = scoredPosts.filter(p => boostedIds.has(p.id)).slice(0, 2);
        const rest = topPosts.filter(p => !boostedIds.has(p.id));
        boosted.forEach((bp, i) => rest.splice(Math.min(i === 0 ? 2 : 8, rest.length), 0, { ...bp, boost_id: boostMap.get(bp.id) } as any));
        topPosts = rest;
      }
      {
        // ✅ NEW: reposts from people I follow must not be cut off by the ranking
        const keep = scoredPosts.filter(p => (p as any).reposted_by_name && !topPosts.includes(p)).slice(0, 10);
        if (keep.length) topPosts = [...topPosts, ...keep];
      }
      setPosts(topPosts);

      const itemsWithAds: FeedItem[] = [];
      let adCounter = 0; let winnerCardInserted = false;
      topPosts.forEach((post, index) => {
        itemsWithAds.push(post);
        if (index === 3 && !winnerCardInserted) {
          winnerCardInserted = true;
          itemsWithAds.push({ id: 'winner_card_video', isWinnerCard: true, winners: weeklyWinnersRef.current });
        } else if ((index + 1) % 4 === 0) {
          itemsWithAds.push({ id: `ad_${adCounter}`, isAd: true, adIndex: adCounter });
          adCounter++;
        }
      });

      videoCacheRef.current = { data: itemsWithAds, timestamp: Date.now() };
      showFreshFeed(itemsWithAds);
      if (userId) {                       // ⚡ remember this feed for the next app opening
        FileSystem.writeAsStringAsync(FEED_SNAPSHOT_FILE, JSON.stringify({
          userId,
          items: itemsWithAds.slice(0, FEED_SNAPSHOT_ITEMS),
          follows: userIds.filter(id => id !== userId).map(id => [id, followingSet.has(id)]),
        })).catch(() => {});
      }
      await loadFollowStatus(userIds);
    } catch (e: any) {
      // ✅ FIX: this used to Alert.alert the raw error object — for a
      // network failure that's literally "TypeError: Network request
      // failed" shown straight to the user. Now detects network-shaped
      // errors specifically and shows the same friendly banner UI already
      // built for the timeout case above, instead of a jargon-filled modal.
      const msg = String(e?.message || '');
      const isNetworkError =
        isOffline ||
        /network request failed|failed to fetch|timeout|abort/i.test(msg);
      setError(
        isNetworkError
          ? 'No internet connection. Please check your network and try again.'
          : 'Something went wrong loading videos. Pull down to retry.'
      );
    }
    finally { clearTimeout(loadTimeout); setLoading(false); isLoadingRef.current = false; }
  };

  const onViewableItemsChanged = useRef(({ viewableItems }: any) => {
    const firstPost = viewableItems.find((v: any) => v.item && !isAd(v.item) && !isWinnerCard(v.item));
    setActivePostId(firstPost ? (firstPost.item as Post).id : null);
    const bid = firstPost ? (firstPost.item as any).boost_id : null;
    if (bid && !SEEN_BOOSTS.has(bid)) { SEEN_BOOSTS.add(bid); markBoostSeen(bid); }   // count one view of a boosted video
  }).current;

  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: FEED_SETTINGS.itemVisiblePercentThreshold,
  }).current;

  const viewQueueRef    = useRef<Set<string>>(new Set());
  const viewFlushRef    = useRef<ReturnType<typeof setTimeout> | null>(null);

    // ✅ CHANGED (strict 1-account-1-view): the old version read viewed_by,
  // checked it, then wrote the update as a second step — two views for the
  // same post close together (very normal while scrolling) could both read
  // before either write landed, and both add +1. That's how 5 real viewers
  // turned into 37 views. increment_post_view() does the check-and-add as
  // ONE atomic database call, so that can no longer happen — one account
  // can only ever add 1, permanently, logout/login included.
  const handleView = useCallback((postId: string) => {
    if (!userId) return;
    viewQueueRef.current.add(postId);
    if (viewFlushRef.current) clearTimeout(viewFlushRef.current);
    viewFlushRef.current = setTimeout(async () => {
      const toFlush = Array.from(viewQueueRef.current);
      viewQueueRef.current.clear();
      for (const pid of toFlush) {
        try {
          const { data: didIncrement } = await supabase.rpc('increment_post_view', { p_post_id: pid, p_user_id: userId });
          if (!didIncrement) continue; // this account already counted for this post
          const { data: post } = await supabase.from('posts').select('views_count,user_id').eq('id', pid).single();
          if (!post) continue;
          if (post.user_id && post.user_id !== userId) {
            const { data: ownerData } = await supabase.from('users').select('points').eq('id', post.user_id).single();
            if (ownerData) {
              const multipliers = await getOwnerBadgeMultipliers(post.user_id);
              await supabase.from('users').update({ points: (ownerData.points || 0) + multipliers.viewPoints }).eq('id', post.user_id);
            }
          }
          setPosts(prev => prev.map(p => p.id === pid ? { ...p, views_count: post.views_count } : p));
          setFeedItems(prev => prev.map(item => {
            if (!isAd(item) && !isWinnerCard(item) && item.id === pid)
              return { ...item, views_count: post.views_count };
            return item;
          }));
        } catch (e) { console.error('View tracking error:', e); }
      }
    }, 1500);
  }, [userId]);

  const handleLike = useCallback(async (post: Post) => {
    if (!userId) { Alert.alert(t.videos.loginRequired, t.videos.loginToLike); return; }
    const isLiked = post.liked_by?.includes(userId);
    const updatePost = (p: Post) => { if (p.id !== post.id) return p; return { ...p, likes_count: isLiked ? Math.max(0, p.likes_count - 1) : p.likes_count + 1, liked_by: isLiked ? p.liked_by.filter(id => id !== userId) : [...(p.liked_by || []), userId] }; };
    setPosts(prev => prev.map(updatePost));
    setFeedItems(prev => prev.map(item => (!isAd(item) && !isWinnerCard(item)) ? updatePost(item as Post) : item));
    try {
      if (isLiked) {
        const { error } = await supabase.from('likes').delete().eq('post_id', post.id).eq('user_id', userId);
        if (error) throw error;
        const { data: ownerData } = await supabase.from('users').select('points').eq('id', post.user_id).single();
        if (ownerData) { const multipliers = await getOwnerBadgeMultipliers(post.user_id); await supabase.from('users').update({ points: Math.max(0, (ownerData.points || 0) - multipliers.likePoints) }).eq('id', post.user_id); }
      } else {
        const { error } = await supabase.from('likes').insert({ post_id: post.id, user_id: userId });
        if (error) throw error;
        const { data: ownerData } = await supabase.from('users').select('points').eq('id', post.user_id).single();
        if (ownerData) { const multipliers = await getOwnerBadgeMultipliers(post.user_id); await supabase.from('users').update({ points: (ownerData.points || 0) + multipliers.likePoints }).eq('id', post.user_id); }
        if (post.user_id !== userId) {
          // ✅ FIX: same duplicate-insert bug found and fixed in
          // HomeScreen.tsx/explore.tsx/profile.tsx — the
          // create_like_notification() DB trigger already creates this row
          // automatically. Removed the duplicate; now actually sends the
          // push notification, which nothing here did before.
          notifyPostLike(
            post.id, post.user_id, userId,
            userProfile?.username || '', userProfile?.display_name || 'Someone',
            undefined, userProfile?.avatar_url || undefined
          ).catch(e => console.warn('Push notify (like) failed:', e));
        }
      }
    } catch (error: any) {
      if (!isLiked && error?.code === '23505') return;   // already liked on the server: leave the heart on
      // ⚡ did not save → put this one post back exactly as it was
      const undo = (p: Post) => p.id !== post.id ? p : { ...p, likes_count: post.likes_count, liked_by: post.liked_by };
      setPosts(prev => prev.map(undo));
      setFeedItems(prev => prev.map(item => (!isAd(item) && !isWinnerCard(item)) ? undo(item as Post) : item));
    }
  }, [userId, userProfile]);

  const handleGift = useCallback((post: Post) => { setGiftRecipientPost(post); setCustomGiftMode(false); setCustomGiftAmount(''); setGiftModalVisible(true); }, []);

  const handleSelectGiftPackage = async (giftPackage: typeof GIFT_PACKAGES[0]) => {
    if (!giftRecipientPost || !userId) return;
    if (giftPackage.coins > (userProfile?.coins || 0)) {
      Alert.alert(t.videos.insufficientCoins, `You need ${giftPackage.coins} coins but only have ${(userProfile?.coins || 0).toFixed(0)}.`, [
        { text: t.common.cancel, style: 'cancel' },
        { text: t.videos.topUpWallet, onPress: () => { setGiftModalVisible(false); setTimeout(() => navigation.navigate('BuyCoins'), 300); } },
      ]);
      return;
    }
    try {
      // ✅ CHANGED: the server now does the whole gift in one safe step (checks the
      // balance, takes the coins, credits the creator, writes history + notification).
      // Run send_gift.sql in Supabase first.
      const { data: giftRes, error: giftErr } = await supabase.rpc('send_gift', {
        p_post_id: giftRecipientPost.id,
        p_amount:  giftPackage.coins,
        p_label:   `${giftPackage.name} ${giftPackage.icon}`,
      });
      if (giftErr || !giftRes?.success) {
        Alert.alert('Could not send gift', giftRes?.error || 'Please try again.');
        return;
      }
      setGiftModalVisible(false);
      const updateCoins = (p: Post) => p.id === giftRecipientPost.id ? { ...p, coins_received: p.coins_received + giftPackage.coins } : p;
      setPosts(prev => prev.map(updateCoins));
      setFeedItems(prev => prev.map(item => (!isAd(item) && !isWinnerCard(item)) ? updateCoins(item as Post) : item));
      await loadProfile();
      Alert.alert(`${giftPackage.icon} Sent!`, `You sent ${giftPackage.name} (${giftPackage.coins} coins) to @${giftRecipientPost.username}!`);
    } catch (error: any) { Alert.alert('Error', 'Failed to send gift'); }
  };

  const handleSendCustomGift = async () => {
    if (!customGiftAmount.trim() || !giftRecipientPost || !userId) return;
    const amount = parseFloat(customGiftAmount);
    if (isNaN(amount) || amount < 10)       { Alert.alert('Invalid Amount', 'Minimum 10 coins'); return; }
    if (!Number.isInteger(amount))          { Alert.alert('Invalid Amount', 'Please enter a whole number of coins'); return; }
    if (amount > 5000)                      { Alert.alert('Invalid Amount', 'Maximum 5,000 coins (₦750,000)'); return; }
    if (amount > (userProfile?.coins || 0)) {
      Alert.alert(t.videos.insufficientCoins, `You only have ${(userProfile?.coins || 0).toFixed(0)} coins.`, [
        { text: t.common.cancel, style: 'cancel' },
        { text: t.videos.topUpWallet, onPress: () => { setGiftModalVisible(false); setCustomGiftMode(false); setTimeout(() => navigation.navigate('BuyCoins'), 300); } },
      ]);
      return;
    }
    try {
      // ✅ CHANGED: same server-side gift as above.
      const { data: giftRes2, error: giftErr2 } = await supabase.rpc('send_gift', {
        p_post_id: giftRecipientPost.id,
        p_amount:  amount,
        p_label:   'custom gift',
      });
      if (giftErr2 || !giftRes2?.success) {
        Alert.alert('Could not send gift', giftRes2?.error || 'Please try again.');
        return;
      }
      setGiftModalVisible(false); setCustomGiftMode(false); setCustomGiftAmount('');
      const updateCoins = (p: Post) => p.id === giftRecipientPost.id ? { ...p, coins_received: p.coins_received + amount } : p;
      setPosts(prev => prev.map(updateCoins));
      setFeedItems(prev => prev.map(item => (!isAd(item) && !isWinnerCard(item)) ? updateCoins(item as Post) : item));
      await loadProfile();
      Alert.alert(t.videos.giftSent, `You sent ${amount} coins (${coinsToNGN(amount)}) to @${giftRecipientPost.username}!`);
    } catch (error: any) { Alert.alert('Error', 'Failed to send gift'); }
  };

  const handleComment = useCallback(async (post: Post) => {
    if (!userId) { Alert.alert(t.videos.loginRequired, t.videos.loginToComment); return; }
    setSelectedPost(post); setCommentModalVisible(true); setLoadingComments(true); setCommentText(''); setReplyingTo(null);
    try {
      const { data: commentsData, error: commentsError } = await supabase.from('comments').select('*').eq('post_id', post.id).order('created_at', { ascending: false });
      if (commentsError) throw commentsError;
      const userIds = [...new Set(commentsData?.map(c => c.user_id) || [])];
      const { data: usersData } = await supabase.from('users').select('id, username, display_name, avatar_url').in('id', userIds);
      const usersMap = new Map(); usersData?.forEach(u => usersMap.set(u.id, u));
      const commentIds = (commentsData || []).map(c => c.id);
      const { data: likesData } = await supabase.from('comment_likes').select('comment_id, user_id').in('comment_id', commentIds);
      const likesMap = new Map<string, { count: number; users: string[] }>();
      likesData?.forEach(like => { const existing = likesMap.get(like.comment_id) || { count: 0, users: [] }; existing.count++; existing.users.push(like.user_id); likesMap.set(like.comment_id, existing); });
      const formattedComments = await Promise.all((commentsData || []).map(async (comment: any) => {
        const likes = likesMap.get(comment.id) || { count: 0, users: [] };
        const u = usersMap.get(comment.user_id);
        let parentComment = undefined;
        if (comment.parent_comment_id) {
          const { data: parentData } = await supabase.from('comments').select('text, user_id').eq('id', comment.parent_comment_id).single();
          if (parentData) { const pu = usersMap.get(parentData.user_id); parentComment = { username: pu?.username || 'unknown', display_name: pu?.display_name || 'Unknown', text: parentData.text }; }
        }
        return { id: comment.id, post_id: comment.post_id, user_id: comment.user_id, username: u?.username || 'unknown', display_name: u?.display_name || 'Unknown User', user_photo_url: u?.avatar_url, text: comment.text, likes_count: likes.count, replies_count: comment.replies_count || 0, liked_by: likes.users, audio_url: comment.audio_url, audio_duration: comment.audio_duration, parent_comment_id: comment.parent_comment_id, created_at: comment.created_at, parent_comment: parentComment };
      }));
      setComments(formattedComments);
    } catch (e: any) { Alert.alert('Error', 'Failed to load comments'); }
    finally { setLoadingComments(false); }
  }, [userId]);

  const handleCommentSubmit = useCallback(async (voice?: any): Promise<boolean> => {
    const isVoice = typeof voice?.uri === 'string';   // the send button passes a press event, not a recording
    if ((!isVoice && !commentText.trim()) || !selectedPost || !userId || submittingComment) return false;
    const trimmedText = isVoice ? '🎤 Voice note' : commentText.trim();
    if (trimmedText.length < 1 || trimmedText.length > 500) { Alert.alert('Error', trimmedText.length < 1 ? 'Comment cannot be empty' : 'Comment too long (max 500)'); return false; }
    setSubmittingComment(true);
    try {
      let audio: { audio_url: string; audio_duration: number } | {} = {};
      if (isVoice) {
        const bytes = await (await fetch(voice.uri)).arrayBuffer();
        const path = `${userId}/voice-comments/${Date.now()}.m4a`;
        const { error: uploadError } = await supabase.storage.from('posts').upload(path, bytes, { contentType: 'audio/mp4' });
        if (uploadError) throw uploadError;
        audio = { audio_url: supabase.storage.from('posts').getPublicUrl(path).data.publicUrl, audio_duration: voice.seconds };
      }
      const { data: newComment, error: insertError } = await supabase.from('comments').insert({ ...audio, post_id: selectedPost.id, user_id: userId, text: trimmedText, parent_comment_id: replyingTo?.id || null, replies_count: 0 }).select().single();
      if (insertError) throw insertError;
      if (replyingTo) { const { data: parentComment } = await supabase.from('comments').select('replies_count').eq('id', replyingTo.id).single(); if (parentComment) await supabase.from('comments').update({ replies_count: (parentComment.replies_count || 0) + 1 }).eq('id', replyingTo.id); }
      if (selectedPost.user_id !== userId) {
        try { const { data: ownerData } = await supabase.from('users').select('points').eq('id', selectedPost.user_id).single(); if (ownerData) { const multipliers = await getOwnerBadgeMultipliers(selectedPost.user_id); await supabase.from('users').update({ points: (ownerData.points || 0) + multipliers.commentPoints }).eq('id', selectedPost.user_id); } } catch (e) {}
        // ✅ FIX: same duplicate-insert issue — create_comment_notification()
        // already creates this row automatically. Removed the duplicate;
        // now sends the actual push notification.
        notifyPostComment(
          selectedPost.id, selectedPost.user_id, userId,
          userProfile?.username || '', userProfile?.display_name || 'Someone', trimmedText,
          userProfile?.avatar_url || undefined
        ).catch(e => console.warn('Push notify (comment) failed:', e));
      }
      setCommentText(''); setReplyingTo(null);
      const updateComments = (p: Post) => p.id === selectedPost.id ? { ...p, comments_count: p.comments_count + 1 } : p;
      setPosts(prev => prev.map(updateComments));
      setFeedItems(prev => prev.map(item => (!isAd(item) && !isWinnerCard(item)) ? updateComments(item as Post) : item));
      await handleComment(selectedPost);
      return true;
    } catch (error: any) { Alert.alert('Error', 'Failed to post comment.'); return false; }
    finally { setSubmittingComment(false); }
  }, [commentText, selectedPost, userId, submittingComment, replyingTo, userProfile]);

  const handleCommentLike = useCallback(async (comment: Comment) => {
    if (!userId) return;
    const isLiked = comment.liked_by?.includes(userId);
    setComments(prev => prev.map(c => c.id === comment.id ? { ...c, likes_count: isLiked ? Math.max(0, c.likes_count - 1) : c.likes_count + 1, liked_by: isLiked ? c.liked_by.filter(id => id !== userId) : [...(c.liked_by || []), userId] } : c));
    try {
      if (isLiked) await supabase.from('comment_likes').delete().eq('comment_id', comment.id).eq('user_id', userId);
      else         await supabase.from('comment_likes').insert({ comment_id: comment.id, user_id: userId });
    } catch (error: any) { if (selectedPost) await handleComment(selectedPost); }
  }, [userId, selectedPost]);

  const pausedForVoice = useRef(false);
  const pauseFeed = useCallback(() => { pausedForVoice.current = true; setActivePostId(null); }, []);
  useEffect(() => {
    if (commentModalVisible) return;
    stopCurrentVoice?.();
    // resume only if we paused it, and only if the user is still on this screen
    if (pausedForVoice.current && navigation.isFocused() && lastActivePostRef.current) setActivePostId(lastActivePostRef.current);
    pausedForVoice.current = false;
  }, [commentModalVisible]);

  const handleReply       = useCallback((comment: Comment) => { setReplyingTo(comment); setCommentText(''); }, []);
  const handleCancelReply = useCallback(() => { setReplyingTo(null); setCommentText(''); }, []);

  const handleDeletePost = useCallback(async (post: Post) => {
    if (post.user_id !== userId) return;
    try {
      await supabase.from('likes').delete().eq('post_id', post.id);
      await supabase.from('comments').delete().eq('post_id', post.id);
      const { error } = await supabase.from('posts').delete().eq('id', post.id).eq('user_id', userId);
      if (error) throw error;
      setPosts(prev => prev.filter(p => p.id !== post.id));
      setFeedItems(prev => prev.filter(item => {
        if (isAd(item) || isWinnerCard(item)) return true;
        return (item as Post).id !== post.id;
      }));
    } catch { Alert.alert('Error', 'Failed to delete. Please try again.'); }
  }, [userId]);

  // ✅ NEW: handleReport — opens report modal
  const handleReport = useCallback((post: Post) => {
    if (!userId) { Alert.alert('Login Required', 'Please log in to report content.'); return; }
    setReportPost(post);
    setReportModalVisible(true);
  }, [userId]);

  // ✅ NEW: submitReport — saves to Supabase reports table
  const submitReport = useCallback(async (category: string) => {
    if (!reportPost || !userId || reportSubmitting) return;
    setReportSubmitting(true);
    try {
      await supabase.from('reports').insert({
        post_id:     reportPost.id,
        reporter_id: userId,
        reported_user_id: reportPost.user_id,
        category,
        status:      'pending',
        created_at:  new Date().toISOString(),
      });
      setReportModalVisible(false);
      setReportPost(null);
      Alert.alert(
        '✅ Report Submitted',
        'Thank you for keeping LumVibe safe. Our team will review this content.',
        [{ text: 'OK' }]
      );
    } catch (e) {
      Alert.alert('Error', 'Failed to submit report. Please try again.');
    } finally {
      setReportSubmitting(false);
    }
  }, [reportPost, userId, reportSubmitting]);

  const handleFollow = useCallback(async (targetUserId: string, isFollowing: boolean) => {
    if (!userId) { Alert.alert(t.videos.loginRequired, t.videos.loginToFollow); return; }
    try {
      if (isFollowing) {
        await supabase.from('follows').delete().eq('follower_id', userId).eq('following_id', targetUserId);
        // Follower / following counts are now kept correct by the database (sync_follow_counts trigger); no manual update here.
        setFollowStatusMap(prev => { const m = new Map(prev); m.set(targetUserId, false); return m; });
      } else {
        const { data: existingFollow } = await supabase.from('follows').select('id').eq('follower_id', userId).eq('following_id', targetUserId).maybeSingle();
        if (existingFollow) return;
        await supabase.from('follows').insert({ follower_id: userId, following_id: targetUserId });
        // Follower / following counts are now kept correct by the database (sync_follow_counts trigger); no manual update here.
        // ✅ FIX: same duplicate-insert issue — create_follow_notification()
        // already creates this row. Removed the duplicate; now sends the
        // actual push notification.
        notifyNewFollower(
          targetUserId, userId, userProfile?.username || '', userProfile?.display_name || 'Someone'
        ).catch(e => console.warn('Push notify (follow) failed:', e));
        setFollowStatusMap(prev => { const m = new Map(prev); m.set(targetUserId, true); return m; });
      }
    } catch (e: any) { throw e; }
  }, [userId, userProfile]);

  // ✅ NEW: reposts ("Repost to followers") — tap again to undo; one per account
  const handleRepost = useCallback(async (post: Post) => {
    if (!userId) return;
    if (post.user_id === userId) { Alert.alert('Repost', 'You cannot repost your own post.'); return; }
    const apply = (reposted: boolean, count: number) => {
      const upd = (p: Post): Post => p.id === post.id ? { ...p, reposted_by_me: reposted, reposts_count: count, reposted_by_name: reposted ? 'You' : null } : p;
      setPosts(prev => prev.map(upd));
      setFeedItems(prev => prev.map(item => (!isAd(item) && !isWinnerCard(item)) ? upd(item as Post) : item));
    };
    const was = !!post.reposted_by_me; const n = post.reposts_count || 0;
    apply(!was, Math.max(0, n + (was ? -1 : 1)));                    // instant
    const { data, error } = await supabase.rpc('toggle_repost', { p_post_id: post.id });
    if (error || !(data as any)?.success) { apply(was, n); Alert.alert('Repost', (data as any)?.error || error?.message || 'Please try again.'); return; }
    apply(!!(data as any).reposted, (data as any).count ?? 0);
    videoCacheRef.current = null;      // so the next refresh shows the new repost for everyone who follows me
    const msg = (data as any).reposted ? 'Reposted — your followers will see it in their Following feed' : 'Repost removed';
    if (Platform.OS === 'android') ToastAndroid.show(msg, ToastAndroid.SHORT); else Alert.alert('Repost', msg);
  }, [userId]);

  // ✅ NEW: "use this sound" — opens Create with the song already chosen
  const handleUseSound = useCallback((post: Post) => {
    if (!post.music_url) { Alert.alert('Sound', 'This sound cannot be reused.'); return; }
    navigation.navigate('Create', { useSound: { url: post.music_url, name: post.music_name || 'Original sound', artist: post.music_artist || null, nonce: Date.now() } });
  }, [navigation]);

  const handleShare = useCallback(async (post: Post) => {
    try {
      const deepLink = `https://lively-sun-4c51.lumvibe86.workers.dev/p/${post.id}`;  // preview card (thumbnail + title) in WhatsApp; the link then opens the video page
      const result = await Share.share({ message: `Check out this video by @${post.username} on LumVibe!\n\n${post.caption || ''}\n\n${deepLink}`, title: `Video by @${post.username}` });
      // ✅ NEW: a SUCCESSFUL share counts once per account per post (the database enforces it)
      if (result.action === Share.sharedAction) {
        supabase.rpc('record_post_share', { p_post_id: post.id }).then(({ data }: any) => {
          if (data?.counted && typeof data.shares_count === 'number') {
            const upd = (p: Post): Post => p.id === post.id ? { ...p, shares_count: data.shares_count } : p;
            setPosts(prev => prev.map(upd));
            setFeedItems(prev => prev.map(item => (!isAd(item) && !isWinnerCard(item)) ? upd(item as Post) : item));
          }
        }, () => {});
      }
      if (result.action === Share.sharedAction && post.user_id !== userId) {
        try { const { data: ownerData } = await supabase.from('users').select('points').eq('id', post.user_id).single(); if (ownerData) { const multipliers = await getOwnerBadgeMultipliers(post.user_id); await supabase.from('users').update({ points: (ownerData.points || 0) + multipliers.sharePoints }).eq('id', post.user_id); } } catch (e) {}
        // ✅ NEW (weekly leaderboard): shares have no DB table to trigger
        // from, so this is the client-side equivalent of the like/comment/
        // post triggers in weekly_leaderboard.sql — same "share = 2 weekly
        // points" default, easy to change here if you want a different value.
        supabase.rpc('increment_weekly_points', { target_user_id: post.user_id, amount: 2 }).then(() => {}, (e: any) => console.warn('weekly share points error:', e));
      }
    } catch (e: any) { console.error('Share error:', e); }
  }, [userId]);

  const handleSaveMedia = useCallback(async (post: Post) => {
    if (!post.media_url) return;
    // Legacy posts from before this change may still have a real
    // pre-baked watermarked_url — honor that untouched. Everything
    // posted after this change relies on has_watermark + baking here
    // instead.
    const hasLegacyBakedVersion = !!post.watermarked_url;
    const needsFreshBake = !hasLegacyBakedVersion && !!post.has_watermark;

    Alert.alert(
      t.videos.saveVideo,
      hasLegacyBakedVersion
        ? 'Save this video? Watermark and effects are already baked in.'
        : needsFreshBake
          ? 'Save this video? Your watermark will be added to the downloaded copy.'
          : 'Save this video?',
      [
        { text: t.common.cancel, style: 'cancel' },
        { text: t.common.save, onPress: async () => {
          try {
            const { status } = await MediaLibrary.requestPermissionsAsync();
            if (status !== 'granted') { Alert.alert(t.videos.permissionDenied, t.videos.permissionMsg); return; }

            const outFileName = `lumvibe_${post.id}_${Date.now()}.mp4`;
            const cacheDir = (FileSystem as any).cacheDirectory ?? (FileSystem as any).documentDirectory ?? '';
            let finalUri = `${cacheDir}${outFileName}`;

            Alert.alert('⬇️ Downloading...', needsFreshBake ? 'Preparing your watermarked copy...' : 'Saving your video...');

            if (hasLegacyBakedVersion) {
              // Old behavior, unchanged: the baked file already exists
              // somewhere, just download it directly.
              const downloadResult = await FileSystem.downloadAsync(post.watermarked_url!, finalUri);
              if (downloadResult.status !== 200) { Alert.alert('Error', 'Download failed. Please try again.'); return; }
            } else if (needsFreshBake) {
              // ✅ NEW: download the clean original first, then bake the
              // watermark into THIS copy only — the in-feed/original file
              // on the server is never touched or replaced.
              const cleanUri = `${cacheDir}clean_${outFileName}`;
              const downloadResult = await FileSystem.downloadAsync(post.media_url!, cleanUri);
              if (downloadResult.status !== 200) { Alert.alert('Error', 'Download failed. Please try again.'); return; }

              try {
                const logoAsset = Asset.fromModule(require('../assets/images/adaptive-icon.png'));
                if (!logoAsset.downloaded) await logoAsset.downloadAsync();
                const logoDestPath = `${cacheDir}watermark_logo.png`;
                await FileSystem.copyAsync({ from: logoAsset.localUri || logoAsset.uri, to: logoDestPath });
                const logoPath = logoDestPath.replace('file://', '');
                const safeUser = (post.username || '').replace(/[^a-zA-Z0-9_]/g, '').substring(0, 28);

                const bakedPath = await bakeVideo(cleanUri.replace('file://', ''), finalUri.replace('file://', ''), {
                  watermarkPngPath: logoPath,
                  watermarkUsername: safeUser,
                });
                finalUri = bakedPath.startsWith('file://') ? bakedPath : `file://${bakedPath}`;
              } catch (bakeErr) {
                // If baking fails for any reason, fall back to saving the
                // clean copy rather than losing the download entirely.
                console.warn('Download-time watermark bake failed, saving unwatermarked copy:', bakeErr);
                finalUri = cleanUri;
              } finally {
                FileSystem.deleteAsync(cleanUri, { idempotent: true }).catch(() => {});
              }
            } else {
              // No watermark wanted at all — plain download, as before.
              const downloadResult = await FileSystem.downloadAsync(post.media_url!, finalUri);
              if (downloadResult.status !== 200) { Alert.alert('Error', 'Download failed. Please try again.'); return; }
            }

            const asset = await MediaLibrary.createAssetAsync(finalUri);
            await MediaLibrary.createAlbumAsync('LumVibe', asset, false);
            await FileSystem.deleteAsync(finalUri, { idempotent: true });

            Alert.alert(
              '✅ Saved!',
              (hasLegacyBakedVersion || needsFreshBake)
                ? 'Video saved with watermark to your LumVibe gallery.'
                : 'Video saved to your LumVibe gallery.'
            );
          } catch (e: any) { Alert.alert('Error', 'Failed to save video: ' + (e.message || 'Unknown error')); }
        }}
      ]
    );
  }, [t]);

  const handleUserPress = useCallback((targetUserId: string) => { if (!targetUserId) return; navigation.navigate('UserProfile', { userId: targetUserId }); }, [navigation]);

  const formatCommentTime = (timestamp: string) => {
    if (!timestamp) return 'Just now';
    const diff = Math.floor((new Date().getTime() - new Date(timestamp).getTime()) / 1000);
    if (diff < 60) return 'Just now'; if (diff < 3600) return `${Math.floor(diff / 60)}m`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`; if (diff < 604800) return `${Math.floor(diff / 86400)}d`;
    return new Date(timestamp).toLocaleDateString();
  };

  const renderItem = useCallback(({ item }: { item: FeedItem }) => {
    // ✅ CHANGED: real AdMob native ad; falls back to your own promo card if no ad loads.
    if (isAd(item)) return <AdSlot key={item.id} variant="page" adIndex={item.adIndex} fallback={<NativeAdPost adIndex={item.adIndex} />} />;
    if (isWinnerCard(item)) { if (weeklyWinners.length === 0) return null; return <WinnerCardVideo winners={weeklyWinners} onUserPress={handleUserPress} />; }
    if ((item as Post).media_type !== 'video') {
      return (
        <MediaPost
          item={item as Post} activePostId={activePostId}
          onLike={handleLike} onComment={handleComment} onGift={handleGift}
          onFollow={handleFollow} onUserPress={handleUserPress} onShare={handleShare}
          onRepost={handleRepost} onUseSound={handleUseSound}
          onDelete={handleDeletePost} onReport={handleReport}
          user={user} onView={handleView} followStatusMap={followStatusMap} vibeRoomMap={vibeRoomMap} topOffset={HEADER_HEIGHT}
        />
      );
    }
    const plan = preloadPlanRef.current.plan.get(item.id);
    return (
      <VideoPost
        preload={plan?.preload} preloadDelay={plan?.delay} keepPrev={plan?.keep}
        item={item as Post} activePostId={activePostId}
        onLike={handleLike} onComment={handleComment} onGift={handleGift}
        onFollow={handleFollow} onUserPress={handleUserPress} onShare={handleShare}
        onSaveMedia={handleSaveMedia} onDelete={handleDeletePost} onReport={handleReport}
        onRepost={handleRepost} onUseSound={handleUseSound}
        user={user} onView={handleView} followStatusMap={followStatusMap}
        vibeRoomMap={vibeRoomMap} topOffset={HEADER_HEIGHT} isOffline={isOffline}
      />
    );
  }, [activePostId, weeklyWinners, followStatusMap, vibeRoomMap, handleLike, handleComment, handleGift, handleFollow, handleUserPress, handleShare, handleRepost, handleUseSound, handleSaveMedia, handleDeletePost, handleReport, handleView, user, HEADER_HEIGHT, isOffline]);

  // ✅ NEW: "Following" tab shows only posts from creators the viewer already follows,
  // filtered client-side from the same feed data (no extra network round-trip).
  const displayedFeedItems = useMemo(() => {
    if (activeFeedTab !== 'following') return feedItems;
    return feedItems.filter(fi => !isAd(fi) && !isWinnerCard(fi) && (followStatusMap.get((fi as Post).user_id) === true || !!(fi as Post).reposted_by_name));
  }, [feedItems, activeFeedTab, followStatusMap]);

  // ✅ NEW: which videos to get ready. Wi-Fi: 3 ready to play + 3 warmed. Mobile data: 3 + 2. 2G/3G: 1 + 2.
  // The one being watched always loads first; the others start one after another.
  const preloadPlan = useMemo(() => {
    const plan = new Map<string, { preload: boolean; delay: number; keep: boolean }>();
    const warm: string[] = [];
    const list = displayedFeedItems as any[];
    const idx = activePostId ? list.findIndex(it => it && it.id === activePostId) : -1;
    const players = isSlow ? 1 : 3;
    const warmExtra = isSlow ? 2 : NET_IS_CELLULAR ? 2 : 3;
    const step = isSlow ? 1500 : NET_IS_CELLULAR ? 700 : 250;
    let found = 0;
    for (let k = idx >= 0 ? idx + 1 : 0; k < list.length && k <= Math.max(idx, 0) + 10 && found < players + warmExtra; k++) {
      const it = list[k];
      if (!it || isAd(it) || isWinnerCard(it) || it.media_type !== 'video' || !it.media_url) continue;
      found++;
      if (idx >= 0 && found <= players) plan.set(it.id, { preload: true, delay: found * step, keep: false });
      warm.push(it.media_url);
    }
    for (let k = idx - 1; k >= Math.max(0, idx - 3); k--) {            // keep the one just passed, for a quick swipe back
      const it = list[k];
      if (it && !isAd(it) && !isWinnerCard(it) && it.media_type === 'video') { plan.set(it.id, { preload: false, delay: 0, keep: true }); break; }
    }
    return { plan, warm };
  }, [displayedFeedItems, activePostId, isSlow]);
  const preloadPlanRef = useRef(preloadPlan);
  preloadPlanRef.current = preloadPlan;
  useEffect(() => {
    if (isOffline) return;
    preloadPlan.warm.forEach(warmVideo);
  }, [preloadPlan, isOffline]);

  // ⚡ on Wi-Fi, also save the next 3 videos (then the current one) to the phone
  useEffect(() => {
    if (isOffline || !activePostId) return;
    const current = (displayedFeedItems as any[]).find(i => i.id === activePostId);
    const urls = preloadPlan.warm.slice(0, 3);
    if (current?.media_type === 'video' && current.media_url) urls.push(current.media_url);
    const tm = setTimeout(() => { saveVideosInOrder(urls); }, 1500);   // let the video being watched start first
    return () => clearTimeout(tm);
  }, [preloadPlan, isOffline]);

  // ⚡ fetch the still pictures of the coming videos early (very small files)
  useEffect(() => {
    preloadPlan.warm.forEach((u: string) => {
      const pic = videoPosterUrl((displayedFeedItems as any[]).find(i => i.media_url === u)?.raw_media_url || u);
      if (pic) Image.prefetch(pic).catch(() => {});
    });
  }, [preloadPlan]);

  // ✅ NEW: get the songs of the next few posts ready BEFORE they appear (fewer on mobile data)
  useEffect(() => {
    if (!activePostId) return;
    const list: any[] = displayedFeedItems as any[];
    const idx = list.findIndex(it => it && !isAd(it) && !isWinnerCard(it) && it.id === activePostId);
    if (idx < 0) return;
    const ahead = NET_IS_CELLULAR ? 1 : 3;
    const urls: string[] = [];
    for (let k = idx; k <= idx + ahead && k < list.length; k++) {
      const it = list[k];
      if (!it || isAd(it) || isWinnerCard(it)) continue;
      const u = it.media_type === 'voice' ? it.media_url : it.music_url;
      if (u) urls.push(u);
    }
    prefetchMusic(urls);
  }, [activePostId, displayedFeedItems]);

  if (loading) return (<View style={styles.loadingContainer}><ActivityIndicator size="large" color="#00ff88" /><Text style={styles.loadingText}>{t.videos.loadingVideos}</Text></View>);

  return (
    <View style={styles.container}>
      {/* Offline banner */}
      {isOffline && (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 999, backgroundColor: '#ff4444', paddingVertical: 7, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Feather name="wifi-off" size={13} color="#fff" />
          <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700', flex: 1 }}>No internet — videos will play again when you are back online</Text>
        </View>
      )}
      {/* ✅ NEW: slow network — a calm banner, the videos keep playing in data-saver quality */}
      {!isOffline && isSlow && (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 998, backgroundColor: '#b26a00', paddingVertical: 6, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Feather name="wifi" size={13} color="#fff" />
          <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700', flex: 1 }}>Slow network — playing in data-saver quality</Text>
        </View>
      )}
      {/* Error banner */}
      {error && !isOffline && feedItems.length === 0 && (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 999, backgroundColor: '#1a1a1a', paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Feather name="alert-circle" size={13} color="#ffd700" />
          <Text style={{ color: '#ffd700', fontSize: 12, flex: 1 }}>{error}</Text>
          <TouchableOpacity onPress={() => { setError(null); loadVideos(true); }}>
            <Text style={{ color: '#00ff88', fontSize: 12, fontWeight: '700' }}>Retry</Text>
          </TouchableOpacity>
        </View>
      )}

      <FlatList
        ref={flatListRef} data={displayedFeedItems} keyExtractor={(item) => item.id} renderItem={renderItem}
        pagingEnabled showsVerticalScrollIndicator={false}
        snapToInterval={height} snapToAlignment="start" decelerationRate="fast"
        getItemLayout={(_data, index) => ({ length: height, offset: height * index, index })}
        onViewableItemsChanged={onViewableItemsChanged} viewabilityConfig={viewabilityConfig}
        windowSize={Math.max(FEED_SETTINGS.windowSize, 9)} maxToRenderPerBatch={FEED_SETTINGS.maxToRenderPerBatch}
        initialNumToRender={FEED_SETTINGS.initialNumToRender} updateCellsBatchingPeriod={FEED_SETTINGS.updateCellsBatchingPeriod}
        removeClippedSubviews={true}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#00ff88"
            colors={['#00ff88']}
            progressBackgroundColor="#111"
          />
        }
        // ✅ FIXED: Empty feed state — no more blank black screen
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Feather name="video" size={64} color="#333" />
            <Text style={styles.emptyText}>
              {activeFeedTab === 'following' ? 'No posts yet from people you follow' : 'No posts yet'}
            </Text>
            <Text style={styles.emptySubtext}>
              {activeFeedTab === 'following' ? 'Follow more creators to see their vibes here' : 'Follow users to see their posts here'}
            </Text>
            <TouchableOpacity
              style={{ marginTop: 20, paddingHorizontal: 24, paddingVertical: 12, backgroundColor: '#00ff88', borderRadius: 24 }}
              onPress={() => activeFeedTab === 'following' ? setActiveFeedTab('vibe') : loadVideos(true)}
              activeOpacity={0.8}
            >
              <Text style={{ color: '#000', fontWeight: '700', fontSize: 14 }}>
                {activeFeedTab === 'following' ? 'Explore Vibe Feed' : 'Refresh Feed'}
              </Text>
            </TouchableOpacity>
          </View>
        }
      />

      <ChallengeBanner top={HEADER_HEIGHT + 56} />
      <WelcomeQuest top={HEADER_HEIGHT + 104} />
      <BirthdayPrompt />

      {/* ✅ NEW: LUMVIBE header + Vibe/Following tabs — fixed on top, safe-area aware for any device */}
      <View style={[styles.topHeaderWrap, { height: HEADER_HEIGHT }]} pointerEvents="box-none">
        <LinearGradient
          colors={['rgba(0,0,0,0.65)', 'rgba(0,0,0,0.25)', 'transparent']}
          style={StyleSheet.absoluteFillObject}
          pointerEvents="none"
        />
        <View style={[styles.topHeaderRow, { marginTop: insets.top + 8 }]}>
          <Text style={styles.lumvibeLogo}>LUMVIBE</Text>
          <View style={styles.topHeaderIcons}>
            <TouchableOpacity onPress={() => navigation.navigate('Search')} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Feather name="search" size={22} color="#fff" />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => navigation.navigate('Notification')} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} style={{ position: 'relative' }}>
              <Feather name="bell" size={22} color="#fff" />
              {unreadNotifCount > 0 && (
                <View style={styles.notifBadge}><Text style={styles.notifBadgeText}>{unreadNotifCount > 99 ? '99+' : unreadNotifCount}</Text></View>
              )}
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.feedTabsRow}>
          <TouchableOpacity onPress={() => setActiveFeedTab('vibe')} style={styles.feedTabBtn} activeOpacity={0.8}>
            <Text style={[styles.feedTabText, activeFeedTab === 'vibe' && styles.feedTabTextActive]}>Vibe</Text>
            {activeFeedTab === 'vibe' && <View style={styles.feedTabIndicator} />}
          </TouchableOpacity>
          <TouchableOpacity onPress={() => { setActiveFeedTab('following'); if (!videoCacheRef.current || Date.now() - videoCacheRef.current.timestamp > 20000) loadVideos(true); }} style={styles.feedTabBtn} activeOpacity={0.8}>
            <Text style={[styles.feedTabText, activeFeedTab === 'following' && styles.feedTabTextActive]}>Following</Text>
            {activeFeedTab === 'following' && <View style={styles.feedTabIndicator} />}
          </TouchableOpacity>
        </View>
      </View>

      {weeklyWinners.length > 0 && showWinnersOverlay && (
        <WinnersVideoOverlay winners={weeklyWinners} onUserPress={handleUserPress} onDismiss={() => setShowWinnersOverlay(false)} />
      )}

      {/* Small glowing champion crown (moved here from the old Home feed) */}
      {weeklyWinners.length > 0 && (
        <FloatingChampion
          winner={weeklyWinners[0]} isOfficial={winnersAreOfficial} top={HEADER_HEIGHT + 112}
          onPress={() => handleUserPress(weeklyWinners[0].user_id)}
        />
      )}

      {/* GIFT MODAL */}
      <Modal visible={giftModalVisible} transparent animationType="slide" onRequestClose={() => setGiftModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.giftModal}>
            <View style={styles.giftModalHeader}>
              <Text style={styles.giftModalTitle}>{t.videos.sendGiftTo} @{giftRecipientPost?.username}</Text>
              <TouchableOpacity onPress={() => setGiftModalVisible(false)} style={styles.closeButton}><Feather name="x" size={24} color="#fff" /></TouchableOpacity>
            </View>
            <View style={styles.balanceInfo}>
              <MaterialCommunityIcons name="diamond" size={20} color="#ffd700" />
              <Text style={styles.balanceText}>{(userProfile?.coins || 0).toFixed(0)} coins ({coinsToNGN(userProfile?.coins || 0)})</Text>
            </View>
            {!customGiftMode ? (
              <>
                <ScrollView style={styles.giftPackagesContainer}>
                  {GIFT_PACKAGES.map((gift) => (
                    <TouchableOpacity key={gift.id} style={[styles.giftPackage, { borderColor: gift.color }]} onPress={() => handleSelectGiftPackage(gift)} activeOpacity={0.7}>
                      <View style={styles.giftPackageLeft}>
                        <Text style={styles.giftIcon}>{gift.icon}</Text>
                        <View style={styles.giftInfo}>
                          <Text style={styles.giftName}>{gift.name}</Text>
                          <Text style={styles.giftAmount}>{gift.coins} coins</Text>
                        </View>
                      </View>
                      <Feather name="chevron-right" size={24} color={gift.color} />
                    </TouchableOpacity>
                  ))}
                </ScrollView>
                <TouchableOpacity style={styles.customGiftButton} onPress={() => setCustomGiftMode(true)} activeOpacity={0.7}>
                  <MaterialCommunityIcons name="pencil" size={20} color="#00ff88" />
                  <Text style={styles.customGiftButtonText}>{t.videos.customAmount}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <View style={styles.customGiftContainer}>
                <Text style={styles.customGiftLabel}>{t.videos.enterAmount}</Text>
                <TextInput style={styles.customGiftInput} value={customGiftAmount} onChangeText={setCustomGiftAmount} placeholder="10" placeholderTextColor="#666" keyboardType="decimal-pad" autoFocus />
                {customGiftAmount && !isNaN(parseFloat(customGiftAmount)) && (<Text style={styles.customGiftPreview}>{coinsToNGN(parseFloat(customGiftAmount))}</Text>)}
                <View style={styles.customGiftActions}>
                  <TouchableOpacity style={[styles.customGiftActionButton, styles.cancelButton]} onPress={() => { setCustomGiftMode(false); setCustomGiftAmount(''); }} activeOpacity={0.7}><Text style={styles.cancelButtonText}>{t.common.cancel}</Text></TouchableOpacity>
                  <TouchableOpacity style={[styles.customGiftActionButton, styles.sendButton]} onPress={handleSendCustomGift} activeOpacity={0.7}><MaterialCommunityIcons name="send" size={20} color="#000" /><Text style={styles.sendButtonText}>{t.videos.giftSent.replace('! 🎁','')}</Text></TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* COMMENT MODAL */}
      <Modal visible={commentModalVisible} animationType="slide" onRequestClose={() => setCommentModalVisible(false)}>
        <View style={styles.commentModal}>
          <View style={styles.commentModalHeader}>
            <TouchableOpacity onPress={() => { setCommentModalVisible(false); setReplyingTo(null); }} style={styles.backButton}><Feather name="arrow-left" size={24} color="#fff" /></TouchableOpacity>
            <Text style={styles.commentModalTitle}>{t.comments.title}</Text>
            <View style={{ width: 40 }} />
          </View>
          {loadingComments ? <View style={styles.loadingCommentsContainer}><ActivityIndicator size="large" color="#00ff88" /></View>
            : <FlatList
                data={comments} keyExtractor={(item) => item.id}
                initialNumToRender={10} maxToRenderPerBatch={10} windowSize={5}
                renderItem={({ item }) => (
                  <View style={styles.commentItem}>
                    <TouchableOpacity onPress={() => handleUserPress(item.user_id)} activeOpacity={0.7}>
                      {item.user_photo_url ? <Image source={{ uri: item.user_photo_url }} style={styles.commentAvatar} /> : <View style={[styles.commentAvatar, styles.avatarPlaceholder]}><Feather name="user" size={16} color="#00ff88" /></View>}
                    </TouchableOpacity>
                    <View style={styles.commentContent}>
                      <View style={styles.commentHeader}>
                        <TouchableOpacity onPress={() => handleUserPress(item.user_id)} activeOpacity={0.7}>
                          <Text style={styles.commentDisplayName}>{item.display_name}</Text>
                          <Text style={styles.commentUsername}>@{item.username}</Text>
                        </TouchableOpacity>
                        <Text style={styles.commentTime}>{formatCommentTime(item.created_at)}</Text>
                      </View>
                      {item.parent_comment && (<View style={styles.replyingToContainer}><Feather name="corner-down-right" size={14} color="#00ff88" /><Text style={styles.replyingToText}>Replying to @{item.parent_comment.username}</Text></View>)}
                      {item.audio_url
                        ? <VoiceBubble url={item.audio_url} seconds={item.audio_duration || 0} onStart={pauseFeed} />
                        : <Text style={styles.commentText}>{item.text}</Text>}
                      <View style={styles.commentActions}>
                        <TouchableOpacity style={styles.commentActionButton} onPress={() => handleCommentLike(item)} activeOpacity={0.7}>
                          <Feather name="heart" size={16} color={item.liked_by?.includes(userId) ? '#00ff88' : '#666'} />
                          {item.likes_count > 0 && <Text style={styles.commentActionCount}>{item.likes_count}</Text>}
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.commentActionButton} onPress={() => handleReply(item)} activeOpacity={0.7}>
                          <Feather name="message-circle" size={16} color="#666" />
                          <Text style={styles.commentActionText}>Reply</Text>
                        </TouchableOpacity>
                        {item.replies_count > 0 && <Text style={styles.repliesCount}>{item.replies_count} {item.replies_count === 1 ? t.comments.reply1 : t.comments.replies}</Text>}
                      </View>
                    </View>
                  </View>
                )}
                contentContainerStyle={styles.commentsListContent}
                ListEmptyComponent={<View style={styles.emptyCommentsContainer}><Feather name="message-circle" size={48} color="#666" /><Text style={styles.emptyCommentsText}>{t.comments.noComments}</Text><Text style={styles.emptyCommentsSubtext}>{t.comments.noCommentsSubtext}</Text></View>}
              />}
          <View style={styles.commentInputContainer}>
            {replyingTo && (<View style={styles.replyingToBar}><Text style={styles.replyingToBarText}>Replying to @{replyingTo.username}</Text><TouchableOpacity onPress={handleCancelReply}><Feather name="x" size={20} color="#00ff88" /></TouchableOpacity></View>)}
            {!commentText.trim() && !replyingTo && (
              <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingBottom: 6 }}>
                {['🔥 Fire vibe', '😂 Too real', "🤝 Let's connect"].map(c => (
                  <TouchableOpacity key={c} onPress={() => setCommentText(c)} style={{ borderColor: '#00ff88', borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 }}>
                    <Text style={{ color: '#00ff88', fontSize: 12 }}>{c}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            <View style={styles.commentInputRow}>
              {userProfile?.avatar_url ? <Image source={{ uri: userProfile.avatar_url }} style={styles.commentInputAvatar} /> : <View style={[styles.commentInputAvatar, styles.avatarPlaceholder]}><Feather name="user" size={16} color="#00ff88" /></View>}
              <TextInput style={styles.commentInput} value={commentText} onChangeText={setCommentText} placeholder={replyingTo ? `${t.comments.replyPlaceholder} @${replyingTo.username}...` : t.comments.placeholder} placeholderTextColor="#666" multiline maxLength={500} />
              {!commentText.trim()
                ? <VoiceRecorder onStart={pauseFeed} onSend={(uri, seconds) => handleCommentSubmit({ uri, seconds })} />
                : (
              <TouchableOpacity style={[styles.sendCommentButton, (!commentText.trim() || submittingComment) && styles.sendCommentButtonDisabled]} onPress={handleCommentSubmit} disabled={!commentText.trim() || submittingComment} activeOpacity={0.7}>
                {submittingComment ? <ActivityIndicator size="small" color="#000" /> : <Feather name="send" size={20} color="#000" />}
              </TouchableOpacity>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* ✅ NEW: REPORT MODAL */}
      <Modal visible={reportModalVisible} transparent animationType="slide" onRequestClose={() => setReportModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={reportStyles.sheet}>
            <View style={reportStyles.handle} />
            <View style={reportStyles.header}>
              <Text style={reportStyles.title}>Report Video</Text>
              <TouchableOpacity onPress={() => setReportModalVisible(false)} style={styles.closeButton}>
                <Feather name="x" size={24} color="#fff" />
              </TouchableOpacity>
            </View>
            <Text style={reportStyles.subtitle}>Why are you reporting @{reportPost?.username}'s video?</Text>
            <ScrollView style={reportStyles.list} showsVerticalScrollIndicator={false}>
              {REPORT_CATEGORIES.map((cat) => (
                <TouchableOpacity
                  key={cat.id}
                  style={[reportStyles.row, reportSubmitting && reportStyles.rowDisabled]}
                  onPress={() => submitReport(cat.id)}
                  activeOpacity={0.7}
                  disabled={reportSubmitting}
                >
                  <Text style={reportStyles.rowIcon}>{cat.icon}</Text>
                  <Text style={reportStyles.rowLabel}>{cat.label}</Text>
                  {reportSubmitting
                    ? <ActivityIndicator size="small" color="#00ff88" />
                    : <Feather name="chevron-right" size={18} color="#444" />
                  }
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity style={reportStyles.cancelBtn} onPress={() => setReportModalVisible(false)} activeOpacity={0.7}>
              <Text style={reportStyles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const cowatchStyles = StyleSheet.create({
  sheet:             { backgroundColor: '#111', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 16, paddingBottom: 36, paddingTop: 8 },
  handle:            { width: 40, height: 4, backgroundColor: '#333', borderRadius: 2, alignSelf: 'center', marginBottom: 16 },
  header:            { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 4, marginBottom: 18 },
  headerIcon:        { width: 48, height: 48, borderRadius: 14, backgroundColor: '#7c3aed', justifyContent: 'center', alignItems: 'center' },
  title:             { color: '#fff', fontSize: 19, fontWeight: '700' },
  subtitle:          { color: '#999', fontSize: 13, marginTop: 2 },
  option:            { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: '#1a1a1a', borderRadius: 16, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: '#242424' },
  optionFriends:     { backgroundColor: 'rgba(0,255,136,0.08)', borderColor: 'rgba(0,255,136,0.25)' },
  optionAi:          { backgroundColor: 'rgba(124,58,237,0.12)', borderColor: 'rgba(167,139,250,0.35)' },
  optionIcon:        { width: 44, height: 44, borderRadius: 12, backgroundColor: '#2a2a2a', justifyContent: 'center', alignItems: 'center' },
  optionIconFriends: { backgroundColor: '#00b368' },
  optionIconAi:      { backgroundColor: '#7c3aed' },
  optionTitle:       { color: '#fff', fontSize: 15, fontWeight: '700' },
  optionSubtitle:    { color: '#999', fontSize: 12, marginTop: 3, lineHeight: 16 },
  cancelBtn:         { marginTop: 4, paddingVertical: 14, alignItems: 'center' },
  cancelText:        { color: '#888', fontSize: 15, fontWeight: '600' },
});

const videoShopStyles = StyleSheet.create({
  shopBtn:     { flexDirection: 'row', alignItems: 'center', backgroundColor: '#00ff88', marginTop: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, gap: 6, alignSelf: 'flex-start' },
  shopBtnIcon: { fontSize: 16 },
  shopBtnText: { color: '#000', fontWeight: '700', fontSize: 13 },
});

const endScreenStyles = StyleSheet.create({
  overlay:          { ...StyleSheet.absoluteFillObject, zIndex: 50, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24 },
  bg:               { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.82)' },
  watermarkBlock:   { alignItems: 'center', marginBottom: 20 },
  watermarkIcon:    { width: 56, height: 56, borderRadius: 14, marginBottom: 6, borderWidth: 2, borderColor: '#00ff88' },
  watermarkTitle:   { color: '#00ff88', fontSize: 24, fontWeight: '900', letterSpacing: 1 },
  watermarkSub:     { color: 'rgba(255,255,255,0.4)', fontSize: 11, marginTop: 2, letterSpacing: 0.5 },
  divider:          { width: '55%', height: 1, backgroundColor: '#00ff8833', marginBottom: 16, marginTop: 4 },
  statsRow:         { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: 14, paddingVertical: 12, paddingHorizontal: 16, marginBottom: 16, width: '100%' },
  statItem:         { flex: 1, alignItems: 'center', gap: 4 },
  statValue:        { color: '#fff', fontSize: 15, fontWeight: '800' },
  statLabel:        { color: '#666', fontSize: 10, fontWeight: '500' },
  statDivider:      { width: 1, height: 32, backgroundColor: '#222' },
  creatorRow:       { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 20, backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 16, padding: 14, width: '100%' },
  creatorAvatar:    { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, borderColor: '#00ff88' },
  avatarFallback:   { backgroundColor: '#111', justifyContent: 'center', alignItems: 'center' },
  creatorName:      { color: '#fff', fontSize: 14, fontWeight: '700' },
  creatorUsername:  { color: '#666', fontSize: 12, marginTop: 2 },
  followBtn:        { backgroundColor: '#00ff88', borderRadius: 20, paddingHorizontal: 16, paddingVertical: 8 },
  followingBtn:     { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: '#00ff88' },
  followBtnText:    { color: '#000', fontWeight: '800', fontSize: 13 },
  followingBtnText: { color: '#00ff88' },
  deleteBtn:        { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(255,68,68,0.12)', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: '#ff4444' },
  deleteBtnText:    { color: '#ff4444', fontWeight: '700', fontSize: 13 },
  replayBtn:        { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#00ff88', borderRadius: 28, paddingHorizontal: 32, paddingVertical: 14 },
  replayBtnText:    { color: '#000', fontWeight: '900', fontSize: 16, letterSpacing: 0.5 },
});

// ─── THREE-DOT MENU STYLES ────────────────────────────────────────────────────
const menuStyles = StyleSheet.create({
  backdrop:    { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet:       { backgroundColor: '#111', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 36 },
  handle:      { width: 40, height: 4, backgroundColor: '#333', borderRadius: 2, alignSelf: 'center', marginTop: 12, marginBottom: 8 },
  row:         { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#1a1a1a', gap: 14 },
  iconWrap:    { width: 40, height: 40, borderRadius: 20, backgroundColor: '#1a1a1a', justifyContent: 'center', alignItems: 'center' },
  rowText:     { flex: 1 },
  rowTitle:    { color: '#fff', fontSize: 15, fontWeight: '600' },
  rowSub:      { color: '#666', fontSize: 12, marginTop: 2 },
  cancelBtn:   { marginHorizontal: 20, marginTop: 12, paddingVertical: 14, backgroundColor: '#1a1a1a', borderRadius: 14, alignItems: 'center' },
  cancelText:  { color: '#fff', fontSize: 15, fontWeight: '600' },
});

// ─── REPORT MODAL STYLES ──────────────────────────────────────────────────────
const reportStyles = StyleSheet.create({
  sheet:        { backgroundColor: '#111', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 36, maxHeight: height * 0.75 },
  handle:       { width: 40, height: 4, backgroundColor: '#333', borderRadius: 2, alignSelf: 'center', marginTop: 12, marginBottom: 8 },
  header:       { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 8 },
  title:        { color: '#fff', fontSize: 18, fontWeight: '700' },
  subtitle:     { color: '#666', fontSize: 13, paddingHorizontal: 20, marginBottom: 12 },
  list:         { maxHeight: height * 0.5 },
  row:          { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#1a1a1a', gap: 14 },
  rowDisabled:  { opacity: 0.5 },
  rowIcon:      { fontSize: 22, width: 32, textAlign: 'center' },
  rowLabel:     { color: '#fff', fontSize: 14, fontWeight: '500', flex: 1 },
  cancelBtn:    { marginHorizontal: 20, marginTop: 16, paddingVertical: 14, backgroundColor: '#1a1a1a', borderRadius: 14, alignItems: 'center' },
  cancelText:   { color: '#fff', fontSize: 15, fontWeight: '600' },
});

const styles = StyleSheet.create({
  container:            { flex: 1, backgroundColor: '#000' },
  loadingContainer:     { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#000' },
  loadingText:          { color: '#fff', marginTop: 12, fontSize: 16 },
  emptyContainer:       { flex: 1, justifyContent: 'center', alignItems: 'center', height },
  emptyText:            { color: '#fff', fontSize: 20, fontWeight: '600', marginTop: 16 },
  emptySubtext:         { color: '#666', fontSize: 14, marginTop: 8 },
  videoContainer:       { width, height, backgroundColor: '#000', justifyContent: 'center', alignItems: 'center' },
  videoBackground:      { ...StyleSheet.absoluteFillObject, backgroundColor: '#000' },
  videoTouchable:       { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center' },
  filterTintOverlay:    { ...StyleSheet.absoluteFillObject, zIndex: 1 },
  // ✅ REMOVED: watermarkOverlay/watermarkLogo/watermarkText/watermarkUsername
  // styles — were only used by the floating overlay removed above.
  effectBadge:          { position: 'absolute', top: 80, left: 12, zIndex: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1.5, flexDirection: 'row', alignItems: 'center' },
  effectBadgeText:      { fontSize: 12, fontWeight: '700' },
  playOverlay:          { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.3)', zIndex: 5 },
  playButton:           { width: 80, height: 80, borderRadius: 40, backgroundColor: 'rgba(0,255,136,0.2)', justifyContent: 'center', alignItems: 'center', borderWidth: 3, borderColor: '#00ff88' },
  // ✅ NEW: three-dot menu button — top right, above vibe badge
  menuDotBtn:           { position: 'absolute', top: 12, right: 12, zIndex: 30, width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  downloadBtn:          { position: 'absolute', top: 12, left: 12, zIndex: 30, width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  videoInfo:            { position: 'absolute', bottom: 68, left: 0, right: 80, paddingHorizontal: 16, zIndex: 6 },
  userInfoOverlay:      { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  userInfoContent:      { flexDirection: 'row', alignItems: 'center', flex: 1 },
  videoUserAvatar:      { width: 40, height: 40, borderRadius: 20, marginRight: 12, borderWidth: 2, borderColor: '#00ff88' },
  avatarPlaceholder:    { backgroundColor: '#1a1a1a', justifyContent: 'center', alignItems: 'center' },
  videoUserDetails:     { flex: 1 },
  videoDisplayName:     { color: '#fff', fontSize: 16, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.75)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  videoUsername:        { color: '#fff', fontSize: 14, textShadowColor: 'rgba(0,0,0,0.75)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  followButtonVideo:    { paddingHorizontal: 16, paddingVertical: 6, borderRadius: 20, backgroundColor: '#00ff88' },
  followingButtonVideo: { backgroundColor: 'transparent', borderWidth: 2, borderColor: '#00ff88' },
  followButtonTextVideo:    { color: '#000', fontSize: 14, fontWeight: '600' },
  followingButtonTextVideo: { color: '#00ff88' },
  videoCaption:         { color: '#fff', fontSize: 14, lineHeight: 20, textShadowColor: 'rgba(0,0,0,0.75)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  locationContainer:    { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  locationText:         { color: '#00ff88', fontSize: 12 },
  musicContainer:       { position: 'absolute', bottom: 66, left: 16, right: 80, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, zIndex: 6 },
  musicText:            { color: '#00ff88', fontSize: 12, fontStyle: 'italic', flex: 1 },
  actionsRight:         { position: 'absolute', right: 16, bottom: 68, gap: 20, zIndex: 6 },
  actionButtonRight:    { alignItems: 'center', gap: 4 },
  iconContainer:        { width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', alignItems: 'center' },
  actionTextRight:      { color: '#fff', fontSize: 12, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.75)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  actionTextRightGold:  { color: '#ffd700', fontSize: 12, fontWeight: '600', textShadowColor: 'rgba(0,0,0,0.75)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  viewsOverlay:         { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12 },
  viewsOverlayText:     { color: '#fff', fontSize: 12, fontWeight: '600' },
  coinsOverlay:         { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12 },
  coinsOverlayText:     { color: '#ffd700', fontSize: 12, fontWeight: '600' },
  vibeBadge:            { position: 'absolute', top: 52, right: 12, zIndex: 15, flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1.5 },
  topHeaderWrap:        { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 50, paddingHorizontal: 16 },
  topHeaderRow:         { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  lumvibeLogo:          { color: '#fff', fontSize: 20, fontWeight: '800', letterSpacing: 0.5 },
  topHeaderIcons:        { flexDirection: 'row', alignItems: 'center', gap: 18 },
  notifBadge:           { position: 'absolute', top: -7, right: -9, backgroundColor: '#ff0000', borderRadius: 9, minWidth: 18, height: 18, paddingHorizontal: 4, justifyContent: 'center', alignItems: 'center', borderWidth: 1.5, borderColor: '#000' },
  notifBadgeText:       { color: '#fff', fontSize: 10, fontWeight: 'bold' },
  notifDot:             { position: 'absolute', top: -2, right: -2, width: 9, height: 9, borderRadius: 5, backgroundColor: '#ff4444', borderWidth: 1.5, borderColor: '#000' },
  feedTabsRow:          { flexDirection: 'row', gap: 24, marginTop: 14 },
  feedTabBtn:           { alignItems: 'center', paddingBottom: 8 },
  feedTabText:          { color: 'rgba(255,255,255,0.6)', fontSize: 15, fontWeight: '600' },
  feedTabTextActive:    { color: '#00ff88', fontWeight: '700' },
  feedTabIndicator:     { marginTop: 6, width: 22, height: 2.5, borderRadius: 2, backgroundColor: '#00ff88' },
  vibeBadgeEmoji:       { fontSize: 13 },
  vibeBadgeText:        { fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  adContainer:          { width, height, backgroundColor: '#0a0a0a', justifyContent: 'center', alignItems: 'center', padding: 20 },
  ownerDeleteBtn:       { position: 'absolute', top: 52, right: 16, zIndex: 30, backgroundColor: 'rgba(0,0,0,0.6)', borderRadius: 20, padding: 8, borderWidth: 1, borderColor: 'rgba(255,68,68,0.5)' },
  modalOverlay:         { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', justifyContent: 'flex-end' },
  giftModal:            { backgroundColor: '#0a0a0a', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 40, maxHeight: '80%' },
  giftModalHeader:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 20, borderBottomWidth: 1, borderBottomColor: '#1a1a1a' },
  giftModalTitle:       { color: '#fff', fontSize: 18, fontWeight: '600', flex: 1 },
  closeButton:          { padding: 4 },
  balanceInfo:          { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 16, backgroundColor: '#1a1a1a', marginHorizontal: 16, marginTop: 16, borderRadius: 12 },
  balanceText:          { color: '#ffd700', fontSize: 14, fontWeight: '600' },
  giftPackagesContainer:{ padding: 16 },
  giftPackage:          { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, backgroundColor: '#1a1a1a', borderRadius: 12, marginBottom: 12, borderWidth: 2 },
  giftPackageLeft:      { flexDirection: 'row', alignItems: 'center', gap: 16 },
  giftIcon:             { fontSize: 40 },
  giftInfo:             { gap: 4 },
  giftName:             { color: '#fff', fontSize: 18, fontWeight: '600' },
  giftAmount:           { color: '#00ff88', fontSize: 14, fontWeight: '500' },
  giftLocalAmount:      { color: '#ffd700', fontSize: 13, fontWeight: '600' },
  customGiftButton:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16, marginHorizontal: 16, borderRadius: 12, borderWidth: 2, borderColor: '#00ff88', borderStyle: 'dashed' },
  customGiftButtonText: { color: '#00ff88', fontSize: 16, fontWeight: '600' },
  customGiftContainer:  { padding: 20 },
  customGiftLabel:      { color: '#fff', fontSize: 16, fontWeight: '600', marginBottom: 12 },
  customGiftInput:      { backgroundColor: '#1a1a1a', color: '#fff', fontSize: 24, fontWeight: '600', padding: 16, borderRadius: 12, borderWidth: 2, borderColor: '#00ff88', textAlign: 'center' },
  customGiftPreview:    { color: '#ffd700', fontSize: 16, fontWeight: '700', textAlign: 'center', marginTop: 8 },
  customGiftActions:    { flexDirection: 'row', gap: 12, marginTop: 24 },
  customGiftActionButton:{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16, borderRadius: 12 },
  cancelButton:         { backgroundColor: '#1a1a1a', borderWidth: 1, borderColor: '#666' },
  cancelButtonText:     { color: '#fff', fontSize: 16, fontWeight: '600' },
  sendButton:           { backgroundColor: '#00ff88' },
  sendButtonText:       { color: '#000', fontSize: 16, fontWeight: '600' },
  commentModal:         { flex: 1, backgroundColor: '#000' },
  commentModalHeader:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingTop: 60, paddingBottom: 16, backgroundColor: '#0a0a0a', borderBottomWidth: 1, borderBottomColor: '#1a1a1a' },
  backButton:           { padding: 4 },
  commentModalTitle:    { color: '#fff', fontSize: 18, fontWeight: '600' },
  loadingCommentsContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  commentsListContent:  { padding: 16 },
  emptyCommentsContainer: { alignItems: 'center', paddingVertical: 60 },
  emptyCommentsText:    { color: '#fff', fontSize: 18, fontWeight: '600', marginTop: 16 },
  emptyCommentsSubtext: { color: '#666', fontSize: 14, marginTop: 8 },
  commentItem:          { flexDirection: 'row', marginBottom: 20, gap: 12 },
  commentAvatar:        { width: 36, height: 36, borderRadius: 18 },
  commentContent:       { flex: 1 },
  commentHeader:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4 },
  commentDisplayName:   { color: '#fff', fontSize: 14, fontWeight: '600' },
  commentUsername:      { color: '#666', fontSize: 12 },
  commentTime:          { color: '#666', fontSize: 12 },
  replyingToContainer:  { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6, paddingLeft: 8 },
  replyingToText:       { color: '#00ff88', fontSize: 12, fontStyle: 'italic' },
  commentText:          { color: '#fff', fontSize: 14, lineHeight: 20, marginBottom: 8 },
  commentActions:       { flexDirection: 'row', alignItems: 'center', gap: 16 },
  commentActionButton:  { flexDirection: 'row', alignItems: 'center', gap: 4 },
  commentActionCount:   { color: '#666', fontSize: 12 },
  commentActionText:    { color: '#666', fontSize: 12 },
  repliesCount:         { color: '#00ff88', fontSize: 12, fontWeight: '500' },
  commentInputContainer:{ backgroundColor: '#0a0a0a', borderTopWidth: 1, borderTopColor: '#1a1a1a' },
  replyingToBar:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#1a1a1a' },
  replyingToBarText:    { color: '#00ff88', fontSize: 14 },
  commentInputRow:      { flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 },
  commentInputAvatar:   { width: 32, height: 32, borderRadius: 16 },
  commentInput:         { flex: 1, backgroundColor: '#1a1a1a', color: '#fff', fontSize: 14, padding: 12, borderRadius: 20, maxHeight: 100 },
  sendCommentButton:    { width: 40, height: 40, borderRadius: 20, backgroundColor: '#00ff88', justifyContent: 'center', alignItems: 'center' },
  sendCommentButtonDisabled: { opacity: 0.5 },
  disabled:             { opacity: 0.5 },
});