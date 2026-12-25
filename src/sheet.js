import { exportWav } from './audio.js';
import { button, setButtonStatus } from './dom.js';
import {
    PLAYBACK_RATES,
    STYLE_PRESETS,
    buildCacheKey,
    cleanText,
    normalizePlaybackRate,
    resolveModel,
} from './lib.js';

export function createSheet({ state, audio, onError, onSettingsChange }) {
    const overlay = document.createElement('div');
    overlay.id = 'aur_sheet';
    overlay.hidden = true;
    const frame = document.createElement('section');
    frame.className = 'aur-sheet-frame';
    frame.setAttribute('role', 'dialog');
    frame.setAttribute('aria-modal', 'true');
    frame.setAttribute('aria-label', 'ตัวเลือกเสียง Auralis');
    const closeButton = button('', 'fa-xmark', 'aur-close');
    closeButton.setAttribute('aria-label', 'ปิด');
    const content = document.createElement('div');
    frame.append(closeButton, content);
    overlay.append(frame);
    document.body.append(overlay);

    let openedAt;
    let trigger;
    let exportRequest;

    function close() {
        if (overlay.hidden) return;
        overlay.hidden = true;
        exportRequest?.abort();
        trigger?.focus({ preventScroll: true });
        trigger = undefined;
        onEvent('close');
    }

    function open(clip, source) {
        exportRequest?.abort();
        openedAt = Date.now();
        trigger = source;
        overlay.hidden = false;
        onEvent('open');
        try {
            render(clip);
        } catch (error) {
            content.textContent = 'เปิดตัวเลือกเสียงไม่ได้ · ลองใหม่';
            onError('เปิดตัวเลือกเสียงไม่ได้', error);
        }
        closeButton.focus({ preventScroll: true });
    }

    function render(clip) {
        const preview = document.createElement('p');
        preview.className = 'aur-preview';
        preview.textContent = clip.text;
        const current = document.createElement('p');
        const voices = document.createElement('div');
        voices.className = 'aur-voice-list';
        const status = document.createElement('p');
        status.className = 'aur-status';
        status.setAttribute('role', 'status');

        let voice = clip.voice;
        let prepared;
        let styleTouched = false;
        const voiceButtons = new Map();

        const styleGroup = document.createElement('div');
        styleGroup.className = 'aur-sheet-group';
        const styleLabel = document.createElement('label');
        styleLabel.className = 'aur-sheet-label';
        styleLabel.textContent = 'Style เฉพาะคลิปนี้';
        const styleInput = document.createElement('input');
        styleInput.type = 'text';
        styleInput.className = 'text_pole aur-style-input';
        styleInput.value = voice.style ?? '';
        styleInput.placeholder = 'เช่น กระซิบ, นุ่มนวล, ตื่นเต้น';
        styleLabel.append(styleInput);

        const styleChips = document.createElement('div');
        styleChips.className = 'aur-chip-row';
        const presetButtons = [];

        function syncStyleChips() {
            const currentStyle = styleInput.value.trim();
            for (const { preset, control } of presetButtons) {
                const active = currentStyle === preset;
                control.dataset.aurActive = String(active);
                control.setAttribute('aria-pressed', String(active));
            }
        }

        function invalidatePrepared() {
            exportRequest?.abort();
            download.disabled = false;
            prepared = undefined;
            status.textContent = '';
        }

        for (const preset of STYLE_PRESETS) {
            const chip = button(preset, null, 'menu_button aur-chip');
            chip.addEventListener('click', () => {
                styleTouched = true;
                styleInput.value = styleInput.value.trim() === preset ? '' : preset;
                invalidatePrepared();
                syncStyleChips();
            });
            presetButtons.push({ preset, control: chip });
            styleChips.append(chip);
        }
        styleInput.addEventListener('input', () => {
            styleTouched = true;
            invalidatePrepared();
            syncStyleChips();
        });
        syncStyleChips();
        styleGroup.append(styleLabel, styleChips);

        const speedGroup = document.createElement('div');
        speedGroup.className = 'aur-sheet-group';
        const speedLabel = document.createElement('div');
        speedLabel.className = 'aur-sheet-label';
        speedLabel.textContent = 'ความเร็วเสียง';
        const speedRow = document.createElement('div');
        speedRow.className = 'aur-chip-row';
        const speedButtons = [];

        function syncSpeedButtons() {
            const activeRate = normalizePlaybackRate(state.settings().playbackRate);
            for (const { rate, control } of speedButtons) {
                const active = rate === activeRate;
                control.dataset.aurActive = String(active);
                control.setAttribute('aria-pressed', String(active));
            }
        }

        for (const rate of PLAYBACK_RATES) {
            const label = rate === 1 ? '1.0x' : rate + 'x';
            const chip = button(label, null, 'menu_button aur-chip');
            chip.addEventListener('click', () => {
                const data = state.settings();
                data.playbackRate = rate;
                state.save();
                audio.setPlaybackRate(rate);
                syncSpeedButtons();
                onSettingsChange?.();
            });
            speedButtons.push({ rate, control: chip });
            speedRow.append(chip);
        }
        syncSpeedButtons();
        speedGroup.append(speedLabel, speedRow);

        const activeVoice = () => ({ ...voice, style: styleInput.value.trim() });

        function markVoice() {
            current.textContent = 'เสียงที่ใช้ · ' + voice.label;
            for (const [choice, control] of voiceButtons) {
                control.dataset.aurSelected = String(choice === voice);
            }
        }

        for (const choice of state.settings().voices) {
            const control = button(choice.label, 'fa-volume-high', 'menu_button aur-voice-option');
            voiceButtons.set(choice, control);
            control.addEventListener('click', () => {
                const changed = voice !== choice;
                voice = choice;
                if (changed && !styleTouched) {
                    styleInput.value = choice.style ?? '';
                    syncStyleChips();
                }
                if (changed) invalidatePrepared();
                else status.textContent = '';
                markVoice();
                audio.play({ ...clip, voice: activeVoice() }, {
                    target: control,
                    setStatus: value => setButtonStatus(control, value),
                    onError: error => { status.textContent = error.message; },
                });
            });
            voices.append(control);
        }
        markVoice();

        const previewPlay = button('ทดสอบ', 'fa-volume-high', 'menu_button aur-voice-option');
        previewPlay.addEventListener('click', () => {
            status.textContent = '';
            audio.play({ ...clip, voice: activeVoice() }, {
                target: previewPlay,
                setStatus: value => setButtonStatus(previewPlay, value),
                onError: error => { status.textContent = error.message; },
            });
        });

        const download = button('ส่งออก (.wav)', 'fa-download', 'menu_button aur-primary');
        download.addEventListener('click', async () => {
            const selected = { ...clip, voice: activeVoice() };
            const request = new AbortController();
            exportRequest = request;
            download.disabled = true;
            status.textContent = '';
            try {
                const initial = state.settings();
                const apiKey = initial.apiKey;
                const model = resolveModel(initial);
                const key = model
                    ? buildCacheKey(model, selected.voice.voiceId, selected.voice.style, cleanText(selected.text))
                    : '';
                if (!model || prepared?.key !== key) prepared = undefined;
                let blob = prepared?.blob ?? audio.cachedBlob(selected);
                if (!blob) {
                    if (model) status.textContent = 'กำลังเตรียมไฟล์เสียง...';
                    blob = await audio.getBlob(selected, request.signal);
                }
                if (request.signal.aborted) return;
                const latest = state.settings();
                const currentModel = resolveModel(latest);
                if (currentModel !== model) {
                    status.textContent = currentModel
                        ? 'เปลี่ยนโมเดลแล้ว · แตะส่งออกอีกครั้ง'
                        : 'ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ';
                    return;
                }
                if (latest.apiKey !== apiKey) {
                    status.textContent = 'เปลี่ยน API Key แล้ว · แตะส่งออกอีกครั้ง';
                    return;
                }
                prepared = { key, blob };
                status.textContent = '';
                if (!await exportWav(prepared.blob, clip.speaker) && !request.signal.aborted) {
                    status.textContent = 'ไฟล์พร้อมแล้ว · แตะส่งออกอีกครั้งเพื่อเปิดเมนูแชร์';
                }
            } catch (error) {
                if (!request.signal.aborted) status.textContent = error.message;
            } finally {
                if (exportRequest === request) {
                    exportRequest = undefined;
                    download.disabled = false;
                }
            }
        });

        const footer = document.createElement('div');
        footer.className = 'aur-sheet-actions';
        footer.append(previewPlay, download);

        content.replaceChildren(preview, current, voices, styleGroup, speedGroup, footer, status);
    }

    closeButton.addEventListener('click', close);
    overlay.addEventListener('click', event => {
        if (event.target === overlay && Date.now() - openedAt > 450) close();
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || overlay.hidden) return;
        event.stopPropagation();
        event.preventDefault();
        close();
    }, true);

    let onEvent = () => {};
    return {
        open, close, overlay, frame,
        isOpen: () => !overlay.hidden,
        setEventHandler: handler => { onEvent = handler; },
    };
}
