// Loaded before either page controller. Only initialize after session checks.
window.openPortal = function openPortal(email) {
  const byId = id => document.getElementById(id);
  const rail = byId('rail');
  const menu = byId('menu');
  const profile = byId('profile');
  const links = [...rail.querySelectorAll('a[href^="#"]')];
  const pages = [...document.querySelectorAll('[data-page]')];
  const parent = new Map([['invite', 'invitations'], ['register', 'applications'], ['connect', 'applications'], ['create', 'realms'], ['app-edit', 'applications']]);
  const narrow = matchMedia('(max-width: 1023px)');
  document.body.classList.add('portal');
  byId('topbar').hidden = false;
  byId('identity').textContent = email;
  function drawer(open) {
    rail.hidden = narrow.matches && !open;
    menu.setAttribute('aria-expanded', String(open));
  }
  function navigate() {
    const key = location.hash.slice(1).split('/')[0];
    const page = pages.find(item => item.dataset.page === key) ||
      pages.find(item => `#${  item.dataset.page}` === links[0].hash);
    for (const item of pages) item.hidden = item !== page;
    const active = parent.get(page.dataset.page) || page.dataset.page;
    for (const link of links) {
      if (link.hash === `#${  active === 'detail' ? (location.hash.split('/')[1] || 'dashboard') : active}`) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const heading = page.querySelector('h1') || byId('heading');
    if (byId('heading')) heading.textContent = rail.querySelector('[aria-current]').textContent;
    document.title = `${heading.textContent  } | Raymond Gray`;
    window.dispatchEvent(new CustomEvent('portal:navigate', { detail: location.hash.slice(1) }));
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    drawer(false);
    profile.open = false;
  }
  menu.addEventListener('click', () => {
    profile.open = false;
    drawer(rail.hidden);
    if (!rail.hidden) rail.querySelector('[aria-current]').focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (profile.open) {
      profile.open = false;
      profile.querySelector('summary').focus();
    } else if (narrow.matches && !rail.hidden) {
      drawer(false);
      menu.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!profile.contains(event.target)) profile.open = false;
    if (!menu.contains(event.target)) drawer(false);
  });
  narrow.addEventListener('change', () => drawer(false));
  window.addEventListener('hashchange', navigate);
  navigate();
};
