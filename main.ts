// Rubik's Cube solver for rubiks-cube-solver-01: a two-phase (Kociemba) solver written for this entry.
// Phase 1 brings the cube into the <U,D,R2,L2,F2,B2> subgroup (orientations solved, slice edges in the
// slice); phase 2 solves inside the subgroup. Around the plain two-phase core sits an improvement loop:
// after a first solution exists, the search retries with a strictly smaller total-length target, over
// increasing phase-1 depths, until a fixed node budget (work, never the clock) runs out. All pruning and
// move tables are generated at startup from the six basic turns; the run is fully deterministic.
// SPDX-License-Identifier: MIT
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// Corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7; edges UR UF UL UB DR DF DL DB FR FL BL BR = 0..11.
// The six clockwise quarter turns, as cubie permutations / orientation deltas (the subject's definition).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// The 18 moves: move = face * 3 + (power - 1), power 1 = quarter, 2 = half, 3 = counter-quarter.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    cur = multiply(cur, BASIC[f]);
    MOVES.push(cur);
  }
}
function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const SOLVED = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
function applyMove(c, m) { return multiply(c, MOVES[m]); }
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) cp[c.cp[i]] = i;
  for (let i = 0; i < 12; i++) ep[c.ep[i]] = i;
  for (let i = 0; i < 8; i++) co[i] = (3 - c.co[cp[i]]) % 3;
  for (let i = 0; i < 12; i++) eo[i] = c.eo[ep[i]];
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- facelet parsing
const FACES = 'URFDLB';
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function parseCube(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    for (let o = 0; o < 3; o++) { const c = s[CORNER_FACELET[i][o]]; if (c === 'U' || c === 'D') { ori = o; break; } }
    const c1 = s[CORNER_FACELET[i][ori]], c2 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    for (let j = 0; j < 8; j++) if (c1 === CORNER_COLOR[j][0] && c2 === CORNER_COLOR[j][1]) { cp[i] = j; break; }
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      if (s[EDGE_FACELET[i][0]] === EDGE_COLOR[j][0] && s[EDGE_FACELET[i][1]] === EDGE_COLOR[j][1]) { ep[i] = j; eo[i] = 0; break; }
      if (s[EDGE_FACELET[i][0]] === EDGE_COLOR[j][1] && s[EDGE_FACELET[i][1]] === EDGE_COLOR[j][0]) { ep[i] = j; eo[i] = 1; break; }
    }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- coordinates
function twistCoord(c) { let x = 0; for (let i = 0; i < 7; i++) x = x * 3 + c.co[i]; return x; }
function flipCoord(c) { let x = 0; for (let i = 0; i < 11; i++) x = x * 2 + c.eo[i]; return x; }
function sliceCoord(c) {
  // Combinadic rank of the set of positions holding the four slice edges: sum of C(p_k, k).
  let x = 0, k = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) { k++; x += BINOM[i][k]; }
  return x;
}
const SLICE_SOLVED = 494; // sliceCoord of the solved cube: C(8,1)+C(9,2)+C(10,3)+C(11,4)
const BINOM = [];
for (let n = 0; n < 13; n++) { BINOM.push([]); for (let k = 0; k < 13; k++) BINOM[n].push(k === 0 ? 1 : (n === 0 ? 0 : BINOM[n - 1][k] + BINOM[n - 1][k - 1])); }
function permCoord(p) { // Lehmer code of a permutation array
  let x = 0;
  for (let i = 0; i < p.length - 1; i++) { let s = 0; for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) s++; x = x * (p.length - i) + s; }
  return x;
}
function cornerCoord(c) { return permCoord(c.cp); }
function udEdgeCoord(c) { return permCoord(c.ep.slice(0, 8)); }
function slicePermCoord(c) { return permCoord(c.ep.slice(8, 12).map(v => v - 8)); }
function setTwist(x) { const co = [0, 0, 0, 0, 0, 0, 0, 0]; let sum = 0; for (let i = 6; i >= 0; i--) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; } co[7] = (3 - (sum % 3)) % 3; return co; }
function setFlip(x) { const eo = new Array(12).fill(0); let sum = 0; for (let i = 10; i >= 0; i--) { eo[i] = x % 2; sum += eo[i]; x = (x / 2) | 0; } eo[11] = (2 - (sum % 2)) % 2; return eo; }
function setSlice(x) { // inverse of sliceCoord: ep with slice edges at the ranked positions, UD edges in order elsewhere
  const ep = new Array(12).fill(-1);
  const slots = [];
  let rem = x;
  for (let k = 4; k >= 1; k--) { let p = 11; while (BINOM[p][k] > rem) p--; slots.push(p); rem -= BINOM[p][k]; }
  slots.reverse();
  for (let k = 0; k < 4; k++) ep[slots[k]] = 8 + k;
  let nxt = 0;
  for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = nxt++;
  return ep;
}
function setPerm(coord, n) {
  const p = new Array(n);
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  let x = coord;
  const facts = [1];
  for (let i = 1; i <= n; i++) facts.push(facts[i - 1] * i);
  for (let i = n - 1; i >= 0; i--) { const f = facts[i]; const idx = (x / f) | 0; x -= idx * f; p[n - 1 - i] = avail.splice(idx, 1)[0]; }
  return p;
}

