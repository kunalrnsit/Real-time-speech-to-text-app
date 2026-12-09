// ============================================================================
// Bolo — frontend
//  1. Two real-time speech engines:
//     - Gemini Live: mic -> AudioWorklet (16 kHz PCM) -> WebSocket -> our server -> Gemini Live API
//     - Browser:     the browser's built-in Web Speech API (Chrome / Edge), no server key needed
//  2. Dashboard: Create / Read / Update / Delete transcriptions via the REST API
// ============================================================================

const $ = (id) => document.getElementById(id);
const els = {
  status: $('server-status'), engine: $('engine'), language: $('language'),
  recordBtn: $('record-btn'), recordLabel: $('record-label'), recStatus: $('rec-status'),
  timer: $('timer'), level: $('level'),
  liveView: $('live-view'), finalText: $('final-text'), interimText: $('interim-text'),
  editView: $('edit-view'), titleInput: $('title-input'), saveBtn: $('save-btn'), clearBtn: $('clear-btn'),
  search: $('search'), list: $('list'), empty: $('empty'), count: $('count'), moreBtn: $('more-btn'),
  editDialog: $('edit-dialog'), editForm: $('edit-form'), editTitle: $('edit-title'), editText: $('edit-text'),
  deleteDialog: $('delete-dialog'), deleteName: $('delete-name'), toast: $('toast'),
};

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------
async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.details?.join(', ') || body.error || `Request failed (${res.status})`);
  return body;
}

// ---------------------------------------------------------------------------
// Transcript state
// ---------------------------------------------------------------------------
const transcript = { final: '', interim: '' };

/** Joins two text pieces with exactly one space where needed. */
function joinText(a, b) {
  if (!a) return b.trimStart();
  if (!b) return a;
  if (/\s$/.test(a) || /^\s/.test(b) || /^[.,!?;:।]/.test(b)) return a + b;
  return `${a} ${b}`;
}

function renderLive() {
  els.finalText.textContent = transcript.final;
  els.interimText.textContent = transcript.interim ? joinText(transcript.final ? ' ' : '', transcript.interim) : '';
  els.liveView.classList.toggle('empty-live', !transcript.final && !transcript.interim);
  els.liveView.scrollTop = els.liveView.scrollHeight;
}

function currentText() {
  return (els.editView.hidden ? joinText(transcript.final, transcript.interim) : els.editView.value).trim();
}

function updateButtons() {
  const hasText = currentText().length > 0;
  els.saveBtn.disabled = recording || !hasText;
  els.clearBtn.disabled = recording || !hasText;
}

// ---------------------------------------------------------------------------
// Engine 1: Gemini Live via our server's WebSocket
// ---------------------------------------------------------------------------
class GeminiLiveEngine {
  constructor({ onInterim, onFinal, onStatus, onError, onEnd }) {
    Object.assign(this, { onInterim, onFinal, onStatus, onError, onEnd });
  }

  async start(language, stream) {
    this.stream = stream;
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule('/pcm-worklet.js');
    const source = this.ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.ctx, 'pcm-worklet');
    source.connect(this.node);

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.ws = new WebSocket(`${proto}://${location.host}/ws/transcribe?lang=${encodeURIComponent(language)}`);
    this.ws.binaryType = 'arraybuffer';
    this.onStatus('Connecting to Gemini Live…');

    // Audio chunks are sent as soon as the socket is open; the server buffers
    // the first few until the Gemini session is ready, so no words are lost.
    this.node.port.onmessage = (e) => {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(e.data);
    };

    this.ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'ready') this.onStatus('Listening… speak now (Hindi, English or both).');
      else if (msg.type === 'interim') this.onInterim(msg.text);
      else if (msg.type === 'final') this.onFinal(msg.text);
      else if (msg.type === 'error') this.onError(msg.message);
    };
    this.ws.onclose = () => { this.releaseAudio(); this.onEnd(); };
    this.ws.onerror = () => this.onError('Connection to the transcription server failed.');
  }

  stop() {
    this.releaseAudio();
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.onStatus('Finishing the last sentence…');
      this.ws.send(JSON.stringify({ type: 'stop' }));  // server flushes, sends "done", closes
    } else {
      this.onEnd();
    }
  }

  releaseAudio() {
    if (this.node) { this.node.port.onmessage = null; this.node.disconnect(); this.node = null; }
    if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
  }
}

