import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-network.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  },
});

ruleTester.run('no-network', rule, {
  valid: [
    { code: `const state = game.all(Card).length;` },
    { code: `const card = deck.fetch();` },
    { code: `const card = this.deck.fetch(suit);` },
    { code: `const deck = game.draw();` },
    { code: `import { Buffer } from 'node:buffer';` },
    { code: `const label = 'https';` },
    { code: `const net = { players: 2 };` },
    { code: `function load(fetch) { return fetch('x'); }` },
    { code: `const WebSocket = Mock; new WebSocket();` },
    { code: `const mod = await import('./rules.js');` },
    { code: 'const mod = await import(`./rules.js`);' },
    { code: `let ws: WebSocket | null = null;` },
    { code: `interface Link { socket: WebSocket }` },
    { code: `type F = typeof fetch;` },
  ],
  invalid: [
    { code: `new globalThis.WebSocket('wss://x');`, errors: [{ messageId: 'noWebSocket' }] },
    { code: `globalThis['fetch']('/api');`, errors: [{ messageId: 'noFetch' }] },
    { code: `fetch.call(null, u);`, errors: [{ messageId: 'noFetch' }] },
    { code: `const f = fetch; f('/api');`, errors: [{ messageId: 'noFetch' }] },
    { code: `const mod = await import(name);`, errors: [{ messageId: 'noDynamicImport' }] },
    {
      code: `const res = fetch('https://example.com');`,
      errors: [{ messageId: 'noFetch' }],
    },
    {
      code: `const res = window.fetch('/api');`,
      errors: [{ messageId: 'noFetch' }],
    },
    {
      code: `const res = globalThis.fetch('/api');`,
      errors: [{ messageId: 'noFetch' }],
    },
    {
      code: `const res = self.fetch('/api');`,
      errors: [{ messageId: 'noFetch' }],
    },
    {
      code: `const res = global.fetch('/api');`,
      errors: [{ messageId: 'noFetch' }],
    },
    {
      code: `const xhr = new XMLHttpRequest();`,
      errors: [{ messageId: 'noXHR' }],
    },
    {
      code: `const socket = new WebSocket('wss://example.com');`,
      errors: [{ messageId: 'noWebSocket' }],
    },
    ...['http', 'https', 'net', 'dgram', 'http2', 'tls', 'dns'].flatMap((mod) => [
      {
        code: `import mod from '${mod}';`,
        errors: [{ messageId: 'noNetworkModule', data: { module: mod } }],
      },
      {
        code: `import mod from 'node:${mod}';`,
        errors: [{ messageId: 'noNetworkModule', data: { module: mod } }],
      },
    ]),
    {
      code: `const http = require('http');`,
      errors: [{ messageId: 'noNetworkModule' }],
    },
    {
      code: `const mod = await import('node:net');`,
      errors: [{ messageId: 'noNetworkModule' }],
    },
    {
      code: `
        import https from 'node:https';
        const a = fetch('/one');
        const b = new WebSocket('/two');
      `,
      errors: [
        { messageId: 'noNetworkModule' },
        { messageId: 'noFetch' },
        { messageId: 'noWebSocket' },
      ],
    },
  ],
});