// ---------------------------------------------------------------- move tables (built once)
const TWIST_N = 2187, FLIP_N = 2048, SLICE_N = 495, PERM_N = 40320, SLICEP_N = 24;
const twistMove = new Uint16Array(TWIST_N * 18);
const flipMove = new Uint16Array(FLIP_N * 18);
const sliceMove = new Uint16Array(SLICE_N * 18);
const cornerMove = new Uint16Array(PERM_N * 18);
const udEdgeMove = new Uint16Array(PERM_N * 18);
const slicePermMove = new Uint16Array(SLICEP_N * 18);
function buildMoveTables() {
  for (let x = 0; x < TWIST_N; x++) {
    const co = setTwist(x);
    for (let m = 0; m < 18; m++) { const mv = MOVES[m]; const nc = new Array(8); for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3; let v = 0; for (let i = 0; i < 7; i++) v = v * 3 + nc[i]; twistMove[x * 18 + m] = v; }
  }
  for (let x = 0; x < FLIP_N; x++) {
    const eo = setFlip(x);
    for (let m = 0; m < 18; m++) { const mv = MOVES[m]; let v = 0; for (let i = 0; i < 11; i++) v = v * 2 + ((eo[mv.ep[i]] + mv.eo[i]) % 2); flipMove[x * 18 + m] = v; }
  }
  for (let x = 0; x < SLICE_N; x++) {
    const ep = setSlice(x);
    const probe = { cp: SOLVED.cp, co: SOLVED.co, ep, eo: SOLVED.eo };
    for (let m = 0; m < 18; m++) sliceMove[x * 18 + m] = sliceCoord(applyMove(probe, m));
  }
  for (let x = 0; x < PERM_N; x++) {
    const p = setPerm(x, 8);
    const full = [...p, 8, 9, 10, 11]; // representative ep: UD edges permuted in 0..7, slice edges home
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nc = new Array(8), ne = new Array(8);
      for (let i = 0; i < 8; i++) { nc[i] = p[mv.cp[i]]; ne[i] = full[mv.ep[i]]; }
      cornerMove[x * 18 + m] = permCoord(nc);
      udEdgeMove[x * 18 + m] = permCoord(ne); // meaningful for phase-2 moves, which keep UD edges in 0..7
    }
  }
  for (let x = 0; x < SLICEP_N; x++) {
    const full = [0, 1, 2, 3, 4, 5, 6, 7, ...setPerm(x, 4).map(v => v + 8)];
    for (let m = 0; m < 18; m++) { const mv = MOVES[m]; const ne = new Array(4); for (let i = 0; i < 4; i++) ne[i] = full[mv.ep[8 + i]] - 8; slicePermMove[x * 18 + m] = permCoord(ne); }
  }
}
// ---------------------------------------------------------------- pruning tables (BFS)
function productPruning(moveA, nA, moveB, nB, moves, seedB) {
  const size = nA * nB;
  const table = new Uint8Array(size).fill(255);
  table[seedB] = 0;
  let frontier = [seedB];
  let depth = 0;
  while (frontier.length) {
    depth++;
    const next = [];
    for (const idx of frontier) {
      const a = (idx / nB) | 0, b = idx % nB;
      for (const m of moves) {
        const na = moveA[a * 18 + m], nb = moveB[b * 18 + m];
        const ni = na * nB + nb;
        if (table[ni] === 255) { table[ni] = depth; next.push(ni); }
      }
    }
    frontier = next;
  }
  return table;
}
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2
let pruneTwistSlice, pruneFlipSlice, pruneCornerSlice, pruneUdSlice;
function buildPruningTables() {
  pruneTwistSlice = productPruning(twistMove, TWIST_N, sliceMove, SLICE_N, ALL_MOVES, SLICE_SOLVED);
  pruneFlipSlice = productPruning(flipMove, FLIP_N, sliceMove, SLICE_N, ALL_MOVES, SLICE_SOLVED);
  pruneCornerSlice = productPruning(cornerMove, PERM_N, slicePermMove, SLICEP_N, PHASE2_MOVES, 0);
  pruneUdSlice = productPruning(udEdgeMove, PERM_N, slicePermMove, SLICEP_N, PHASE2_MOVES, 0);
}