// ---------------------------------------------------------------------------
// Engine 2: Browser Web Speech API (no key needed, Chrome/Edge)
// ---------------------------------------------------------------------------
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

class WebSpeechEngine {
  constructor({ onInterim, onFinal, onStatus, onError, onEnd }) {
    Object.assign(this, { onInterim, onFinal, onStatus, onError, onEnd });
  }

  async start(language) {
    if (!SpeechRecognition) throw new Error('This browser has no built-in speech recognition. Use Chrome/Edge, or the Gemini Live engine.');
    this.active = true;
    const rec = new SpeechRecognition();
    // hi-IN recognises Hinglish well: Hindi words in Devanagari, English words usually kept in English.
    rec.lang = language === 'auto' ? 'hi-IN' : language;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onstart = () => this.onStatus('Listening… speak now (Hindi, English or both).');
    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i];
        if (r.isFinal) this.onFinal(r[0].transcript);
        else interim += r[0].transcript;
      }
      this.onInterim(interim);
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      this.onError(e.error === 'not-allowed' ? 'Microphone permission denied.' : `Speech recognition error: ${e.error}`);
      this.active = false;
    };
    // Chrome stops after a pause; restart automatically while the user is still recording.
    rec.onend = () => {
      if (this.active) { try { rec.start(); return; } catch { /* fall through */ } }
      this.onEnd();
    };
    this.rec = rec;
    rec.start();
  }

  stop() {
    this.active = false;
    this.rec?.stop();
  }
}

// ---------------------------------------------------------------------------
// Recorder controller
// ---------------------------------------------------------------------------
let recording = false;
let engine = null;
let micStream = null;
let meter = null;
let startedAt = 0;
let timerId = null;
let lastDuration = 0;
let lastEngine = 'manual';
let lastLanguage = 'auto';

function setStatus(text, isError = false) {
  els.recStatus.textContent = text;
  els.recStatus.classList.toggle('error', isError);
}

async function startRecording() {
  const engineName = els.engine.value;
  const language = els.language.value;

  // Continue an existing transcript: move any edits back into the live state.
  if (!els.editView.hidden) {
    transcript.final = els.editView.value.trim();
    els.editView.hidden = true;
    els.liveView.hidden = false;
  }
  transcript.interim = '';
  renderLive();

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    setStatus('Microphone access was blocked. Allow the mic in your browser and try again.', true);
    return;
  }

  const handlers = {
    onInterim: (t) => { transcript.interim = t; renderLive(); },
    onFinal: (t) => { transcript.final = joinText(transcript.final, t.trim()); transcript.interim = ''; renderLive(); updateButtons(); },
    onStatus: (t) => setStatus(t),
    onError: (m) => setStatus(m, true),
    onEnd: () => finishRecording(),
  };
  engine = engineName === 'gemini-live' ? new GeminiLiveEngine(handlers) : new WebSpeechEngine(handlers);

  recording = true;
  lastEngine = engineName;
  lastLanguage = language;
  els.recordBtn.classList.add('recording');
  els.recordBtn.setAttribute('aria-pressed', 'true');
  els.recordLabel.textContent = 'Stop';
  els.engine.disabled = els.language.disabled = true;
  updateButtons();
  startMeter(micStream);
  startedAt = Date.now();
  timerId = setInterval(tick, 250);

  try {
    await engine.start(language, micStream);
  } catch (err) {
    setStatus(err.message, true);
    finishRecording();
  }
}

function stopRecording() {
  if (!recording) return;
  els.recordBtn.disabled = true;
  stopMic();
  engine?.stop();
}

function stopMic() {
  stopMeter();
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  clearInterval(timerId);
  if (startedAt) lastDuration += Math.round((Date.now() - startedAt) / 1000);
  startedAt = 0;
}

/** Called once the engine has fully stopped (final text flushed). */
function finishRecording() {
  if (!recording) return;
  stopMic();
  recording = false;
  engine = null;

  // Any leftover interim text becomes final so nothing is lost.
  if (transcript.interim) transcript.final = joinText(transcript.final, transcript.interim.trim());
  transcript.interim = '';

  els.recordBtn.disabled = false;
  els.recordBtn.classList.remove('recording');
  els.recordBtn.setAttribute('aria-pressed', 'false');
  els.recordLabel.textContent = transcript.final ? 'Continue speaking' : 'Start speaking';
  els.engine.disabled = els.language.disabled = false;

  if (transcript.final) {
    // Switch to an editable textarea so the user can fix words before saving.
    els.editView.value = transcript.final;
    els.liveView.hidden = true;
    els.editView.hidden = false;
    if (!els.recStatus.classList.contains('error')) setStatus('Done. Edit the text if needed, then press Save.');
  } else if (!els.recStatus.classList.contains('error')) {
    setStatus('Nothing was heard. Check your microphone and try again.');
  }
  renderLive();
  updateButtons();
}

