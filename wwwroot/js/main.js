/**
 * ---------------------------------------------
 * Initialize Plyr Video Player
 * ---------------------------------------------
 * - Targets element with ID #player
 * - Forces 16:9 aspect ratio
 * - Enables YouTube privacy-enhanced mode
 * - Disables related videos & info
 */
const playerEl = document.querySelector('#player:not([data-modern-video])');
const player = playerEl && typeof Plyr !== 'undefined' ? new Plyr('#player', {
    ratio: '16:9',
    youtube: {
        noCookie: true,
        rel: 0,
        showinfo: 0
    }
}) : null;


/**
 * ---------------------------------------------
 * Initialize Owl Carousel
 * ---------------------------------------------
 * - Enables RTL support
 * - Autoplay with pause on hover
 * - Responsive items & navigation
 */
$(function () {
    $('.owl-carousel').owlCarousel({
        loop: true,
        margin: 24,
        nav: true,
        rtl: true,
        responsiveClass: true,
        responsive: {
            0: {
                items: 1,
            },
            600: {
                items: 2,
            },
            1000: {
                items: 4,
            }
        }
    });
});


/**
 * ---------------------------------------------
 * Scroll Progress Bar (jQuery)
 * ---------------------------------------------
 * - Calculates scroll percentage
 * - Updates width of #scroll-progress element
 */
$(window).on("scroll", function () {
    const scrollTop = $(window).scrollTop();
    const docHeight = $(document).height() - $(window).height();
    const scrollPercent = (scrollTop / docHeight) * 100;

    $("#scroll-progress").css("width", scrollPercent + "%");
});


/**
 * ---------------------------------------------
 * Initialize Lenis Smooth Scroll (guarded)
 * ---------------------------------------------
 * - Smooth scrolling enabled when CDN loads
 * - Scroll disabled during preloader
 */
const lenis = typeof Lenis !== 'undefined' ? new Lenis({
    smooth: true,
    lerp: 0.08
}) : null;

if (lenis) {
    lenis.stop();
    function raf(time) {
        lenis.raf(time);
        requestAnimationFrame(raf);
    }
    requestAnimationFrame(raf);
}


/**
 * ---------------------------------------------
 * Global Preloader / Action Loader Controller
 * ---------------------------------------------
 * - Reuses existing .preloader + .loader animation
 * - Shows on form submit, slow fetch calls, and action/download links
 * - Always clears on load, pageshow (bfcache), fetch completion, or safety timeout
 */
