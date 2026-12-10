import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { collectMixtapes, collectSongs } from './collect.mjs';
import * as ownerMixtapes from './ownerMixtapes.mjs';
import { parseSessionToken, readRawCookie } from '../../src/utils/sessionToken.ts';
import { parseUsername } from '../../src/utils/username.ts';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

// Generate deterministic crisp 16x16 pixel-art PNG per track ID so renders show authentic covers.
const PALETTES = [
  [[15, 23, 42], [154, 230, 0], [56, 189, 248], [248, 250, 252]],
  [[30, 27, 75], [244, 114, 182], [251, 191, 36], [224, 231, 255]],
  [[12, 34, 34], [52, 211, 153], [250, 204, 21], [236, 253, 245]],
  [[45, 18, 30], [251, 113, 133], [253, 186, 116], [255, 241, 242]],
  [[17, 24, 39], [96, 165, 250], [167, 139, 250], [241, 245, 249]],
  [[28, 25, 23], [245, 158, 11], [132, 204, 22], [254, 243, 199]],
];

const imageCache = new Map();
function pixelArtPng(seedStr) {
  if (imageCache.has(seedStr)) return imageCache.get(seedStr);
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const palette = PALETTES[hash % PALETTES.length];
  const size = 16;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    row[0] = 0;
    for (let x = 0; x < size; x++) {
      const sx = x < size / 2 ? x : size - 1 - x;
      const cell = ((sx * 31 + y * 17 + hash) ^ (hash >>> ((sx + y) % 13))) >>> 0;
      const border = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      const idx = border ? 0 : cell % 7 < 3 ? 0 : cell % 7 < 5 ? 1 : cell % 7 === 5 ? 2 : 3;
      const [r, g, b] = palette[idx];
      row[1 + x * 3] = r;
      row[1 + x * 3 + 1] = g;
      row[1 + x * 3 + 2] = b;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  imageCache.set(seedStr, png);
  return png;
}

function loadJson(name) {
  return JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'));
}

const address = 'fixture-artist';
const artist = { Address: address, Username: 'Fixture Artist' };
const usernames = new Map([[address, artist.Username]]);
ownerMixtapes.setUsernameLookup((addr) => usernames.get(addr) ?? null);

function resolveUsername(addr) {
  return usernames.get(addr) ?? null;
}

function decorateSmol(row) {
  return { ...row, Username: resolveUsername(row.Address) ?? row.Username ?? null };
}

function decorateMixtape(row) {
  return { ...row, Username: resolveUsername(row.Address) ?? null };
}

function decorateArtist() {
  return { Address: address, Username: resolveUsername(address) };
}
const tracks = [
  { Id: 'first-smol', Title: 'First Track', Song_1: 'first', Plays: 42, Views: 120 },
  { Id: 'missing-smol', Title: 'Unavailable Track', Plays: 0, Views: 5 },
  { Id: 'second-smol', Title: 'Second Track', Song_1: 'second', Plays: 18, Views: 64 },
  { Id: 'third-smol', Title: 'Third Track', Song_1: 'third', Plays: 29, Views: 80 },
  { Id: 'smol-2take', Title: 'Neon Arcade Runner', Song_1: 'take-1', Plays: 55, Views: 140 },
  { Id: 'smol-1take', Title: 'Velvet Rain Echo', Song_1: 'el-only-1', Plays: 33, Views: 90 },
  { Id: 'smol-fallback', Title: 'Midnight Harbor Signal', Song_1: 'fallback-1', Plays: 21, Views: 72 },
  { Id: 'cjk-smol', Title: '金色余音 · Golden Echo', Song_1: 'first', Plays: 14, Views: 51 },
  {
    Id: 'smol-minted',
    Title: 'Starlight Mint Anthem',
    Song_1: 'minted-1',
    Plays: 77,
    Views: 210,
    Mint_Token: 'CMINTTOKEN000000000000000000000000000000000000000000000001',
    Mint_Amm: 'CMINTAMM00000000000000000000000000000000000000000000000001',
  },
].map((track) => ({ ...track, Address: address, Public: 1 }));

const { Smols, ...mixtape } = {
  Id: 'fixture-mixtape',
  Title: 'Fixture Mixtape',
  Desc: 'Late-night synthwave and pixel ballads for mobile and car listening.',
  Smols: tracks.slice(0, 4),
  Address: address,
  Created_At: '2026-10-01',
};

const secondMixtape = {
  Id: 'arcade-nights',
  Title: 'Arcade Nights',
  Desc: 'Chiptune beats and dreamy retro instrumentals.',
  Smols: ['smol-2take', 'smol-1take', 'smol-2take', 'smol-1take', 'smol-fallback'],
  Address: address,
  Created_At: '2026-11-12',
};

const list = { smols: tracks, users: [artist], pagination: { hasMore: false, nextCursor: null } };
ownerMixtapes.registerCatalog(tracks);

const smol2Take = loadJson('smol-2take.json');
const smol1Take = loadJson('smol-1take.json');
const smolFallback = loadJson('smol-fallback.json');
const smolFailed = loadJson('smol-failed.json');
const smolFailedPolicy = loadJson('smol-failed-policy.json');
const smolGenerating = loadJson('smol-generating.json');
const smolMinted = loadJson('smol-minted.json');
const smolPrivate = loadJson('smol-private.json');
ownerMixtapes.registerCatalog([
  ...tracks,
  ...(smolPrivate?.d1 ? [{ Id: smolPrivate.d1.Id, Title: smolPrivate.d1.Title, Address: smolPrivate.d1.Address, Public: 0 }] : []),
]);
const smolFlagged = loadJson('smol-flagged.json');
const smolGeneratingEarly = loadJson('smol-generating-early.json');
const smolGeneratingPartial = loadJson('smol-generating-partial.json');
const smolFailedConfig = loadJson('smol-failed-config.json');
// AE-3 robots states (FE-1 pass 2). Publishing updates D1 only, so a song that
// was generated private and later published keeps `payload.public: false`.
const smolPublishedWasPrivate = (() => {
  const s = structuredClone(smolMinted);
  s.d1.Id = 'smol-published-was-private';
  s.d1.Public = 1;
  s.kv_do.payload = { ...s.kv_do.payload, public: false };
  s.kv_do.nsfw = { safe: true, categories: [] };
  return s;
})();
// The safety check could not decide: `unknown: true` and no `safe` at all.
const smolSafetyUnknown = (() => {
  const s = structuredClone(smolMinted);
  s.d1.Id = 'smol-safety-unknown';
  s.d1.Public = 1;
  s.kv_do.payload = { ...s.kv_do.payload, public: true };
  s.kv_do.nsfw = { unknown: true, categories: [] };
  return s;
})();
// AE-1: generated public, then hidden (D1 is the current visibility).
const smolHidden = (() => {
  const s = structuredClone(smol2Take);
  s.d1.Id = 'smol-hidden';
  s.d1.Public = 0;
  return s;
})();

// GET /created?q= (smol-workflow AE-8): case-insensitive LITERAL title substring over the
// signed-in owner's songs, private (Public = 0) and public alike, cursor-paginated.
const CREATED_PAGED_OWNER = 'CPAGEDOWNER00000000000000000000000000000000000000000000001';
const CREATED_OTHER_OWNER = 'COTHERCREATOR000000000000000000000000000000000000000000001';
const createdPrivate = [
  { Id: 'created-neon-private', Title: 'Neon Private Sketch', Song_1: 'first', Public: 0 },
  { Id: 'created-percent', Title: '100% Pure_Signal', Song_1: 'first', Public: 0 },
].map((track) => ({ ...track, Address: address, Plays: 0, Views: 0 }));
const createdCatalogs = new Map([
  [CREATED_PAGED_OWNER, {
    // 36 songs, 12 per page: "Drift 6", "Drift 12", … and 30 "Loop N" (3 filtered pages).
    pageSize: 12,
    smols: Array.from({ length: 36 }, (_, i) => ({
      Id: `paged-${i + 1}`,
      Title: `${(i + 1) % 6 === 0 ? 'Drift' : 'Loop'} ${i + 1}`,
      Song_1: 'first',
      Address: CREATED_PAGED_OWNER,
      Public: i % 2,
    })),
  }],
  [CREATED_OTHER_OWNER, {
    pageSize: 100,
    smols: [{ Id: 'other-owner-song', Title: 'Other Owner Neon Song', Song_1: 'first', Address: CREATED_OTHER_OWNER, Public: 0 }],
  }],
]);
const defaultCreated = { pageSize: 100, smols: [...tracks, ...createdPrivate] };
const clearSessionCookie = 'smol_token=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly';

function cookieSub(req) {
  const token = /(?:^|;\s*)smol_token=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  try {
    return token ? JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sub : null;
  } catch {
    return null;
  }
}

function createdList(url, req) {
  const catalog = createdCatalogs.get(cookieSub(req)) ?? defaultCreated;
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const matches = q ? catalog.smols.filter((s) => s.Title.toLowerCase().includes(q)) : catalog.smols;
  const offset = Number(url.searchParams.get('cursor') ?? 0) || 0;
  const pageSize = Math.min(catalog.pageSize, Number(url.searchParams.get('limit') ?? 100) || 100);
  const smols = matches.slice(offset, offset + pageSize).map(decorateSmol);
  const hasMore = offset + pageSize < matches.length;
  return { smols, users: [decorateArtist()], pagination: { hasMore, nextCursor: hasMore ? String(offset + pageSize) : null } };
}

const DEFAULT_QUOTA = {
  classic: { limit: 10, used: 3, remaining: 7, resetAt: '2026-11-24T00:00:00.000Z' },
  elevenlabs: { limit: 3, used: 1, remaining: 2, resetAt: '2026-11-24T00:00:00.000Z' },
};

const routes = new Map([
  ['/__ready', {}],
  ['/', list],
  ['/quota', DEFAULT_QUOTA],
  ['/liked', { ...list, smols: tracks.slice(0, 3) }],
  ['/playlist/arcade', list],
  ['/artists/fixture-artist/smols', { ...list, artist }],
  ['/mixtapes', [{ ...mixtape, Smols: Smols.map((track) => track.Id) }, secondMixtape]],
  ['/mixtapes/fixture-mixtape', { ...mixtape, Smols }],
  ...Object.entries(collectMixtapes).map(([id, data]) => [`/mixtapes/${id}`, data]),
  ...Object.entries(collectSongs),
  ['/search', { results: tracks.slice(0, 4).map((t, i) => ({ ...t, score: 1 - i * 0.1 })) }],
  ['/search/first-smol/similar', { results: tracks.slice(2, 6).map((t, i) => ({ ...t, score: 0.9 - i * 0.1 })) }],
  ['/search/smol-2take/similar', { results: tracks.slice(0, 4).map((t, i) => ({ ...t, score: 0.9 - i * 0.1 })) }],
  ['/search/smol-1take/similar', { results: tracks.slice(0, 4).map((t, i) => ({ ...t, score: 0.9 - i * 0.1 })) }],
  ['/search/smol-fallback/similar', { results: tracks.slice(0, 4).map((t, i) => ({ ...t, score: 0.9 - i * 0.1 })) }],
  ['/search/smol-minted/similar', { results: tracks.slice(0, 4).map((t, i) => ({ ...t, score: 0.9 - i * 0.1 })) }],
  ['/likes', ['smol-1take']],
  ['/first-smol', {
    d1: { ...tracks[0], Song_2: 'alternate', Created_At: '2026-11-01T10:00:00Z', Requested_Provider: 'aisonggenerator', Actual_Provider: 'aisonggenerator' },
    kv_do: {
      payload: { prompt: 'Bright synth melodies over punchy drums', instrumental: false, public: true, provider: 'aisonggenerator' },
      generation_meta: { requested_provider: 'aisonggenerator', actual_provider: 'aisonggenerator' },
      description: 'A glowing pixel synthesizer under midnight stars.',
      image: true,
      nsfw: { safe: true, categories: [] },
      lyrics: {
        title: tracks[0].Title,
        style: ['Synthpop', 'Electronic'],
        lyrics: 'First verse pulsing through the wire\nCity lights climbing higher\nKeep the rhythm moving on\nUntil the morning breaks the dawn',
      },
      songs: [
        { music_id: 'first', status: 4 },
        { music_id: 'alternate', status: 4, audio: 'http://127.0.0.1:4329/song/alternate-fallback.mp3' },
      ],
    },
  }],
  ['/smol-2take', smol2Take],
  // A real-shaped 64-hex public song id (tests/e2e/worker-runtime.spec.ts, production build).
  ['/025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00eb', {
    ...smol2Take,
    video_eligible: true,
    video_path: '/video/v2/025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00eb/take-1.mp4',
  }],
  ['/025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00ec', { ...smol2Take, video_eligible: false }],
  ['/025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00ed', { ...smolPrivate, d1: { ...smolPrivate.d1, Id: '025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00ed' } }],
  ['/smol-1take', smol1Take],
  ['/smol-fallback', smolFallback],
  ['/smol-failed', smolFailed],
  ['/smol-failed-policy', smolFailedPolicy],
  ['/smol-generating', smolGenerating],
  ['/smol-minted', smolMinted],
  ['/smol-private', smolPrivate],
  ['/smol-flagged', smolFlagged],
  ['/smol-generating-early', smolGeneratingEarly],
  ['/smol-generating-partial', smolGeneratingPartial],
  ['/smol-failed-config', smolFailedConfig],
  ['/smol-published-was-private', smolPublishedWasPrivate],
  ['/smol-safety-unknown', smolSafetyUnknown],
  ['/smol-hidden', smolHidden],
  ['/smol-unverified', {
    d1: {
      Id: 'smol-unverified',
      Title: 'Signal In The Fog',
      Address: 'CFIXTUREUSER0000000000000000000000000000000000000000000001',
      Username: 'Fixture Artist',
      Song_1: 'first',
      Public: 0,
      Instrumental: 0,
      Created_At: '2026-11-23T18:00:00Z',
      Requested_Provider: 'elevenlabs',
      Actual_Provider: 'elevenlabs',
    },
    kv_do: {
      payload: {
        address: 'CFIXTUREUSER0000000000000000000000000000000000000000000001',
        prompt: 'Ambient synth pulse drifting through harbor fog',
        instrumental: false,
        public: false,
        provider: 'elevenlabs',
      },
      description: 'A misty pixel lighthouse glowing over dark water.',
      image: true,
      nsfw: { safe: false, categories: [], unknown: true },
      lyrics: {
        title: 'Signal In The Fog',
        style: ['Ambient', 'Synth'],
        lyrics: '[Verse 1]\nBeacon turning through the mist\nQuiet echoes on the drift',
      },
      songs: [{ music_id: 'first', status: 4, audio: 'http://127.0.0.1:4329/song/first.mp3' }],
    },
    liked: false,
  }],
  ['/smol-edge', {
    d1: {
      Id: 'smol-edge',
      Title: `https://example.com/${'a'.repeat(100)}`,
      Address: 'CFIXTUREUSER0000000000000000000000000000000000000000000001',
      Username: 'Fixture Artist',
      Song_1: 'first',
      Public: 0,
      Instrumental: 0,
      Created_At: '2026-11-23T18:00:00Z',
      Requested_Provider: 'elevenlabs',
      Actual_Provider: 'elevenlabs',
    },
    kv_do: {
      payload: {
        address: 'CFIXTUREUSER0000000000000000000000000000000000000000000001',
        prompt: `Track inspired by https://example.com/${'a'.repeat(100)}`,
        instrumental: false,
        public: false,
        provider: 'elevenlabs',
      },
      description: `Artwork featuring https://example.com/${'a'.repeat(100)}`,
      image: true,
      nsfw: { safe: false, categories: [], unknown: true },
      lyrics: {
        title: `https://example.com/${'a'.repeat(100)}`,
        style: ['Pop', 'pop', 'Pop', 'Rock'],
        lyrics: `[Verse 1]\nhttps://example.com/${'a'.repeat(100)}\nRegular line`,
      },
      songs: [{ music_id: 'first', status: 4, audio: 'http://127.0.0.1:4329/song/first.mp3' }],
    },
    liked: false,
  }],
]);

const requests = new Map();
// Paths that reached the fixture through the built Worker's SMOL_API service binding
// (tests/fixtures/smol-workflow-stub tags them). Read by tests/e2e/worker-runtime.spec.ts.
const bindingRequests = [];
let requestCookieSeq = 0;
const requestCookieHistory = [];
let lastCreateBody = null;
let lastRetryBody = null;
let swapCalls = [];
let publishCalls = [];
let playBeacons = [];
let loginCalls = [];
const authChallenges = new Map();
let challengeRateLimit = null;
let loginTokenSeq = 0;
let logoutCalls = 0;
let failNextSsrMixtapes = false;

function recordSsrCookie(path, req) {
  requestCookieSeq += 1;
  requestCookieHistory.push({ seq: requestCookieSeq, path, cookie: req.headers.cookie ?? '' });
  if (requestCookieHistory.length > 500) {
    requestCookieHistory.shift();
  }
}

function makeFixtureJwt(sub, key) {
  loginTokenSeq += 1;
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      key,
      jti: `fixture-${loginTokenSeq}`,
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString('base64url');
  return `${header}.${payload}.fixture-sig`;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname;
  if (req.headers['x-smol-service-binding']) bindingRequests.push(path);
  if (path === '/__binding-requests') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(bindingRequests));
    return;
  }
  const origin = req.headers.origin || 'http://127.0.0.1:4328';
  const headers = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Smol-Id',
    'Access-Control-Expose-Headers': 'Retry-After',
  };

  if (req.method === 'OPTIONS') {
    res.writeHead(204, headers).end();
    return;
  }

  if (path.startsWith('/image/')) {
    const png = pixelArtPng(path);
    res.writeHead(200, { ...headers, 'Content-Type': 'image/png' }).end(png);
    return;
  }

  if (path === '/__reset') {
    requests.clear();
    lastCreateBody = null;
    lastRetryBody = null;
    swapCalls = [];
    publishCalls = [];
    playBeacons = [];
    loginCalls = [];
    logoutCalls = 0;
    challengeRateLimit = null;
    usernames.clear();
    usernames.set(address, artist.Username);
    ownerMixtapes.resetNonOwnerDrafts();
    res.writeHead(200, headers).end();
    return;
  }

  if (path === '/__ssr-cookies') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' })
      .end(JSON.stringify({ seq: requestCookieSeq, entries: requestCookieHistory }));
    return;
  }

  if (path === '/__requests') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' })
      .end(JSON.stringify(Object.fromEntries(requests)));
    return;
  }

  if (path === '/__mutations') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' })
      .end(JSON.stringify({
        lastCreateBody,
        lastRetryBody,
        swapCalls,
        publishCalls,
        playBeacons,
        lastMixtapeBody: ownerMixtapes.lastMixtapeBody,
        ownerMutations: ownerMixtapes.mutationLog,
        loginCalls,
        logoutCalls,
      }));
    return;
  }

  if (path === '/__fail-next-ssr-mixtapes') {
    failNextSsrMixtapes = req.method === 'POST';
    res.writeHead(204, headers).end();
    return;
  }

  if (path === '/__rate-limit-challenge') {
    if (req.method === 'POST') {
      const raw = await readBody(req);
      const body = raw ? JSON.parse(raw) : {};
      const count = typeof body.count === 'number' && body.count > 0 ? Math.floor(body.count) : 1;
      const retryAfter = body.retryAfter === undefined ? 3 : body.retryAfter;
      challengeRateLimit = { remaining: count, retryAfter };
    } else {
      challengeRateLimit = null;
    }
    res.writeHead(204, headers).end();
    return;
  }

  if (req.method === 'GET' && path === '/session') {
    const cookie = readRawCookie(req.headers.cookie, 'smol_token');
    const session = parseSessionToken(cookie.value);
    res.writeHead(200, {
      ...headers,
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
      ...(cookie.present && !session ? { 'Set-Cookie': clearSessionCookie } : {}),
    }).end(JSON.stringify({
      authenticated: Boolean(session),
      contractId: session?.contractId ?? null,
      keyId: session?.keyId ?? null,
      username: session ? resolveUsername(session.contractId) : null,
    }));
    return;
  }

  if (req.method === 'PATCH' && path === '/account/username') {
    const cookie = readRawCookie(req.headers.cookie, 'smol_token');
    const session = parseSessionToken(cookie.value);
    if (!session) {
      res.writeHead(401, {
        ...headers,
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store',
      }).end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const raw = await readBody(req);
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      res.writeHead(400, {
        ...headers,
        'Content-Type': 'text/plain',
        'Cache-Control': 'private, no-store',
      }).end('Invalid JSON body');
      return;
    }
    if (
      (typeof body?.expectedContractId === 'string' && body.expectedContractId && body.expectedContractId !== session.contractId) ||
      (typeof body?.expectedKeyId === 'string' && body.expectedKeyId && body.expectedKeyId !== session.keyId)
    ) {
      res.writeHead(409, {
        ...headers,
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store',
      }).end(JSON.stringify({
        error: 'Session changed',
        code: 'SESSION_MISMATCH',
      }));
      return;
    }
    const parsed = parseUsername(body?.username);
    if (!parsed.ok) {
      res.writeHead(400, {
        ...headers,
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store',
      }).end(JSON.stringify({
        error: 'Invalid username',
        code: 'INVALID_USERNAME',
        reason: parsed.reason,
      }));
      return;
    }
    const previous = resolveUsername(session.contractId);
    const changed = previous !== parsed.username;
    usernames.set(session.contractId, parsed.username);
    res.writeHead(200, {
      ...headers,
      'Content-Type': 'application/json',
      'Cache-Control': 'private, no-store',
    }).end(JSON.stringify({
      authenticated: true,
      contractId: session.contractId,
      keyId: session.keyId,
      username: parsed.username,
      changed,
    }));
    return;
  }

  if (req.method === 'POST' && path === '/auth/challenge') {
    if (challengeRateLimit && challengeRateLimit.remaining > 0) {
      challengeRateLimit.remaining -= 1;
      const retryAfter = challengeRateLimit.retryAfter;
      if (challengeRateLimit.remaining <= 0) challengeRateLimit = null;
      const rlHeaders = {
        ...headers,
        'Content-Type': 'text/plain',
        'Cache-Control': 'no-store',
        ...(retryAfter !== null && retryAfter !== undefined ? { 'Retry-After': String(retryAfter) } : {}),
      };
      res.writeHead(429, rlHeaders).end('Too many passkey challenges; try again shortly');
      return;
    }
    const { purpose } = JSON.parse(await readBody(req));
    if (purpose !== 'signup' && purpose !== 'signin') {
      res.writeHead(400, headers).end('Invalid passkey challenge purpose');
      return;
    }
    const challengeId = randomUUID();
    authChallenges.set(challengeId, purpose);
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({
        challengeId,
        challenge: randomBytes(32).toString('base64url'),
        rpId: 'smol.xyz',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      }));
    return;
  }

  if (req.method === 'POST' && path === '/login') {
    const raw = await readBody(req);
    const body = raw ? JSON.parse(raw) : {};
    const create = body.type === 'create';
    if (authChallenges.get(body.challengeId) !== (create ? 'signup' : 'signin')) {
      res.writeHead(400, { ...headers, 'Content-Type': 'text/plain' }).end('Invalid passkey challenge');
      return;
    }
    if (create) {
      const parsed = parseUsername(body.username);
      if (!parsed.ok) {
        res.writeHead(400, { ...headers, 'Content-Type': 'text/plain' })
          .end('Username must be 3-32 characters: letters, numbers, dots, dashes or underscores.');
        return;
      }
      body.username = parsed.username;
    }
    authChallenges.delete(body.challengeId);
    const contractId = typeof body.contractId === 'string' && body.contractId ? body.contractId : 'CFIXTUREUSER0000000000000000000000000000000000000000000001';
    const keyId = typeof body.keyId === 'string' && body.keyId ? body.keyId : 'fixture-key-1';
    if (create && typeof body.username === 'string') {
      usernames.set(contractId, body.username);
    }
    const resolvedName = create ? (body.username ?? null) : resolveUsername(contractId);
    const jwt = makeFixtureJwt(contractId, keyId);
    loginCalls.push({
      body,
      origin: req.headers.origin ?? null,
      cookie: req.headers.cookie ?? null,
    });
    res.writeHead(200, {
      ...headers,
      'Content-Type': create ? 'application/json' : 'text/plain',
      'Set-Cookie': `smol_token=${jwt}; Path=/; SameSite=Lax; HttpOnly`,
    }).end(create ? JSON.stringify({ ok: true, contractId, keyId, username: resolvedName }) : jwt);
    return;
  }

  if (req.method === 'POST' && path === '/logout') {
    logoutCalls += 1;
    res.writeHead(204, {
      ...headers,
      'Set-Cookie': clearSessionCookie,
    }).end();
    return;
  }

  if (path.startsWith('/__owner/')) {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' })
      .end(JSON.stringify(ownerMixtapes.snapshotCohort(path.slice('/__owner/'.length))));
    return;
  }

  // Owner lifecycle (GET /mixtapes/mine, /mixtapes/mx-*, PUT/DELETE/restore/merge, POST /mixtapes).
  if (path === '/mixtapes' && req.method === 'GET') {
    recordSsrCookie(path, req);
    // Test hook: when armed by P2-4 (@isolated), the SERVER-side (SSR, no Origin header) list read fails,
    // so the page must load All in the browser without requiring smol_token on public GET /mixtapes SSR.
    if (failNextSsrMixtapes && !req.headers.origin) {
      failNextSsrMixtapes = false;
      res.writeHead(503, { ...headers, 'Content-Type': 'text/plain' }).end('upstream unavailable');
      return;
    }
    const staticList = routes.get('/mixtapes').map(decorateMixtape);
    requests.set(path, (requests.get(path) ?? 0) + 1);
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' })
      .end(JSON.stringify([...staticList, ...ownerMixtapes.publicDemoRows()]));
    return;
  }
  if (path.startsWith('/mixtapes') && (await ownerMixtapes.handleOwnerRoute(req, res, path, headers))) {
    return;
  }

  // Live smol-workflow routes POST /mint/status to POST /mint/:id → 400 (Report 34).
  if (req.method === 'POST' && path === '/mint/status') {
    requests.set('POST /mint/status', (requests.get('POST /mint/status') ?? 0) + 1);
    res.writeHead(400, { ...headers, 'Content-Type': 'text/plain' }).end('Missing signed XDR');
    return;
  }

  if (req.method === 'POST' && path.startsWith('/plays/')) {
    const musicId = decodeURIComponent(path.slice('/plays/'.length));
    playBeacons.push(musicId);
    res.writeHead(204, headers).end();
    return;
  }

  if (req.method === 'POST' && path === '/') {
    const raw = await readBody(req);
    lastCreateBody = raw ? JSON.parse(raw) : null;
    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' }).end('smol-generating');
    return;
  }

  if (req.method === 'POST' && path.startsWith('/retry/')) {
    const raw = await readBody(req);
    lastRetryBody = raw ? JSON.parse(raw) : null;
    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' }).end('smol-generating');
    return;
  }

  if (req.method === 'PUT' && /^\/[^/]+\/[^/]+$/.test(path)) {
    swapCalls.push(path);
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'PUT' && /^\/[^/]+$/.test(path) && !path.startsWith('/likes')) {
    publishCalls.push(path);
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'DELETE' && /^\/[^/]+$/.test(path)) {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'PUT' && path.startsWith('/likes/')) {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
    return;
  }

  requests.set(path, (requests.get(path) ?? 0) + 1);
  recordSsrCookie(path, req);
  if (path === '/created/pending' && req.method === 'GET') {
    const account = cookieSub(req);
    res.writeHead(account ? 200 : 401, { ...headers, 'Content-Type': 'application/json' })
      .end(JSON.stringify(account ? { pending: [] } : { message: 'User authentication required' }));
    return;
  }
  let data;
  if (path === '/created' && req.method === 'GET') {
    data = createdList(url, req);
  } else if (path === '/' && req.method === 'GET') {
    data = { ...list, smols: tracks.map(decorateSmol), users: [decorateArtist()] };
  } else if (path === '/liked' && req.method === 'GET') {
    data = { ...list, smols: tracks.slice(0, 3).map(decorateSmol), users: [decorateArtist()] };
  } else if (path === '/playlist/arcade' && req.method === 'GET') {
    data = { ...list, smols: tracks.map(decorateSmol), users: [decorateArtist()] };
  } else if (path === '/artists/fixture-artist/smols' && req.method === 'GET') {
    const currentArtist = decorateArtist();
    data = { ...list, smols: tracks.map(decorateSmol), users: [currentArtist], artist: currentArtist };
  } else if (path === '/artists/client-only-artist/smols' && req.method === 'GET') {
    // Dedicated sentinel for P1-12: simulate an SSR upstream failure so initialData is null and
    // ArtistPage must populate from SmolGrid's client-side fetch (parallel-safe, no mutable toggle).
    res.writeHead(503, { ...headers, 'Content-Type': 'text/plain' }).end('upstream unavailable');
    return;
  } else if (req.method === 'GET' && /^\/artists\/[^/]+\/smols$/.test(path)) {
    const artistAddr = decodeURIComponent(path.slice('/artists/'.length, -'/smols'.length));
    const resolved = resolveUsername(artistAddr);
    const profile = resolved ? { Address: artistAddr, Username: resolved } : null;
    data = {
      smols: [],
      artist: profile,
      users: profile ? [profile] : [],
      pagination: { hasMore: false, nextCursor: null },
    };
  } else if (path === '/mixtapes/fixture-mixtape' && req.method === 'GET') {
    data = { ...decorateMixtape(mixtape), Smols: Smols.map(decorateSmol) };
  } else if (path === '/search' && req.method === 'GET') {
    data = { results: tracks.slice(0, 4).map((t, i) => ({ ...decorateSmol(t), score: 1 - i * 0.1 })) };
  } else if (req.method === 'POST' && /^\/radio\/[^/]+(?:\/next)?$/.test(path)) {
    const isNext = path.endsWith('/next');
    const seedId = decodeURIComponent(
      isNext ? path.slice('/radio/'.length, -'/next'.length) : path.slice('/radio/'.length)
    );
    const playable = tracks.filter((t) => t.Song_1 && t.Id !== seedId).map(decorateSmol);
    const seedRow = tracks.find((t) => t.Id === seedId) ?? tracks[0];
    if (isNext) {
      data = {
        seed: decorateSmol(seedRow),
        tracks: playable.slice(3, 6),
        cursor: null,
        source: 'vector',
        exhausted: true,
      };
    } else {
      data = {
        seed: decorateSmol(seedRow),
        tracks: playable.slice(0, 3),
        cursor: 'fixture-radio-cursor-1',
        source: 'vector',
        exhausted: false,
      };
    }
  } else if (req.method === 'GET' && /^\/search\/[^/]+\/similar$/.test(path) && routes.has(path)) {
    const base = routes.get(path);
    data = { results: base.results.map(decorateSmol) };
  } else if (path === '/first-smol' && req.method === 'GET') {
    const base = routes.get(path);
    data = { ...base, d1: decorateSmol(base.d1) };
  } else {
    data = routes.get(path);
  }
  res.writeHead(data === undefined ? 404 : 200, { ...headers, 'Content-Type': 'application/json' })
    .end(JSON.stringify(data ?? {}));
}).listen(Number(process.env.FIXTURE_API_PORT ?? 4329), '127.0.0.1');
