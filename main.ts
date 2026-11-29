// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
//
// A two-phase solver written from scratch (Kociemba's idea, my own code):
// phase 1 drives the cube into the subgroup G1 (all corners and edges
// oriented, UD-slice edges in their slice) with an IDA* search guided by
// pairwise pruning tables; phase 2 finishes inside G1 with only quarter
// turns of U/D and half turns of the other faces, guided by permutation
// pruning tables. All tables are generated at runtime from the solved cube
// by breadth-first search, so the repository ships no lookup data at all.
// The search is budgeted in counted nodes, never by the clock, so two runs
// on the same set write identical bytes.
//
// Usage: node main.ts  (reads /input/<id>/cube.txt, writes
// /output/<id>/solution.txt; MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// override the directories, as the kit's starter does.)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B

// ---------------------------------------------------------------------------
// Cube model: cubie arrays. cp[i] = corner cubie at corner position i,
// co[i] its twist (0..2); ep/eo likewise for the 12 edges. Corner positions
// URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11). A quarter turn is stored as the permutation that
// says, for each destination position, which source position its cubie
// came from, plus the orientation delta added there. Half turns and
// counter turns are the quarter turn applied twice / three times.
// ---------------------------------------------------------------------------
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The 18 moves: move m = face * 3 + power (0 quarter, 1 half, 2 counter).
const MOVE_FACE = new Array(18);
const MOVE_NAME = new Array(18);
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) {
  MOVE_FACE[f * 3 + p] = f;
  MOVE_NAME[f * 3 + p] = FACES[f] + ['', '2', "'"][p];
}

// Phase 2 moves: quarter turns of U and D, half turns of R, L, F, B.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_FACE = P2.map((m) => MOVE_FACE[m]);

