import { cleanText, resolveSpeaker } from './lib.js';

const ICONS = {
    idle: 'fa-volume-high',
    loading: 'fa-spinner fa-spin',
    playing: 'fa-stop',
    error: 'fa-triangle-exclamation',
};

export function button(label, icon, className = '') {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = className;
    if (icon) {
        const glyph = document.createElement('i');
        glyph.className = 'fa-solid ' + icon;
        glyph.setAttribute('aria-hidden', 'true');
        control.append(glyph);
    }
    if (label) control.append(document.createTextNode(label));
    return control;
}

export function setButtonStatus(control, status) {
    control.dataset.aurStatus = status;
    control.querySelector('i').className = 'fa-solid ' + ICONS[status];
    control.setAttribute('aria-busy', String(status === 'loading'));
    control.setAttribute('aria-pressed', String(status === 'playing'));
}

function bindPress(control, tap, longPress) {
    let timer;
    let start;
    let skipClick = false;
    const clear = () => clearTimeout(timer);
    control.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return;
        clear();
        skipClick = false;
        start = event;
        timer = setTimeout(() => {
            skipClick = true;
            longPress();
        }, 450);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
        control.addEventListener(type, clear);
    }
    control.addEventListener('pointermove', event => {
        if (start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 10) clear();
    });
    control.addEventListener('contextmenu', event => event.preventDefault());
    control.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (skipClick) {
            skipClick = false;
            return;
        }
        skipClick = false;
        tap();
    });
}

const EXCLUDED = '.aur-btn, [hidden], [aria-hidden="true"], script, style, hud, code, pre, think, details:not([open]), iframe, svg, table, template, noscript';

function readable(node, omitQuotes = false) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll(EXCLUDED + (omitQuotes ? ', q' : '')).forEach(element => element.remove());
    clone.querySelectorAll('br').forEach(element => element.replaceWith(' '));
    return cleanText(clone.textContent);
}

