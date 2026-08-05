const axios = require('axios');

// Bearer token publik x.com web client (di-hardcode dulu buat debug 401)
const BEARER = 'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs=1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

async function testSession(account) {
  const cookie = `auth_token=${account.authToken}; ct0=${account.ct0}`;
  const res = await axios.get('https://x.com/i/api/1.1/account/verify_credentials.json', {
    headers: {
      Authorization: `Bearer ${BEARER}`,
      Cookie: cookie,
      'X-Csrf-Token': account.ct0,
      'X-Twitter-Active-User': 'yes',
      'X-Twitter-Auth-Type': 'OAuth2Session',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
    },
    validateStatus: () => true,
  });
  console.log('Test session:', res.status, res.data.screen_name || res.data);
}

/**
 * Step 0: hit /api/auth/x/login, tangkep Set-Cookie (state+verifier) & parse redirect_uri buat dapet params PKCE
 */
async function startXLogin(baseUrl) {
  const res = await axios.get(`${baseUrl}/api/auth/x/login`, {
    maxRedirects: 0,
    validateStatus: s => s < 400,
  });

  const setCookies = res.headers['set-cookie'] || [];
  const state = setCookies.find(c => c.startsWith('x_oauth_state=')).split(';')[0].split('=')[1];
  const codeVerifier = setCookies.find(c => c.startsWith('x_oauth_verifier=')).split(';')[0].split('=')[1];

  const loc = new URL(res.headers.location); // ke x.com/i/oauth2/authorize?...
  return {
    clientId: loc.searchParams.get('client_id'),
    redirectUri: loc.searchParams.get('redirect_uri'),
    scope: loc.searchParams.get('scope'),
    state, // pakai yg dari cookie (harus sama persis sama query, buat validasi)
    codeChallenge: loc.searchParams.get('code_challenge'),
    codeVerifier,
  };
}

/**
 * account = { authToken, ct0 }  <- cookie auth_token & ct0 dari session X yg udah login
 * params  = { clientId, redirectUri, scope, state, codeChallenge, codeVerifier } <- hasil dari startXLogin()
 */
async function connectX(account, params) {
  const cookie = `auth_token=${account.authToken}; ct0=${account.ct0}`;

  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: params.scope,
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  }).toString();

  const authPath = '/i/api/2/oauth2/authorize';
  const headers = {
    Authorization: `Bearer ${BEARER}`,
    Cookie: cookie,
    'Content-Type': 'application/x-www-form-urlencoded',
    'X-Csrf-Token': account.ct0,
    'X-Twitter-Active-User': 'yes',
    'X-Twitter-Auth-Type': 'OAuth2Session',
    'X-Twitter-Client-Language': 'id',
    'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
    Referer: 'https://x.com/i/oauth2/authorize',
  };

  // Step 1: GET authorize -> dapet "code" (challenge code, bukan final code)
  const step1 = await axios.get(`https://x.com${authPath}?${query}`, { headers });
  const authCode = step1.data.auth_code || step1.data.code;
  if (!authCode) throw new Error('Gagal ambil auth_code, cek response: ' + JSON.stringify(step1.data));

  // Step 2: POST approval -> dapet final "code" buat callback
  const step2 = await axios.post(
    `https://x.com${authPath}`,
    new URLSearchParams({ approval: 'true', code: authCode }).toString(),
    { headers }
  );
  const finalCode = step2.data.redirect_uri
    ? new URL(step2.data.redirect_uri).searchParams.get('code')
    : step2.data.code;

  // Step 3: hit callback platform (darkhoodsnft) buat exchange code
  const callbackUrl = `${params.redirectUri.replace('/api/auth/x/callback', '')}/api/auth/x/callback?state=${params.state}&code=${finalCode}`;
  const step3 = await axios.get(callbackUrl, {
    headers: { Cookie: `x_oauth_state=${params.state}; x_oauth_verifier=${params.codeVerifier}` },
    maxRedirects: 0,
    validateStatus: s => s < 400,
  });

  return step3.headers.location; // harusnya berisi /join?step=connect-x&xHandle=...
}

