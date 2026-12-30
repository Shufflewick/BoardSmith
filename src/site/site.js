for (const button of document.querySelectorAll('[data-copy]')) {
  const label = button.textContent;
  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.getElementById(button.dataset.copy).textContent);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select it to copy';
    }
    setTimeout(() => (button.textContent = label), 2000);
  });
}

// The menu is open beside the page on a wide screen, and folded above it on a narrow one.
const menu = document.querySelector('.menu');
if (menu) {
  const wide = matchMedia('(min-width: 60rem)');
  const fit = () => (menu.open = wide.matches);
  wide.addEventListener('change', fit);
  fit();
}
