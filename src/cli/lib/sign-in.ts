// `boardsmith login`: OAuth's loopback redirect for a program on the same computer (RFC 8252) with PKCE (RFC 7636).
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { redeemSignInCode, type SignedIn } from './publish-api.js';

export const SIGN_IN_MINUTES = 10;

// The platform shows it on the page the person approves, and takes only a host name's characters.
function deviceName(): string {
  return hostname().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[._-]+/, '').slice(0, 63) || 'computer';
}

function showPage(response: ServerResponse, status: number, title: string, text: string): void {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    Connection: 'close',
  });
  response.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>BoardSmith</title></head>
<body style="font: 1.125rem/1.5 system-ui, sans-serif; max-width: 34rem; margin: 15vh auto; padding: 0 1.5rem"><h1>${title}</h1><p>${text}</p></body>
</html>
`);
}

interface Callback {
  redirectUri: string;
  code: Promise<string>;
  stop(): void;
}

async function listenForCode(state: string): Promise<Callback> {
  let settle!: { resolve: (code: string) => void; reject: (error: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  const server = createServer((request, response) => {
    const [path, query] = (request.url ?? '').split('?', 2);
    if (request.method !== 'GET' || path !== '/callback') return void response.writeHead(404).end();
    const answer = new URLSearchParams(query);
    // Waits on, so a page that guesses the port can neither end this sign-in nor hand it a code.
    if (answer.get('state') !== state) return showPage(response, 400, 'This is not the sign-in your terminal is waiting for', 'Go back to your terminal and use the address it shows.');
    const given = answer.get('code');
    const refusal = answer.get('error');
    // On close, so the browser has its page before the listener goes.
    if (given) {
      response.once('close', () => settle.resolve(given));
      showPage(response, 200, 'Go back to your terminal', 'Signing in finishes there. You can close this page.');
    } else {
      const why = refusal === 'access_denied' ? 'The sign-in was cancelled in the browser' : `The sign-in page sent no code (${JSON.stringify(refusal)})`;
      response.once('close', () => settle.reject(new Error(`${why}, so no key was saved.`)));
      showPage(response, 200, 'You are not signed in', 'Nothing was saved. Go back to your terminal to see why. You can close this page.');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const timer = setTimeout(
    () => settle.reject(new Error(`Nobody approved the sign-in within ${SIGN_IN_MINUTES} minutes, so no key was saved.`)),
    SIGN_IN_MINUTES * 60_000,
  );
  return {
    redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`,
    code,
    stop() {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    },
  };
}

export async function signIn(platformUrl: string, openPage: (address: string) => Promise<void>): Promise<SignedIn> {
  const codeVerifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const { redirectUri, code, stop } = await listenForCode(state);
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: 'boardsmith',
    redirect_uri: redirectUri,
    code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    code_challenge_method: 'S256',
    state,
    device_name: deviceName(),
  });
  let given: string;
  try {
    [given] = await Promise.all([code, openPage(`${platformUrl}/cli-sign-in?${query}`)]);
  } finally {
    stop();
  }
  return redeemSignInCode(platformUrl, { code: given, codeVerifier, redirectUri });
}
