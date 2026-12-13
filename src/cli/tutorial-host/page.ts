import { mountTutorialPage } from './course-page.js';

// The tutorial page stands where a host's page stands: it frames the game's own page and runs the rules in a worker on this origin.
mountTutorialPage({
  root: document.body,
  window,
  search: window.location.search,
  host: window.parent === window ? null : window.parent,
  createWorker: () => new Worker('./tutorial-worker.js'),
});
