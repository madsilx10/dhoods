const axios = require('axios');

let bearerCache = null;
async function getBearer() {
  if (bearerCache) return bearerCache;

  const browserHeaders = {
    'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };

  const home = await axios.get('https://x.com/', { headers: browserHeaders });
  const srcMatch = home.data.match(/https:\/\/abs\.twimg\.com\/responsive-web\/[^"'\s]*main\.[a-f0-9]+\.js/);
  if (!srcMatch) throw new Error('Gagal nemu src main.js di homepage x.com');

  const js = await axios.get(srcMatch[0], { headers: browserHeaders });
  const bearerMatch = js.data.match(/AAAAAAAAAAAAAAAAAAAAA[a-zA-Z0-9%]{60,}/);
  if (!bearerMatch) throw new Error('Gagal nemu bearer token di main.js');

  bearerCache = bearerMatch[0];
  return bearerCache;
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
  const bearer = await getBearer();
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
    Authorization: `Bearer ${bearer}`,
    Cookie: cookie,
    'X-Csrf-Token': account.ct0,
    'Content-Type': 'application/x-www-form-urlencoded',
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

module.exports = { connectX, startXLogin, loadAccounts };

if (require.main === module) {
  (async () => {
    const accounts = loadAccounts('./akun.txt');
    console.log(`Total akun: ${accounts.length}`);

    for (const account of accounts) {
      try {
        const params = await startXLogin('https://darkhoodsnft.xyz');
        const result = await connectX(account, params);
        console.log(account.authToken.slice(0, 8), '-> OK:', result);
      } catch (e) {
        console.log(account.authToken.slice(0, 8), '-> GAGAL:', e.response?.status, e.response?.data || e.message);
      }
    }
  })();
}

