// Musica originale di "Corri in classe", suonata dal browser (Web Audio); solo le voci sono file.
// L'orologio della musica guida anche il gioco, così i salti cadono sempre sulla battuta.
import { Platform } from "react-native";
import lyrics from "./corsaLyrics.json";

// Le strofe sono in corsaLyrics.json ("*" = ritornello) e le voci in public/corsa/voce-N.mp3, generate con
// Kokoro-82M (licenza Apache 2.0): ogni verso dura 8 battute, quindi testo, voce e musica vanno insieme.
const LYRICS: Record<string, string[]> = lyrics;
const LINE_BEATS = 8;

/** Verso da mostrare al secondo t della partita (null durante l'introduzione). */
export function lineAt(level: number, bpm: number, t: number): { text: string; n: number; part: number } | null {
  const b = (t * bpm) / 60 - 4;
  if (b < 0) return null;
  const n = Math.floor(b / LINE_BEATS), all = LYRICS[level];
  return { text: all[n % all.length].replace("*", ""), n, part: (b % LINE_BEATS) / LINE_BEATS };
}

// tonica (MIDI) e giro di accordi di ogni livello, in semitoni dalla tonica
const SONGS: Record<number, { root: number; chords: number[][]; tune: number[]; wave: OscillatorType }> = {
  1: { root: 57, chords: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]], tune: [0, -1, 1, -1, 2, 1, -1, 0, 2, -1, 1, 2, 0, -1, 1, -1], wave: "square" },
  2: { root: 55, chords: [[0, 4, 7], [5, 9, 12], [0, 4, 7], [7, 11, 14]], tune: [0, 0, -1, 1, -1, 2, -1, 1, 0, 0, -1, 2, -1, 1, 0, -1], wave: "triangle" },
  3: { root: 52, chords: [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]], tune: [2, -1, 1, 0, -1, 2, 1, -1, 2, -1, 1, 0, 1, -1, 2, 2], wave: "square" },
  4: { root: 50, chords: [[0, 3, 7], [5, 8, 12], [8, 12, 15], [7, 11, 14]], tune: [0, 1, 2, -1, 1, 2, 0, -1, 2, 1, 0, 1, -1, 2, -1, 1], wave: "sawtooth" },
  5: { root: 54, chords: [[0, 3, 7], [3, 7, 10], [10, 14, 17], [5, 8, 12]], tune: [0, -1, 2, 1, 0, 2, -1, 1, 2, -1, 0, 1, 2, 0, 1, -1], wave: "triangle" },
  6: { root: 52, chords: [[0, 3, 7], [8, 12, 15], [5, 8, 12], [7, 11, 14]], tune: [0, 2, 1, 2, 0, 2, 1, -1, 2, 1, 0, 2, 1, 0, 2, 2], wave: "sawtooth" },
};
const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

let ctx: AudioContext | null = null;
let out: GainNode | null = null;
let voiceOut: GainNode | null = null;
const voices: Record<number, Promise<AudioBuffer | null>> = {};
let timer: ReturnType<typeof setInterval> | null = null;
let startAt = 0;

