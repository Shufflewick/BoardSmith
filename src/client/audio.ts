/**
 * Audio notification service for BoardSmith
 *
 * Provides system-wide sound notifications for game events like turn changes.
 */

export interface AudioServiceOptions {
  /** URL to the turn notification sound file */
  turnSoundUrl: string;
}

function reportRefusedChime(err: unknown): void {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'AbortError') return;
  if (name === 'NotAllowedError') {
    console.warn(
      'The browser blocked the turn chime because nobody has clicked or pressed a key in the game yet. ' +
        'Sounds play once you click or press a key in the game. A host page that frames the game from ' +
        'another origin should give its iframe allow="autoplay" so clicks on the host page count too.',
    );
    return;
  }
  console.warn('The turn chime could not play:', err);
}

class AudioService {
  private enabled: boolean = true;
  private volume: number = 0.5;
  private turnSoundUrl: string | null = null;
  private audioElement: HTMLAudioElement | null = null;
  private listeners = new Set<() => void>();

  // A bare clamp propagates NaN and HTMLAudioElement.volume throws on NaN, so a non-finite volume keeps the current setting.
  private applyVolume(volume: number): boolean {
    if (!Number.isFinite(volume)) return false;
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.audioElement) {
      this.audioElement.volume = this.volume;
    }
    return true;
  }

  init(options: AudioServiceOptions): void {
    if (options.turnSoundUrl === this.turnSoundUrl && this.audioElement) return;
    if (options.turnSoundUrl) this.setTurnSoundUrl(options.turnSoundUrl);
    else this.turnSoundUrl = options.turnSoundUrl;
  }

  setTurnSoundUrl(url: string): void {
    this.turnSoundUrl = url;
    if (typeof window !== 'undefined') {
      this.audioElement?.pause();
      this.audioElement = new Audio(url);
      this.audioElement.volume = this.volume;
    }
  }

  async playTurnSound(): Promise<void> {
    if (!this.enabled) return;
    if (!this.turnSoundUrl || !this.audioElement) return;

    try {
      this.audioElement.currentTime = 0;
      this.audioElement.volume = this.volume;
      await this.audioElement.play();
    } catch (err) {
      reportRefusedChime(err);
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('boardsmith-audio-enabled', String(enabled));
    }
    this.notify();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setVolume(volume: number): void {
    if (!this.applyVolume(volume)) return;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('boardsmith-audio-volume', String(this.volume));
    }
    this.notify();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getVolume(): number {
    return this.volume;
  }

  loadPreferences(): void {
    if (typeof localStorage === 'undefined') return;

    const enabled = localStorage.getItem('boardsmith-audio-enabled');
    if (enabled !== null) {
      this.enabled = enabled === 'true';
    }

    const volume = localStorage.getItem('boardsmith-audio-volume');
    if (volume !== null) {
      this.applyVolume(parseFloat(volume));
    }
    this.notify();
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }
}

export const audioService = new AudioService();

if (typeof window !== 'undefined') {
  audioService.loadPreferences();
}
