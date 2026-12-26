import { button } from './dom.js';
import { CUSTOM_MODEL_VALUE, PLAYBACK_RATES, TTS_MODELS, isGemini25Model, normalizePlaybackRate, resolveModel } from './lib.js';

function action(text, handler, icon) {
    const control = button(text, icon, 'menu_button');
    control.addEventListener('click', handler);
    return control;
}

function actions(...controls) {
    const group = document.createElement('div');
    group.className = 'aur-actions';
    group.append(...controls);
    return group;
}

function statusLine() {
    const status = document.createElement('div');
    status.className = 'aur-status';
    status.setAttribute('role', 'status');
    return status;
}

function row(text, control) {
    const label = document.createElement('label');
    label.className = 'aur-field';
    const caption = document.createElement('span');
    caption.textContent = text;
    label.append(caption, control);
    return label;
}

function field(value = '') {
    const input = document.createElement('input');
    input.className = 'text_pole';
    input.value = value;
    return input;
}

function voiceSelect(voices, value) {
    const select = document.createElement('select');
    select.className = 'text_pole';
    select.add(new Option('ค่าเริ่มต้น', ''));
    for (const voice of voices) {
        const chars = Array.from(voice.label);
        const label = chars.length > 20 ? chars.slice(0, 19).join('') + '…' : voice.label;
        select.add(new Option(label, voice.id));
    }
    select.value = voices.some(voice => voice.id === value) ? value : '';
    return select;
}

