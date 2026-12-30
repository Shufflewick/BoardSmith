// Holds each film's place on the page. Where this never runs, its story stands there in words.
document.documentElement.classList.add('motion');

addEventListener('DOMContentLoaded', () => {
  // Scripts added this way run in the order they are added, so the stage is always there for the films.
  const add = (name) => {
    const script = Object.assign(document.createElement('script'), { src: `/motion/${name}.js`, async: false });
    document.head.append(script);
    return script;
  };
  let staged = false;
  const near = new IntersectionObserver((entries) => {
    for (const { target: figure, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      near.unobserve(figure);
      if (!staged) add('stage');
      staged = true;
      const script = add(figure.dataset.film);
      script.onload = script.onerror = () => figure.classList.toggle('bsm-failed', !figure.film);
    }
  }, { rootMargin: '100% 0px' });
  for (const figure of document.querySelectorAll('.bsm')) near.observe(figure);
});
