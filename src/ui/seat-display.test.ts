import { expect, it } from 'vitest';
import { namesBySeat } from './seat-display.js';

it.each([
  ['two who share a name', ['Sam', 'Ada', 'Sam'], ['Sam (seat 1)', 'Ada', 'Sam (seat 3)']],
  ['one called what the page calls its reader', ['Youssef', ' YOU '], ['Youssef', 'YOU (seat 2)']],
  ['one called what the page calls another', ['You (seat 2)', 'You'], ['You (seat 2) (seat 1)', 'You (seat 2)']],
  ['one called what the page calls a seat with no name', ['Seat 2'], ['Seat 2 (seat 1)']],
  ['names the page draws the same', ['Ann Lee', 'Ann  Lee', 'Jose\u0301', 'Jos\u00e9'], ['Ann Lee (seat 1)', 'Ann Lee (seat 2)', 'Jos\u00e9 (seat 3)', 'Jos\u00e9 (seat 4)']],
  ['none whose name already says its own seat', ['Seat 1', 'Sam (seat 2)', 'Seat 3 (bot)'], ['Seat 1', 'Sam (seat 2)', 'Seat 3 (bot)']],
])('tells apart by seat %s (#2271)', (_, given, shown) => {
  expect([...namesBySeat(given.map((name, index) => ({ seat: index + 1, name }))).values()]).toEqual(shown);
});
