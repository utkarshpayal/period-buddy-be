/**
 * Duo Dash movement and collision. Pure and dependency-free on purpose: the
 * website keeps an identical copy (The-Nura-website src/together/games/
 * duo-dash/physics.js) to predict the local player's own character between
 * server snapshots. Change both together.
 *
 * World units are pixels; the level is a grid of TILE-sized cells (see
 * duoDashLevel.js for the cell codes).
 */
export const TILE = 32;
export const PLAYER_W = 20;
export const PLAYER_H = 28;
export const GRAVITY = 2000;
export const MOVE_SPEED = 210;
export const BOOST_MULT = 1.45;
export const JUMP_SPEED = 640;
export const MAX_FALL = 900;
export const COYOTE_S = 0.08;
export const JUMP_BUFFER_S = 0.12;

/** Moving platforms: x offset (px) at game time `t` seconds. */
export const platformOffset = (plat, t) =>
  plat.range * TILE * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / plat.period));

/**
 * Whether grid cell (col, row) blocks movement. `state.gates` and
 * `state.bridges` say which gates are open and which bridges are up.
 */
export const isSolidCell = (level, state, col, row) => {
  if (col < 0 || col >= level.width) return true;
  if (row < 0) return false;
  if (row >= level.height) return false;
  const ch = level.grid[row][col];
  if (ch === '#') return true;
  if (ch >= 'A' && ch <= 'E') return !state.gates[ch];
  if (ch === 'x' || ch === 'y') return Boolean(state.bridges[ch]);
  return false;
};

const overlapsSolid = (level, state, x, y) => {
  const c0 = Math.floor(x / TILE);
  const c1 = Math.floor((x + PLAYER_W - 0.001) / TILE);
  const r0 = Math.floor(y / TILE);
  const r1 = Math.floor((y + PLAYER_H - 0.001) / TILE);
  for (let r = r0; r <= r1; r += 1) {
    for (let c = c0; c <= c1; c += 1) if (isSolidCell(level, state, c, r)) return { c, r };
  }
  return null;
};

/**
 * Advance one player by `dt` seconds. `p` is mutated: { x, y, vx, vy,
 * onGround, coyote, jumpBuffer, platform, facing }. `input` is
 * { l, r } (held). `speedMult` covers boosts. `t` is game time after the step,
 * used for moving platforms.
 */
export const stepPlayer = (level, state, p, input, dt, t, speedMult = 1) => {
  const dir = (input.r ? 1 : 0) - (input.l ? 1 : 0);
  p.vx = dir * MOVE_SPEED * speedMult;
  if (dir !== 0) p.facing = dir;

  // Carried by the moving platform stood on last step.
  if (p.platform != null) {
    const plat = level.platforms[p.platform];
    p.x += platformOffset(plat, t) - platformOffset(plat, t - dt);
  }

  p.coyote = p.onGround ? COYOTE_S : Math.max(0, p.coyote - dt);
  p.jumpBuffer = Math.max(0, p.jumpBuffer - dt);
  if (p.jumpBuffer > 0 && p.coyote > 0) {
    p.vy = -JUMP_SPEED;
    p.jumpBuffer = 0;
    p.coyote = 0;
    p.onGround = false;
    p.platform = null;
  }

  p.vy = Math.min(MAX_FALL, p.vy + GRAVITY * dt);

  // X axis.
  p.x += p.vx * dt;
  let hit = overlapsSolid(level, state, p.x, p.y);
  if (hit) {
    if (p.vx > 0) p.x = hit.c * TILE - PLAYER_W;
    else if (p.vx < 0) p.x = (hit.c + 1) * TILE;
    else {
      // Pushed by a platform or a closing gate: step out the shorter way.
      const left = hit.c * TILE - PLAYER_W;
      const right = (hit.c + 1) * TILE;
      p.x = Math.abs(p.x - left) < Math.abs(p.x - right) ? left : right;
    }
  }

  // Y axis.
  const prevBottom = p.y + PLAYER_H;
  p.y += p.vy * dt;
  p.onGround = false;
  p.platform = null;
  hit = overlapsSolid(level, state, p.x, p.y);
  if (hit) {
    if (p.vy > 0) {
      p.y = hit.r * TILE - PLAYER_H;
      p.onGround = true;
    } else if (p.vy < 0) {
      p.y = (hit.r + 1) * TILE;
    }
    p.vy = 0;
  }

  // Moving platforms are one-way: land on them from above only.
  if (p.vy >= 0) {
    level.platforms.forEach((plat, i) => {
      const px = plat.x + platformOffset(plat, t);
      const top = plat.y;
      const bottom = p.y + PLAYER_H;
      if (prevBottom <= top + 2 && bottom >= top && p.x + PLAYER_W > px && p.x < px + plat.w) {
        p.y = top - PLAYER_H;
        p.vy = 0;
        p.onGround = true;
        p.platform = i;
      }
    });
  }

  p.x = Math.max(0, Math.min(level.width * TILE - PLAYER_W, p.x));
};

/** Grid cells (col, row) the player's box overlaps, shrunk by `inset` px. */
export const cellsUnder = (p, inset = 0) => {
  const cells = [];
  const c0 = Math.floor((p.x + inset) / TILE);
  const c1 = Math.floor((p.x + PLAYER_W - inset - 0.001) / TILE);
  const r0 = Math.floor((p.y + inset) / TILE);
  const r1 = Math.floor((p.y + PLAYER_H - inset - 0.001) / TILE);
  for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) cells.push([c, r]);
  return cells;
};
