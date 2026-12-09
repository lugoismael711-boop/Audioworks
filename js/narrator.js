// AI narrator: human-sounding narration from OpenAI text-to-speech.
// The person's own API key is kept only on this device (localStorage) and is sent
// only to api.openai.com. Generated audio is cached on the device, per paragraph,
// so listening again (or offline) costs nothing.
import { db } from './db.js';

const ENDPOINT = 'https://api.openai.com/v1/audio/speech';
const MODEL = 'gpt-4o-mini-tts';
const MAX_INPUT = 3500;            // OpenAI accepts up to 4096 characters per request
const KEY = 'rw.openaiKey';
const USAGE = 'rw.aiChars';
// Rough price: ~$0.015 per minute of speech, ~900 characters per minute.
const DOLLARS_PER_CHAR = 0.015 / 900;

export const AI_VOICES = [
  ['marin', 'Marin · warm, natural (recommended)'],
  ['cedar', 'Cedar · deep, natural'],
  ['coral', 'Coral · bright, friendly'],
  ['sage', 'Sage · calm, gentle'],
  ['ballad', 'Ballad · soft, storytelling'],
  ['ash', 'Ash · clear, steady'],
  ['verse', 'Verse · expressive'],
  ['nova', 'Nova · light, upbeat'],
  ['onyx', 'Onyx · low, rich'],
  ['fable', 'Fable · British, theatrical'],
  ['alloy', 'Alloy · neutral'],
  ['echo', 'Echo · even, mellow'],
  ['shimmer', 'Shimmer · airy'],
];

const BASE = 'Read the text exactly as written. Do not add, skip or change any words, and do not announce headings as headings.';
export const AI_STYLES = {
  warm: ['Warm narrator', 'Voice: a warm, experienced audiobook narrator. Pacing: relaxed and natural, like reading to a friend, with gentle pauses at commas and full stops and a slightly longer breath between sentences. Tone: engaged and sincere, with subtle variation in pitch. ' + BASE],
  calm: ['Calm', 'Voice: soft and soothing, like a bedtime story. Pacing: slow and even, with unhurried pauses. Tone: gentle and quiet. ' + BASE],
  dramatic: ['Storyteller', 'Voice: an expressive audiobook performer. Bring the story to life: build tension where the text does, let emotion show, and give dialogue a light, natural character voice without overacting. Pacing: varied to match the scene. ' + BASE],
  plain: ['Clear & neutral', 'Voice: clear and neutral, like a documentary narrator. Pacing: steady, with natural pauses. Tone: informative and calm. ' + BASE],
};

export function aiKey() { return localStorage.getItem(KEY) || ''; }
export function setAiKey(k) { k ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY); }
export function aiUsage() {
  const chars = Number(localStorage.getItem(USAGE)) || 0;
  return { chars, dollars: chars * DOLLARS_PER_CHAR };
}
export function estimateDollars(chars) { return chars * DOLLARS_PER_CHAR; }

export class AiError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

// Split long text at sentence (then clause) boundaries so each request stays small.
export function splitForAi(text, max = MAX_INPUT) {
  if (text.length <= max) return [text];
  const out = [];
  let cur = '';
  for (const s of text.match(/[^.!?…]+[.!?…]+["'”’)\]]*\s*|[^.!?…]+$/g) || [text]) {
    if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ''; }
    if (s.length > max) {
      for (const w of s.split(/(?<=[,;:])\s+|\s+/)) {
        if ((cur + w).length + 1 > max && cur) { out.push(cur.trim()); cur = ''; }
        cur += w + ' ';
      }
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function synth(text, voice, style, signal) {
  const key = aiKey();
  if (!key) throw new AiError('Add your OpenAI API key in Aa → Read aloud to use the AI narrator.', 'nokey');
  let r;
  for (let attempt = 0; ; attempt++) {
    try {
      r = await fetch(ENDPOINT, {
        method: 'POST',
        signal,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: MODEL, voice, input: text, instructions: (AI_STYLES[style] || AI_STYLES.warm)[1], response_format: 'mp3' }),
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (attempt < 2) { await new Promise((ok) => setTimeout(ok, 1200 * (attempt + 1))); continue; }
      throw new AiError('Couldn’t reach OpenAI. Check your internet connection.', 'network');
    }
    if (r.ok) break;
    let msg = '';
    try { msg = (await r.json()).error?.message || ''; } catch {}
    if (r.status === 401) throw new AiError('OpenAI didn’t accept the API key. Check it in Aa → Read aloud.', 'auth');
    if (r.status === 429 && /quota|billing|credit/i.test(msg)) throw new AiError('Your OpenAI account is out of credit. Add credit at platform.openai.com → Billing.', 'quota');
    if ((r.status === 429 || r.status >= 500) && attempt < 3) { await new Promise((ok) => setTimeout(ok, 1500 * 2 ** attempt)); continue; }
    if (r.status === 400 && /voice/i.test(msg)) throw new AiError('That narrator voice isn’t available on your OpenAI account. Pick another voice in Aa → Read aloud.', 'voice');
    throw new AiError('OpenAI error: ' + (msg || r.status), 'api');
  }
  const blob = await r.blob();
  localStorage.setItem(USAGE, String((Number(localStorage.getItem(USAGE)) || 0) + text.length));
  return new Blob([blob], { type: 'audio/mpeg' });
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// Audio for one piece of text, from the device cache or freshly generated.
export async function narration({ bookId, text, voice, style, signal }) {
  const key = `${bookId}|${voice}|${style}|${hash(text)}|${text.length}`;
  const hit = await db.get('narration', key);
  if (hit) return hit.blob;
  const blob = await synth(text, voice, style, signal);
  await db.put('narration', { key, bookId, blob, size: blob.size, at: Date.now() });
  return blob;
}

// A short sample for the "Try" button (not cached, a fraction of a cent).
export function sample(voice, style) {
  return synth('The lighthouse keeper had not seen a ship in eleven days. Each evening she climbed the hundred and four steps, wound the clockwork, and wiped the great lens until it shone like a second moon.', voice, style);
}

export async function cacheInfo() {
  const all = await db.all('narration');
  return { count: all.length, bytes: all.reduce((a, r) => a + (r.size || r.blob?.size || 0), 0) };
}
export async function clearCache(bookId) {
  const all = bookId ? await db.byIndex('narration', 'bookId', bookId) : await db.all('narration');
  for (const r of all) await db.del('narration', r.key);
}
