// Motore di "Corri in classe": corsa automatica, un tocco = salto, secondo tocco in aria = doppio salto.
// È separato dalla schermata così i livelli si possono verificare con scripts/verificaCorsa.ts.

export const DT = 1 / 120;
export const PW = 24;            // ingombro del giocatore
export const PH = 42;
const G = 2600, JUMP = 820, JUMP2 = 720, MAT = 1250;
const COYOTE = 0.08;             // piccolo margine per saltare dopo il bordo di un banco

export type Kind = "books" | "puddle" | "desk" | "ball" | "mat" | "wall" | "star";
export type Obj = { kind: Kind; x: number; y: number; w: number; h: number; n?: number };
export type Level = { id: number; name: string; emoji: string; speed: number; bpm: number; script: string; wall: string; wall2: string; floor: string; accent: string };
export type Built = { objs: Obj[]; length: number; cues: number[] };   // cues: secondi in cui saltare andando a tempo
export type Run = { x: number; y: number; vy: number; grounded: boolean; air: number; jumps: number; stars: boolean[]; dead: boolean; won: boolean };

/* Simboli dei livelli (il salto giusto cade sempre su una battuta della musica):
   b libri · B pila alta · w libri doppi · p pozzanghera · P pozzanghera lunga (doppio salto)
   d banco · D banchi a scala · i isole di banchi sull'acqua · a pallina di carta (non saltare!)
   m tappetino elastico + muro · * stella in alto · ^ stella altissima */
export const LEVELS: Level[] = [
  { id: 1, name: "Corridoio", emoji: "🚪", speed: 250, bpm: 112, wall: "#FDE9C9", wall2: "#F6D7A4", floor: "#B45309", accent: "#F59E0B",
    script: "b b p * b d b p b * d p b w d ^ b p" },
  { id: 2, name: "Mensa", emoji: "🍝", speed: 270, bpm: 118, wall: "#DCFCE7", wall2: "#BBF7D0", floor: "#15803D", accent: "#22C55E",
    script: "b w p a b * d D b p a w d ^ p b D a b * w p d b" },
  { id: 3, name: "Palestra", emoji: "🏀", speed: 290, bpm: 124, wall: "#DBEAFE", wall2: "#BFDBFE", floor: "#C2703D", accent: "#3B82F6",
    script: "b m b p * w m d B a D b m ^ p w B d m b a p * D m w B" },
  { id: 4, name: "Laboratorio", emoji: "🧪", speed: 310, bpm: 130, wall: "#EDE9FE", wall2: "#DDD6FE", floor: "#5B21B6", accent: "#8B5CF6",
    script: "P b B i * w a P d b i B m P ^ a w D p i B b P m * d w i a B P" },
  { id: 5, name: "Cortile", emoji: "🌧️", speed: 335, bpm: 138, wall: "#CFFAFE", wall2: "#A5F3FC", floor: "#0F766E", accent: "#06B6D4",
    script: "w P B i b a * m D P w B i i p ^ b m a P D B w P i b B a * m P i w B D P" },
  { id: 6, name: "Ultima campanella", emoji: "🔔", speed: 365, bpm: 146, wall: "#FFE4E6", wall2: "#FECDD3", floor: "#9F1239", accent: "#F43F5E",
    script: "B w P i a b m B D * P i w B P a m i b B D P w ^ i B m a P B i D w P b B m * i P a w B i P D B m P" },
];