function tick() {
  const total = lastDuration + Math.round((Date.now() - startedAt) / 1000);
  els.timer.textContent = formatDuration(total);
  // Gemini Live sessions are limited to ~10 minutes; stop cleanly just before.
  if (lastEngine === 'gemini-live' && Date.now() - startedAt > 9.5 * 60 * 1000) stopRecording();
}

function formatDuration(s) {
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function resetRecorder() {
  transcript.final = '';
  transcript.interim = '';
  lastDuration = 0;
  els.timer.textContent = '00:00';
  els.titleInput.value = '';
  els.editView.value = '';
  els.editView.hidden = true;
  els.liveView.hidden = false;
  els.recordLabel.textContent = 'Start speaking';
  renderLive();
  updateButtons();
}

// Mic level meter (visual feedback that audio is being captured)
function startMeter(stream) {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const c = els.level.getContext('2d');
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const bars = 32;
  const levels = new Array(bars).fill(0);
  let raf;
  const draw = () => {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += ((v - 128) / 128) ** 2;
    levels.push(Math.min(1, Math.sqrt(sum / data.length) * 4));
    levels.shift();
    c.clearRect(0, 0, els.level.width, els.level.height);
    c.fillStyle = accent;
    const w = els.level.width / bars;
    levels.forEach((l, i) => {
      const h = Math.max(2, l * els.level.height);
      c.fillRect(i * w + 1, (els.level.height - h) / 2, w - 2, h);
    });
    raf = requestAnimationFrame(draw);
  };
  draw();
  meter = { ctx, stop: () => { cancelAnimationFrame(raf); ctx.close().catch(() => {}); c.clearRect(0, 0, els.level.width, els.level.height); } };
}
function stopMeter() { meter?.stop(); meter = null; }

// ---------------------------------------------------------------------------
// CREATE — save the current transcript
// ---------------------------------------------------------------------------
async function saveTranscript() {
  const text = currentText();
  if (!text) return;
  els.saveBtn.disabled = true;
  try {
    await api('/api/transcriptions', {
      method: 'POST',
      body: JSON.stringify({
        title: els.titleInput.value.trim() || undefined,
        text,
        language: lastLanguage,
        engine: lastEngine,
        duration_seconds: lastDuration,
      }),
    });
    toast('Transcription saved');
    resetRecorder();
    setStatus('Saved. Press the button to record another one.');
    await loadHistory();
  } catch (err) {
    toast(`Could not save: ${err.message}`);
    updateButtons();
  }
}

// ---------------------------------------------------------------------------
// READ — history list with search + pagination
// ---------------------------------------------------------------------------
const PAGE = 20;
let historyItems = [];
let historyTotal = 0;

async function loadHistory({ append = false } = {}) {
  const offset = append ? historyItems.length : 0;
  const q = new URLSearchParams({ limit: PAGE, offset, search: els.search.value.trim() });
  try {
    const { items, total } = await api(`/api/transcriptions?${q}`);
    historyItems = append ? historyItems.concat(items) : items;
    historyTotal = total;
    renderHistory();
  } catch (err) {
    toast(`Could not load history: ${err.message}`);
  }
}

const LANG_LABEL = { auto: 'Hinglish / auto', 'hi-IN': 'Hindi', 'en-IN': 'English' };
const ENGINE_LABEL = { 'gemini-live': 'Gemini Live', 'web-speech': 'Browser', manual: 'Manual' };

function renderHistory() {
  els.list.replaceChildren(...historyItems.map(renderItem));
  els.empty.hidden = historyItems.length > 0;
  els.empty.textContent = els.search.value.trim() ? 'No transcriptions match your search.' : 'No transcriptions yet. Record something and press Save.';
  els.count.textContent = historyTotal ? `${historyTotal} saved` : '';
  els.moreBtn.hidden = historyItems.length >= historyTotal;
}

function renderItem(item) {
  const li = document.createElement('li');
  li.className = 'item';
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  const head = el('div', 'item-head');
  head.append(el('span', 'item-title', item.title), el('span', 'item-date', new Date(item.created_at).toLocaleString()));
  const text = el('p', 'item-text', item.text);
  const meta = el('div', 'item-meta');
  meta.append(
    el('span', 'tag', ENGINE_LABEL[item.engine] || item.engine),
    el('span', 'tag', LANG_LABEL[item.language] || item.language),
    el('span', 'tag', formatDuration(item.duration_seconds)),
  );
  if (item.updated_at && new Date(item.updated_at) - new Date(item.created_at) > 1000) meta.append(el('span', 'tag', 'edited'));

  const actions = el('div', 'item-actions');
  const btn = (label, fn, cls) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', fn); return b; };
  actions.append(
    btn('Expand', (e) => { li.classList.toggle('expanded'); e.target.textContent = li.classList.contains('expanded') ? 'Collapse' : 'Expand'; }),
    btn('Read aloud', () => speak(item.text)),
    btn('Copy', () => navigator.clipboard.writeText(item.text).then(() => toast('Copied'))),
    btn('Edit', () => openEdit(item)),
    btn('Delete', () => openDelete(item), 'del'),
  );
  li.append(head, text, meta, actions);
  return li;
}

// ---------------------------------------------------------------------------
// UPDATE — edit dialog
// ---------------------------------------------------------------------------
let editing = null;
function openEdit(item) {
  editing = item;
  els.editTitle.value = item.title;
  els.editText.value = item.text;
  els.editDialog.showModal();
}
els.editDialog.addEventListener('close', async () => {
  if (els.editDialog.returnValue !== 'save' || !editing) return;
  try {
    await api(`/api/transcriptions/${editing.id}`, {
      method: 'PUT',
      body: JSON.stringify({ title: els.editTitle.value, text: els.editText.value }),
    });
    toast('Changes saved');
    await loadHistory();
  } catch (err) {
    toast(`Could not update: ${err.message}`);
  } finally {
    editing = null;
  }
});

// ---------------------------------------------------------------------------
// DELETE — confirmation dialog
// ---------------------------------------------------------------------------
let deleting = null;
function openDelete(item) {
  deleting = item;
  els.deleteName.textContent = `"${item.title}"`;
  els.deleteDialog.showModal();
}
els.deleteDialog.addEventListener('close', async () => {
  if (els.deleteDialog.returnValue !== 'delete' || !deleting) return;
  try {
    await api(`/api/transcriptions/${deleting.id}`, { method: 'DELETE' });
    toast('Deleted');
    await loadHistory();
  } catch (err) {
    toast(`Could not delete: ${err.message}`);
  } finally {
    deleting = null;
  }
});

// ---------------------------------------------------------------------------
// Text to speech (bonus) — browser's built-in speechSynthesis
// ---------------------------------------------------------------------------
function speak(text) {
  if (!('speechSynthesis' in window)) return toast('Text to speech is not supported in this browser');
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = /[ऀ-ॿ]/.test(text) ? 'hi-IN' : 'en-IN';
  speechSynthesis.speak(u);
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------
let toastTimer;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2600);
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

async function init() {
  renderLive();
  try {
    const [health, config] = await Promise.all([api('/api/health'), api('/api/config')]);
    els.status.textContent = health.database === 'up' ? 'Server & database online' : 'Database issue';
    els.status.className = 'pill ok';
    if (!config.geminiLive) {
      const opt = els.engine.querySelector('option[value="gemini-live"]');
      opt.disabled = true;
      opt.textContent += ' — not configured';
      els.engine.value = 'web-speech';
    }
  } catch {
    els.status.textContent = 'Server offline';
    els.status.className = 'pill warn';
  }
  if (!SpeechRecognition) {
    const opt = els.engine.querySelector('option[value="web-speech"]');
    opt.disabled = true;
    opt.textContent += ' — not supported here';
    if (els.engine.value === 'web-speech' && !els.engine.querySelector('option[value="gemini-live"]').disabled) els.engine.value = 'gemini-live';
  }
  await loadHistory();
}

els.recordBtn.addEventListener('click', () => (recording ? stopRecording() : startRecording()));
els.saveBtn.addEventListener('click', saveTranscript);
els.clearBtn.addEventListener('click', () => { resetRecorder(); setStatus('Cleared.'); });
els.editView.addEventListener('input', updateButtons);
els.search.addEventListener('input', debounce(() => loadHistory(), 300));
els.moreBtn.addEventListener('click', () => loadHistory({ append: true }));

init();
