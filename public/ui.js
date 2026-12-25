(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  try {
    console.log('%cChecking that we tell the truth? Good.%c\nThe Network tab shows everything that leaves this page.\nThe source is at https://github.com/danielsebesta/encrypt', 'font-size:16px;font-weight:600', '');
  } catch (e) {}

  // iOS only shows :active on a page that listens for touches.
  document.addEventListener('touchstart', function () {}, { passive: true });

  function paintBrowserBar() {
    var colour = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (!colour) return;
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (meta) { meta.setAttribute('content', colour); });
  }
  paintBrowserBar();

  var mark = document.querySelector('.nav__mark');
  if (mark) {
    document.addEventListener('encrypt:sealed', function () {
      mark.classList.remove('nav__mark--sealed');
      void mark.offsetWidth;
      mark.classList.add('nav__mark--sealed');
    });
    mark.addEventListener('animationend', function () { mark.classList.remove('nav__mark--sealed'); });
  }

  var themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) {
    var syncTheme = function () {
      var label = themeBtn.getAttribute(document.documentElement.classList.contains('dark') ? 'data-label-light' : 'data-label-dark');
      if (!label) return;
      themeBtn.setAttribute('aria-label', label);
      themeBtn.setAttribute('title', label);
    };
    syncTheme();
    themeBtn.addEventListener('click', function () {
      var root = document.documentElement;
      root.classList.add('theme-instant');
      var isDark = root.classList.toggle('dark');
      syncTheme();
      root.style.colorScheme = isDark ? 'only dark' : 'only light';
      paintBrowserBar();
      try {
        localStorage.setItem('theme', isDark ? 'dark' : 'light');
      } catch (e) {}
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          root.classList.remove('theme-instant');
        });
      });
    });
  }

  var toggles = Array.prototype.slice.call(document.querySelectorAll('[data-menu-toggle]'));
  var hoverMenus = window.matchMedia('(hover: hover) and (min-width: 1024px)');

  function menuFor(btn) {
    return document.getElementById(btn.getAttribute('aria-controls'));
  }

  function menuItems(menu) {
    return menu ? Array.prototype.slice.call(menu.querySelectorAll('a, button')) : [];
  }

  function setMenu(btn, open) {
    var menu = menuFor(btn);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!menu) return;
    menu.classList.toggle('menu--open', open);
    if (!open && menu.contains(document.activeElement)) btn.focus();
  }

  function closeMenus(except) {
    toggles.forEach(function (btn) {
      if (btn !== except) setMenu(btn, false);
    });
  }

  toggles.forEach(function (btn) {
    var group = btn.parentElement;
    var menu = menuFor(btn);
    var leaveTimer = null;
    var enterAt = 0;
    btn.addEventListener('click', function (event) {
      var open = btn.getAttribute('aria-expanded') === 'true';
      var pointer = event.detail > 0 && hoverMenus.matches && Date.now() - enterAt < 600;
      clearTimeout(leaveTimer);
      closeMenus(btn);
      setMenu(btn, pointer ? true : !open);
    });
    group.addEventListener('mouseenter', function () {
      if (!hoverMenus.matches) return;
      enterAt = Date.now();
      clearTimeout(leaveTimer);
      closeMenus(btn);
      setMenu(btn, true);
    });
    group.addEventListener('mouseleave', function () {
      if (!hoverMenus.matches) return;
      leaveTimer = setTimeout(function () { setMenu(btn, false); }, 150);
    });
    group.addEventListener('focusin', function () {
      clearTimeout(leaveTimer);
    });
    group.addEventListener('focusout', function (event) {
      if (event.relatedTarget && group.contains(event.relatedTarget)) return;
      clearTimeout(leaveTimer);
      setMenu(btn, false);
    });
    btn.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      var items = menuItems(menu);
      if (btn.getAttribute('aria-expanded') !== 'true') {
        clearTimeout(leaveTimer);
        closeMenus(btn);
        setMenu(btn, true);
        if (menu) void menu.offsetHeight;
      }
      var item = event.key === 'ArrowDown' ? items[0] : items[items.length - 1];
      if (item) item.focus();
    });
    if (menu) {
      menu.addEventListener('keydown', function (event) {
        var items = menuItems(menu);
        var index = items.indexOf(document.activeElement);
        if (index === -1) return;
        var next = -1;
        if (event.key === 'ArrowDown') next = Math.min(index + 1, items.length - 1);
        else if (event.key === 'ArrowUp') next = Math.max(index - 1, 0);
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = items.length - 1;
        if (next === -1) return;
        event.preventDefault();
        items[next].focus();
      });
    }
  });

  var nav = document.getElementById('site-nav');
  var navToggle = document.getElementById('nav-toggle');
  var navLinks = document.getElementById('nav-links');

  function setNav(open) {
    if (!nav || !navToggle) return;
    nav.classList.toggle('nav--open', open);
    navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && navLinks) {
      void navLinks.offsetHeight;
      var first = navLinks.querySelector('a, button');
      if (first) first.focus();
    }
    if (!open) closeMenus();
  }

  if (navToggle) {
    navToggle.addEventListener('click', function () {
      setNav(!nav.classList.contains('nav--open'));
    });
  }

  document.addEventListener('click', function (event) {
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest('.nav__group')) closeMenus();
    if (nav && nav.classList.contains('nav--open') && !event.target.closest('#site-nav')) setNav(false);
  });

  document.addEventListener('focusin', function (event) {
    if (nav && nav.classList.contains('nav--open') && !nav.contains(event.target)) setNav(false);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    var openBtn = toggles.filter(function (btn) { return btn.getAttribute('aria-expanded') === 'true'; })[0];
    if (openBtn) {
      closeMenus();
      openBtn.focus();
      return;
    }
    if (nav && nav.classList.contains('nav--open')) {
      setNav(false);
      if (navToggle) navToggle.focus();
    }
  });

  window.matchMedia('(min-width: 1024px)').addEventListener('change', function (e) {
    if (e.matches) setNav(false);
  });
})();
