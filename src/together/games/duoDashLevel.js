/**
 * The Duo Dash course. Every couple runs their own copy of the same course,
 * so the race is fair; rivals show up as ghosts.
 *
 * Cell codes:
 *   #  solid ground         ^  spikes (respawn at last checkpoint)
 *   *  star (+10)           h  heart (+30)
 *   >  speed boost          s  shield (spike immunity)
 *   C  checkpoint           F  finish
 *   A B  gates: solid unless someone in the team stands on a matching plate
 *   a b  pressure plates for gates A / B
 *   1 2  levers: pulling one raises bridge x / y for BRIDGE_S seconds
 *   x y  bridge cells (solid only while raised)
 *
 * Built in code rather than drawn as ASCII so every feature is placed by
 * column and the geometry (gap widths vs. jump distance) is easy to check:
 * a jump clears about 4 tiles and rises about 3.
 */
import { TILE } from './duoDashPhysics.js';

export const BRIDGE_S = 2.5;

const W = 110;
const H = 14;

export const buildLevel = () => {
  const g = Array.from({ length: H }, () => Array(W).fill('.'));
  const set = (c, r, ch) => {
    g[r][c] = ch;
  };
  const fill = (c0, c1, r0, r1, ch) => {
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) set(c, r, ch);
  };
  const pit = (c0, c1) => {
    fill(c0, c1, 12, 13, '.');
    fill(c0, c1, 13, 13, '^');
  };

  // Ground everywhere, then carve.
  fill(0, W - 1, 12, 13, '#');

  // 1 · Warm-up: two ledges and a small pit.
  fill(8, 10, 10, 10, '#');
  set(9, 9, '*');
  fill(13, 15, 8, 8, '#');
  set(13, 7, '*');
  set(15, 7, '*');
  pit(17, 18);
  set(17, 10, '*');
  set(18, 10, '*');

  // 2 · Gate A: one partner holds a plate while the other walks through,
  // then holds the far plate for them.
  set(22, 11, 'a');
  fill(27, 27, 8, 11, 'A');
  set(29, 9, 'h');
  set(31, 11, 'a');
  set(34, 11, 'C');

  // 3 · Spikes, a high ledge with a heart, and a shield.
  fill(38, 39, 11, 11, '^');
  set(41, 10, '#');
  fill(42, 44, 9, 9, '#');
  set(43, 8, 'h');
  set(46, 11, 's');

  // 4 · Timed bridge: the near lever is too far back to pull and make it
  // across alone; the partner keeps pulling while the other crosses, and the
  // far lever brings the bridge back up for them.
  set(47, 11, '1');
  for (let c = 50; c <= 58; c += 2) set(c, 11, '*');
  pit(61, 66);
  fill(61, 66, 12, 12, 'x');
  set(68, 11, '1');
  set(70, 11, 'C');

  // 5 · Moving platform over a long spike pit.
  pit(74, 84);
  set(76, 7, '*');
  set(79, 7, '*');
  set(82, 7, '*');
  set(86, 11, 'C');

  // 6 · Gate B, a boost and the finish.
  set(88, 11, 'b');
  fill(93, 93, 8, 11, 'B');
  set(95, 9, 'h');
  set(97, 11, 'b');
  set(99, 11, '>');
  for (let c = 100; c <= 102; c += 1) set(c, 11, '*');
  fill(105, 105, 9, 11, 'F');
  fill(W - 1, W - 1, 0, 11, '#');

  return {
    width: W,
    height: H,
    grid: g.map((row) => row.join('')),
    platforms: [{ x: 74 * TILE, y: 10 * TILE, w: 3 * TILE, range: 6, period: 4 }],
    spawn: [
      { x: 2 * TILE + 6, y: 11 * TILE + 4 },
      { x: 4 * TILE + 6, y: 11 * TILE + 4 },
    ],
    finishX: 105 * TILE,
    leverBridge: { 1: 'x', 2: 'y' },
  };
};
