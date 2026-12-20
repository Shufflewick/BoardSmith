// No declare module '*.vue' here: this ambient file leaks into every game, erasing prop checks and pinning games to our vue.

declare module '*.mp3' {
  const src: string;
  export default src;
}

declare module '*.wav' {
  const src: string;
  export default src;
}

declare module '*.ogg' {
  const src: string;
  export default src;
}
