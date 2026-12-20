import {
  TABLE_PAGE_SOURCE,
  type SoloHostMessage,
  type SoloPageMessage,
  type TableHostMessage,
  type TableHostMessageOf,
  type TablePageMessage,
} from '../../ui/tableProtocol.js';
import { createElement, createSurfaceBridge } from '../browser-host/page-bridge.js';
import type { SoloWorkerCommand, SoloWorkerMessage } from './worker.js';

export interface SoloWorkerLike {
  postMessage(message: SoloWorkerCommand | TablePageMessage): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<SoloWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface SoloPageEnv {
  root: HTMLElement;
  window: Window;
  search: string;
  // The page that frames solo.html, or null when opened standalone.
  host: Window | null;
  createWorker(): SoloWorkerLike;
}

type InitExtras = Pick<TableHostMessageOf<'init'>, 'gameId' | 'firstTurnTip' | 'helpUrl' | 'helpAction'>;

type SoloRun = {
  worker: SoloWorkerLike;
  frame: HTMLIFrameElement;
  init?: TableHostMessageOf<'init'>;
  initExtras: InitExtras;
};

function readInitExtras(message: Record<string, unknown>): InitExtras {
  return {
    ...(typeof message.gameId === 'string' && { gameId: message.gameId }),
    ...(typeof message.firstTurnTip === 'string' && { firstTurnTip: message.firstTurnTip }),
    ...(typeof message.helpUrl === 'string' && { helpUrl: message.helpUrl }),
    ...(typeof message.helpAction === 'boolean' && { helpAction: message.helpAction }),
  };
}

// Hosts a browser-side solo run in a Web Worker + ./index.html iframe and speaks SoloHostMessage / SoloPageMessage to the host.
export function mountSoloPage(env: SoloPageEnv): void {
  const { root, window, host } = env;
  const document = root.ownerDocument;
  const rawSeed = new URLSearchParams(env.search).get('seed');
  const standaloneSeed = rawSeed === null || rawSeed === '' ? undefined : rawSeed;
  let run: SoloRun | null = null;

  const toHost = (message: SoloPageMessage | TablePageMessage) => host?.postMessage(message, '*');
  const bridge = createSurfaceBridge<Partial<SoloHostMessage | TableHostMessage> & Record<string, unknown>>({
    root,
    window,
    host,
    gameFrame: () => run?.frame ?? null,
    onGameMessage: fromGame,
    onHostMessage: fromHost,
    onLookChange: (look) => {
      if (run?.init !== undefined) bridge.toGame({ ...run.init, ...run.initExtras, ...look });
    },
  });

  function stopRun(): void {
    const active = run;
    if (active === null) return;
    run = null;
    active.worker.terminate();
  }

  function showError(message: string): void {
    stopRun();
    toHost({ source: TABLE_PAGE_SOURCE, type: 'solo_failed', message });
    const notice = createElement(document, 'p', message);
    notice.setAttribute('role', 'alert');
    const view = createElement(document, 'section');
    view.className = 'solo-view';
    view.append(notice);
    if (host === null) {
      const retry = createElement(document, 'button', 'Retry');
      retry.type = 'button';
      retry.className = 'solo-primary';
      retry.addEventListener('click', () => startRun(standaloneSeed === undefined ? {} : { seed: standaloneSeed }));
      view.append(retry);
    }
    root.replaceChildren(view);
  }

  function startRun(options: { seed?: unknown; snapshot?: unknown; initExtras?: InitExtras }): void {
    stopRun();
    const frame = createElement(document, 'iframe');
    frame.src = './index.html';
    frame.title = document.title;
    const current: SoloRun = {
      worker: env.createWorker(),
      frame,
      initExtras: options.initExtras ?? {},
    };
    run = current;
    listen(current);
    current.worker.postMessage({
      type: 'solo-start',
      ...(options.seed !== undefined && { seed: options.seed }),
      ...(options.snapshot !== undefined && { snapshot: options.snapshot }),
    });
    root.replaceChildren(frame);
  }

  function listen(current: SoloRun): void {
    current.worker.onmessage = ({ data }) => {
      if (run !== current) return;
      if (data.type === 'solo-failed') showError(data.message);
      else if (data.type === 'solo-started') toHost({ source: TABLE_PAGE_SOURCE, type: 'solo_started', seed: data.seed, restored: data.restored });
      else if (data.type === 'solo-snapshot') toHost({ source: TABLE_PAGE_SOURCE, type: 'solo_snapshot', seed: data.seed, actionCount: data.actionCount, snapshot: data.snapshot });
      else if (data.type === 'solo-ended') {
        toHost({
          source: TABLE_PAGE_SOURCE,
          type: 'solo_ended',
          seed: data.seed,
          winners: data.winners,
          isDraw: data.isDraw,
          places: data.places,
          ...(data.outcome !== undefined ? { outcome: data.outcome } : {}),
        });
      } else if (data.type === 'init') {
        current.init = data;
        bridge.toGame({ ...data, ...current.initExtras, ...bridge.look() });
      } else bridge.toGame(data);
    };
    current.worker.onerror = (event) => {
      if (run === current) showError(`The solo game stopped: ${event.message}`);
    };
  }

  function fromGame(message: TablePageMessage): void {
    const current = run!;
    current.worker.postMessage(message);
    if (message.type === 'game_ready') {
      bridge.greetGame();
      toHost({ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true, ...(message.hostBar === true && { hostBar: true }) });
    } else if (message.type === 'game_over_shown' || message.type === 'help_requested') {
      toHost(message);
    }
  }

  function fromHost(message: Partial<SoloHostMessage | TableHostMessage> & Record<string, unknown>): void {
    if (message.type === 'safe_area') bridge.takeInsets(message);
    else if (message.type === 'solo_theme') bridge.takeLook(message, 'solo_theme');
    else if (message.type === 'solo_start') {
      if (message.theme !== undefined || message.scheme !== undefined) bridge.takeLook(message, 'solo_start');
      startRun({ seed: message.seed, snapshot: message.snapshot, initExtras: readInitExtras(message) });
    }
  }

  if (host !== null) {
    toHost({ source: TABLE_PAGE_SOURCE, type: 'solo_ready' });
  } else {
    startRun(standaloneSeed === undefined ? {} : { seed: standaloneSeed });
  }
}