/** Prepara la base: la funzione restituita mette in coda le note fino al secondo indicato. */
export function makeBand(a: BaseAudioContext, master: AudioNode, level: number, bpm: number, from: number) {
  const song = SONGS[level], half = 30 / bpm;               // half = mezza battuta
  const noise = a.createBuffer(1, Math.round(a.sampleRate * 0.3), a.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const tone = (t: number, f: number, len: number, vol: number, type: OscillatorType, cut = 6000) => {
    const o = a.createOscillator(), g = a.createGain(), lp = a.createBiquadFilter();
    o.type = type; o.frequency.value = f; lp.type = "lowpass"; lp.frequency.value = cut;
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(lp); lp.connect(g); g.connect(master); o.start(t); o.stop(t + len + 0.02);
  };
  const kick = (t: number) => {
    const o = a.createOscillator(), g = a.createGain();
    o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.13);
    g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + 0.24);
  };
  const hiss = (t: number, len: number, vol: number, freq: number) => {
    const s = a.createBufferSource(), g = a.createGain(), hp = a.createBiquadFilter();
    s.buffer = noise; hp.type = "highpass"; hp.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    s.connect(hp); hp.connect(g); g.connect(master); s.start(t); s.stop(t + len);
  };

  let k = 0;                                                // passo corrente, in mezze battute
  return (until: number) => {
    while (from + k * half < until) {
      const t = Math.max(from + k * half, a.currentTime), body = k - 8, on = k % 2 === 0;
      const chord = song.chords[((Math.floor(body / 8) % 4) + 4) % 4];
      if (on) kick(t);
      if (k % 4 === 2) hiss(t, 0.16, 0.35, 1400);           // rullante
      hiss(t, 0.04, on ? 0.07 : 0.14, 7500);                // piatti
      if (body >= 0) {
        tone(t, hz(song.root - 24 + chord[0] + (on ? 0 : 12)), half * 0.9, 0.3, "sawtooth", 700);
        if (body % 8 === 0) for (const n of chord) tone(t, hz(song.root + n), half * 7.5, 0.05, "sawtooth", 1500);
        const note = song.tune[body % 16], chorus = Math.floor(body / 64) % 2 === 1;
        if (note >= 0) tone(t, hz(song.root + 12 + chord[note] + (chorus && body % 4 === 0 ? 12 : 0)), half * 1.4, 0.13, song.wave, 3800);
      }
      k++;
    }
  };
}

function loadVoice(a: AudioContext, level: number) {
  return (voices[level] ||= fetch(`/corsa/voce-${level}.mp3`)
    .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); })
    .then((b) => a.decodeAudioData(b))
    .catch(() => { delete voices[level]; return null; }));  // senza voce si gioca lo stesso
}

/** Fa partire la canzone. Va chiamata dentro un tocco, altrimenti il browser blocca l'audio. */
export function playSong(level: number, bpm: number, music: boolean, voice: boolean) {
  stopSong();
  if (Platform.OS !== "web" || typeof window === "undefined") return;
  const AC = window.AudioContext || (window as any).webkitAudioContext;
  if (!AC) return;
  if (!ctx) ctx = new AC();
  const a = ctx;
  a.resume().catch(() => {});
  const master = a.createGain(), band = a.createGain(), sing = a.createGain(), comp = a.createDynamicsCompressor();
  band.connect(master); sing.connect(master); master.connect(comp); comp.connect(a.destination);
  band.gain.value = BAND; out = master; voiceOut = sing;
  startAt = a.currentTime + 0.08;
  setMix(music, voice);

  const play = makeBand(a, band, level, bpm, startAt);
  play(a.currentTime + 0.25);
  timer = setInterval(() => play(a.currentTime + 0.25), 60);

  loadVoice(a, level).then((buf) => {
    if (!buf || out !== master) return;                     // nel frattempo la partita è finita
    const len = LYRICS[level].length * LINE_BEATS * (60 / bpm), first = startAt + 240 / bpm;
    const late = Math.max(0, a.currentTime + 0.02 - first);
    for (let n = Math.floor(late / len), skip = late % len; n < 3; n++, skip = 0) {
      const s = a.createBufferSource();
      s.buffer = buf; s.connect(sing);
      if (skip < buf.duration) s.start(first + n * len + skip, skip);
    }
  });
}

const BAND = 0.34;
export function setMix(music: boolean, voice: boolean) {
  if (out) out.gain.value = music ? 1 : 0;
  if (voiceOut) voiceOut.gain.value = voice ? 1.15 : 0;
}

export function stopSong() {
  if (timer) clearInterval(timer);
  timer = null;
  if (out) { out.disconnect(); out = null; voiceOut = null; }
}

export function pauseSong() { ctx?.suspend().catch(() => {}); }
export function resumeSong() { ctx?.resume().catch(() => {}); }

/** Secondi trascorsi secondo la musica, o null se l'audio non sta andando. */
export function songTime(): number | null {
  if (!ctx || !out || ctx.state !== "running") return null;
  const lag = Math.min(0.25, ctx.outputLatency || 0);       // cuffie bluetooth comprese
  return ctx.currentTime - startAt - lag;
}
