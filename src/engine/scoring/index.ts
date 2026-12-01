/**
 * Scoring system exports
 *
 * Plain-data scoring tracks for dice and roll-and-write games.
 */

export {
  monotonicTrack,
  counterTrack,
  canAddToTrack,
  addToTrack,
  incrementCounter,
  isTrackComplete,
  trackPoints,
} from './track.js';

export type {
  TrackEntry,
  TrackConfig,
  MonotonicTrackConfig,
  CounterTrackConfig,
  TrackState,
  MonotonicTrackState,
  CounterTrackState,
} from './track.js';