export function createChatControls({ state, getContext, play, open }) {
    const controls = new WeakMap();
    const popup = button('อ่าน', ICONS.idle, 'aur-btn aur-selection');
    popup.hidden = true;
    document.body.append(popup);
    let selectionClip;
    let selectionRange;
    let selectionPressed = false;
    let positionFrame;
    const popupBusy = () => ['loading', 'playing'].includes(popup.dataset.aurStatus);

    function clip(text, speakerInput) {
        const bot = state.bot();
        if (!bot?.enabled || !text) return null;
        return { text, ...resolveSpeaker({ ...speakerInput, bot, voices: state.settings().voices }) };
    }

    function connect(control, getClip) {
        const setStatus = status => {
            setButtonStatus(control, status);
            if (control === popup) updateSelection();
        };
        const handle = action => {
            const selected = getClip();
            if (selected) action(selected, control, setStatus);
        };
        bindPress(control, () => handle(play), () => {
            handle(open);
            if (control === popup) finishSelectionPress();
        });
    }

    function quoteClip(quote) {
        const message = quote.closest('.mes');
        const id = message?.getAttribute('mesid');
        const paragraph = quote.closest('p');
        let preceding;
        if (paragraph) {
            const range = document.createRange();
            range.selectNodeContents(paragraph);
            range.setEndBefore(quote);
            preceding = readable(range.cloneContents(), true);
        }
        return clip(readable(quote), {
            explicit: quote.closest('[data-speaker]')?.getAttribute('data-speaker'),
            preceding,
            author: id != null ? getContext().chat?.[id]?.name ?? message.getAttribute('ch_name') : undefined,
        });
    }

    function inject(target, kind, enabled) {
        const existing = controls.get(target);
        if (!enabled) {
            existing?.remove();
            controls.delete(target);
            return;
        }
        const quote = kind === 'quote';
        const control = existing ?? button('', ICONS.idle, 'aur-btn aur-btn-' + kind);
        if (!existing) {
            controls.set(target, control);
            control.setAttribute('aria-label', quote ? 'อ่านบทพูด' : 'อ่านบรรยาย');
            setButtonStatus(control, 'idle');
            connect(control, () => quote ? quoteClip(target) : clip(readable(target, true), { narration: true }));
        }
        if (quote && target.nextSibling !== control) target.after(control);
        if (!quote && target.lastChild !== control) target.append(control);
    }

    function refresh(mesId) {
        if (!state.bot()?.enabled) {
            hideSelection();
            return;
        }
        const scoped = typeof mesId === 'number' || (typeof mesId === 'string' && mesId !== '');
        const root = scoped ? document.querySelector('.mes[mesid="' + CSS.escape(String(mesId)) + '"]') : document;
        if (!root) return;
        const settings = state.settings();
        for (const quote of root.querySelectorAll('.mes_text q')) {
            inject(quote, 'quote', settings.showQuoteButtons && !quote.closest(EXCLUDED));
        }
        for (const paragraph of root.querySelectorAll('.mes_text p')) {
            const hasButton = controls.get(paragraph)?.parentElement === paragraph;
            const enabled = settings.showNarrationButtons && !paragraph.closest(EXCLUDED)
                && (hasButton || !!readable(paragraph, true));
            inject(paragraph, 'narr', enabled);
        }
        if (!scoped) updateSelection();
    }

    function hideSelection() {
        popup.hidden = true;
        selectionClip = selectionRange = undefined;
        selectionPressed = false;
    }

    function positionSelection() {
        positionFrame = undefined;
        if (!selectionRange) return;
        const rect = selectionRange.getBoundingClientRect();
        const viewport = window.visualViewport;
        const left = viewport?.offsetLeft ?? 0;
        const top = viewport?.offsetTop ?? 0;
        const right = left + (viewport?.width ?? window.innerWidth);
        const bottom = top + (viewport?.height ?? window.innerHeight);
        if (!selectionPressed && !popupBusy() && (rect.bottom < top || rect.top > bottom)) {
            popup.hidden = true;
            return;
        }
        popup.hidden = false;
        const width = popup.offsetWidth;
        const height = popup.offsetHeight;
        const below = rect.bottom + 8;
        const y = below + height <= bottom ? below : rect.top - height - 8;
        popup.style.left = Math.max(left + 8, Math.min(rect.left, right - width - 8)) + 'px';
        popup.style.top = Math.max(top + 8, Math.min(y, bottom - height)) + 'px';
    }

    function schedulePosition() {
        if (!selectionRange || positionFrame !== undefined) return;
        positionFrame = window.requestAnimationFrame(positionSelection);
    }

    function updateSelection() {
        if (!state.bot()?.enabled || !state.settings().showSelectionPopup) {
            hideSelection();
            return;
        }
        if (selectionPressed || popupBusy()) {
            schedulePosition();
            return;
        }
        const selection = window.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) {
            hideSelection();
            return;
        }
        const range = selection.getRangeAt(0);
        const container = node => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.mes_text');
        const message = container(range.startContainer);
        if (!message || message !== container(range.endContainer)) {
            hideSelection();
            return;
        }
        selectionClip = clip(readable(range.cloneContents()), { narration: true });
        if (!selectionClip) {
            hideSelection();
            return;
        }
        selectionRange = range.cloneRange();
        schedulePosition();
    }

    function finishSelectionPress() {
        if (!selectionPressed) return;
        selectionPressed = false;
        updateSelection();
    }

    popup.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return;
        selectionPressed = true;
        event.preventDefault();
    });
    function finishOutsidePopup(event) {
        if (event.isPrimary && !popup.contains(event.target)) finishSelectionPress();
    }

    window.addEventListener('pointerdown', finishOutsidePopup);
    window.addEventListener('pointerup', finishOutsidePopup);
    window.addEventListener('pointercancel', finishSelectionPress);
    connect(popup, () => selectionClip);
    popup.addEventListener('click', finishSelectionPress);
    document.addEventListener('selectionchange', updateSelection);
    window.addEventListener('scroll', schedulePosition, { capture: true, passive: true });
    window.visualViewport?.addEventListener('resize', schedulePosition);
    window.visualViewport?.addEventListener('scroll', schedulePosition);

    return { refresh, hideSelection };
}
