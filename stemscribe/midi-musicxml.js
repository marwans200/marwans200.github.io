/* MIDI binary writer, 16-bit WAV encoder, MusicXML generator & SVG staff renderer */
(function (global) {
  "use strict";

  const INSTRUMENT_MIDI_PROGRAMS = {
    vocals: { program: 52, isDrum: false, label: "Vocals", clef: "G", line: 2, octaveChange: 0 },
    guitar: { program: 29, isDrum: false, label: "Guitar", clef: "G", line: 2, octaveChange: -1 },
    "guitar+other": { program: 30, isDrum: false, label: "Guitar + Other", clef: "G", line: 2, octaveChange: -1 },
    bass: { program: 33, isDrum: false, label: "Bass", clef: "F", line: 4, octaveChange: 0 },
    piano: { program: 0, isDrum: false, label: "Piano", clef: "G", line: 2, octaveChange: 0 },
    other: { program: 26, isDrum: false, label: "Other", clef: "G", line: 2, octaveChange: 0 },
    full: { program: 26, isDrum: false, label: "Full Mix", clef: "G", line: 2, octaveChange: 0 },
    drums: { program: 0, isDrum: true, label: "Drums", clef: "percussion", line: 2, octaveChange: 0 },
  };

  const NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

  function midiToName(midi) {
    const m = Math.max(0, Math.min(127, Math.round(midi)));
    const oct = Math.floor(m / 12) - 1;
    return NOTE_NAMES_SHARP[m % 12] + oct;
  }

  function encodeVarLen(value) {
    let v = Math.max(0, Math.floor(value));
    const bytes = [v & 0x7f];
    while ((v >>= 7) > 0) {
      bytes.unshift((v & 0x7f) | 0x80);
    }
    return bytes;
  }

  function pushUint32BE(arr, val) {
    arr.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
  }

  function pushUint16BE(arr, val) {
    arr.push((val >>> 8) & 0xff, val & 0xff);
  }

  function buildMidiBytes(events, stemName, bpm) {
    const ppq = 480;
    const tempoBpm = Math.max(30, Math.min(240, Number(bpm) || 120));
    const mpqn = Math.round(60000000 / tempoBpm);
    const info = INSTRUMENT_MIDI_PROGRAMS[stemName] || INSTRUMENT_MIDI_PROGRAMS.other;
    const channel = info.isDrum ? 9 : 0;

    // Tempo track (Track 0)
    const tempoTrack = [
      0x00, 0xff, 0x51, 0x03,
      (mpqn >>> 16) & 0xff,
      (mpqn >>> 8) & 0xff,
      mpqn & 0xff,
      0x00, 0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08, // 4/4 time
      0x00, 0xff, 0x2f, 0x00,
    ];

    // Note track (Track 1)
    const noteTrack = [];
    const nameBytes = Array.from(new TextEncoder().encode(info.label));
    noteTrack.push(0x00, 0xff, 0x03, ...encodeVarLen(nameBytes.length), ...nameBytes);
    if (!info.isDrum) {
      noteTrack.push(0x00, 0xc0 | channel, info.program & 0x7f);
    }

    const secToTicks = (s) => Math.max(0, Math.round((s * tempoBpm / 60) * ppq));
    const rawMsgs = [];
    for (const ev of events) {
      const tOn = secToTicks(ev.start);
      const tOff = Math.max(tOn + 24, secToTicks(ev.end));
      const pitch = Math.max(0, Math.min(127, Math.round(ev.pitch)));
      const vel = Math.max(1, Math.min(127, Math.round(ev.velocity || 90)));
      rawMsgs.push({ tick: tOn, type: 0x90 | channel, d1: pitch, d2: vel, order: 1 });
      rawMsgs.push({ tick: tOff, type: 0x80 | channel, d1: pitch, d2: 0, order: 0 });
    }
    rawMsgs.sort((a, b) => a.tick - b.tick || a.order - b.order || a.d1 - b.d1);

    let lastTick = 0;
    for (const m of rawMsgs) {
      const delta = Math.max(0, m.tick - lastTick);
      lastTick = m.tick;
      noteTrack.push(...encodeVarLen(delta), m.type, m.d1, m.d2);
    }
    noteTrack.push(0x00, 0xff, 0x2f, 0x00);

    const out = [];
    // MThd header (Type 1, 2 tracks, 480 PPQ)
    out.push(0x4d, 0x54, 0x68, 0x64);
    pushUint32BE(out, 6);
    pushUint16BE(out, 1);
    pushUint16BE(out, 2);
    pushUint16BE(out, ppq);

    for (const trk of [tempoTrack, noteTrack]) {
      out.push(0x4d, 0x54, 0x72, 0x6b);
      pushUint32BE(out, trk.length);
      out.push(...trk);
    }

    return new Uint8Array(out);
  }

  function encodeWav(samples, sampleRate) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, numSamples * 2, true);

    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
    return new Uint8Array(buffer);
  }

  function midiToPitchParts(midi) {
    const names = [
      { step: "C", alter: 0 },
      { step: "C", alter: 1 },
      { step: "D", alter: 0 },
      { step: "D", alter: 1 },
      { step: "E", alter: 0 },
      { step: "F", alter: 0 },
      { step: "F", alter: 1 },
      { step: "G", alter: 0 },
      { step: "G", alter: 1 },
      { step: "A", alter: 0 },
      { step: "A", alter: 1 },
      { step: "B", alter: 0 },
    ];
    const m = Math.max(0, Math.min(127, Math.round(midi)));
    const pc = m % 12;
    const octave = Math.floor(m / 12) - 1;
    return { step: names[pc].step, alter: names[pc].alter, octave };
  }

  const DURATION_TABLE = [
    { div: 16, type: "whole", dot: false },
    { div: 12, type: "half", dot: true },
    { div: 8, type: "half", dot: false },
    { div: 6, type: "quarter", dot: true },
    { div: 4, type: "quarter", dot: false },
    { div: 3, type: "eighth", dot: true },
    { div: 2, type: "eighth", dot: false },
    { div: 1, type: "16th", dot: false },
  ];

  function splitDivisions(totalDiv) {
    const pieces = [];
    let rem = Math.max(1, Math.round(totalDiv));
    while (rem > 0) {
      let chosen = DURATION_TABLE[DURATION_TABLE.length - 1];
      for (const cand of DURATION_TABLE) {
        if (cand.div <= rem) {
          chosen = cand;
          break;
        }
      }
      pieces.push(chosen);
      rem -= chosen.div;
    }
    return pieces;
  }

  function escapeXml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function buildMusicXml(stemName, events, bpm, title) {
    const info = INSTRUMENT_MIDI_PROGRAMS[stemName] || INSTRUMENT_MIDI_PROGRAMS.other;
    const tempo = Math.max(30, Math.min(240, Math.round(Number(bpm) || 120)));
    const secPerBeat = 60 / tempo;
    const divisions = 4; // 4 divisions per quarter note -> 16th note = 1 div
    const measureDivs = 16; // 4/4

    // Bucket events by 16th-note tick
    const buckets = new Map();
    for (const ev of events) {
      const startDiv = Math.max(0, Math.round((ev.start / secPerBeat) * divisions));
      const durDiv = Math.max(1, Math.min(16, Math.round(((ev.end - ev.start) / secPerBeat) * divisions)));
      if (!buckets.has(startDiv)) buckets.set(startDiv, []);
      buckets.get(startDiv).push({ pitch: ev.pitch, durDiv });
    }

    const sortedTicks = Array.from(buckets.keys()).sort((a, b) => a - b);
    const timeline = [];
    let cursor = 0;

    for (let i = 0; i < sortedTicks.length; i++) {
      const tick = sortedTicks[i];
      if (tick > cursor) {
        timeline.push({ kind: "rest", start: cursor, dur: tick - cursor });
        cursor = tick;
      }
      const group = buckets.get(tick);
      const nextTick = i + 1 < sortedTicks.length ? sortedTicks[i + 1] : Infinity;
      let dur = Math.max(...group.map((g) => g.durDiv));
      if (tick + dur > nextTick) {
        dur = Math.max(1, nextTick - tick);
      }
      const pitches = Array.from(new Set(group.map((g) => Math.round(g.pitch)))).sort((a, b) => a - b).slice(0, 4);
      timeline.push({ kind: "note", start: cursor, dur, pitches });
      cursor += dur;
    }

    if (timeline.length === 0) {
      timeline.push({ kind: "rest", start: 0, dur: measureDivs });
      cursor = measureDivs;
    }

    // Pad final measure
    const remEnd = cursor % measureDivs;
    if (remEnd !== 0) {
      timeline.push({ kind: "rest", start: cursor, dur: measureDivs - remEnd });
    }

    // Split across measures
    const measures = [];
    let currentMeasure = [];
    let measurePos = 0;

    const pushMeasure = () => {
      measures.push(currentMeasure);
      currentMeasure = [];
      measurePos = 0;
    };

    for (const item of timeline) {
      let remaining = item.dur;
      let firstSlice = true;
      while (remaining > 0) {
        const space = measureDivs - measurePos;
        const take = Math.min(remaining, space);
        const pieces = splitDivisions(take);
        for (let pIdx = 0; pIdx < pieces.length; pIdx++) {
          const piece = pieces[pIdx];
          const isTieStart = item.kind === "note" && (remaining > take || pIdx < pieces.length - 1);
          const isTieStop = item.kind === "note" && (!firstSlice || pIdx > 0);
          currentMeasure.push({
            kind: item.kind,
            pitches: item.pitches,
            div: piece.div,
            type: piece.type,
            dot: piece.dot,
            tieStart: isTieStart,
            tieStop: isTieStop,
          });
        }
        measurePos += take;
        remaining -= take;
        firstSlice = false;
        if (measurePos >= measureDivs) pushMeasure();
      }
    }
    if (currentMeasure.length > 0) pushMeasure();

    const safeTitle = escapeXml(title ? `${title} — ${info.label}` : `StemScribe Web — ${info.label}`);
    const octaveXml = info.octaveChange ? `<clef-octave-change>${info.octaveChange}</clef-octave-change>` : "";

    let xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>${safeTitle}</work-title></work>
  <identification>
    <creator type="software">StemScribe Web</creator>
  </identification>
  <part-list>
    <score-part id="P1">
      <part-name>${escapeXml(info.label)}</part-name>
    </score-part>
  </part-list>
  <part id="P1">
`;

    measures.forEach((items, idx) => {
      xml += `    <measure number="${idx + 1}">\n`;
      if (idx === 0) {
        xml += `      <attributes>
        <divisions>${divisions}</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef>
          <sign>${info.clef}</sign>
          <line>${info.line}</line>
          ${octaveXml}
        </clef>
      </attributes>
      <direction placement="above">
        <direction-type>
          <metronome><beat-unit>quarter</beat-unit><per-minute>${tempo}</per-minute></metronome>
        </direction-type>
        <sound tempo="${tempo}"/>
      </direction>\n`;
      }

      for (const el of items) {
        if (el.kind === "rest") {
          xml += `      <note><rest/><duration>${el.div}</duration><type>${el.type}</type>${el.dot ? "<dot/>" : ""}</note>\n`;
        } else {
          el.pitches.forEach((midi, pIndex) => {
            const { step, alter, octave } = midiToPitchParts(midi);
            xml += `      <note>\n`;
            if (pIndex > 0) xml += `        <chord/>\n`;
            if (info.isDrum) {
              const drumDisp = midi === 36 ? { s: "F", o: 4 } : midi === 42 ? { s: "G", o: 5 } : { s: "C", o: 5 };
              xml += `        <unpitched><display-step>${drumDisp.s}</display-step><display-octave>${drumDisp.o}</display-octave></unpitched>\n`;
            } else {
              xml += `        <pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>${octave}</octave></pitch>\n`;
            }
            xml += `        <duration>${el.div}</duration>\n`;
            if (el.tieStop) xml += `        <tie type="stop"/>\n`;
            if (el.tieStart) xml += `        <tie type="start"/>\n`;
            xml += `        <type>${el.type}</type>\n`;
            if (el.dot) xml += `        <dot/>\n`;
            if (info.isDrum && midi === 42) xml += `        <notehead>x</notehead>\n`;
            xml += `      </note>\n`;
          });
        }
      }

      if (idx === measures.length - 1) {
        xml += `      <barline location="right"><bar-style>light-heavy</bar-style></barline>\n`;
      }
      xml += `    </measure>\n`;
    });

    xml += `  </part>\n</score-partwise>\n`;
    return xml;
  }

  // Fallback clean SVG staff engraver when Verovio WASM is unavailable/offline
  function renderFallbackStaffSvg(stemName, events, bpm) {
    const info = INSTRUMENT_MIDI_PROGRAMS[stemName] || INSTRUMENT_MIDI_PROGRAMS.other;
    const tempo = Math.max(30, Math.min(240, Number(bpm) || 120));
    const secPerBeat = 60 / tempo;

    // Diatonic step index from C0
    const STEP_IDX = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
    const midiToDiatonic = (midi) => {
      const p = midiToPitchParts(midi);
      return {
        pos: p.octave * 7 + STEP_IDX[p.step],
        sharp: p.alter > 0,
        label: p.step + (p.alter ? "#" : "") + p.octave,
      };
    };

    // Reference bottom line of staff in diatonic steps:
    // Treble E4 = 4*7 + 2 = 30 (or 8vb for guitar: E3 = 23)
    // Bass G2 = 2*7 + 4 = 18
    const bottomPos = info.clef === "F" ? 18 : info.octaveChange === -1 ? 23 : 30;
    const clefText = info.clef === "F" ? "𝄢" : info.isDrum ? "𝄥" : "𝄞";

    const maxBeat = events.length
      ? Math.max(4, Math.ceil(Math.max(...events.map((e) => e.end)) / secPerBeat / 4) * 4)
      : 8;
    const measuresCount = Math.max(2, Math.min(32, Math.ceil(maxBeat / 4)));
    const measuresPerRow = 4;
    const rows = Math.ceil(measuresCount / measuresPerRow);

    const width = 940;
    const rowHeight = 148;
    const height = Math.max(220, 74 + rows * rowHeight);
    const leftPad = 24;
    const staffWidth = width - 48;
    const lineGap = 10;

    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`;
    svg += `<rect width="100%" height="100%" fill="#ffffff"/>`;
    svg += `<text x="24" y="30" font-family="Georgia, serif" font-size="18" font-weight="700" fill="#11161d">${escapeXml(info.label)} — ♩= ${Math.round(tempo)} (4/4)</text>`;

    for (let r = 0; r < rows; r++) {
      const topY = 66 + r * rowHeight;
      // 5 staff lines (top = bottomPos + 8, bottom = bottomPos)
      for (let l = 0; l < 5; l++) {
        const y = topY + l * lineGap;
        svg += `<line x1="${leftPad}" y1="${y}" x2="${leftPad + staffWidth}" y2="${y}" stroke="#64748b" stroke-width="1"/>`;
      }

      const clefPad = r === 0 ? 74 : 44;
      svg += `<text x="${leftPad + 6}" y="${topY + 34}" font-size="38" font-family="serif" fill="#0f172a">${clefText}</text>`;
      if (r === 0) {
        svg += `<text x="${leftPad + 44}" y="${topY + 19}" font-size="18" font-weight="700" font-family="serif" fill="#0f172a">4</text>`;
        svg += `<text x="${leftPad + 44}" y="${topY + 39}" font-size="18" font-weight="700" font-family="serif" fill="#0f172a">4</text>`;
      }

      const rowMeasures = Math.min(measuresPerRow, measuresCount - r * measuresPerRow);
      const measWidth = (staffWidth - clefPad) / measuresPerRow;
      for (let m = 0; m <= rowMeasures; m++) {
        const x = leftPad + clefPad + m * measWidth;
        svg += `<line x1="${x}" y1="${topY}" x2="${x}" y2="${topY + 4 * lineGap}" stroke="#334155" stroke-width="${m === rowMeasures && r === rows - 1 ? 2.5 : 1.1}"/>`;
      }
    }

    // Group events by start beat in row/measure coordinates
    for (const ev of events) {
      const beat = ev.start / secPerBeat;
      const measIdx = Math.floor(beat / 4);
      if (measIdx >= measuresCount) continue;
      const row = Math.floor(measIdx / measuresPerRow);
      const col = measIdx % measuresPerRow;
      const beatInMeas = beat - measIdx * 4;
      const clefPad = row === 0 ? 74 : 44;
      const measWidth = (staffWidth - clefPad) / measuresPerRow;
      const x = leftPad + clefPad + col * measWidth + (beatInMeas / 4) * (measWidth - 16) + 12;

      const topY = 66 + row * rowHeight;
      const bottomLineY = topY + 4 * lineGap;
      let d = midiToDiatonic(ev.pitch);
      if (info.isDrum) {
        const drumPos = ev.pitch === 36 ? 31 : ev.pitch === 42 ? 39 : 35;
        d = { pos: drumPos, sharp: false, label: ev.pitch === 36 ? "K" : ev.pitch === 42 ? "H" : "S" };
      }

      const stepsAboveBottom = d.pos - bottomPos;
      const y = bottomLineY - stepsAboveBottom * (lineGap / 2);

      // Ledger lines if outside staff
      if (stepsAboveBottom < 0) {
        for (let s = -2; s >= stepsAboveBottom; s -= 2) {
          const ly = bottomLineY - s * (lineGap / 2);
          svg += `<line x1="${x - 9}" y1="${ly}" x2="${x + 9}" y2="${ly}" stroke="#475569" stroke-width="1"/>`;
        }
      } else if (stepsAboveBottom > 8) {
        for (let s = 10; s <= stepsAboveBottom; s += 2) {
          const ly = bottomLineY - s * (lineGap / 2);
          svg += `<line x1="${x - 9}" y1="${ly}" x2="${x + 9}" y2="${ly}" stroke="#475569" stroke-width="1"/>`;
        }
      }

      const durBeats = (ev.end - ev.start) / secPerBeat;
      const filled = durBeats < 1.5;
      if (d.sharp) {
        svg += `<text x="${x - 13}" y="${y + 4}" font-size="13" font-family="serif" fill="#0f172a">♯</text>`;
      }
      if (info.isDrum && ev.pitch === 42) {
        svg += `<text x="${x - 4}" y="${y + 4}" font-size="13" font-weight="700" font-family="sans-serif" fill="#0f172a">×</text>`;
      } else {
        svg += `<ellipse cx="${x}" cy="${y}" rx="5.2" ry="3.8" transform="rotate(-18 ${x} ${y})" fill="${filled ? "#0f172a" : "#ffffff"}" stroke="#0f172a" stroke-width="1.5"/>`;
      }
      if (durBeats < 3.5) {
        const stemUp = stepsAboveBottom < 4;
        const sx = stemUp ? x + 4.5 : x - 4.5;
        const sy2 = stemUp ? y - 26 : y + 26;
        svg += `<line x1="${sx}" y1="${y}" x2="${sx}" y2="${sy2}" stroke="#0f172a" stroke-width="1.3"/>`;
      }
    }

    svg += `</svg>`;
    return svg;
  }

  global.StemScribeFormats = {
    INSTRUMENT_MIDI_PROGRAMS,
    midiToName,
    buildMidiBytes,
    encodeWav,
    buildMusicXml,
    renderFallbackStaffSvg,
  };
})(window);
