import { createDiagnostics } from './diagnostics.js';
import { installThemePalette } from './theme-palette.js';
import { createAudio } from './src/audio.js';
import { createChatControls } from './src/dom.js';
import { mountSettings } from './src/settings-ui.js';
import { createSheet } from './src/sheet.js';
import { createState } from './src/state.js';

const VERSION = '0.1.1';
const BASE_URL = new URL('.', import.meta.url);
const NO_VOICE = 'ยังไม่มีเสียงในคลัง · เพิ่มเสียงในหน้าตั้งค่า Auralis';

function init() {
    const getContext = () => globalThis.SillyTavern.getContext();
    const context = getContext();
    const state = createState(getContext);
    const audio = createAudio(state.settings);
    const toast = message => globalThis.toastr?.error(message, 'Auralis');

    const sheet = createSheet({ state, audio, onError: (where, error) => diagnostics.reportError(where, error) });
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
            const settings = state.settings();
            return [
                'active=' + !!state.bot()?.enabled,
                'apiKeySet=' + !!settings.apiKey,
                'voices=' + settings.voices.length,
                'cache=' + settings.cacheAudio,
                'quote=' + settings.showQuoteButtons,
                'narration=' + settings.showNarrationButtons,
                'selection=' + settings.showSelectionPopup,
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

    try {
        const controls = createChatControls({
            state,
            getContext,
            play(clip, target, setStatus) {
                if (!clip.voice) {
                    toast(NO_VOICE);
                    return;
                }
                audio.play(clip, {
                    target,
                    setStatus,
                    onError: error => diagnostics.reportError('เล่นเสียงไม่ได้', error),
                });
            },
            open(clip, target) {
                if (clip.voice) sheet.open(clip, target);
                else toast(NO_VOICE);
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
                sheet.close();
            }
            controls.refresh();
        }

        const host = document.querySelector('#extensions_settings2') ?? document.querySelector('#extensions_settings');
        const settings = host && mountSettings({ host, state, audio, diagnostics, version: VERSION, update, setEnabled });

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
        for (const name of ['CHARACTER_MESSAGE_RENDERED', 'MESSAGE_UPDATED']) {
            if (eventTypes[name]) context.eventSource?.on(eventTypes[name], mesId => controls.refresh(mesId));
        }
        if (eventTypes.CHAT_CHANGED) {
            context.eventSource?.on(eventTypes.CHAT_CHANGED, () => {
                audio.stop();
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
            debug: diagnostics.run,
        };
        update();
    } catch (error) {
        diagnostics.reportError('เริ่มต้น Auralis ไม่ได้', error);
    }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