export function mountSettings({ host, state, audio, diagnostics, version, update, setEnabled, checkVersion, reloadLatest }) {
    const data = state.settings();
    const root = document.createElement('div');
    root.id = 'aur_settings';
    root.className = 'aur-settings inline-drawer';
    root.innerHTML = `
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Auralis <small class="aur-vertag"></small></b><i class="inline-drawer-icon fa-solid fa-circle-chevron-down down" aria-hidden="true"></i>
        </div>
        <div class="inline-drawer-content">
            <div class="aur-version-bar" data-aur="version"></div>
            <section class="aur-section"><h4>การเชื่อมต่อ</h4><div data-aur="connection"></div></section>
            <section class="aur-section"><h4>การทำงาน</h4><div data-aur="behavior"></div></section>
            <section class="aur-section"><h4>คลังเสียง</h4><div data-aur="library"></div></section>
            <section class="aur-section"><h4>เสียงของบอทนี้</h4><div data-aur="mapping"></div></section>
            <section class="aur-section"><h4>วินิจฉัย</h4><div data-aur="diagnostics"></div></section>
        </div>`;
    root.querySelector('.aur-vertag').textContent = 'v' + version;
    const part = name => root.querySelector('[data-aur="' + name + '"]');

    const versionBar = part('version');
    const checkBtn = action('เช็คเวอร์ชัน', async () => {
        checkBtn.disabled = true;
        try {
            await checkVersion?.();
        } finally {
            checkBtn.disabled = false;
        }
    }, 'fa-magnifying-glass');
    const reloadBtn = action('โหลดเวอร์ชันล่าสุด', () => reloadLatest?.(), 'fa-rotate');
    reloadBtn.title = 'ดึงไฟล์ของ Auralis จากเซิร์ฟเวอร์ใหม่ทั้งหมดแล้วโหลดหน้าใหม่';
    const verLine = document.createElement('div');
    verLine.className = 'aur-verline';
    const currentVer = document.createElement('b');
    currentVer.textContent = 'v' + version;
    const remoteSpan = document.createElement('span');
    verLine.append('ที่รันอยู่: ', currentVer, remoteSpan);
    versionBar.append(actions(checkBtn, reloadBtn), verLine);

    function setVersionStatus(remote, stale) {
        remoteSpan.replaceChildren();
        if (!remote) return;
        if (stale) {
            const ver = document.createElement('b');
            ver.textContent = 'v' + remote;
            const note = document.createElement('span');
            note.className = 'aur-stale';
            note.textContent = 'ยังไม่ได้โหลด · กด โหลดเวอร์ชันล่าสุด';
            remoteSpan.append(' · ติดตั้งไว้ ', ver, ' ', note);
        } else {
            remoteSpan.textContent = ' · เป็นเวอร์ชันล่าสุดที่ติดตั้งไว้แล้ว';
        }
    }

    const connection = part('connection');
    const key = field(data.apiKey);
    key.type = 'password';
    key.autocomplete = 'off';

    const modelSelect = document.createElement('select');
    modelSelect.className = 'text_pole';
    for (const option of TTS_MODELS) modelSelect.add(new Option(option.label, option.value));
    const isKnownModel = TTS_MODELS.some(option => option.value === data.model);
    if (!isKnownModel) {
        data.customModel = data.model;
        data.model = CUSTOM_MODEL_VALUE;
    }
    modelSelect.value = data.model;

    const customModelInput = field(data.customModel);
    customModelInput.placeholder = 'เช่น gemini-3.8-flash-tts';
    customModelInput.autocomplete = 'off';
    const customModelRow = row('ชื่อโมเดล', customModelInput);
    const modelHint = document.createElement('small');
    modelHint.className = 'aur-hint';

    function syncModelUi() {
        customModelRow.hidden = modelSelect.value !== CUSTOM_MODEL_VALUE;
        const effective = resolveModel(data);
        modelHint.textContent = isGemini25Model(effective)
            ? 'รุ่น 2.5 ใช้ได้เฉพาะชื่อเสียง preset ของ Gemini (ไม่รองรับ voice_...)'
            : '';
    }

    const connectionStatus = statusLine();
    const sample = { voiceId: 'Charon', style: '' };

    function test(voice, status, control) {
        audio.play({ text: 'สวัสดี', voice }, {
            target: control,
            setStatus(value) {
                if (value === 'loading') status.textContent = 'กำลังทดสอบเสียง';
                if (value === 'playing') status.textContent = 'ทดสอบสำเร็จ';
                if (value === 'idle' && status.textContent === 'กำลังทดสอบเสียง') {
                    status.textContent = 'หยุดทดสอบเสียงแล้ว';
                }
            },
            onError(error) { status.textContent = error.message; },
        });
    }

    key.addEventListener('input', () => {
        data.apiKey = key.value.trim();
        audio.stop();
        audio.clearCache();
        state.save();
        connectionStatus.textContent = '';
    });
    modelSelect.addEventListener('change', () => {
        data.model = modelSelect.value;
        audio.stop();
        state.save();
        syncModelUi();
        connectionStatus.textContent = '';
    });
    customModelInput.addEventListener('input', () => {
        data.customModel = customModelInput.value.trim();
        audio.stop();
        state.save();
        syncModelUi();
        connectionStatus.textContent = '';
    });
    syncModelUi();
    connection.append(
        row('API Key', key),
        row('โมเดลเสียง', modelSelect),
        customModelRow,
        modelHint,
        action('ทดสอบ', event => test(sample, connectionStatus, event.currentTarget)),
        connectionStatus,
    );

    const behavior = part('behavior');
    function checkbox(label, get, set) {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = get();
        input.addEventListener('change', () => set(input.checked));
        behavior.append(row(label, input));
        return input;
    }

    const enabled = checkbox('เปิดใช้งานในบอทนี้', () => !!state.bot()?.enabled, setEnabled);
    const toggles = {
        showQuoteButtons: 'ปุ่มท้ายบทพูด (<q>)',
        showNarrationButtons: 'ปุ่มท้ายบรรยาย (<p>)',
        showSelectionPopup: 'ลากคลุมเพื่ออ่าน',
        cacheAudio: 'แคชเสียงในเซสชัน',
        stripOocBlocks: 'ข้ามข้อความ OOC',
        defaultEnabledForNewBots: 'เปิดอัตโนมัติสำหรับบอทใหม่',
    };
    for (const [name, label] of Object.entries(toggles)) {
        checkbox(label, () => data[name], checked => {
            data[name] = checked;
            if (name === 'cacheAudio' && !checked) audio.clearCache();
            state.save();
            update();
            if (name === 'defaultEnabledForNewBots') refreshBot();
        });
    }

    const speedSelect = document.createElement('select');
    speedSelect.className = 'text_pole';
    for (const rate of PLAYBACK_RATES) {
        const label = rate === 1 ? '1.0x' : rate + 'x';
        speedSelect.add(new Option(label, String(rate)));
    }
    speedSelect.value = String(normalizePlaybackRate(data.playbackRate));
    speedSelect.addEventListener('change', () => {
        data.playbackRate = normalizePlaybackRate(speedSelect.value);
        audio.setPlaybackRate(data.playbackRate);
        state.save();
    });
    behavior.append(row('ความเร็วเสียง', speedSelect));

    function refreshControls() {
        speedSelect.value = String(normalizePlaybackRate(state.settings().playbackRate));
    }

    const library = part('library');
    let voiceSequence = 0;

    function renderLibrary() {
        library.replaceChildren();
        if (!data.voices.length) {
            const empty = document.createElement('p');
            empty.textContent = 'ยังไม่มีเสียงในคลัง · กด เพิ่มเสียง เพื่อใส่ Voice ID';
            library.append(empty);
        }
        for (const voice of data.voices) {
            const card = document.createElement('div');
            card.className = 'aur-card';
            const label = document.createElement('strong');
            label.textContent = voice.label;
            const id = document.createElement('small');
            id.className = 'aur-voice-id';
            id.textContent = id.title = voice.voiceId;
            const status = statusLine();
            card.append(label, id, actions(
                action('ทดสอบ', event => test(voice, status, event.currentTarget)),
                action('แก้ไข', () => editVoice(voice)), action('ลบ', () => {
                    const index = data.voices.indexOf(voice);
                    if (index < 0) return;
                    data.voices.splice(index, 1);
                    for (const bot of Object.values(data.bots)) {
                        if (bot.narratorVoice === voice.id) bot.narratorVoice = '';
                        if (bot.characterVoice === voice.id) bot.characterVoice = '';
                        for (const [name, id] of Object.entries(bot.voiceMap ?? {})) {
                            if (id === voice.id) delete bot.voiceMap[name];
                        }
                    }
                    state.save();
                    renderLibrary();
                    refreshBot();
                })), status);
            library.append(card);
        }
        library.append(action('เพิ่มเสียง', () => editVoice(), 'fa-plus'));
    }

    function editVoice(voice) {
        library.querySelector('form')?.remove();
        const form = document.createElement('form');
        form.className = 'aur-card';
        const label = field(voice?.label);
        const id = field(voice?.voiceId);
        const style = field(voice?.style);
        label.required = id.required = true;
        const save = button('บันทึก', null, 'menu_button');
        save.type = 'submit';
        const status = statusLine();
        form.append(row('ชื่อเรียก', label), row('Voice ID หรือชื่อเสียง', id), row('Style เริ่มต้น', style),
            actions(save, action('ยกเลิก', () => form.remove())), status);
        form.addEventListener('submit', event => {
            event.preventDefault();
            const values = { label: label.value.trim(), voiceId: id.value.trim(), style: style.value.trim() };
            if (!values.label || !values.voiceId) {
                status.textContent = 'กรอกชื่อเรียกและ Voice ID หรือชื่อเสียง';
                return;
            }
            if (voice) Object.assign(voice, values);
            else data.voices.push({ id: Date.now().toString(36) + '-' + (++voiceSequence), ...values });
            state.save();
            renderLibrary();
            refreshBot();
        });
        library.append(form);
        label.focus();
    }

    const mapping = part('mapping');

    function refreshBot() {
        const key = state.currentBot();
        const bot = state.bot(key);
        enabled.checked = !!bot?.enabled;
        enabled.disabled = !bot;
        mapping.replaceChildren();
        if (!bot) {
            mapping.textContent = 'เปิดแชทเพื่อตั้งค่าเสียงของบอทนี้';
            return;
        }

        for (const [name, title] of [['narratorVoice', 'เสียง Narrator'], ['characterVoice', 'เสียงตัวละครหลัก']]) {
            const select = voiceSelect(data.voices, bot[name]);
            select.addEventListener('change', () => {
                state.updateBot(key, entry => { entry[name] = select.value; });
            });
            mapping.append(row(title, select));
        }

        const rows = document.createElement('div');
        const add = (original = '', voiceId = '') => {
            const item = document.createElement('div');
            item.className = 'aur-card';
            const name = field(original);
            name.placeholder = 'ชื่อตัวละคร';
            name.setAttribute('aria-label', 'ชื่อตัวละคร');
            const select = voiceSelect(data.voices, voiceId);
            select.setAttribute('aria-label', 'เสียงของตัวละคร');
            const status = statusLine();
            let previous = original;
            function save() {
                const next = name.value.trim();
                if (!next) {
                    status.textContent = 'กรอกชื่อตัวละคร';
                    return;
                }
                const saved = state.updateBot(key, entry => {
                    if (previous !== next && Object.hasOwn(entry.voiceMap, next)) return false;
                    if (previous && previous !== next) delete entry.voiceMap[previous];
                    entry.voiceMap = { ...entry.voiceMap, [next]: select.value };
                });
                if (saved) previous = next;
                status.textContent = saved ? '' : 'มีชื่อตัวละครนี้แล้ว';
            }
            name.addEventListener('change', save);
            select.addEventListener('change', save);
            const fields = document.createElement('div');
            fields.className = 'aur-field';
            fields.append(name, select, action('ลบ', () => {
                if (previous) {
                    state.updateBot(key, entry => { delete entry.voiceMap[previous]; });
                }
                item.remove();
            }));
            item.append(fields, status);
            rows.append(item);
            return name;
        };
        for (const [name, voiceId] of Object.entries(bot.voiceMap)) add(name, voiceId);
        mapping.append(rows, action('เพิ่มตัวละคร', () => add().focus(), 'fa-plus'));
    }

    const diag = part('diagnostics');
    const report = document.createElement('textarea');
    report.className = 'text_pole aur-report';
    report.readOnly = true;
    report.rows = 8;
    report.setAttribute('aria-label', 'รายงานวินิจฉัย');
    const copyStatus = statusLine();
    const run = action('วินิจฉัย', async () => {
        run.disabled = true;
        try {
            report.value = await diagnostics.run();
        } catch (error) {
            report.value = 'วินิจฉัยไม่สำเร็จ · ' + error.message;
        } finally {
            run.disabled = false;
        }
    }, 'fa-stethoscope');
    const copy = action('คัดลอก', async () => {
        if (!report.value) return;
        try {
            await navigator.clipboard.writeText(report.value);
            copyStatus.textContent = 'คัดลอกแล้ว';
        } catch {
            report.focus();
            report.select();
            copyStatus.textContent = 'เลือกข้อความไว้แล้ว · กดคัดลอกได้เลย';
        }
    }, 'fa-copy');
    diag.append(document.createTextNode('v' + version + ' '), run, report, copy, copyStatus);
    renderLibrary();
    refreshBot();
    host.append(root);
    return { refreshBot, refreshControls, setVersionStatus };
}
