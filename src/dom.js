import { exportWav } from './audio.js';
import {
    cleanText,
    collectMessageSegments,
    extractMessageSegments,
    extractQuotePreceding,
    extractQuoteSpeaker,
    extractQuoteText,
    extractRangeText,
    resolveModel,
    resolveSpeaker,
    stitchWavBuffers,
} from './lib.js';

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
    const icon = status === 'idle' ? (control.dataset.aurIdleIcon || ICONS.idle) : ICONS[status];
    control.querySelector('i').className = 'fa-solid ' + icon;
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

function readable(node, { stripOoc = false } = {}) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll(EXCLUDED).forEach(element => element.remove());
    clone.querySelectorAll('br').forEach(element => element.replaceWith(' '));
    return cleanText(clone.textContent, { stripOoc });
}

export function createMiniPlayer({ state, audio }) {
    const bar = document.createElement('aside');
    bar.id = 'aur_player';
    bar.className = 'aur-player';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'ตัวเล่นข้อความ Auralis');
    bar.hidden = true;

    const meta = document.createElement('div');
    meta.className = 'aur-player-meta';
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-volume-high aur-player-icon';
    icon.setAttribute('aria-hidden', 'true');
    const speakerEl = document.createElement('span');
    speakerEl.className = 'aur-player-speaker';
    const progressEl = document.createElement('span');
    progressEl.className = 'aur-player-progress';
    meta.append(icon, speakerEl, progressEl);

    const skipBtn = button('ข้าม', 'fa-forward-step', 'menu_button aur-player-skip');
    const stopBtn = button('หยุด', 'fa-stop', 'menu_button aur-player-stop');
    const exportBtn = button('ส่งออก (.wav)', 'fa-download', 'menu_button aur-primary aur-player-export');

    const actions = document.createElement('div');
    actions.className = 'aur-player-actions';
    actions.append(skipBtn, stopBtn, exportBtn);

    const status = document.createElement('p');
    status.className = 'aur-status';
    status.setAttribute('role', 'status');

    bar.append(meta, actions, status);
    document.body.append(bar);

    let session;
    let exportRequest;
    let prepared;
    let awaitingShare = false;
    let finished = false;
    let positionFrame;
    let sendFormObserver;
    let observedSendForm = null;

    function disconnectSendFormObserver() {
        sendFormObserver?.disconnect();
        observedSendForm = null;
    }

    function observeSendForm(sendForm) {
        if (bar.hidden) {
            disconnectSendFormObserver();
            return;
        }
        const target = sendForm ?? null;
        if (target === observedSendForm) return;
        disconnectSendFormObserver();
        if (!target || typeof globalThis.ResizeObserver !== 'function') return;
        sendFormObserver ??= new globalThis.ResizeObserver(() => schedulePosition());
        sendFormObserver.observe(target);
        observedSendForm = target;
    }

    function position() {
        positionFrame = undefined;
        if (bar.hidden) return;
        const sendForm = document.querySelector?.('#send_form');
        observeSendForm(sendForm);
        const rect = sendForm?.getBoundingClientRect?.();
        const viewportHeight = globalThis.window?.visualViewport?.height ?? globalThis.window?.innerHeight ?? 0;
        let bottomOffset = 8;
        if (rect && rect.height > 0 && viewportHeight > 0 && rect.top < viewportHeight && rect.bottom > 0) {
            const aboveForm = Math.round(viewportHeight - rect.top + 8);
            if (aboveForm > 8 && aboveForm < viewportHeight - 80) bottomOffset = aboveForm;
        }
        bar.style.bottom = `max(${bottomOffset}px, env(safe-area-inset-bottom))`;
    }

    function schedulePosition() {
        if (bar.hidden || positionFrame !== undefined) return;
        const raf = globalThis.window?.requestAnimationFrame;
        if (typeof raf === 'function') {
            let ran = false;
            const id = raf(() => {
                ran = true;
                position();
            });
            if (!ran) positionFrame = id;
        } else {
            position();
        }
    }

    function sessionExportKey(currentSession, model, apiKey) {
        return JSON.stringify([
            model,
            apiKey,
            currentSession.segments.map(segment => [
                segment.voice?.voiceId ?? '',
                segment.voice?.style ?? '',
                cleanText(segment.text),
            ]),
        ]);
    }

    function hide() {
        exportRequest?.abort();
        exportRequest = undefined;
        session = undefined;
        prepared = undefined;
        awaitingShare = false;
        finished = false;
        exportBtn.disabled = false;
        status.textContent = '';
        bar.hidden = true;
        if (positionFrame !== undefined) {
            globalThis.window?.cancelAnimationFrame?.(positionFrame);
            positionFrame = undefined;
        }
        disconnectSendFormObserver();
    }

    function setProgress({ index = 0, total = 0, speaker = '', status: stateName = 'playing' }) {
        speakerEl.textContent = speaker || session?.speaker || 'Narrator';
        progressEl.textContent = total > 0 ? (index + 1) + '/' + total : '';
        icon.className = 'fa-solid aur-player-icon ' + (stateName === 'loading' ? 'fa-spinner fa-spin' : 'fa-volume-high');
        skipBtn.disabled = finished || index >= total - 1;
    }

    function show(nextSession) {
        exportRequest?.abort();
        exportRequest = undefined;
        session = nextSession;
        prepared = undefined;
        awaitingShare = false;
        finished = false;
        exportBtn.disabled = false;
        status.textContent = '';
        bar.hidden = false;
        setProgress({
            index: 0,
            total: nextSession.segments.length,
            speaker: nextSession.segments[0]?.speaker || nextSession.speaker,
            status: 'loading',
        });
        schedulePosition();
    }

    function onQueueEnd({ reason } = {}) {
        if (reason === 'ended' && (exportRequest || awaitingShare)) {
            finished = true;
            skipBtn.disabled = true;
            icon.className = 'fa-solid aur-player-icon fa-check';
            return;
        }
        hide();
    }

    skipBtn.addEventListener('click', () => {
        if (!finished) audio.skipNext();
    });

    stopBtn.addEventListener('click', () => {
        audio.stop();
        hide();
    });

    exportBtn.addEventListener('click', async () => {
        if (!session) return;
        const activeSession = session;
        const request = new AbortController();
        exportRequest = request;
        exportBtn.disabled = true;
        status.textContent = '';

        const initial = state.settings();
        const apiKey = initial.apiKey;
        const model = resolveModel(initial);
        const connectionUnchanged = () => {
            const latest = state.settings();
            const currentModel = resolveModel(latest);
            if (currentModel !== model) {
                status.textContent = currentModel
                    ? 'เปลี่ยนโมเดลแล้ว · แตะส่งออกอีกครั้ง'
                    : 'ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ';
                return false;
            }
            if (latest.apiKey !== apiKey) {
                status.textContent = 'เปลี่ยน API Key แล้ว · แตะส่งออกอีกครั้ง';
                return false;
            }
            return true;
        };

        try {
            if (!model) throw new Error('ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ');
            const key = sessionExportKey(activeSession, model, apiKey);
            if (prepared?.key !== key) prepared = undefined;

            if (!prepared) {
                const { blobs } = await audio.getQueueBlobs(activeSession.segments, {
                    signal: request.signal,
                    onProgress({ index, total }) {
                        if (!request.signal.aborted) {
                            status.textContent = 'กำลังเตรียมไฟล์เสียง (' + (index + 1) + '/' + total + ')...';
                        }
                    },
                });
                if (request.signal.aborted || session !== activeSession) return;
                if (!connectionUnchanged()) return;
                const buffers = await Promise.all(blobs.map(blob => blob.arrayBuffer()));
                if (request.signal.aborted || session !== activeSession) return;
                if (!connectionUnchanged()) return;
                const stitched = stitchWavBuffers(buffers, 180);
                prepared = { key, blob: stitched };
            }

            if (!connectionUnchanged()) return;
            status.textContent = '';
            const shared = await exportWav(prepared.blob, activeSession.speaker || 'message');
            if (request.signal.aborted || session !== activeSession) return;
            if (!shared) {
                awaitingShare = true;
                status.textContent = 'ไฟล์พร้อมแล้ว · แตะส่งออกอีกครั้งเพื่อเปิดเมนูแชร์';
            } else {
                awaitingShare = false;
                if (finished) hide();
            }
        } catch (error) {
            if (request.signal.aborted || session !== activeSession) return;
            if (error?.name === 'AbortError') {
                if (connectionUnchanged()) status.textContent = '';
                return;
            }
            status.textContent = error.message;
        } finally {
            if (exportRequest === request) {
                exportRequest = undefined;
                exportBtn.disabled = false;
            }
        }
    });

    bar.addEventListener('touchstart', () => {}, { passive: true });
    globalThis.window?.addEventListener?.('resize', schedulePosition);
    globalThis.window?.visualViewport?.addEventListener?.('resize', schedulePosition);
    globalThis.window?.visualViewport?.addEventListener?.('scroll', schedulePosition);

    return {
        element: bar,
        show,
        hide,
        setProgress,
        onQueueEnd,
        isVisible: () => !bar.hidden,
    };
}