// Apply move m (0..17) to a cube object, returning a fresh cube object.
function applyMove(c, m) {
  const f = MOVE_FACE[m];
  const reps = (m % 3) + 1;
  let cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  for (let r = 0; r < reps; r++) {
    const b = BASIC[f];
    const ncp = new Array(8); const nco = new Array(8);
    const nep = new Array(12); const neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[b.cp[i]]; nco[i] = (co[b.cp[i]] + b.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[b.ep[i]]; neo[i] = (eo[b.ep[i]] + b.eo[i]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  return { cp, co, ep, eo };
}

function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// ---------------------------------------------------------------------------
// Facelet string (Kociemba order U R F D L B, 9 facelets a face, row major).
// ---------------------------------------------------------------------------
const fi = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates. twist: corner orientation, base 3 over the first 7 corners
// (0..2186). flip: edge orientation, base 2 over the first 11 edges
// (0..2047). slice: which 4 of the 12 edge slots hold a UD-slice edge
// (FR FL BL BR), ranked as a 4-combination (0..494; the solved cube is
// 494). cperm: rank of the corner permutation (0..40319). eperm: rank of
// the permutation of the 8 U/D edges (0..40319). sperm: rank of the
// permutation of the 4 slice edges (0..23). The last three are only
// meaningful inside G1, where the U/D and slice edge sets do not mix.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) {
    let v = 1;
    for (let i = 0; i < k; i++) v = (v * (n - i)) / (i + 1);
    BINOM[n][k] = (k > n) ? 0 : v;
  }
}

function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + eo[i];
  return t;
}
// Rank of the sorted 4-subset of slots holding slice edges.
function sliceRankOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let r = 0;
  for (let k = 0; k < 4; k++) r += BINOM[pos[k]][k + 1];
  return r;
}
function permRankOf(p) {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    r += smaller * FACT[n - 1 - i];
  }
  return r;
}
function permUnrank(rank, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (rank / f) | 0;
    rank -= q * f;
    out[i] = avail.splice(q, 1)[0];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Move tables, as flat typed arrays: TW[tw * 18 + m] is the twist after
// move m, and so on. Built by decoding the coordinate, applying the move
// to the decoded partial state, and encoding again.
// ---------------------------------------------------------------------------
function buildMoveTables() {
  const twMove = new Int16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8);
    let x = t; let sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const f = MOVE_FACE[m]; const reps = (m % 3) + 1;
      let cur = co;
      for (let r = 0; r < reps; r++) {
        const b = BASIC[f];
        const nc = new Array(8);
        for (let i = 0; i < 8; i++) nc[i] = (cur[b.cp[i]] + b.co[i]) % 3;
        cur = nc;
      }
      twMove[t * 18 + m] = twistOf(cur);
    }
  }
  const flMove = new Int16Array(2048 * 18);
  for (let t = 0; t < 2048; t++) {
    const eo = new Array(12);
    let x = t; let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = x % 2; sum += eo[i]; x = (x / 2) | 0; }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const f = MOVE_FACE[m]; const reps = (m % 3) + 1;
      let cur = eo;
      for (let r = 0; r < reps; r++) {
        const b = BASIC[f];
        const ne = new Array(12);
        for (let i = 0; i < 12; i++) ne[i] = (cur[b.ep[i]] + b.eo[i]) % 2;
        cur = ne;
      }
      flMove[t * 18 + m] = flipOf(cur);
    }
  }
  const slMove = new Int16Array(495 * 18);
  for (let t = 0; t < 495; t++) {
    const pos = new Array(4);
    let rem = t;
    for (let k = 3; k >= 0; k--) {
      let i = k;
      while (BINOM[i + 1][k + 1] <= rem) i++;
      pos[k] = i;
      rem -= BINOM[i][k + 1];
    }
    for (let m = 0; m < 18; m++) {
      const f = MOVE_FACE[m]; const reps = (m % 3) + 1;
      let slots = new Array(12).fill(0);
      for (const p of pos) slots[p] = 1;
      for (let r = 0; r < reps; r++) {
        const b = BASIC[f];
        const ns = new Array(12);
        for (let i = 0; i < 12; i++) ns[i] = slots[b.ep[i]];
        slots = ns;
      }
      const npos = [];
      for (let i = 0; i < 12; i++) if (slots[i]) npos.push(i);
      let rr = 0;
      for (let k = 0; k < 4; k++) rr += BINOM[npos[k]][k + 1];
      slMove[t * 18 + m] = rr;
    }
  }
  // Phase-2 permutation tables, indexed by the phase-2 move list. A
  // phase-2 move is a half turn of R/L/F/B, whose quarter-turn steps leave
  // the U/D and slice edge sets, so the tables are built on the full
  // 12-edge permutation and the U/D part / slice part read off afterwards.
  const cpMove = new Int32Array(40320 * 10);
  const epMove = new Int32Array(40320 * 10);
  const spMove = new Int16Array(24 * 10);
  const tmp = new Array(8);
  const fullEp = new Array(12);
  for (let t = 0; t < 40320; t++) {
    permUnrank(t, 8, tmp);
    for (let i = 0; i < 10; i++) {
      const m = P2[i]; const f = MOVE_FACE[m]; const reps = (m % 3) + 1;
      let cur = tmp.slice();
      for (let r = 0; r < reps; r++) {
        const b = BASIC[f];
        const nc = new Array(8);
        for (let j = 0; j < 8; j++) nc[j] = cur[b.cp[j]];
        cur = nc;
      }
      cpMove[t * 10 + i] = permRankOf(cur);
      for (let j = 0; j < 8; j++) fullEp[j] = tmp[j];
      for (let j = 0; j < 4; j++) fullEp[8 + j] = 8 + j;
      let curE = fullEp;
      for (let r = 0; r < reps; r++) {
        const b = BASIC[f];
        const ne = new Array(12);
        for (let j = 0; j < 12; j++) ne[j] = curE[b.ep[j]];
        curE = ne;
      }
      epMove[t * 10 + i] = permRankOf(curE.slice(0, 8));
    }
  }
  const tmp4 = new Array(4);
  for (let t = 0; t < 24; t++) {
    permUnrank(t, 4, tmp4);
    for (let i = 0; i < 10; i++) {
      const m = P2[i]; const f = MOVE_FACE[m]; const reps = (m % 3) + 1;
      for (let j = 0; j < 8; j++) fullEp[j] = j;
      for (let j = 0; j < 4; j++) fullEp[8 + j] = 8 + tmp4[j];
      let cur = fullEp;
      for (let r = 0; r < reps; r++) {
        const b = BASIC[f];
        const ne = new Array(12);
        for (let j = 0; j < 12; j++) ne[j] = cur[b.ep[j]];
        cur = ne;
      }
      spMove[t * 10 + i] = permRankOf([cur[8] - 8, cur[9] - 8, cur[10] - 8, cur[11] - 8]);
    }
  }
  return { twMove, flMove, slMove, cpMove, epMove, spMove };
}