// ---------------------------------------------------------------- search
let nodes = 0, nodeBudget = 0, nodeCap = 0, cubeCap = 0;
class BudgetOut { }
function tick() { if ((++nodes & 1023) === 0 && nodes > nodeCap) throw new BudgetOut(); }
const oppFace = (f) => (f < 3 ? f + 3 : f - 3);
const path1 = new Int32Array(24);
const path2 = new Int32Array(24);

function phase1Heu(tw, fl, sl) {
  const a = pruneTwistSlice[tw * SLICE_N + sl], b = pruneFlipSlice[fl * SLICE_N + sl];
  return a > b ? a : b;
}
// Enumerate phase-1 solutions of exactly depth d; call cb(movesArray) for each; cb returns true to stop.
function phase1Search(tw, fl, sl, depth, lastFace, cb) {
  if (depth === 0) { if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) return cb(path1); return false; }
  tick();
  if (phase1Heu(tw, fl, sl) > depth) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === oppFace(lastFace) && face < lastFace) continue;
    path1[path1Len - depth] = m;
    if (phase1Search(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth - 1, face, cb)) return true;
  }
  return false;
}
let path1Len = 0;
function phase2Heu(cp, ue, sp) {
  const a = pruneCornerSlice[cp * SLICEP_N + sp], b = pruneUdSlice[ue * SLICEP_N + sp];
  return a > b ? a : b;
}
function phase2Search(cp, ue, sp, depth, lastFace) {
  if (depth === 0) return cp === 0 && ue === 0 && sp === 0;
  tick();
  if (phase2Heu(cp, ue, sp) > depth) return false;
  for (const m of PHASE2_MOVES) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === oppFace(lastFace) && face < lastFace) continue;
    path2[path2Len - depth] = m;
    if (phase2Search(cornerMove[cp * 18 + m], udEdgeMove[ue * 18 + m], slicePermMove[sp * 18 + m], depth - 1, face)) return true;
  }
  return false;
}
let path2Len = 0;
// Find one phase-2 solution of length <= maxDepth for the cubie after phase 1; returns move array or null.
function solvePhase2(cubieAfter, maxDepth) {
  const cp = cornerCoord(cubieAfter), ue = udEdgeCoord(cubieAfter), sp = slicePermCoord(cubieAfter);
  const lb = phase2Heu(cp, ue, sp);
  for (let d = lb; d <= maxDepth; d++) {
    path2Len = d;
    if (phase2Search(cp, ue, sp, d, -1)) return Array.from(path2.slice(0, d));
  }
  return null;
}
// Directed solve of one cubie cube under a node cap; returns the best move array found (or null).
function solveDirected(cubie, cap) {
  nodeCap = Math.min(nodes + 3_000_000, nodeBudget); // the greedy pass always gets room to finish
  const tw = twistCoord(cubie), fl = flipCoord(cubie), sl = sliceCoord(cubie);
  if (tw === 0 && fl === 0 && sl === SLICE_SOLVED && cornerCoord(cubie) === 0 && udEdgeCoord(cubie) === 0) return [];
  let best = null;
  try {
    // Greedy first solution: minimal phase 1, then minimal phase 2.
    let d1 = phase1Heu(tw, fl, sl);
    outer:
    for (; d1 <= 14; d1++) {
      path1Len = d1;
      const sols = [];
      phase1Search(tw, fl, sl, d1, -1, (p) => { sols.push(Array.from(p.slice(0, d1))); return sols.length >= 1; });
      if (sols.length) {
        for (const s of sols) {
          let c2 = cubie; for (const m of s) c2 = applyMove(c2, m);
          const p2 = solvePhase2(c2, 24);
          if (p2) { best = mergeMoves(s.concat(p2)); break outer; }
        }
      }
    }
    if (!best) return null;
    nodeCap = Math.min(cap, nodeBudget); // improvement runs under the direction's cap
    // Improvement: try to beat best length, scanning phase-1 depths upward.
    let improved = true;
    while (improved && nodes < nodeCap) {
      improved = false;
      const target = best.length - 1;
      for (let dd = phase1Heu(tw, fl, sl); dd <= Math.min(13, target); dd++) {
        if (nodes >= nodeCap) break;
        path1Len = dd;
        const sols = [];
        phase1Search(tw, fl, sl, dd, -1, (p) => { sols.push(Array.from(p.slice(0, dd))); return sols.length >= 3000; });
        const scored = [];
        for (const s of sols) {
          let c2 = cubie; for (const m of s) c2 = applyMove(c2, m);
          scored.push({ s, c2, lb: phase2Heu(cornerCoord(c2), udEdgeCoord(c2), slicePermCoord(c2)) });
        }
        scored.sort((a, b) => a.lb - b.lb);
        for (const { s, c2 } of scored) {
          if (nodes >= nodeCap) break;
          const p2 = solvePhase2(c2, target - dd);
          if (p2) { const cand = mergeMoves(s.concat(p2)); if (cand.length < best.length) { best = cand; improved = true; break; } }
        }
        if (improved) break;
      }
    }
  } catch (e) { if (!(e instanceof BudgetOut)) throw e; }
  return best;
}
const invMove = (m) => m - (m % 3) + (2 - (m % 3));
// Merge adjacent same-face turns (R followed by R2 is R'); never changes the cube, only the length.
function mergeMoves(arr) {
  const out = [];
  for (const m of arr) {
    const f = (m / 3) | 0, p = (m % 3) + 1;
    if (out.length && ((out[out.length - 1] / 3) | 0) === f) {
      const q = (out.pop() % 3) + 1;
      const t = (p + q) % 4;
      if (t) out.push(f * 3 + t - 1);
    } else out.push(m);
  }
  return out;
}
// Solve a cube in both directions: the cube itself, then its inverse (whose solution inverts back).
// The forward direction gets the first share of the remaining budget; the inverse gets the rest.
function solveCube(cubie) {
  const startNodes = nodes;
  const total = cubeCap - startNodes;
  // Directed problems: each frame x {forward, inverse}, as {cubeInFrame, mapBack}.
  const probs = [];
  for (const fr of FRAMES) {
    const cf = conjState(fr, cubie);
    probs.push({ c: cf, map: (sol) => unframeMoves(fr, sol) });
    const ci = invertCube(cf);
    probs.push({ c: ci, map: (sol) => unframeMoves(fr, sol.slice().reverse().map(invMove)) });
  }
  let best = null;
  const consider = (sol, map) => {
    if (!sol) return;
    const m = mergeMoves(map(sol));
    if (!best || m.length < best.length) best = m;
  };
  // Greedy pass over all six directions (cheap), then improvement rounds with growing caps.
  for (const p of probs) consider(solveDirected(p.c, Math.min(nodes + 3_000_000, cubeCap)), p.map);
  let share = Math.floor(total * 0.18);
  while (nodes < cubeCap && share > 0) {
    for (const p of probs) {
      if (nodes >= cubeCap) break;
      consider(solveDirected(p.c, Math.min(nodes + share, cubeCap)), p.map);
    }
    share = Math.floor(share * 1.8);
  }
  return best;
}


