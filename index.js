import { createDiagnostics } from './diagnostics.js';
import { installThemePalette } from './theme-palette.js';
import { createAudio } from './src/audio.js';
import { createChatControls, createMiniPlayer } from './src/dom.js';
import { NO_TEXT_AFTER_OOC_ERROR, NO_TEXT_ERROR, isNewerVersion, resolveModel } from './src/lib.js';
import { mountSettings } from './src/settings-ui.js';
import { createSheet } from './src/sheet.js';
import { createState } from './src/state.js';

const VERSION = '0.2.3';
const BASE_URL = new URL('.', import.meta.url);
const FILES = [
    'manifest.json',
    'index.js',
    'style.css',
    'theme-palette.js',
    'diagnostics.js',
    'src/api.js',
    'src/audio.js',
    'src/dom.js',
    'src/lib.js',
    'src/settings-ui.js',
    'src/sheet.js',
    'src/state.js',
];
const NO_VOICE = 'ยังไม่มีเสียงในคลัง · เพิ่มเสียงในหน้าตั้งค่า Auralis';

function init() {
    const getContext = () => globalThis.SillyTavern.getContext();
    const context = getContext();
    const state = createState(getContext);
    const audio = createAudio(state.settings);
    const toast = message => globalThis.toastr?.error(message, 'Auralis');

    let remoteVersion = '';
    let versionCheckedAt = 0;
    let versionToastShown = false;
    let settings;

    const miniPlayer = createMiniPlayer({ state, audio });
    const sheet = createSheet({
        state,
        audio,
        miniPlayer,
        onError: (where, error) => diagnostics.reportError(where, error),
        onSettingsChange: () => settings?.refreshControls(),
    });
    const diagnostics = createDiagnostics({
        name: 'Auralis',
        version: VERSION,
        baseUrl: BASE_URL,
        open: () => sheet.open({
            speaker: 'Narrator',
            text: 'ข้อความตัวอย่างสำหรับวินิจฉัย',
            voice: state.settings().voices[0] ?? { label: 'Charon', voiceId: 'Charon', style: '' },
        }),
        close: sheet.close,
        isOpen: sheet.isOpen,
        overlay: () => sheet.overlay,
        frame: () => sheet.frame,
        state: () => {
            const current = state.settings();
            return [
                'active=' + !!state.bot()?.enabled,
                'apiKeySet=' + !!current.apiKey,
                'model=' + (resolveModel(current) || 'unset'),
                'rate=' + current.playbackRate,
                'queue=' + (audio.isQueueActive() ? 'active' : 'idle'),
                'voices=' + current.voices.length,
                'cache=' + current.cacheAudio,
                'stripOoc=' + current.stripOocBlocks,
                'quote=' + current.showQuoteButtons,
                'narration=' + current.showNarrationButtons,
                'selection=' + current.showSelectionPopup,
            ].join(' ');
        },
    });
    sheet.setEventHandler(event => {
        if (event === 'open') diagnostics.noteOpen();
        else diagnostics.noteClose();
    });
    try {
        installThemePalette({ prefix: 'aur' });
    } catch (error) {
        diagnostics.reportError('โหลดสีธีมไม่ได้', error);
    }

    async function reloadLatest() {
        try {
            globalThis.toastr?.info('กำลังดึงไฟล์ใหม่…', 'Auralis', { timeOut: 2000 });
            await Promise.all(FILES.map(file => fetch(new URL(file, BASE_URL), { cache: 'reload' }).catch(() => null)));
        } finally {
            globalThis.location.reload();
        }
    }

    async function checkRemoteVersion(force = false) {
        if (!force && Date.now() - versionCheckedAt < 10 * 60_000) return remoteVersion;
        versionCheckedAt = Date.now();
        try {
            const response = await fetch(new URL('manifest.json', BASE_URL), { cache: 'no-store' });
            remoteVersion = response.ok ? String((await response.json())?.version ?? '').trim() : '';
        } catch {
            remoteVersion = '';
        }
        const stale = Boolean(remoteVersion && isNewerVersion(remoteVersion, VERSION));
        settings?.setVersionStatus(remoteVersion, stale);
        if (stale && !versionToastShown) {
            versionToastShown = true;
            const safeRemote = remoteVersion.replace(/[<>&"]/g, '');
            globalThis.toastr?.info(
                `ติดตั้ง v${safeRemote} ไว้แล้ว แต่หน้านี้ยังรัน v${VERSION} อยู่<br>แตะที่นี่เพื่อโหลดเวอร์ชันใหม่`,
                'Auralis',
                {
                    timeOut: 0,
                    extendedTimeOut: 0,
                    closeButton: true,
                    escapeHtml: false,
                    onclick: reloadLatest,
                },
            );
        }
        return remoteVersion;
    }

    async function checkVersionManual() {
        const remote = await checkRemoteVersion(true);
        if (!remote) globalThis.toastr?.warning('อ่านเวอร์ชันบนเซิร์ฟเวอร์ไม่ได้', 'Auralis');
        else if (!isNewerVersion(remote, VERSION)) {
            globalThis.toastr?.success(`v${VERSION} เป็นเวอร์ชันล่าสุดที่ติดตั้งไว้แล้ว`, 'Auralis');
        }
        return remote;
    }

    try {
        const controls = createChatControls({
            state,
            getContext,
            play(clip, target, setStatus) {
                if (!clip.voice) {
                    toast(NO_VOICE);
                    return;
                }
                if (!clip.text) {
                    toast(clip.emptyAfterOoc ? NO_TEXT_AFTER_OOC_ERROR : NO_TEXT_ERROR);
                    return;
                }
                miniPlayer.hide();
                audio.play(clip, {
                    target,
                    setStatus,
                    onStart: session => miniPlayer.show(session),
                    onProgress: progress => miniPlayer.setProgress(progress),
                    onEnd: info => miniPlayer.onQueueEnd(info),
                    onError: error => diagnostics.reportError('เล่นเสียงไม่ได้', error),
                });
            },
            playMessage(message, target, setStatus) {
                if (!message?.segments?.length) {
                    toast(message?.emptyAfterOoc ? NO_TEXT_AFTER_OOC_ERROR : NO_TEXT_ERROR);
                    return;
                }
                if (!message.segments.every(segment => segment.voice)) {
                    toast(NO_VOICE);
                    return;
                }
                audio.playQueue(message.segments, {
                    target,
                    speaker: message.speaker,
                    setStatus,
                    onStart: session => miniPlayer.show(session),
                    onProgress: progress => miniPlayer.setProgress(progress),
                    onEnd: info => miniPlayer.onQueueEnd(info),
                    onError: error => diagnostics.reportError('เล่นเสียงทั้งข้อความไม่ได้', error),
                });
            },
            open(clip, target) {
                if (!clip.voice) toast(NO_VOICE);
                else if (!clip.text) toast(clip.emptyAfterOoc ? NO_TEXT_AFTER_OOC_ERROR : NO_TEXT_ERROR);
                else sheet.open(clip, target);
            },
        });

        const wand = document.createElement('div');
        wand.id = 'aur_wand';
        wand.className = 'list-group-item flex-container flexGap5';
        wand.setAttribute('role', 'button');
        wand.tabIndex = 0;
        const wandIcon = document.createElement('i');
        wandIcon.className = 'fa-solid fa-volume-high';
        wandIcon.setAttribute('aria-hidden', 'true');
        const wandLabel = document.createElement('span');
        wand.append(wandIcon, wandLabel);
        wand.addEventListener('click', () => setEnabled(!state.bot()?.enabled));
        wand.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (!event.repeat) wand.click();
        });
        const menu = document.querySelector('#extensionsMenu');
        menu?.append(wand);

        function update() {
            const enabled = !!state.bot()?.enabled;
            wandLabel.textContent = enabled ? 'Auralis: ปิด' : 'Auralis: เปิด';
            document.body.classList.toggle('aur-disabled', !enabled);
            if (!enabled) {
                audio.stop();
                miniPlayer.hide();
                sheet.close();
            }
            controls.refresh();
        }

        const host = document.querySelector('#extensions_settings2') ?? document.querySelector('#extensions_settings');
        settings = host && mountSettings({
            host,
            state,
            audio,
            diagnostics,
            version: VERSION,
            update,
            setEnabled,
            checkVersion: checkVersionManual,
            reloadLatest,
        });

        function setEnabled(enabled) {
            const key = state.currentBot();
            if (!key) {
                toast('เปิดแชทเพื่อเปิดใช้งาน Auralis');
                return '';
            }
            state.updateBot(key, bot => { bot.enabled = enabled; });
            update();
            settings?.refreshBot();
            return enabled ? 'เปิด Auralis แล้ว' : 'ปิด Auralis แล้ว';
        }

        const eventTypes = context.eventTypes ?? context.event_types ?? {};
        for (const name of ['CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_UPDATED']) {
            if (eventTypes[name]) context.eventSource?.on(eventTypes[name], mesId => controls.refresh(mesId));
        }
        if (eventTypes.CHAT_CHANGED) {
            context.eventSource?.on(eventTypes.CHAT_CHANGED, () => {
                audio.stop();
                miniPlayer.hide();
                sheet.close();
                controls.hideSelection();
                update();
                settings?.refreshBot();
            });
        }

        const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = context;
        if (SlashCommandParser?.addCommandObject && SlashCommand?.fromProps) {
            SlashCommandParser.addCommandObject(SlashCommand.fromProps({
                name: 'auralis',
                unnamedArgumentList: SlashCommandArgument?.fromProps && ARGUMENT_TYPE?.STRING ? [
                    SlashCommandArgument.fromProps({
                        description: 'คำสั่ง Auralis',
                        typeList: [ARGUMENT_TYPE.STRING],
                        isRequired: false,
                        enumList: ['toggle', 'on', 'off', 'debug'],
                    }),
                ] : [],
                helpString: 'เปิด ปิด หรือวินิจฉัย Auralis ด้วย toggle, on, off หรือ debug',
                async callback(_args, value) {
                    switch (String(value ?? '').trim().toLowerCase()) {
                        case 'debug': return diagnostics.run();
                        case 'on': return setEnabled(true);
                        case 'off': return setEnabled(false);
                        case '':
                        case 'toggle': return setEnabled(!state.bot()?.enabled);
                        default: return 'ใช้ /auralis toggle, on, off หรือ debug';
                    }
                },
            }));
        }

        globalThis.Auralis = {
            version: VERSION,
            setEnabled,
            isEnabled: () => !!state.bot()?.enabled,
            checkVersion: () => checkRemoteVersion(true),
            reload: reloadLatest,
            debug: diagnostics.run,
        };
        update();
        checkRemoteVersion(true);
    } catch (error) {
        diagnostics.reportError('เริ่มต้น Auralis ไม่ได้', error);
    }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
