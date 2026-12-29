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

function readSaved(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // Storage can be blocked (private browsing, sandboxed frame), and then even `typeof localStorage` throws.
    return null;
  }
}

function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Blocked storage: the change still applies for this visit.
  }
}

/**
 * Audio service singleton for playing game notification sounds
 */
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

  /**
   * Set the turn sound. In a browser this creates the audio element now, ready
   * to play; outside one it only stores the URL. An empty URL turns the chime off.
   */
  init(options: AudioServiceOptions): void {
    if (options.turnSoundUrl === this.turnSoundUrl && this.audioElement) return;
    if (options.turnSoundUrl) this.setTurnSoundUrl(options.turnSoundUrl);
    else this.turnSoundUrl = options.turnSoundUrl;
  }

  /**
   * Set the turn sound URL (for lazy initialization)
   */
  setTurnSoundUrl(url: string): void {
    this.turnSoundUrl = url;
    if (typeof window !== 'undefined') {
      this.audioElement?.pause();
      this.audioElement = new Audio(url);
      this.audioElement.volume = this.volume;
    }
  }

  /**
   * Play the turn notification sound
   */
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

  /**
   * Enable or disable sound notifications
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    save('boardsmith-audio-enabled', String(enabled));
    this.notify();
  }

  /**
   * Check if sound is enabled
   */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Set volume level (0-1)
   */
  setVolume(volume: number): void {
    if (!this.applyVolume(volume)) return;
    save('boardsmith-audio-volume', String(this.volume));
    this.notify();
  }

  /**
   * Call `listener` after each `loadPreferences`, `setEnabled` or accepted `setVolume`, so a game
   * that synthesizes sound or shows its own control follows the shell's menu.
   * Returns the unsubscribe.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Get current volume level
   */
  getVolume(): number {
    return this.volume;
  }

  /**
   * Load preferences from localStorage
   */
  loadPreferences(): void {
    const enabled = readSaved('boardsmith-audio-enabled');
    if (enabled !== null) {
      this.enabled = enabled === 'true';
    }

    const volume = readSaved('boardsmith-audio-volume');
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
