// Controlla che ogni livello di "Corri in classe" si possa finire e che ogni stella sia raggiungibile.
// Uso: npx tsx scripts/verificaCorsa.ts
// "umano": tocchi solo ogni 8 passi (67 ms), almeno 130 ms tra l'uno e l'altro, ostacoli più grandi di 4 px.
import { build, DT, LEVELS, newRun, Run, step } from "../src/corsaEngine";

function solve(levelIdx: number, wantStar: number | null, offset: number): { ok: boolean; reach: number } {
  const L = LEVELS[levelIdx], b = build(L);
  let states = new Map<string, { r: Run; last: number }>([["0", { r: newRun(), last: 99 }]]);
  let reach = 0;
  for (let f = 0; f < 120 * 120 && states.size; f++) {
    const next = new Map<string, { r: Run; last: number }>();
    for (const s of states.values()) {
      for (const press of f % 8 === offset && s.last >= 16 ? [false, true] : [false]) {
        if (press && s.r.jumps >= 2) continue;
        const r: Run = { ...s.r, stars: [...s.r.stars] };
        step(r, b, L.speed, press, 4);
        if (r.dead) continue;
        reach = Math.max(reach, r.x / b.length);
        const got = wantStar === null || r.stars[wantStar];
        if (r.won) { if (got) return { ok: true, reach: 1 }; continue; }
        const last = press ? 0 : Math.min(99, s.last + 1);
        const key = [Math.round(r.y / 2), Math.round(r.vy / 20), r.jumps, r.grounded ? 1 : 0, Math.min(last, 16), got ? 1 : 0].join();
        if (!next.has(key)) next.set(key, { r, last });
      }
    }
    states = next;
  }
  return { ok: false, reach };
}

let bad = 0;
LEVELS.forEach((L, i) => {
  const b = build(L);
  const runs = [0, 2, 4, 6].map((o) => solve(i, null, o));
  const stars = [0, 1, 2].map((n) => solve(i, n, 0).ok);
  const n = b.objs.filter((o) => o.kind === "star").length;
  const still = newRun(); while (!still.dead && !still.won) step(still, b, L.speed, false);
  // saltando esattamente a tempo di musica si deve vincere e prendere tutte le stelle
  const m = newRun(); let c = 0, t = 0;
  while (!m.dead && !m.won) { const hit = c < b.cues.length && t >= b.cues[c] - 1e-9; if (hit) c++; step(m, b, L.speed, hit, 3); t += DT; }
  const rhythm = m.won && m.stars.every(Boolean);
  // ...anche con tocchi in anticipo o in ritardo (ms)
  const late = [-60, -40, 40, 60].filter((ms) => {
    const q = newRun(); let k = 0, u = 0;
    while (!q.dead && !q.won) { const hit = k < b.cues.length && u >= b.cues[k] + ms / 1000 - 1e-9; if (hit) k++; step(q, b, L.speed, hit); u += DT; }
    return q.won;
  });
  const ok = rhythm && runs.every((r) => r.ok) && stars.every(Boolean) && n === 3 && still.dead;
  if (!ok) bad++;
  console.log(`${ok ? "OK " : "NO "} ${L.id} ${L.name}: ${(b.length / L.speed).toFixed(0)}s, finibile ${runs.map((r) => (r.ok ? "sì" : `${(r.reach * 100).toFixed(1)}%`)).join("/")}, stelle ${stars.map((s) => (s ? "sì" : "no")).join("/")} (${n}), a tempo ${rhythm ? "sì" : `no (${t.toFixed(1)}s, ${m.stars})`}, errore tollerato ${late.join(" ")} ms, ${b.cues.length} salti`);
});
process.exit(bad ? 1 : 0);
