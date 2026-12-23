/**
 * Runs only Nura Together (REST + /together socket), with no database, for
 * trying the game locally against the website:
 *
 *   JWT_SECRET=<any 32+ chars> node src/scripts/togetherDevServer.js
 *   # website: VITE_API_URL=http://localhost:5055/api npm run dev
 *
 * Matches work end to end; results aren't saved, so leaderboards stay empty.
 */
import http from 'http';
import express from 'express';
import cors from 'cors';
import togetherRoutes from '../routes/togetherRoutes.js';
import { initTogether } from '../together/socket.js';

const PORT = Number(process.env.TOGETHER_DEV_PORT) || 5055;
const app = express();
app.use(cors());
app.use(express.json());
app.use('/api/together', togetherRoutes);
const server = http.createServer(app);
initTogether(server);
server.listen(PORT, () => {
  console.warn(`Nura Together dev server on http://localhost:${PORT} (no database)`);
});