// ---------------------------------------------------------------- whole-cube rotations (extra two-phase axes)
// Corner/edge position coordinates (x: R+, y: U+, z: F+).
const POS_C = [[1,1,1],[-1,1,1],[-1,1,-1],[1,1,-1],[1,-1,1],[-1,-1,1],[-1,-1,-1],[1,-1,-1]];
const POS_E = [[1,1,0],[0,1,1],[-1,1,0],[0,1,-1],[1,-1,0],[0,-1,1],[-1,-1,0],[0,-1,-1],[1,0,1],[-1,0,1],[-1,0,-1],[1,0,-1]];
const FACE_NORM = { U: [0,1,0], D: [0,-1,0], R: [1,0,0], L: [-1,0,0], F: [0,0,1], B: [0,0,-1] };
const eq3 = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
// The cubie state of the solved cube after a physical rotation M (v -> M v): position i receives the
// cubie whose home position q satisfies M coord(q) = coord(i); its primary sticker (U/D colour for
// corners and UD edges, F/B colour for slice edges) lands on the face whose normal is M * (home normal).
function rotationCube(M) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let q = -1;
    for (let j = 0; j < 8; j++) if (eq3(M(POS_C[j]), POS_C[i])) { q = j; break; }
    cp[i] = q;
    const homeN = [0, POS_C[q][1], 0];
    const n = M(homeN);
    for (let o = 0; o < 3; o++) if (eq3(FACE_NORM[FACES[(CORNER_FACELET[i][o] / 9) | 0]], n)) { co[i] = o; break; }
  }
  for (let i = 0; i < 12; i++) {
    let q = -1;
    for (let j = 0; j < 12; j++) if (eq3(M(POS_E[j]), POS_E[i])) { q = j; break; }
    ep[i] = q;
    const hn = POS_E[q][1] !== 0 ? [0, POS_E[q][1], 0] : [0, 0, POS_E[q][2]];
    const n = M(hn);
    eo[i] = eq3(FACE_NORM[FACES[(EDGE_FACELET[i][0] / 9) | 0]], n) ? 0 : 1;
  }
  return { cp, co, ep, eo };
}
const sameCubie = (a, b) => a.cp.join() === b.cp.join() && a.ep.join() === b.ep.join() && a.co.join() === b.co.join() && a.eo.join() === b.eo.join();
// For a rotation rho: the state in the rotated frame is conj(c) = rho^-1 * c * rho, and a rotated-frame
// move j equals the original-frame move conjMove[j] = rho * move_j * rho^-1 (matched against MOVES).
function frameFor(rho) {
  const inv = invertCube(rho);
  const conjMove = new Array(18);
  for (let j = 0; j < 18; j++) {
    const t = multiply(multiply(rho, MOVES[j]), inv);
    for (let k = 0; k < 18; k++) if (sameCubie(t, MOVES[k])) { conjMove[j] = k; break; }
  }
  return { rho, inv, conjMove };
}
const FRAMES = [
  null, // identity
  frameFor(rotationCube(([x, y, z]) => [x, -z, y])),  // axis: U/D -> F/B
  frameFor(rotationCube(([x, y, z]) => [-y, x, z])),  // axis: U/D -> R/L
];
function conjState(fr, c) { return fr ? multiply(multiply(fr.inv, c), fr.rho) : c; }
function unframeMoves(fr, moves) { return fr ? moves.map(m => fr.conjMove[m]) : moves; }

// ---------------------------------------------------------------- main
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + (p === 0 ? '' : p === 1 ? '2' : "'"));
function formatMoves(moves) { return moves.map(m => MOVE_NAME[m]).join(' ') + '\n'; }

buildMoveTables();
buildPruningTables();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
// One shared work budget across the set: greedy passes are cheap; the budget feeds the improvement loops.
nodeBudget = 320_000_000;
const PER_CUBE_NODES = 32_000_000;
let cubeIndex = 0;
for (const id of ids) {
  cubeCap = Math.min(nodeBudget, (cubeIndex + 1) * PER_CUBE_NODES);
  cubeIndex++;
  const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cubie = parseCube(s);
  let moves = null;
  try { moves = solveCube(cubie); } catch (e) { moves = null; }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves ? formatMoves(moves) : '\n');
}