const AppLoader = (function () {
    let activeFetchCount = 0;
    let fetchShowTimer = null;
    let safetyTimer = null;
    let loadHideTimer = null;
    let isShowing = false;

    function getOrCreatePreloader() {
        let el = document.querySelector('.preloader');
        if (!el && document.body) {
            el = document.createElement('div');
            el.className = 'preloader is-loaded';
            el.innerHTML = '<span>LOADING</span><span class="loader"></span>';
            document.body.appendChild(el);
        } else if (el && document.body && el.parentElement !== document.body) {
            document.body.appendChild(el);
        }
        return el;
    }

    function clearTimers() {
        if (fetchShowTimer) {
            clearTimeout(fetchShowTimer);
            fetchShowTimer = null;
        }
        if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
        }
        if (loadHideTimer) {
            clearTimeout(loadHideTimer);
            loadHideTimer = null;
        }
    }

    function show(opts) {
        const options = opts || {};
        const preloader = getOrCreatePreloader();
        if (!preloader) return;

        if (loadHideTimer) {
            clearTimeout(loadHideTimer);
            loadHideTimer = null;
        }
        isShowing = true;
        preloader.classList.remove('is-loaded');
        preloader.classList.add('is-action-loading');
        // Force synchronous style/paint commit so loader appears before navigation/POST starts
        void preloader.offsetHeight;
        if (lenis) lenis.stop();

        if (safetyTimer) clearTimeout(safetyTimer);
        const maxMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 25000;
        safetyTimer = setTimeout(() => {
            hide(true);
        }, maxMs);
    }

    function scheduleInitialHide() {
        if (isShowing) return;
        if (loadHideTimer) clearTimeout(loadHideTimer);
        loadHideTimer = setTimeout(() => {
            loadHideTimer = null;
            if (!isShowing) hide(true);
        }, 300);
    }

    function hide(force) {
        if (!force && activeFetchCount > 0) return;
        clearTimers();
        isShowing = false;
        const preloader = document.querySelector('.preloader');
        if (preloader) {
            preloader.classList.add('is-loaded');
            preloader.classList.remove('is-action-loading');
        }
        if (lenis) lenis.start();
    }

    function isDownloadHref(href) {
        if (!href) return false;
        return /(\/Pdf\b|\/ExportPdf\b|\/ExportExcel\b|\/Export\b|\/Template\b|\/Download\b|\.(pdf|xlsx|xls|csv|zip)(\?|$))/i.test(href);
    }

    function shouldIgnoreFetchUrl(rawUrl) {
        const url = String(rawUrl || '');
        return /\/Api\/Search\/Suggest|\/CheckConflicts|subject\.json/i.test(url);
    }

    function getMetaCsrfToken() {
        const el = document.querySelector('meta[name="csrf-token"]');
        return el ? (el.getAttribute('content') || '') : '';
    }

    function ensureFormCsrfInput(form) {
        if (!form || form.tagName !== 'FORM') return;
        const method = String(form.getAttribute('method') || 'get').toUpperCase();
        if (method === 'GET') return;
        const token = getMetaCsrfToken();
        if (!token) return;
        let input = form.querySelector('input[name="_csrf"]');
        if (!input) {
            input = document.createElement('input');
            input.type = 'hidden';
            input.name = '_csrf';
            form.prepend(input);
        }
        input.value = token;
    }

    function injectAllFormsCsrf() {
        document.querySelectorAll('form').forEach(ensureFormCsrfInput);
    }

    function installGlobalHooks() {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', injectAllFormsCsrf);
        } else {
            injectAllFormsCsrf();
        }

        // Inject CSRF token synchronously right before submit for any dynamically created form
        document.addEventListener('submit', function (e) {
            ensureFormCsrfInput(e.target);
        }, true);

        // 1. Form submissions (Login, Save, Publish, Upload, Import, Delete, Filter, etc.)
        // Bubble phase ensures inline/custom handlers calling e.preventDefault() run first,
        // then displays the loader synchronously before the browser starts the POST request.
        document.addEventListener('submit', function (e) {
            const form = e.target;
            if (!form || form.tagName !== 'FORM') return;
            if (e.defaultPrevented) return;
            if (form.hasAttribute('data-no-loader')) return;
            if ((form.getAttribute('target') || '').toLowerCase() === '_blank') return;
            if (typeof form.checkValidity === 'function' && !form.checkValidity()) return;

            const actionUrl = form.getAttribute('action') || '';
            const isDl = isDownloadHref(actionUrl);
            show({ timeoutMs: isDl ? 3500 : 25000 });
        }, false);

        // 2. Navigation / PDF / Export action links
        document.addEventListener('click', function (e) {
            if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            const link = e.target && e.target.closest ? e.target.closest('a[href]') : null;
            if (!link) return;
            if (link.hasAttribute('data-no-loader') || link.hasAttribute('data-bs-toggle')) return;
            if ((link.getAttribute('target') || '').toLowerCase() === '_blank') return;

            const rawHref = (link.getAttribute('href') || '').trim();
            if (!rawHref || rawHref.startsWith('#') || /^(javascript|mailto|tel):/i.test(rawHref)) return;

            let parsed;
            try {
                parsed = new URL(rawHref, window.location.href);
            } catch {
                return;
            }
            if (parsed.origin !== window.location.origin) return;
            if (
                parsed.pathname === window.location.pathname &&
                parsed.search === window.location.search &&
                parsed.hash
            ) {
                return;
            }

            const isDl = link.hasAttribute('download') || isDownloadHref(parsed.pathname + parsed.search);
            show({ timeoutMs: isDl ? 3500 : 20000 });
        });

        // 3. Async fetch() actions taking noticeable time (>180ms) + CSRF header injection
        if (typeof window.fetch === 'function' && !window.fetch.__appLoaderWrapped) {
            const nativeFetch = window.fetch.bind(window);
            const wrappedFetch = function (input, init) {
                const reqUrl = typeof input === 'string' ? input : (input && input.url ? input.url : '');
                let effectiveInit = init;
                try {
                    const reqMethod = String(
                        (init && init.method) || (input && typeof input !== 'string' && input.method) || 'GET'
                    ).toUpperCase();
                    const parsedUrl = new URL(reqUrl || window.location.href, window.location.href);
                    if (
                        parsedUrl.origin === window.location.origin &&
                        ['POST', 'PUT', 'PATCH', 'DELETE'].includes(reqMethod)
                    ) {
                        const csrfToken = getMetaCsrfToken();
                        if (csrfToken) {
                            const hdrs = new Headers((init && init.headers) || (input && typeof input !== 'string' ? input.headers : undefined));
                            if (!hdrs.has('X-CSRF-Token')) {
                                hdrs.set('X-CSRF-Token', csrfToken);
                            }
                            effectiveInit = Object.assign({}, init || {}, { headers: hdrs });
                        }
                    }
                } catch {
                    // ignore URL/header parse errors
                }

                let skip = shouldIgnoreFetchUrl(reqUrl);
                if (!skip && effectiveInit && effectiveInit.headers) {
                    try {
                        const h = new Headers(effectiveInit.headers);
                        if (h.get('X-No-Loader') === '1') skip = true;
                    } catch {
                        // ignore header parse errors
                    }
                }
                if (skip) return nativeFetch(input, effectiveInit);

                activeFetchCount++;
                if (!isShowing && !fetchShowTimer) {
                    fetchShowTimer = setTimeout(() => {
                        fetchShowTimer = null;
                        if (activeFetchCount > 0) show({ timeoutMs: 45000 });
                    }, 180);
                }

                const finish = () => {
                    activeFetchCount = Math.max(0, activeFetchCount - 1);
                    if (activeFetchCount === 0) {
                        if (fetchShowTimer) {
                            clearTimeout(fetchShowTimer);
                            fetchShowTimer = null;
                        }
                        if (isShowing) hide(true);
                    }
                };

                try {
                    return nativeFetch(input, effectiveInit).then(
                        (res) => { finish(); return res; },
                        (err) => { finish(); throw err; }
                    );
                } catch (err) {
                    finish();
                    throw err;
                }
            };
            wrappedFetch.__appLoaderWrapped = true;
            window.fetch = wrappedFetch;
        }
    }

    return { show, hide, scheduleInitialHide, installGlobalHooks };
})();

window.AppLoader = AppLoader;
AppLoader.installGlobalHooks();


/**
 * ---------------------------------------------
 * Preloader Fade Out on Page Load & bfcache Restore
 * ---------------------------------------------
 */
if (document.readyState === 'complete') {
    AppLoader.scheduleInitialHide();
} else {
    window.addEventListener('load', () => {
        AppLoader.scheduleInitialHide();
    });
}

window.addEventListener('pageshow', (e) => {
    if (e.persisted) AppLoader.hide(true);
});


$(window).scroll(function () {
    if ($(this).scrollTop() > 300) {
        $('#backToTop').fadeIn();
    } else {
        $('#backToTop').fadeOut();
    }
});

$('#backToTop').click(function () {
    $('html, body').animate({ scrollTop: 0 }, 600);
});