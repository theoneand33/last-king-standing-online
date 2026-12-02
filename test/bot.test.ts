import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, act, waitingOn, type Game } from '../src/game.ts';
import { botAction, LEVELS, type Level } from '../src/bot.ts';

// Plays bots against each other; every move they pick must be legal (act throws otherwise).
function play(levels: Level[], steps = Infinity): Game {
  const g = createGame(levels.map((level, i) => ({ id: `${level}-${i}`, name: level })));
  for (let n = 0; n < steps && g.phase !== 'over'; n++) {
    for (const id of waitingOn(g)) act(g, id, botAction(g, id, id.split('-')[0] as Level));
  }
  return g;
}

for (const level of LEVELS) {
  test(`${level} AI only makes legal moves, in 2 to 10 player games`, () => {
    for (const n of [2, 3, 7, 10]) play(Array(n).fill(level), 300);
  });

  test(`${level} AI games always end`, () => {
    for (let i = 0; i < 10; i++) assert.equal(play([level, level]).phase, 'over');
  });
}

test('each level beats the one below it', () => {
  const winsOf = (strong: Level, weak: Level, games: number) => {
    let wins = 0, losses = 0;
    for (let i = 0; i < games; i++) {
      const winner = play(i % 2 ? [strong, weak] : [weak, strong]).winner;
      if (winner?.startsWith(strong)) wins++;
      else if (winner) losses++;
    }
    return [wins, losses];
  };
  const [medium, easy] = winsOf('medium', 'easy', 20);
  assert.ok(medium > easy * 2, `medium ${medium}, easy ${easy}`);
  const [hard, med] = winsOf('hard', 'medium', 20);
  assert.ok(hard > med * 2, `hard ${hard}, medium ${med}`);
});

test('a hard AI lays its King in the back row', () => {
  const g = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const a = botAction(g, 'a', 'hard');
  assert.equal(a.type === 'setup' && a.layout[4], g.players[0].king.id);
});
