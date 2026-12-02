// AI players. Pure: picks the Action a seat makes when the game waits on it; the server plays it.
// Moves are found by trying every candidate on a copy of the game, so the rules live only in game.ts.
import { act, checkAttack, shuffle, value, type Action, type Card, type Game, type Player } from './game.ts';

export const LEVELS = ['easy', 'medium', 'hard'] as const;
export type Level = (typeof LEVELS)[number];

type Option = { action: Action; next: Game };
type Score = (g: Game, pi: number) => number;

/** The move `playerId` makes now. The game must be waiting on them (see `waitingOn`). */
export function botAction(g: Game, playerId: string, level: Level): Action {
  const pi = g.players.findIndex((p) => p.id === playerId);
  if (g.phase === 'setup') return layout(g.players[pi], level);
  const options = legal(g, playerId, candidates(g, pi));
  if (level === 'easy') return easy(g, options).action;
  // Medium plays for material with enough noise to blunder; hard also guards its King and hunts others'.
  const [score, noise] = level === 'hard' ? [hardScore, 0.01] : [materialScore, 3];
  let top = options[0], topScore = -Infinity;
  for (const o of options) {
    const s = outcome(o.next, pi, score) + Math.random() * noise;
    if (s > topScore) [top, topScore] = [o, s];
  }
  return top.action;
}

// --- setup ---

// How much a card is worth keeping: a Warrior's doubled limit, a Healer's resurrections, a Shield's cover.
const keepWorth = (c: Card) => (c.suit === 'C' ? 2 * value(c) : c.suit === 'H' ? 9 : c.suit === 'S' ? value(c) + 3 : value(c) + 1);

function layout(p: Player, level: Level): Action {
  const ranked = level === 'easy' ? shuffle([...p.hand]) : [...p.hand].sort((a, b) => keepWorth(b) - keepWorth(a));
  const kept = ranked.slice(0, 5);
  const discard = ranked.slice(5).map((c) => c.id);
  let cells: Card[];
  if (level === 'easy') cells = shuffle([p.king, ...kept]);
  else if (level === 'medium') {
    const rest = shuffle(kept);
    const back = rest.splice(0, 2);
    back.splice(Math.floor(Math.random() * 3), 0, p.king);
    cells = [...rest, ...back];
  } else {
    // King in the back middle, flanked by Shields (or the weakest cards); the strongest attackers up front.
    const guards = [...kept].sort((a, b) => guardWorth(b) - guardWorth(a)).slice(0, 2);
    const front = kept.filter((c) => !guards.includes(c)).sort((a, b) => b.limit - a.limit);
    cells = [...front, guards[0], p.king, guards[1]];
  }
  return { type: 'setup', discard, layout: cells.map((c) => c.id) };
}
const guardWorth = (c: Card) => (c.suit === 'S' ? 100 + value(c) : -keepWorth(c));

// --- play ---

function candidates(g: Game, pi: number): Action[] {
  if (g.pending) return [{ type: 'shield', col: null }, ...g.pending.shields.map((col) => ({ type: 'shield' as const, col }))];
  const out: Action[] = [{ type: 'skip' }];
  const cells = Array.from({ length: 6 }, (_, i) => [Math.floor(i / 3), i % 3] as [number, number]);
  g.players.forEach((p, player) => {
    if (!p.alive || !p.grid) return;
    const grid = p.grid;
    const filled = cells.filter(([r, c]) => grid[r][c]);
    for (let i = 0; i < filled.length; i++)
      for (let j = i + 1; j < filled.length; j++) out.push({ type: 'swap', player, a: filled[i], b: filled[j] });
    if (g.half !== 'action') return;
    for (const [row, col] of filled) {
      for (let atk = 0; atk < 3; atk++) {
        const attack = { type: 'attack' as const, col: atk, target: { player, row, col } };
        if (player !== pi && checkAttack(g, pi, attack).error === null) out.push(attack);
        if (grid[row][col]!.stack.length) out.push({ type: 'resurrect', col: atk, from: { player, row, col } });
      }
    }
  });
  return out;
}

// act() throws on an illegal move; that is how a candidate is ruled out.
function attempt(g: Game, playerId: string, action: Action): Game | null {
  const next = structuredClone({ ...g, log: [] }); // the log only grows; copying it would slow every try
  try { act(next, playerId, action); return next; } catch { return null; }
}

function legal(g: Game, playerId: string, actions: Action[]): Option[] {
  return actions.flatMap((action) => {
    const next = attempt(g, playerId, action);
    return next ? [{ action, next }] : [];
  });
}

function easy(g: Game, options: Option[]): Option {
  const pick = (os: Option[]) => os[Math.floor(Math.random() * os.length)];
  const attacks = options.filter((o) => o.action.type === 'attack');
  if (attacks.length && Math.random() < 0.6) return pick(attacks);
  const skip = options.find((o) => o.action.type === 'skip');
  if (skip && g.half === 'swap' && Math.random() < 0.7) return skip;
  return pick(options);
}

/** Score after a move. An attack left waiting on a shield is judged by the defender's best reply. */
function outcome(g: Game, pi: number, score: Score): number {
  if (!g.pending || g.pending.defender === pi) return score(g, pi);
  const defender = g.players[g.pending.defender].id;
  return Math.min(...legal(g, defender, candidates(g, g.pending.defender)).map((o) => score(o.next, pi)));
}

const WIN = 1e6;
const OUT_BONUS = 40; // per opponent knocked out

// A living card's worth to its owner. Their own King is beyond price, and scored apart.
function worth(c: Card, ownerId: string) {
  if (c.kingOf === ownerId) return 0;
  return value(c) + (c.suit === 'H' ? 4 : Math.min(c.limit, 13) * 0.5) + c.stack.length * 1.5;
}
const side = (p: Player) => (p.grid ?? [[], []]).flat().reduce((s, c) => s + (c ? worth(c, p.id) : 0), 0);

function materialScore(g: Game, pi: number) {
  const me = g.players[pi];
  if (g.winner) return g.winner === me.id ? WIN : -WIN;
  if (!me.alive) return -WIN;
  const opps = g.players.filter((p) => p !== me);
  // Divide by the seat count, not the living, so knocking a player out never raises the others' average.
  return side(me) - opps.reduce((s, p) => s + side(p), 0) / opps.length + OUT_BONUS * opps.filter((p) => !p.alive).length;
}

function hardScore(g: Game, pi: number) {
  const base = materialScore(g, pi);
  if (Math.abs(base) >= WIN) return base;
  let danger = 0, reach = 0;
  g.players.forEach((p, oi) => {
    if (oi === pi || !p.alive) return;
    danger += bestHit(g, oi, pi);
    reach += bestHit(g, pi, oi);
  });
  // Every opponent moves before this player's next turn, so their hits count more than its own.
  return base - 0.8 * danger + 0.2 * reach;
}

const KING_WORTH = 60;

/** The most `target` could lose to one attack by `by` if `by` moved now; a shieldable hit counts half. */
function bestHit(g: Game, by: number, target: number) {
  const t = g.players[target], atk = g.players[by];
  const front = atk.grid![0];
  let most = 0;
  t.grid!.forEach((r, row) => r.forEach((victim, col) => {
    if (!victim) return;
    const loss = victim.kingOf === t.id ? KING_WORTH : worth(victim, t.id);
    for (let c = 0; c < 3; c++) {
      const card = front[c];
      if (!card || loss <= most) continue;
      const check = checkAttack(g, by, { type: 'attack', col: c, target: { player: target, row, col } });
      if (check.error === null) most = Math.max(most, check.shields.length ? loss / 2 : loss);
    }
  }));
  return most;
}