/**
 * Baca akun.txt format:
 * auth_token
 * ct0
 * <baris kosong>
 * auth_token
 * ct0
 */
function loadAccounts(filePath) {
  const fs = require('fs');
  const raw = fs.readFileSync(filePath, 'utf-8');
  const blocks = raw.split(/\r?\n\r?\n/).map(b => b.trim()).filter(Boolean);

  return blocks.map(block => {
    const [authToken, ct0] = block.split(/\r?\n/).map(l => l.trim());
    return { authToken, ct0 };
  });
}

/**
 * Baca wallet.txt, 1 wallet per baris, urut sejajar sama akun.txt
 */
function loadWallets(filePath) {
  const fs = require('fs');
  const raw = fs.readFileSync(filePath, 'utf-8');
  return raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}

/**
 * Generate quoteLink kayak https://x.com/{xHandle}/status/{19 digit random}?s=20
 */
function buildQuoteLink(xHandle) {
  let id = String(Math.floor(Math.random() * 9) + 1); // digit pertama 1-9
  for (let i = 0; i < 18; i++) id += Math.floor(Math.random() * 10);
  return `https://x.com/${xHandle}/status/${id}?s=20`;
}

/**
 * Submit task join (wallet + quote tweet) ke darkhoodsnft
 */
async function joinTask(baseUrl, wallet, xHandle) {
  const res = await axios.post(
    `${baseUrl}/api/join`,
    {
      wallet,
      xUsername: xHandle,
      quoteLink: buildQuoteLink(xHandle),
    },
    {
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Referer: `${baseUrl}/join`,
      },
    }
  );
  return res.data;
}

module.exports = { connectX, startXLogin, loadAccounts, loadWallets, joinTask, buildQuoteLink, testSession };

function ask(question) {
  const readline = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => readline.question(question, ans => { readline.close(); resolve(ans.trim()); }));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomDelay(minSec, maxSec) {
  return Math.floor(Math.random() * (maxSec - minSec + 1) + minSec) * 1000;
}

async function processOne(baseUrl, account, wallet, idx) {
  const tag = account.authToken.slice(0, 8);
  try {
    const params = await startXLogin(baseUrl);
    const location = await connectX(account, params);
    const xHandle = new URL(location, baseUrl).searchParams.get('xHandle');

    const result = await joinTask(baseUrl, wallet, xHandle);
    console.log(`[${idx}] ${tag} (@${xHandle}) -> OK:`, result);
  } catch (e) {
    console.log(`[${idx}] ${tag} -> GAGAL:`, e.response?.status, e.response?.data || e.message);
  }
}

if (require.main === module) {
  (async () => {
    const baseUrl = 'https://darkhoodsnft.xyz';
    const accounts = loadAccounts('./akun.txt');
    const wallets = loadWallets('./wallet.txt');
    console.log(`Total akun: ${accounts.length}, total wallet: ${wallets.length}`);

    console.log('\nPilih mode:\n1. Satu akun\n2. Semua akun\n3. Dari akun ke-X sampai akhir\n');
    const mode = await ask('Pilih (1/2/3): ');

    let start = 0;
    let end = accounts.length - 1;

    if (mode === '1') {
      const idx = parseInt(await ask(`Nomor akun (1-${accounts.length}): `), 10) - 1;
      start = end = idx;
    } else if (mode === '3') {
      const idx = parseInt(await ask(`Mulai dari akun ke berapa (1-${accounts.length}): `), 10) - 1;
      start = idx;
    }
    // mode '2' atau default: start=0, end=accounts.length-1 (semua akun)

    for (let i = start; i <= end; i++) {
      if (!accounts[i] || !wallets[i]) {
        console.log(`[${i + 1}] SKIP: akun/wallet index ${i + 1} gak ada`);
        continue;
      }
      await processOne(baseUrl, accounts[i], wallets[i], i + 1);

      if (i < end) {
        const delay = randomDelay(5, 10);
        console.log(`  ...jeda ${delay / 1000}s`);
        await sleep(delay);
      }
    }
  })();
}