export function build(level: Level): Built {
  const v = level.speed, beat = 60 / level.bpm;
  const objs: Obj[] = [], cues: number[] = [];
  // battute necessarie perché passino almeno `sec` secondi
  const beats = (sec: number) => Math.ceil(sec / beat - 1e-6) * beat;
  const add = (kind: Kind, x: number, y: number, w: number, h: number, n?: number) => { objs.push({ kind, x, y, w, h, n }); };
  const front = (t: number) => v * t + PW;              // dove si trova il davanti del giocatore al tempo t
  const mid = (t: number, w: number) => v * t + PW / 2 - w / 2;
  const APEX = JUMP / G;                                // secondi per arrivare in cima al salto
  let T = beat * 4, star = 0;                           // quattro battute di introduzione
  for (const c of level.script.split(" ")) {
    let end = T + 0.66;                                 // quando si torna a terra
    switch (c) {
      case "b": add("books", mid(T + APEX, 28), 0, 28, 38); cues.push(T); break;
      case "B": add("books", mid(T + APEX, 30), 0, 30, 78); cues.push(T); break;
      case "w": add("books", mid(T + APEX, 62), 0, 62, 38); cues.push(T); break;
      case "p": { const w = v * 0.28; add("puddle", mid(T + APEX, w), 0, w, 5); cues.push(T); break; }
      case "P": {
        const second = beats(0.3);                      // doppio salto sulla battuta dopo
        const x = front(T + 0.06), stop = v * (T + second + 0.42);
        add("puddle", x, 0, stop - x, 5); cues.push(T, T + second); end = T + second + 0.72; break;
      }
      case "d": { const x = front(T + 0.2), off = T + beats(1.0); add("desk", x, 0, v * off - x, 46); cues.push(T); end = off + 0.2; break; }
      case "D": {
        const T2 = T + beats(0.66), off = T2 + beats(0.9), x = front(T + 0.2), x2 = front(T2 + 0.2);
        add("desk", x, 0, x2 - x, 46); add("desk", x2, 0, v * off - x2, 96); cues.push(T, T2); end = off + 0.3; break;
      }
      case "i": {
        const k = beats(0.66), T2 = T + k, T3 = T2 + k, x = front(T + 0.06);
        add("puddle", x, 0, v * (T3 + 0.4) - x, 5);
        for (const t of [T, T2]) { const a = front(t + 0.36); add("desk", a, 0, front(t + k + 0.06) - a, 46); }
        cues.push(T, T2, T3); end = T3 + 0.7; break;
      }
      case "a": add("ball", mid(T, 24), 58, 24, 24); end = T + 0.15; break;
      case "m": add("mat", front(T), 0, 54, 10); add("wall", front(T + 0.4), 0, 34, 190); end = T + 1.0; break;
      case "*": add("star", mid(T + APEX, 26), 120, 26, 26, star++); cues.push(T); break;
      case "^": { const second = beats(0.2); add("star", mid(T + second + JUMP2 / G, 26), 190, 26, 26, star++); cues.push(T, T + second); end = T + second + 0.8; break; }
    }
    T = beats(end + 0.06);
  }
  return { objs: objs.sort((a, b) => a.x - b.x), length: v * (T + beat * 2), cues };
}

export const newRun = (): Run => ({ x: 0, y: 0, vy: 0, grounded: true, air: 0, jumps: 0, stars: [false, false, false], dead: false, won: false });

const SOLID = (k: Kind) => k === "desk";

/** Avanza di un passo fisso. `press` vale true solo nel passo in cui si tocca. `pad` ingrandisce i pericoli (per le verifiche). */
export function step(r: Run, b: Built, speed: number, press: boolean, pad = 0): void {
  if (r.dead || r.won) return;
  if (press) {
    if (r.grounded || (r.jumps === 0 && r.air < COYOTE)) { r.vy = JUMP; r.jumps = 1; r.grounded = false; }
    else if (r.jumps < 2) { r.vy = JUMP2; r.jumps = 2; }
  }
  const prevY = r.y;
  r.x += speed * DT;
  r.vy -= G * DT;
  r.y += r.vy * DT;
  let ground = 0;
  for (const o of b.objs) {
    if (o.x > r.x + PW + 60) break;
    if (!SOLID(o.kind) || r.x + PW <= o.x || r.x >= o.x + o.w) continue;
    const top = o.y + o.h;
    if (prevY >= top - 10) ground = Math.max(ground, top);
    else if (r.y < top) { r.dead = true; return; }      // ha sbattuto contro il fianco
  }
  if (r.y <= ground && r.vy <= 0) { r.y = ground; r.vy = 0; r.grounded = true; r.jumps = 0; r.air = 0; }
  else { r.grounded = false; r.air += DT; }

  for (const o of b.objs) {
    if (o.x > r.x + PW + 60) break;
    if (SOLID(o.kind)) continue;
    const e = o.kind === "star" ? 6 : o.kind === "mat" ? 0 : pad - 3;   // tollerante col giocatore
    if (r.x + PW + e <= o.x || r.x - e >= o.x + o.w || r.y + PH + e <= o.y || r.y - Math.max(0, e) >= o.y + o.h) continue;
    if (o.kind === "star") r.stars[o.n!] = true;
    else if (o.kind === "mat") { if (r.vy <= 0) { r.vy = MAT; r.grounded = false; r.jumps = 1; r.air = COYOTE; } }
    else { r.dead = true; return; }
  }
  if (r.x >= b.length) r.won = true;
}