// Breadth-first pruning table over one coordinate: distance from the
// solved coordinate under the given move table.
function buildPruning(moveTable, size, moves, origin) {
  const dist = new Int8Array(size).fill(-1);
  dist[origin] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = origin;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const base = s * moves.length;
    for (let mi = 0; mi < moves.length; mi++) {
      const ns = moveTable[base + moves[mi]];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Breadth-first pruning table over a PAIR of coordinates, indexed
// a * sizeB + b. The pair distance is a much stronger lower bound than
// the max of the two single distances, and it is what makes the phase-1
// search fast: a random cube sits about 9-10 moves from G1, and the pair
// tables see most of that at the root.
function buildPairPruning(moveA, sizeA, moveB, sizeB, originA, originB) {
  const N = sizeA * sizeB;
  const dist = new Int8Array(N).fill(-1);
  const origin = originA * sizeB + originB;
  dist[origin] = 0;
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  queue[tail++] = origin;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const d = dist[s] + 1;
    const baseA = a * 18;
    const baseB = b * 18;
    for (let m = 0; m < 18; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

const ALL18 = Array.from({ length: 18 }, (_, i) => i);
const P2IDX = Array.from({ length: 10 }, (_, i) => i);

// ---------------------------------------------------------------------------
// Search. A node budget object { left } is shared; when it runs out the
// search throws BUDGET, caught per attempt. All decisions are functions of
// node counts, never of the clock, so runs are reproducible.
// ---------------------------------------------------------------------------
const BUDGET = { exhausted: true };
const P2CAP = { capped: true };

let TW, FL, SL, CP2, EP2, SP2;
let twFlPrun, twSlPrun, flSlPrun, cpPrun, epPrun, spPrun, cpSpPrun, epSpPrun;
let SOLVED_SLICE;

function initTables() {
  const t = buildMoveTables();
  TW = t.twMove; FL = t.flMove; SL = t.slMove;
  CP2 = t.cpMove; EP2 = t.epMove; SP2 = t.spMove;
  SOLVED_SLICE = sliceRankOf(solvedCube().ep);
  twFlPrun = buildPairPruning(TW, 2187, FL, 2048, 0, 0);
  twSlPrun = buildPairPruning(TW, 2187, SL, 495, 0, SOLVED_SLICE);
  flSlPrun = buildPairPruning(FL, 2048, SL, 495, 0, SOLVED_SLICE);
  cpPrun = buildPruning(CP2, 40320, P2IDX, 0);
  epPrun = buildPruning(EP2, 40320, P2IDX, 0);
  spPrun = buildPruning(SP2, 24, P2IDX, 0);
  cpSpPrun = buildPairPruning2(CP2, 40320, SP2, 24, 0, 0);
  epSpPrun = buildPairPruning2(EP2, 40320, SP2, 24, 0, 0);
}

// Breadth-first pruning table over a pair of phase-2 coordinates, indexed
// a * sizeB + b, under the 10 phase-2 moves.
function buildPairPruning2(moveA, sizeA, moveB, sizeB, originA, originB) {
  const N = sizeA * sizeB;
  const dist = new Int8Array(N).fill(-1);
  const origin = originA * sizeB + originB;
  dist[origin] = 0;
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  queue[tail++] = origin;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const d = dist[s] + 1;
    const baseA = a * 10;
    const baseB = b * 10;
    for (let m = 0; m < 10; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Phase-1 lower bound from the pair tables.
function hPhase1(tw, fl, sl) {
  const a = twFlPrun[tw * 2048 + fl];
  const b = twSlPrun[tw * 495 + sl];
  const c = flSlPrun[fl * 495 + sl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

// Phase-2 lower bound from the single and pair permutation tables.
function hPhase2(cp, ep, sp) {
  let h = cpPrun[cp];
  if (epPrun[ep] > h) h = epPrun[ep];
  if (spPrun[sp] > h) h = spPrun[sp];
  const a = cpSpPrun[cp * 24 + sp];
  if (a > h) h = a;
  const b = epSpPrun[ep * 24 + sp];
  if (b > h) h = b;
  return h;
}

// Phase 2: depth-first search inside G1. Returns the solution length when
// solved (path filled to that length), else -1. Counts nodes against both
// the shared budget (throwing BUDGET) and the per-attempt cap (throwing
// P2CAP, which only abandons this one G1 node).
function searchPhase2(cp, ep, sp, depth, maxDepth, prevFace, path, budget, cap) {
  const h = hPhase2(cp, ep, sp);
  if (h === 0) return depth;
  if (depth + h > maxDepth) return -1;
  for (let i = 0; i < 10; i++) {
    const f = P2_FACE[i];
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    if (--budget.left < 0) throw BUDGET;
    if (--cap.left < 0) throw P2CAP;
    path[depth] = P2[i];
    const got = searchPhase2(CP2[cp * 10 + i], EP2[ep * 10 + i], SP2[sp * 10 + i],
      depth + 1, maxDepth, f, path, budget, cap);
    if (got >= 0) return got;
  }
  return -1;
}

// Phase 2 with iterative deepening on its own depth, so the shortest
// phase-2 finish for this G1 node is found first. Returns the move list,
// or null when none fits in maxDepth. Throws P2CAP when the per-attempt
// node cap runs out, BUDGET when the shared budget does.
function solvePhase2(cp, ep, sp, maxDepth, budget, cap) {
  const h0 = hPhase2(cp, ep, sp);
  if (h0 > maxDepth) return null;
  for (let lim = h0; lim <= maxDepth; lim++) {
    const path = new Array(lim);
    const got = searchPhase2(cp, ep, sp, 0, lim, -1, path, budget, cap);
    if (got >= 0) return path.slice(0, got);
  }
  return null;
}

// Phase 1: depth-first search toward G1, tracking only the three
// coordinates (the full cube is replayed from the path when a G1 node is
// reached, which is rare). At every G1 node, phase 2 is tried with the
// remaining depth, under a per-attempt node cap so one bad G1 node cannot
// eat the whole budget. Returns a full move list, or null.
function searchPhase1(cube0, tw, fl, sl, depth, maxDepth1, total, prevFace, path1, budget, p2cap) {
  const h = hPhase1(tw, fl, sl);
  if (depth + h > maxDepth1) return null;
  if (h === 0) {
    let c = cube0;
    for (let i = 0; i < depth; i++) c = applyMove(c, path1[i]);
    const cpc = permRankOf(c.cp);
    const epc = permRankOf(c.ep.slice(0, 8));
    const sliceEdges = [];
    for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) sliceEdges.push(c.ep[i] - 8);
    const spc = permRankOf(sliceEdges);
    const rem = total - depth;
    if (rem >= hPhase2(cpc, epc, spc)) {
      let p2 = null;
      try {
        p2 = solvePhase2(cpc, epc, spc, rem, budget, { left: p2cap });
      } catch (e) {
        if (e !== P2CAP) throw e;
      }
      if (p2) return path1.slice(0, depth).concat(p2);
    }
  }
  if (depth === maxDepth1) return null;
  const baseTw = tw * 18, baseFl = fl * 18, baseSl = sl * 18;
  for (let m = 0; m < 18; m++) {
    const f = MOVE_FACE[m];
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    if (--budget.left < 0) throw BUDGET;
    path1[depth] = m;
    const got = searchPhase1(cube0, TW[baseTw + m], FL[baseFl + m], SL[baseSl + m],
      depth + 1, maxDepth1, total, f, path1, budget, p2cap);
    if (got) return got;
  }
  return null;
}

// One bounded attempt: find a solution of at most `total` moves.
// Returns the move list, null when the search completed without one, or
// throws BUDGET when the node budget ran out.
function searchTotal(cube, total, budget, p2cap) {
  const maxDepth1 = Math.min(12, total);
  const path1 = new Array(maxDepth1);
  return searchPhase1(cube, twistOf(cube.co), flipOf(cube.eo), sliceRankOf(cube.ep),
    0, maxDepth1, total, -1, path1, budget, p2cap);
}

// One bounded search attempt at a given total. Draws at most `slice`
// nodes from the shared pool and returns { found, completed }: found is
// the move list (or null), completed is false when the node budget ran out
// mid-search (so a shorter solution may still exist, unproven).
function attempt(cube, total, pool, slice) {
  const budget = { left: Math.min(slice, pool.left) };
  const initial = budget.left;
  let found = null;
  let completed = true;
  try {
    found = searchTotal(cube, total, budget, P2_CAP);
  } catch (e) {
    if (e !== BUDGET) throw e;
    completed = false;
  }
  pool.left -= initial - budget.left;
  return { found, completed };
}

// Solve one cube down to `floor` moves: a quick pass at 22, then shorter
// totals while each attempt succeeds. Returns the best move list found.
function solveCube(cube, pool, floor) {
  let best = null;
  let r = attempt(cube, 22, pool, QUICK_ALLOWANCE);
  best = r.found;
  if (!best && pool.left > 0) {
    // Quick pass found nothing in its slice: one more attempt at 22 with
    // a larger per-node phase-2 cap.
    r = attempt(cube, 22, pool, QUICK_ALLOWANCE * 4);
    best = r.found;
  }
  if (!best) return null;
  let target = best.length - 1;
  while (target >= floor && pool.left > 0) {
    const slice = target === 21 ? IMPROVE_21_ALLOWANCE
      : target === 20 ? IMPROVE_20_ALLOWANCE : IMPROVE_19_ALLOWANCE;
    r = attempt(cube, target, pool, slice);
    if (r.found) {
      best = r.found;
      target = best.length - 1;
    } else {
      // Exhaustive (no solution of this length exists) or out of slice:
      // either way, stop improving this cube in this pass.
      break;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Driver: solve every instance in the input directory.
// ---------------------------------------------------------------------------
// Node budgets. The whole run shares one pool (the 60-second wall is
// budgeted by counted nodes, never by the clock, so runs are reproducible);
// each attempt draws at most its slice. Tuned on the practice set: a
// 22-move solution is usually found in well under a million nodes, 21 in
// about a million, 20 in a few million, and 19 only sometimes, at several
// million nodes. Pass 1 gets every cube to 20 moves; pass 2 spends what
// is left on 19-move attempts, in cube order.
const TOTAL_NODE_BUDGET = 65000000;
const QUICK_ALLOWANCE = 1500000;    // nodes for the first (<=22) solution
const IMPROVE_21_ALLOWANCE = 3500000;
const IMPROVE_20_ALLOWANCE = 7000000;
const IMPROVE_19_ALLOWANCE = 3000000;
const P2_CAP = 500000;              // phase-2 nodes allowed per G1 node

function writeSolution(O, id, moves) {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  const ids = readdirSync(I).sort();
  const cubes = [];
  for (const id of ids) {
    const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    cubes.push({ id, cube, moves: [] });
  }
  const pool = { left: TOTAL_NODE_BUDGET };
  // Pass 1: every cube down to 20 moves.
  for (const c of cubes) {
    const moves = solveCube(c.cube, pool, 20);
    if (moves) c.moves = moves;
    writeSolution(O, c.id, c.moves);
  }
  // Pass 2: with what is left, first rescue any cube stuck above 20
  // (a 20-move solution is worth far more than a 19), then try 19 for
  // every cube sitting at 20.
  for (const c of cubes) {
    if (pool.left <= 0) break;
    if (c.moves.length === 0 || c.moves.length > 20) {
      const r = attempt(c.cube, 20, pool, IMPROVE_20_ALLOWANCE);
      if (r.found) c.moves = r.found;
      writeSolution(O, c.id, c.moves);
    }
  }
  for (const c of cubes) {
    if (pool.left <= 0) break;
    if (c.moves.length === 20) {
      const r = attempt(c.cube, 19, pool, IMPROVE_19_ALLOWANCE);
      if (r.found) c.moves = r.found;
      writeSolution(O, c.id, c.moves);
    }
  }
}

main();
