import { MEETING_MEDIA_PATH } from "@rakazo/adapters/meeting-media";
import { MEETING_SAMPLE_RATE } from "./meeting-audio.js";

export const meetingPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rakazo</title>
<link rel="stylesheet" href="${MEETING_MEDIA_PATH}/tile.css">
<script src="${MEETING_MEDIA_PATH}/bridge.js" defer></script>
</head>
<body>
<main hidden>
  <img src="${MEETING_MEDIA_PATH}/mark.webp" alt="Rakazo" width="96" height="96">
  <h1></h1>
</main>
</body>
</html>`;

export const meetingTileStyles = `
:root { color-scheme: dark; font: 1rem system-ui, sans-serif; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
main { display: grid; justify-items: center; gap: 1.5rem; width: min(90vw, 42rem); text-align: center; }
main[hidden] { display: none; }
img { width: clamp(3rem, 15vw, 6rem); height: auto; }
h1 { margin: 0; font-size: clamp(1.25rem, 5vw, 2.5rem); font-weight: 600; overflow-wrap: anywhere; }
h1:empty { display: none; }
`;

/**
 * AudioWorklet processes audio off the camera page's rendering thread. The context runs at the
 * browser's own rate, since bot browsers can refuse a fixed one, so it averages down to ours.
 */
export const meetingAudioWorklet = `
class MeetingInput extends AudioWorkletProcessor {
  frames = new Float32Array(1024);
  offset = 0;
  phase = 0;
  sum = 0;
  count = 0;

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const sample of samples) {
      this.sum += sample;
      this.count++;
      this.phase += ${MEETING_SAMPLE_RATE};
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.frames[this.offset++] = this.sum / this.count;
      this.sum = 0;
      this.count = 0;
      if (this.offset === this.frames.length) {
        this.port.postMessage(this.frames, [this.frames.buffer]);
        this.frames = new Float32Array(1024);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("meeting-input", MeetingInput);
`;

export const meetingBridgeScript = `
const base = ${JSON.stringify(MEETING_MEDIA_PATH)};
// Keep the signed grant through reloads. The fragment is never sent in HTTP requests.
const grant = location.hash.slice(1);
const headers = { Authorization: "Bearer " + grant };
const noiseThreshold = 0.025;
const preRollLimit = 5;
const maxTurnFrames = 200;
const silenceFrames = 8;

let audio, microphone, processor, playback, pending;
let queued;
let preRoll = [];
let utterance = [];
let voiced = 0;
let quiet = 0;
const ended = new AbortController();
let context;
let tileRead = Promise.resolve();
let voiceRead = Promise.resolve();
let connection;
let step;

function interruptPlayback() {
  const interrupted = playback;
  playback = undefined;
  interrupted?.stop();
}

async function respond(frames) {
  const request = new AbortController();
  pending = request;
  try {
    const samples = new DataView(new ArrayBuffer(frames.length * frames[0].length * 2));
    let offset = 0;
    for (const frame of frames) {
      for (const sample of frame) {
        samples.setInt16(offset, Math.max(-1, Math.min(1, sample)) * 32767, true);
        offset += 2;
      }
    }

    const response = await fetch(base + "/turn", {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        ...(context ? { "X-Meeting-Context": context } : {}),
      },
      body: samples.buffer,
      signal: request.signal,
      credentials: "omit",
    });
    if (response.status === 401 || response.status === 403) {
      hush();
      void refresh();
    }
    if (!response.ok || request.signal.aborted) return;
    context = response.headers.get("X-Meeting-Context") ?? context;
    if (response.status === 204 || queued || utterance.length > 0) return;
    const spokenContext = response.headers.get("X-Meeting-Spoken-Context");
    const clip = await audio.decodeAudioData(await response.arrayBuffer());
    if (request.signal.aborted || queued || utterance.length > 0) return;

    const source = audio.createBufferSource();
    source.buffer = clip;
    source.connect(audio.destination);
    source.onended = () => {
      if (playback !== source) return;
      playback = undefined;
      context = spokenContext ?? context;
    };
    playback = source;
    source.start();
  } catch {
    if (!request.signal.aborted) console.warn("Meeting reply playback failed");
  } finally {
    // A mute drops this turn, and listening can start again before it settles.
    if (pending === request) {
      pending = undefined;
      const next = queued;
      queued = undefined;
      if (next) void respond(next);
    }
  }
}

function frame({ data: samples }) {
  const energy = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
  const speaking = energy >= noiseThreshold * noiseThreshold;
  if (utterance.length === 0) {
    preRoll.push(samples);
    if (preRoll.length > preRollLimit) preRoll.shift();
    voiced = speaking ? voiced + 1 : 0;
    if (voiced < 3) return;
    interruptPlayback();
    utterance = preRoll;
    preRoll = [];
    quiet = 0;
    return;
  }

  utterance.push(samples);
  quiet = speaking ? 0 : quiet + 1;
  if (quiet < silenceFrames && utterance.length < maxTurnFrames) return;
  const frames = utterance;
  utterance = [];
  voiced = 0;
  if (pending) queued = [...(queued ?? []), ...frames].slice(-maxTurnFrames);
  else void respond(frames);
}

function hush() {
  pending?.abort();
  pending = undefined;
  queued = undefined;
  utterance = [];
  preRoll = [];
  voiced = 0;
  interruptPlayback();
  processor?.disconnect();
  processor?.port.close();
  processor = undefined;
  microphone?.getTracks().forEach((track) => track.stop());
  microphone = undefined;
  if (audio && audio.state !== "closed") void audio.close().catch(() => {
    console.warn("Meeting audio could not close");
  });
}

async function listen() {
  step = "microphone";
  microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (ended.signal.aborted) {
    hush();
    return;
  }
  step = "audio";
  audio = new AudioContext();
  await audio.audioWorklet.addModule(base + "/audio-worklet.js");
  await audio.resume();
  processor = new AudioWorkletNode(audio, "meeting-input", {
    numberOfOutputs: 0,
    channelCount: 1,
    channelCountMode: "explicit",
  });
  processor.port.onmessage = frame;
  audio.createMediaStreamSource(microphone).connect(processor);
}

async function load(path) {
  const response = await fetch(base + path, {
    headers,
    signal: ended.signal,
    credentials: "omit",
  });
  if (response.status === 401) {
    hush();
    return;
  }
  if (!response.ok) throw new Error("Meeting session unavailable");
  return response.json();
}

async function readTile() {
  const tile = await load("/tile");
  if (!tile) return;
  document.querySelector("h1").textContent = tile.botName + " · Rakazo";
  document.querySelector("main").hidden = tile.cameraOff;
}

async function readVoice() {
  const session = await load("/session");
  if (!session) return;
  if (session.voice === false) hush();
  else if (processor) return;
  else if (session.voice) await listen().catch(reportStart);
  else throw new Error("Meeting voice is not known yet");
}

// One read of each at a time, so an older answer never undoes a newer one.
function refresh() {
  tileRead = tileRead.then(readTile, readTile);
  voiceRead = voiceRead.then(readVoice, readVoice);
  return Promise.all([tileRead, voiceRead]).catch(() => {
    if (!ended.signal.aborted) console.warn("Meeting session could not be read");
    // Following the changes again reads again.
    connection?.abort();
  });
}

async function follow() {
  connection = new AbortController();
  // A lost connection can stay open without its heartbeats.
  let idle;
  const heard = () => {
    clearTimeout(idle);
    idle = setTimeout(() => connection.abort(), 45_000);
  };
  heard();
  try {
    const response = await fetch(base + "/changes", {
      headers,
      signal: AbortSignal.any([connection.signal, ended.signal]),
      credentials: "omit",
    });
    if (response.status === 401) {
      hush();
      return;
    }
    if (response.ok) {
      const lines = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (let read = await lines.read(); !read.done; read = await lines.read()) {
        heard();
        if (read.value.trim()) void refresh();
      }
    }
  } catch {
    if (!ended.signal.aborted) console.warn("Meeting changes were interrupted");
  }
  clearTimeout(idle);
  connection.abort();
  if (!ended.signal.aborted) setTimeout(follow, 2000);
}

window.addEventListener("pagehide", () => {
  ended.abort();
  hush();
}, { once: true });
// A cached document has released its microphone and must authenticate again when restored.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
function reportStart(error) {
  hush();
  console.warn("Meeting audio could not start");
  void fetch(base + "/status", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ step, error: error?.name ?? "Error" }),
    credentials: "omit",
  }).catch(() => console.warn("Meeting audio status could not be sent"));
}
if (grant) {
  void refresh();
  void follow();
}
`;