export function createChatControls({ state, getContext, play, playMessage, open }) {
    const controls = new WeakMap();
    const inlineControls = new WeakMap();
    const popup = button('อ่าน', ICONS.idle, 'aur-btn aur-selection');
    popup.hidden = true;
    document.body.append(popup);
    let selectionClip;
    let selectionRange;
    let selectionPressed = false;
    let positionFrame;
    const popupBusy = () => ['loading', 'playing'].includes(popup.dataset.aurStatus);

    function clip(rawText, speakerInput) {
        const bot = state.bot();
        if (!bot?.enabled || !rawText) return null;
        const stripOoc = !!state.settings().stripOocBlocks;
        const raw = cleanText(rawText, { stripOoc: false });
        if (!raw) return null;
        const text = stripOoc ? cleanText(raw, { stripOoc: true }) : raw;
        const resolved = resolveSpeaker({ ...speakerInput, bot, voices: state.settings().voices });
        if (!text) return { text: '', emptyAfterOoc: true, ...resolved };
        return { text, ...resolved };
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
        const bot = state.bot();
        if (!bot?.enabled) return null;
        const message = quote.closest('.mes');
        const mesText = quote.closest('.mes_text');
        const id = message?.getAttribute('mesid');
        const stripOoc = !!state.settings().stripOocBlocks;
        const raw = extractQuoteText(quote, mesText, { stripOoc: false });
        if (!raw) return null;
        const text = stripOoc ? extractQuoteText(quote, mesText, { stripOoc: true }) : raw;
        const resolved = resolveSpeaker({
            explicit: extractQuoteSpeaker(quote, mesText),
            preceding: extractQuotePreceding(quote, mesText, { stripOoc }),
            author: id != null ? getContext().chat?.[id]?.name ?? message.getAttribute('ch_name') : undefined,
            bot,
            voices: state.settings().voices,
        });
        return text ? { text, ...resolved } : { text: '', emptyAfterOoc: true, ...resolved };
    }

    function injectInlineButtons(mesText, settings) {
        // Segment the original DOM before inserting buttons or splitting text nodes.
        const segments = mesText.closest(EXCLUDED) ? [] : collectMessageSegments(mesText, { stripOoc: !!settings.stripOocBlocks });
        const stale = new Set(mesText.querySelectorAll('.aur-btn-quote, .aur-btn-narr'));
        segments.forEach(({ kind, text, anchorNode, trailingSpaceNodes = [] }, index) => {
            const quote = kind === 'quote';
            if (quote ? !settings.showQuoteButtons : !settings.showNarrationButtons || !anchorNode.parentElement?.closest('p')) {
                return;
            }

            let entry = inlineControls.get(anchorNode);
            if (!entry) {
                const control = button('', ICONS.idle, 'aur-btn aur-btn-' + kind);
                entry = { control, text };
                inlineControls.set(anchorNode, entry);
                control.setAttribute('aria-label', quote ? 'อ่านบทพูด' : 'อ่านบรรยาย');
                setButtonStatus(control, 'idle');
                connect(control, () => quote ? quoteClip(anchorNode) : clip(entry.text, { narration: true }));
            }
            entry.text = text;
            const { control } = entry;
            control.dataset.aurSegmentId = String(index);
            stale.delete(control);

            if (anchorNode.nextSibling !== control) anchorNode.after(control);

            // Leave spaces already outside the anchor in place.
            let insertAfter = control;
            for (const node of trailingSpaceNodes) {
                if (node !== anchorNode && !anchorNode.contains?.(node)) continue;
                const offset = node.textContent.trimEnd().length;
                const space = offset ? node.splitText(offset) : node;
                insertAfter.after(space);
                insertAfter = space;
            }
        });
        for (const control of stale) control.remove();
    }

    function injectMessageButton(message) {
        const extraButtons = message.querySelector('.extraMesButtons');
        const mesText = message.querySelector('.mes_text');
        const existing = controls.get(message);
        if (!extraButtons || !mesText) {
            existing?.remove();
            controls.delete(message);
            return;
        }
        const control = existing ?? button('', 'fa-headphones', 'mes_button aur-btn aur-btn-mes');
        if (!existing) {
            controls.set(message, control);
            control.dataset.aurIdleIcon = 'fa-headphones';
            control.setAttribute('aria-label', 'ฟังทั้งข้อความ');
            control.title = 'ฟังทั้งข้อความ';
            setButtonStatus(control, 'idle');
            control.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                const bot = state.bot();
                if (!bot?.enabled) return;
                const id = message.getAttribute('mesid');
                const author = id != null
                    ? getContext().chat?.[id]?.name ?? message.getAttribute('ch_name')
                    : message.getAttribute('ch_name');
                const mesEl = message.querySelector('.mes_text');
                const stripOoc = !!state.settings().stripOocBlocks;
                const segments = extractMessageSegments(mesEl, {
                    author,
                    bot,
                    voices: state.settings().voices,
                    stripOoc,
                });
                const emptyAfterOoc = stripOoc
                    && !segments.length
                    && collectMessageSegments(mesEl, { stripOoc: false }).length > 0;
                playMessage?.(
                    { segments, speaker: author || 'message', mesId: id, emptyAfterOoc },
                    control,
                    status => setButtonStatus(control, status),
                );
            });
        }
        if (control.parentElement !== extraButtons) extraButtons.append(control);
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
        const messages = scoped ? [root] : Array.from(root.querySelectorAll('.mes'));
        for (const message of messages) {
            injectMessageButton(message);
            const mesText = message.querySelector('.mes_text');
            if (mesText) injectInlineButtons(mesText, settings);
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

    function selectionRangeClip(message, range) {
        const bot = state.bot();
        if (!bot?.enabled) return null;
        const stripOoc = !!state.settings().stripOocBlocks;
        const hasOffsets = typeof range.startOffset === 'number' && typeof range.endOffset === 'number';
        const raw = hasOffsets
            ? extractRangeText(message, range, { stripOoc: false })
            : readable(range.cloneContents(), { stripOoc: false });
        if (!raw) return null;
        const text = stripOoc
            ? (hasOffsets ? extractRangeText(message, range, { stripOoc: true }) : cleanText(raw, { stripOoc: true }))
            : raw;
        const resolved = resolveSpeaker({ narration: true, bot, voices: state.settings().voices });
        return text ? { text, ...resolved } : { text: '', emptyAfterOoc: true, ...resolved };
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
        selectionClip = selectionRangeClip(message, range);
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
