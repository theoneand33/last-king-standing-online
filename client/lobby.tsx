import { LEVELS } from '../src/bot.ts';
import { MIN_PLAYERS } from '../src/game.ts';
import { Page } from './page.tsx';
import type { TableProps } from './table.ts';

const title = (s: string) => s[0].toUpperCase() + s.slice(1);

export function Lobby({ data, run, send, onLeave }: TableProps) {
  const { room, you } = data;
  const host = room.host === you;
  const short = MIN_PLAYERS - room.seats.length;
  const full = room.seats.length >= room.max;
  return (
    <Page title={room.name} right={<span class="pill">{room.seats.length}/{room.max} players</span>} onLeave={onLeave}>
      <main class="main center">
        <section class="lobby panel">
          <h2>Players</h2>
          <ul class="roster">{Array.from({ length: room.max }, (_, i) => {
            const s = room.seats[i];
            if (!s) return <li class="open"><span class="av" aria-hidden="true" />Open spot</li>;
            return (
              <li key={s.id}>
                <span class="av" aria-hidden="true">{s.name[0].toUpperCase()}</span>
                <span class="who">{s.name}</span>
                {s.bot && <span class="pill">AI · {title(s.bot)}</span>}
                {s.bot && host && <button type="button" class="x" aria-label={`Remove ${s.name}`}
                  onClick={run(() => send('unbot', { id: s.id }))}>×</button>}
              </li>
            );
          })}</ul>
          {host && <div class="add-ai">
            <span class="tiny">Add AI</span>
            {LEVELS.map((level) => <button type="button" class="btn line" disabled={full}
              onClick={run(() => send('bot', { level }))}>{title(level)}</button>)}
          </div>}
          {host ? <>
            <button id="start" class="btn gold big" disabled={short > 0} onClick={run(() => send('start', {}))}>Start game</button>
            <p class="whisper">{short > 0 ? `Needs ${short} more player${short > 1 ? 's' : ''}, or add an AI` : 'No one else can join once you start'}</p>
          </> : <p class="whisper">The host starts the game when everyone is in</p>}
        </section>
      </main>
    </Page>
  );
}
