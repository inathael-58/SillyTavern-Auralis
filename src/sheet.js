import { exportWav } from './audio.js';
import { button, setButtonStatus } from './dom.js';

export function createSheet({ state, audio, onError }) {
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
        const download = button('ส่งออก (.wav)', 'fa-download', 'menu_button aur-primary');
        let voice = clip.voice;
        let prepared;
        const markVoice = () => { current.textContent = 'เสียงที่ใช้ · ' + voice.label; };
        markVoice();

        for (const choice of state.settings().voices) {
            const control = button(choice.label, 'fa-volume-high', 'menu_button aur-voice-option');
            control.addEventListener('click', () => {
                exportRequest?.abort();
                download.disabled = false;
                status.textContent = '';
                if (voice !== choice) prepared = undefined;
                voice = choice;
                markVoice();
                audio.play({ ...clip, voice }, {
                    target: control,
                    setStatus: value => setButtonStatus(control, value),
                    onError: error => { status.textContent = error.message; },
                });
            });
            voices.append(control);
        }

        download.addEventListener('click', async () => {
            const selected = { ...clip, voice };
            const request = new AbortController();
            exportRequest = request;
            download.disabled = true;
            status.textContent = '';
            try {
                let blob = prepared ?? audio.cachedBlob(selected);
                if (!blob) {
                    status.textContent = 'กำลังเตรียมไฟล์เสียง...';
                    blob = await audio.getBlob(selected, request.signal);
                }
                if (request.signal.aborted) return;
                prepared = blob;
                status.textContent = '';
                if (!await exportWav(prepared, clip.speaker) && !request.signal.aborted) {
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

        content.replaceChildren(preview, current, voices, download, status);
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
