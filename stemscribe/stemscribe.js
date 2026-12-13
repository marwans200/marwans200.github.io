/* StemScribe Web — Browser Audio DSP Stem Isolation & Audio-to-MIDI Engine */
(function (global) {
  "use strict";

  const F = global.StemScribeFormats;
  const ANALYSIS_SR = 22050;
  const FFT_SIZE = 2048;
  const HOP_SIZE = 512;

  const state = {
    audioCtx: null,
    originalBuffer: null,
    stemSamples: null,
    stemSampleRate: ANALYSIS_SR,
    stemMode: "guitar",
    trackTitle: "Guitar Riff Demo",
    bpm: 120,
    events: [],
    musicXml: "",
    sheetSvg: "",
    verovioToolkit: null,
    verovioStatus: "pending", // pending | ready | fallback
    playbackMode: null, // 'audio' | 'midi' | null
    playStartCtxTime: 0,
    playDuration: 0,
    playTimerId: null,
    rafId: null,
    activeNodes: [],
    activeTab: "piano-roll",
  };

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function getAudioCtx() {
    if (!state.audioCtx) {
      const AC = global.AudioContext || global.webkitAudioContext;
      state.audioCtx = new AC();
    }
    if (state.audioCtx.state === "suspended") {
      state.audioCtx.resume();
    }
    return state.audioCtx;
  }

  function setStatus(text, ready = false) {
    if (!els.statusBanner) return;
    els.statusBanner.textContent = text;
    els.statusBanner.classList.toggle("ready", ready);
  }

  // --- Radix-2 Cooley-Tukey FFT ---
  function buildHannWindow(n) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    }
    return w;
  }

  const HANN = buildHannWindow(FFT_SIZE);

  function fftMagnitude(frame) {
    const n = FFT_SIZE;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let i = 0; i < n; i++) real[i] = frame[i] * HANN[i];

    // Bit-reversal permutation
    let j = 0;
    for (let i = 0; i < n; i++) {
      if (i < j) {
        const tr = real[i];
        real[i] = real[j];
        real[j] = tr;
      }
      let m = n >> 1;
      while (m >= 1 && j >= m) {
        j -= m;
        m >>= 1;
      }
      j += m;
    }

    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = (-2 * Math.PI) / size;
      for (let i = 0; i < n; i += size) {
        for (let k = 0; k < half; k++) {
          const angle = step * k;
          const wr = Math.cos(angle);
          const wi = Math.sin(angle);
          const tr = wr * real[i + k + half] - wi * imag[i + k + half];
          const ti = wr * imag[i + k + half] + wi * real[i + k + half];
          real[i + k + half] = real[i + k] - tr;
          imag[i + k + half] = imag[i + k] - ti;
          real[i + k] += tr;
          imag[i + k] += ti;
        }
      }
    }

    const mag = new Float32Array(n >> 1);
    for (let i = 0; i < mag.length; i++) {
      mag[i] = Math.hypot(real[i], imag[i]);
    }
    return mag;
  }

  // --- Built-in Demo Audio Generator (OfflineAudioContext) ---
  async function generateDemoAudio(kind) {
    const sr = 44100;
    const duration = 6.5;
    const off = new OfflineAudioContext(2, Math.floor(sr * duration), sr);
    const master = off.createGain();
    master.gain.value = 0.8;
    master.connect(off.destination);

    const makeDistortionCurve = (amount = 38) => {
      const k = amount;
      const nSamples = 1024;
      const curve = new Float32Array(nSamples);
      for (let i = 0; i < nSamples; i++) {
        const x = (i * 2) / nSamples - 1;
        curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
      }
      return curve;
    };

    const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

    const playTone = (freq, start, dur, type = "sawtooth", gainPeak = 0.25, dest = master) => {
      const osc = off.createOscillator();
      const g = off.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(gainPeak, start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(g);
      g.connect(dest);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    };

    const playKick = (t) => {
      const osc = off.createOscillator();
      const g = off.createGain();
      osc.frequency.setValueAtTime(135, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.14);
      g.gain.setValueAtTime(0.7, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + 0.24);
    };

    const playNoiseHit = (t, hpFreq, dur, amp) => {
      const len = Math.floor(sr * dur);
      const buf = off.createBuffer(1, len, sr);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      const src = off.createBufferSource();
      src.buffer = buf;
      const hp = off.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = hpFreq;
      const g = off.createGain();
      g.gain.setValueAtTime(amp, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(hp);
      hp.connect(g);
      g.connect(master);
      src.start(t);
    };

    if (kind === "guitar-riff") {
      const shaper = off.createWaveShaper();
      shaper.curve = makeDistortionCurve(42);
      const cab = off.createBiquadFilter();
      cab.type = "lowpass";
      cab.frequency.value = 3200;
      shaper.connect(cab);
      cab.connect(master);

      // E minor riff at 120 BPM (0.5s per beat)
      const riff = [
        [52, 0.0, 0.42], [52, 0.5, 0.22], [55, 0.75, 0.22], [57, 1.0, 0.42],
        [55, 1.5, 0.42], [52, 2.0, 0.42], [50, 2.5, 0.42], [52, 3.0, 0.85],
        [52, 4.0, 0.42], [59, 4.5, 0.42], [57, 5.0, 0.42], [55, 5.5, 0.42],
      ];
      for (const [m, t, d] of riff) {
        playTone(midiToHz(m), t, d, "sawtooth", 0.34, shaper);
      }
      state.trackTitle = "Overdriven Guitar Riff Demo";
    } else if (kind === "bass-drums") {
      // 110 BPM groove
      const beat = 60 / 110;
      const bassNotes = [40, 40, 43, 45, 40, 40, 47, 45, 43, 43, 45, 40];
      for (let i = 0; i < 12; i++) {
        const t = i * beat;
        playTone(midiToHz(bassNotes[i]), t, beat * 0.75, "triangle", 0.45, master);
        if (i % 2 === 0) playKick(t);
        if (i % 2 === 1) playNoiseHit(t, 1200, 0.14, 0.35);
        playNoiseHit(t, 6500, 0.06, 0.16);
        playNoiseHit(t + beat * 0.5, 6500, 0.05, 0.11);
      }
      state.trackTitle = "Bass & Drums Groove Demo";
    } else {
      // Clean Piano Arpeggio (C - Am - F - G at 120 BPM)
      const chords = [
        [60, 64, 67, 72],
        [57, 60, 64, 69],
        [53, 57, 60, 65],
        [55, 59, 62, 67],
      ];
      chords.forEach((ch, ci) => {
        ch.forEach((m, ni) => {
          const t = ci * 1.5 + ni * 0.35;
          playTone(midiToHz(m), t, 0.55, "triangle", 0.28, master);
        });
      });
      state.trackTitle = "Clean Piano Arpeggio Demo";
    }

    return off.startRendering();
  }

  // --- Client-Side DSP Stem Isolation & Resampling ---
  async function isolateStemToAnalysisRate(audioBuffer, mode) {
    const targetLen = Math.max(1, Math.floor(audioBuffer.duration * ANALYSIS_SR));
    const off = new OfflineAudioContext(1, targetLen, ANALYSIS_SR);
    const src = off.createBufferSource();
    src.buffer = audioBuffer;

    if (mode === "vocals" && audioBuffer.numberOfChannels >= 2) {
      // Mid-channel extraction ((L + R) * 0.5) + vocal bandpass
      const splitter = off.createChannelSplitter(2);
      const midGain = off.createGain();
      midGain.gain.value = 0.5;
      const hp = off.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 180;
      const lp = off.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 4300;
      src.connect(splitter);
      splitter.connect(midGain, 0);
      splitter.connect(midGain, 1);
      midGain.connect(hp);
      hp.connect(lp);
      lp.connect(off.destination);
    } else if (mode === "bass") {
      const hp = off.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 32;
      const lp1 = off.createBiquadFilter();
      lp1.type = "lowpass";
      lp1.frequency.value = 240;
      const lp2 = off.createBiquadFilter();
      lp2.type = "lowpass";
      lp2.frequency.value = 260;
      src.connect(hp);
      hp.connect(lp1);
      lp1.connect(lp2);
      lp2.connect(off.destination);
    } else if (mode === "guitar" || mode === "guitar+other") {
      const hp = off.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 190;
      const lp = off.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3800;
      src.connect(hp);
      hp.connect(lp);
      lp.connect(off.destination);
    } else {
      src.connect(off.destination);
    }

    src.start(0);
    const rendered = await off.startRendering();
    return rendered.getChannelData(0);
  }

  // --- BPM Estimation ---
  function estimateBpm(samples, sr) {
    const hop = 512;
    const nFrames = Math.floor((samples.length - FFT_SIZE) / hop);
    if (nFrames < 20) return 120;

    const env = new Float32Array(nFrames);
    let prevEnergy = 0;
    for (let f = 0; f < nFrames; f++) {
      let e = 0;
      const off = f * hop;
      for (let i = 0; i < FFT_SIZE; i += 4) {
        const s = samples[off + i];
        e += s * s;
      }
      env[f] = Math.max(0, e - prevEnergy);
      prevEnergy = e;
    }

    const frameRate = sr / hop;
    const minLag = Math.round((60 / 175) * frameRate);
    const maxLag = Math.round((60 / 68) * frameRate);
    let bestLag = Math.round((60 / 120) * frameRate);
    let bestScore = -1;

    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i < nFrames - lag; i++) {
        sum += env[i] * env[i + lag];
      }
      if (sum > bestScore) {
        bestScore = sum;
        bestLag = lag;
      }
    }

    const rawBpm = (60 * frameRate) / bestLag;
    return Math.round(Math.max(60, Math.min(180, rawBpm)));
  }

  // --- Pitched Polyphonic/Melodic Spectral + Harmonic Transcriber ---
  function transcribePitched(samples, sr, settings) {
    const binHz = sr / FFT_SIZE;
    const nFrames = Math.floor((samples.length - FFT_SIZE) / HOP_SIZE);
    if (nFrames <= 0) return [];

    const frame = new Float32Array(FFT_SIZE);
    const midiMin = settings.minMidi;
    const midiMax = settings.maxMidi;
    const numPitches = midiMax - midiMin + 1;
    const pitchSalience = new Array(nFrames);
    let globalMax = 1e-6;

    for (let f = 0; f < nFrames; f++) {
      const start = f * HOP_SIZE;
      for (let i = 0; i < FFT_SIZE; i++) frame[i] = samples[start + i];
      const mag = fftMagnitude(frame);

      const scores = new Float32Array(numPitches);
      for (let p = 0; p < numPitches; p++) {
        const midi = midiMin + p;
        const hz = 440 * Math.pow(2, (midi - 69) / 12);
        // Sum fundamental + harmonics 2, 3, 4 with decaying weights
        let sal = 0;
        const weights = [1.0, 0.52, 0.28, 0.14];
        for (let h = 1; h <= 4; h++) {
          const centerBin = (hz * h) / binHz;
          const b0 = Math.max(1, Math.floor(centerBin - 1));
          const b1 = Math.min(mag.length - 1, Math.ceil(centerBin + 1));
          let localPeak = 0;
          for (let b = b0; b <= b1; b++) {
            if (mag[b] > localPeak) localPeak = mag[b];
          }
          sal += localPeak * weights[h - 1];
        }
        scores[p] = sal;
        if (sal > globalMax) globalMax = sal;
      }
      pitchSalience[f] = scores;
    }

    // Normalize salience & suppress adjacent semitone bleed
    const normSalience = pitchSalience.map((row) => {
      const out = new Float32Array(numPitches);
      for (let p = 0; p < numPitches; p++) {
        const v = row[p] / globalMax;
        const left = p > 0 ? row[p - 1] / globalMax : 0;
        const right = p < numPitches - 1 ? row[p + 1] / globalMax : 0;
        out[p] = v >= left && v >= right ? v : 0;
      }
      return out;
    });

    const frameDur = HOP_SIZE / sr;
    const minFrames = Math.max(1, Math.round((settings.minNoteMs / 1000) / frameDur));
    const frameThresh = settings.frameThreshold;
    const onsetThresh = settings.onsetThreshold;

    const rawEvents = [];
    for (let p = 0; p < numPitches; p++) {
      const midi = midiMin + p;
      let active = false;
      let startF = 0;
      let maxConf = 0;

      for (let f = 0; f < nFrames; f++) {
        const val = normSalience[f][p];
        const prev = f > 0 ? normSalience[f - 1][p] : 0;
        if (!active) {
          if (val >= onsetThresh || (val >= frameThresh && val - prev > onsetThresh * 0.45)) {
            active = true;
            startF = f;
            maxConf = val;
          }
        } else {
          if (val > maxConf) maxConf = val;
          // Re-articulate if sharp energy dip + new rise
          const reonset = val - prev > onsetThresh * 0.55 && f - startF >= minFrames;
          if (val < frameThresh * 0.72 || reonset || f === nFrames - 1) {
            const endF = f === nFrames - 1 && val >= frameThresh * 0.72 ? f + 1 : f;
            if (endF - startF >= minFrames && maxConf >= onsetThresh * 0.85) {
              rawEvents.push({
                start: startF * frameDur,
                end: Math.max((startF + 1) * frameDur, endF * frameDur),
                pitch: midi,
                velocity: Math.max(24, Math.min(127, Math.round(maxConf * 110 + 18))),
                confidence: maxConf,
              });
            }
            active = reonset;
            startF = f;
            maxConf = val;
          }
        }
      }
    }

    return rawEvents;
  }

  // --- Experimental Drum Hit Transcriber (ported from transcriber.py) ---
  function transcribeDrums(samples, sr, settings) {
    const binHz = sr / FFT_SIZE;
    const nFrames = Math.floor((samples.length - FFT_SIZE) / HOP_SIZE);
    if (nFrames <= 0) return [];

    const bands = [
      { midi: 36, fMin: 35, fMax: 140, mult: 1.85, waitSec: 0.1 },     // Kick
      { midi: 38, fMin: 180, fMax: 2500, mult: 2.1, waitSec: 0.1 },    // Snare
      { midi: 42, fMin: 5500, fMax: 10500, mult: 1.75, waitSec: 0.08 }, // Closed Hi-Hat
    ];

    const energies = bands.map(() => new Float32Array(nFrames));
    const frame = new Float32Array(FFT_SIZE);

    for (let f = 0; f < nFrames; f++) {
      const start = f * HOP_SIZE;
      for (let i = 0; i < FFT_SIZE; i++) frame[i] = samples[start + i];
      const mag = fftMagnitude(frame);

      bands.forEach((band, bi) => {
        const b0 = Math.max(1, Math.floor(band.fMin / binHz));
        const b1 = Math.min(mag.length - 1, Math.ceil(band.fMax / binHz));
        let sum = 0;
        for (let b = b0; b <= b1; b++) sum += mag[b];
        energies[bi][f] = sum / Math.max(1, b1 - b0 + 1);
      });
    }

    const events = [];
    const frameDur = HOP_SIZE / sr;

    bands.forEach((band, bi) => {
      const e = energies[bi];
      const flux = new Float32Array(nFrames);
      let meanFlux = 0;
      for (let f = 1; f < nFrames; f++) {
        flux[f] = Math.max(0, e[f] - e[f - 1]);
        meanFlux += flux[f];
      }
      meanFlux /= Math.max(1, nFrames);
      const maxFlux = Math.max(...flux, 1e-6);
      const sensScale = 1.4 - settings.onsetThreshold; // higher sensitivity -> lower delta
      const threshold = Math.max(meanFlux * band.mult * sensScale, maxFlux * 0.14);
      const waitFrames = Math.max(1, Math.round(band.waitSec / frameDur));
      let lastHit = -waitFrames;

      for (let f = 1; f < nFrames - 1; f++) {
        if (f - lastHit < waitFrames) continue;
        if (flux[f] > threshold && flux[f] >= flux[f - 1] && flux[f] >= flux[f + 1]) {
          const t = f * frameDur;
          const conf = Math.min(1, flux[f] / maxFlux);
          events.push({
            start: t,
            end: t + 0.12,
            pitch: band.midi,
            velocity: Math.max(48, Math.min(122, Math.round(58 + conf * 62))),
            confidence: conf,
          });
          lastHit = f;
        }
      }
    });

    return quantizeIfEnabled(events, state.bpm, settings.quantizeGrid);
  }

  // --- Post-processing ported directly from StemScribe transcriber.py ---
  const GRID_DIVISIONS = { Off: 0, "1/16": 0.25, "1/8": 0.5, "1/8t": 1 / 3, "1/4": 1.0 };

  function suppressDistortionHarmonics(notes) {
    const harmonicIntervals = new Set([12, 19, 24]);
    const kept = [];
    for (const cand of notes) {
      let isGhost = false;
      for (const existing of kept) {
        if (existing.start - 0.06 <= cand.start && cand.start <= existing.end) {
          const interval = cand.pitch - existing.pitch;
          if (harmonicIntervals.has(interval) && cand.confidence < existing.confidence * 0.92) {
            isGhost = true;
            break;
          }
        }
      }
      if (!isGhost) kept.push(cand);
    }
    return kept;
  }

  function enforceMonophonic(notes) {
    if (!notes.length) return [];
    const ordered = [...notes].sort((a, b) => a.start - b.start || b.confidence - a.confidence);
    const result = [];
    for (const n of ordered) {
      if (!result.length) {
        result.push({ ...n });
        continue;
      }
      const prev = result[result.length - 1];
      if (n.start < prev.end) {
        if (n.start - prev.start < 0.045) {
          if (n.confidence > prev.confidence * 1.1) {
            result[result.length - 1] = { ...n };
          }
          continue;
        }
        prev.end = Math.max(prev.start + 0.04, n.start);
      }
      result.push({ ...n });
    }
    return result;
  }

  function quantizeIfEnabled(notes, bpm, grid) {
    const stepBeats = GRID_DIVISIONS[grid] || 0;
    if (stepBeats <= 0 || bpm <= 0) return notes;
    const stepSec = (60 / bpm) * stepBeats;
    return notes.map((n) => {
      const qStart = Math.max(0, Math.round(n.start / stepSec) * stepSec);
      let qEnd = Math.round(n.end / stepSec) * stepSec;
      if (qEnd <= qStart) qEnd = qStart + stepSec;
      return { ...n, start: qStart, end: qEnd };
    });
  }

  function cleanNoteEvents(events, bpm, settings) {
    if (!events.length) return [];
    let notes = [...events].sort((a, b) => a.start - b.start || b.confidence - a.confidence || a.pitch - b.pitch);
    if (settings.suppressHarmonics) notes = suppressDistortionHarmonics(notes);
    if (settings.monophonic) notes = enforceMonophonic(notes);
    notes = quantizeIfEnabled(notes, bpm, settings.quantizeGrid);

    const deduped = [];
    const seen = new Set();
    for (const n of notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
      if (n.end <= n.start + 0.02) continue;
      const key = `${Math.round(n.start * 100)}:${n.pitch}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(n);
    }
    return deduped;
  }

  // --- Read UI Settings ---
  function readSettings() {
    return {
      bpm: Number(els.bpmInput.value) || 120,
      quantizeGrid: els.quantizeSelect.value || "1/16",
      minNoteMs: Number(els.minNoteRange.value) || 75,
      onsetThreshold: Number(els.sensitivityRange.value) || 0.36,
      frameThreshold: Math.max(0.14, (Number(els.sensitivityRange.value) || 0.36) * 0.68),
      minMidi: Number(els.minMidiInput.value) || 36,
      maxMidi: Number(els.maxMidiInput.value) || 88,
      suppressHarmonics: els.suppressHarmonics.checked,
      monophonic: els.monophonicMode.checked,
    };
  }

  // --- Pipeline Execution ---
  async function processStemAndTranscribe(reestimateBpm = false) {
    if (!state.originalBuffer) return;
    stopPlayback();
    setStatus(`Isolating ${state.stemMode} DSP band & transcribing…`);

    state.stemSamples = await isolateStemToAnalysisRate(state.originalBuffer, state.stemMode);
    if (reestimateBpm && els.autoBpmCheck.checked) {
      state.bpm = estimateBpm(state.stemSamples, state.stemSampleRate);
      els.bpmInput.value = String(state.bpm);
    } else {
      state.bpm = Math.max(40, Math.min(220, Number(els.bpmInput.value) || 120));
    }

    retranscribeOnly();
  }

  function retranscribeOnly() {
    if (!state.stemSamples) return;
    const settings = readSettings();
    state.bpm = settings.bpm;

    if (state.stemMode === "drums") {
      state.events = transcribeDrums(state.stemSamples, state.stemSampleRate, settings);
    } else {
      const raw = transcribePitched(state.stemSamples, state.stemSampleRate, settings);
      state.events = cleanNoteEvents(raw, state.bpm, settings);
    }

    state.musicXml = F.buildMusicXml(state.stemMode, state.events, state.bpm, state.trackTitle);
    renderSheetMusic();
    drawWaveform(0);
    drawPianoRoll(0);
    updateStats();
    setStatus(`Ready · ${state.events.length} notes transcribed (${state.stemMode}, ${state.bpm} BPM)`, true);
  }

  function updateStats() {
    const dur = state.originalBuffer ? state.originalBuffer.duration : 0;
    els.statNotes.textContent = String(state.events.length);
    els.statBpm.textContent = String(Math.round(state.bpm));
    els.statDuration.textContent = `${dur.toFixed(1)}s`;
    els.statEngine.textContent = state.verovioStatus === "ready" ? "Verovio WASM" : "Built-in SVG";
  }

  // --- Canvas Visualizers ---
  function drawWaveform(playheadSec) {
    const canvas = els.waveformCanvas;
    if (!canvas) return;
    const dpr = global.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width * dpr));
    const h = Math.floor(96 * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = "#050505";
    ctx.fillRect(0, 0, w, h);

    const samples = state.stemSamples;
    if (!samples || !samples.length) return;

    const mid = h / 2;
    const step = Math.max(1, Math.floor(samples.length / w));
    ctx.strokeStyle = "#ffff5e";
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      let min = 1;
      let max = -1;
      const start = x * step;
      for (let i = 0; i < step && start + i < samples.length; i += Math.max(1, Math.floor(step / 8))) {
        const v = samples[start + i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      ctx.moveTo(x, mid + min * (mid * 0.85));
      ctx.lineTo(x, mid + max * (mid * 0.85));
    }
    ctx.stroke();

    const dur = state.originalBuffer ? state.originalBuffer.duration : 1;
    if (playheadSec > 0 && dur > 0) {
      const px = Math.min(w, (playheadSec / dur) * w);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }

  function drawPianoRoll(playheadSec) {
    const canvas = els.pianoRollCanvas;
    if (!canvas) return;
    const dpr = global.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width * dpr));
    const h = Math.floor(270 * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#050505";
    ctx.fillRect(0, 0, w, h);

    const dur = Math.max(1, state.originalBuffer ? state.originalBuffer.duration : 6);
    const events = state.events;

    let minP = 40;
    let maxP = 84;
    if (events.length) {
      const pitches = events.map((e) => e.pitch);
      minP = Math.max(24, Math.min(...pitches) - 3);
      maxP = Math.min(108, Math.max(...pitches) + 3);
      if (maxP - minP < 12) maxP = minP + 12;
    }
    const span = maxP - minP + 1;
    const rowH = h / span;

    // Horizontal pitch grid
    for (let p = minP; p <= maxP; p++) {
      const y = h - (p - minP + 1) * rowH;
      const isBlack = [1, 3, 6, 8, 10].includes(p % 12);
      ctx.fillStyle = isBlack ? "rgba(255,255,255,0.025)" : "rgba(255,255,255,0.05)";
      ctx.fillRect(0, y, w, rowH - 0.5);
      if (p % 12 === 0) {
        ctx.fillStyle = "rgba(139,149,165,0.55)";
        ctx.font = `${Math.round(10 * dpr)}px monospace`;
        ctx.fillText(F.midiToName(p), 6 * dpr, y + rowH - 2);
      }
    }

    // Beat grid
    const secPerBeat = 60 / Math.max(40, state.bpm);
    for (let t = 0; t < dur; t += secPerBeat) {
      const x = (t / dur) * w;
      ctx.strokeStyle = Math.round(t / secPerBeat) % 4 === 0 ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    // Notes
    for (const ev of events) {
      const x = (ev.start / dur) * w;
      const nw = Math.max(4 * dpr, ((ev.end - ev.start) / dur) * w);
      const y = h - (ev.pitch - minP + 1) * rowH;
      const isActive = playheadSec >= ev.start && playheadSec <= ev.end;
      ctx.fillStyle = isActive ? "#ffffff" : "#ffff5e";
      ctx.fillRect(x, y + 1, nw, Math.max(3 * dpr, rowH - 2));
      ctx.strokeStyle = isActive ? "#ffff5e" : "#000000";
      ctx.lineWidth = isActive ? 1.5 * dpr : 0.8 * dpr;
      ctx.strokeRect(x, y + 1, nw, Math.max(3 * dpr, rowH - 2));
    }

    if (playheadSec > 0) {
      const px = Math.min(w, (playheadSec / dur) * w);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }

  // --- Sheet Music Rendering (Verovio WASM with automatic SVG fallback) ---
  function renderSheetMusic() {
    if (!els.scoreSurface) return;
    if (state.verovioStatus === "ready" && state.verovioToolkit && state.musicXml) {
      try {
        state.verovioToolkit.setOptions({
          scale: 38,
          pageWidth: 2100,
          adjustPageHeight: true,
          breaks: "auto",
          footer: "none",
          header: "auto",
        });
        state.verovioToolkit.loadData(state.musicXml);
        const pages = Math.max(1, state.verovioToolkit.getPageCount());
        let html = "";
        for (let p = 1; p <= Math.min(pages, 4); p++) {
          html += state.verovioToolkit.renderToSVG(p);
        }
        state.sheetSvg = html;
        els.scoreSurface.innerHTML = html;
        return;
      } catch {
        // Fall through to built-in SVG staff renderer
      }
    }

    const svg = F.renderFallbackStaffSvg(state.stemMode, state.events, state.bpm);
    state.sheetSvg = svg;
    els.scoreSurface.innerHTML = svg;
  }

  function initVerovioOptional() {
    if (typeof global.verovio === "undefined") {
      state.verovioStatus = "fallback";
      updateStats();
      return;
    }
    try {
      global.verovio.module.onRuntimeInitialized = () => {
        state.verovioToolkit = new global.verovio.toolkit();
        state.verovioStatus = "ready";
        if (state.musicXml) renderSheetMusic();
        updateStats();
      };
    } catch {
      state.verovioStatus = "fallback";
    }
  }

  // --- Playback ---
  function stopPlayback() {
    state.playbackMode = null;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    if (state.playTimerId) clearTimeout(state.playTimerId);
    state.activeNodes.forEach((n) => {
      try { n.stop(); } catch {}
    });
    state.activeNodes = [];
    drawWaveform(0);
    drawPianoRoll(0);
  }

  function startPlayheadLoop() {
    const ctx = getAudioCtx();
    const tick = () => {
      if (!state.playbackMode) return;
      const elapsed = ctx.currentTime - state.playStartCtxTime;
      if (elapsed >= state.playDuration) {
        stopPlayback();
        return;
      }
      drawWaveform(elapsed);
      drawPianoRoll(elapsed);
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function playStemAudio() {
    if (!state.stemSamples) return;
    stopPlayback();
    const ctx = getAudioCtx();
    const buf = ctx.createBuffer(1, state.stemSamples.length, state.stemSampleRate);
    buf.getChannelData(0).set(state.stemSamples);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    const now = ctx.currentTime + 0.03;
    src.start(now);
    state.activeNodes.push(src);
    state.playbackMode = "audio";
    state.playStartCtxTime = now;
    state.playDuration = buf.duration;
    startPlayheadLoop();
  }

  function playTranscribedMidi() {
    if (!state.events.length) return;
    stopPlayback();
    const ctx = getAudioCtx();
    const now = ctx.currentTime + 0.04;
    const isDrum = state.stemMode === "drums";

    for (const ev of state.events) {
      const t0 = now + ev.start;
      const dur = Math.max(0.06, ev.end - ev.start);
      const osc = ctx.createOscillator();
      const g = ctx.createGain();

      if (isDrum) {
        osc.type = ev.pitch === 36 ? "sine" : "triangle";
        osc.frequency.setValueAtTime(ev.pitch === 36 ? 120 : ev.pitch === 42 ? 950 : 280, t0);
        if (ev.pitch === 36) osc.frequency.exponentialRampToValueAtTime(42, t0 + 0.12);
      } else {
        osc.type = state.stemMode === "bass" ? "triangle" : "sawtooth";
        osc.frequency.setValueAtTime(440 * Math.pow(2, (ev.pitch - 69) / 12), t0);
      }

      const amp = Math.min(0.22, ((ev.velocity || 85) / 127) * 0.22);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(amp, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = isDrum ? 4000 : 2400;

      osc.connect(filter);
      filter.connect(g);
      g.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
      state.activeNodes.push(osc);
    }

    const total = Math.max(1, state.originalBuffer ? state.originalBuffer.duration : 6);
    state.playbackMode = "midi";
    state.playStartCtxTime = now;
    state.playDuration = total;
    startPlayheadLoop();
  }

  // --- File Loading & Downloads ---
  async function loadAudioFile(file) {
    if (!file) return;
    stopPlayback();
    setStatus(`Decoding ${file.name}…`);
    try {
      const ctx = getAudioCtx();
      const arr = await file.arrayBuffer();
      state.originalBuffer = await ctx.decodeAudioData(arr);
      state.trackTitle = file.name.replace(/\.[^.]+$/, "");
      await processStemAndTranscribe(true);
    } catch (err) {
      setStatus(`Could not decode audio: ${err.message || err}`);
    }
  }

  async function loadDemo(kind) {
    stopPlayback();
    setStatus(`Synthesizing ${kind} demo…`);
    state.originalBuffer = await generateDemoAudio(kind);
    if (kind === "guitar-riff") {
      selectStemMode("guitar", false);
      els.suppressHarmonics.checked = true;
      els.monophonicMode.checked = true;
    } else if (kind === "bass-drums") {
      selectStemMode("bass", false);
      els.suppressHarmonics.checked = true;
      els.monophonicMode.checked = true;
    } else {
      selectStemMode("piano", false);
      els.suppressHarmonics.checked = false;
      els.monophonicMode.checked = false;
    }
    await processStemAndTranscribe(true);
  }

  function selectStemMode(mode, runPipeline = true) {
    state.stemMode = mode;
    document.querySelectorAll(".stem-pill").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.stem === mode);
    });
    if (runPipeline) processStemAndTranscribe(false);
  }

  function downloadBlob(data, filename, mime) {
    const blob = new Blob([data], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function wireEvents() {
    els.dropzone.addEventListener("click", () => els.fileInput.click());
    els.fileInput.addEventListener("change", (e) => loadAudioFile(e.target.files[0]));
    els.dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      els.dropzone.classList.add("dragover");
    });
    els.dropzone.addEventListener("dragleave", () => els.dropzone.classList.remove("dragover"));
    els.dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      els.dropzone.classList.remove("dragover");
      if (e.dataTransfer.files[0]) loadAudioFile(e.dataTransfer.files[0]);
    });

    document.querySelectorAll(".demo-btn").forEach((btn) => {
      btn.addEventListener("click", () => loadDemo(btn.dataset.demo));
    });

    document.querySelectorAll(".stem-pill").forEach((btn) => {
      btn.addEventListener("click", () => selectStemMode(btn.dataset.stem, true));
    });

    els.minNoteRange.addEventListener("input", () => {
      els.minNoteVal.textContent = `${els.minNoteRange.value} ms`;
    });
    els.sensitivityRange.addEventListener("input", () => {
      els.sensitivityVal.textContent = Number(els.sensitivityRange.value).toFixed(2);
    });

    els.retranscribeBtn.addEventListener("click", retranscribeOnly);
    [els.quantizeSelect, els.suppressHarmonics, els.monophonicMode].forEach((el) => {
      el.addEventListener("change", retranscribeOnly);
    });

    els.playAudioBtn.addEventListener("click", playStemAudio);
    els.playMidiBtn.addEventListener("click", playTranscribedMidi);
    els.stopBtn.addEventListener("click", stopPlayback);

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const tab = btn.dataset.tab;
        state.activeTab = tab;
        els.pianoRollPanel.classList.toggle("hidden", tab !== "piano-roll");
        els.sheetPanel.classList.toggle("hidden", tab !== "sheet-music");
        if (tab === "piano-roll") drawPianoRoll(0);
      });
    });

    els.dlMidiBtn.addEventListener("click", () => {
      if (!state.events.length) return;
      const bytes = F.buildMidiBytes(state.events, state.stemMode, state.bpm);
      downloadBlob(bytes, `${state.stemMode}.mid`, "audio/midi");
    });

    els.dlXmlBtn.addEventListener("click", () => {
      if (!state.musicXml) return;
      downloadBlob(state.musicXml, `${state.stemMode}.musicxml`, "application/vnd.recordare.musicxml+xml");
    });

    els.dlSvgBtn.addEventListener("click", () => {
      if (!state.sheetSvg) return;
      downloadBlob(state.sheetSvg, `${state.stemMode}_sheet.svg`, "image/svg+xml");
    });

    els.dlWavBtn.addEventListener("click", () => {
      if (!state.stemSamples) return;
      const wav = F.encodeWav(state.stemSamples, state.stemSampleRate);
      downloadBlob(wav, `${state.stemMode}_stem.wav`, "audio/wav");
    });

    global.addEventListener("resize", () => {
      drawWaveform(0);
      drawPianoRoll(0);
    });
  }

  function init() {
    Object.assign(els, {
      statusBanner: $("status-banner"),
      dropzone: $("dropzone"),
      fileInput: $("audio-file-input"),
      bpmInput: $("bpm-input"),
      autoBpmCheck: $("auto-bpm-check"),
      quantizeSelect: $("quantize-select"),
      minNoteRange: $("min-note-range"),
      minNoteVal: $("min-note-val"),
      sensitivityRange: $("sensitivity-range"),
      sensitivityVal: $("sensitivity-val"),
      minMidiInput: $("min-midi-input"),
      maxMidiInput: $("max-midi-input"),
      suppressHarmonics: $("suppress-harmonics"),
      monophonicMode: $("monophonic-mode"),
      retranscribeBtn: $("retranscribe-btn"),
      playAudioBtn: $("play-audio-btn"),
      playMidiBtn: $("play-midi-btn"),
      stopBtn: $("stop-btn"),
      waveformCanvas: $("waveform-canvas"),
      pianoRollCanvas: $("piano-roll-canvas"),
      pianoRollPanel: $("piano-roll-panel"),
      sheetPanel: $("sheet-panel"),
      scoreSurface: $("score-surface"),
      statNotes: $("stat-notes"),
      statBpm: $("stat-bpm"),
      statDuration: $("stat-duration"),
      statEngine: $("stat-engine"),
      dlMidiBtn: $("dl-midi-btn"),
      dlXmlBtn: $("dl-xml-btn"),
      dlSvgBtn: $("dl-svg-btn"),
      dlWavBtn: $("dl-wav-btn"),
    });

    wireEvents();
    initVerovioOptional();
    loadDemo("guitar-riff");
  }

  document.addEventListener("DOMContentLoaded", init);
})(window);
