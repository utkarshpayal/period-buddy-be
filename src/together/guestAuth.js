/**
 * Guest identities for Nura Together. The website has no sign-in, so a
 * player is a random id in a signed token the browser keeps. The token is
 * signed with a key derived from JWT_SECRET, so it can never pass as a Nura
 * account token (different key, different audience) and an account token
 * can never open a game socket. It carries no personal data.
 */
import crypto from 'crypto';
import jwt from 'jsonwebtoken';

const AUDIENCE = 'nura-together';
const TTL = '60d';

const key = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  return crypto.createHash('sha256').update(`${secret}:nura-together-guest`).digest();
};

export const issueGuestToken = (guestId = crypto.randomUUID()) => ({
  playerId: guestId,
  token: jwt.sign({ gid: guestId }, key(), { audience: AUDIENCE, expiresIn: TTL }),
});

/** The guest id in a valid token, else null. */
export const verifyGuestToken = (token) => {
  if (typeof token !== 'string' || token.length > 1000) return null;
  try {
    const decoded = jwt.verify(token, key(), { audience: AUDIENCE, algorithms: ['HS256'] });
    return typeof decoded.gid === 'string' && /^[0-9a-f-]{36}$/.test(decoded.gid)
      ? decoded.gid
      : null;
  } catch {
    return null;
  }
};

/** Express middleware: `Authorization: Bearer <guest token>` → req.guestId. */
export const requireGuest = (req, res, next) => {
  const header = req.headers.authorization || '';
  const gid = verifyGuestToken(header.startsWith('Bearer ') ? header.slice(7) : '');
  if (!gid) return res.status(401).json({ success: false, message: 'Guest session expired.' });
  req.guestId = gid;
  return next();
};
