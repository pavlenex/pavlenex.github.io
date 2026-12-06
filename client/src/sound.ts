import type { CharacterId } from "./characters";

type StudioAudioState = {
  ctx: AudioContext;
  timer: number;
  master: GainNode;
  bus: GainNode;
};

const midiToHz = (note: number) => 440 * 2 ** ((note - 69) / 12);

export class StudioSound {
  private state: StudioAudioState | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  get isRunning(): boolean {
    return this.state?.ctx.state === "running";
  }

  async start(): Promise<boolean> {
    if (this.state) {
      if (this.state.ctx.state === "suspended") {
        try {
          await this.state.ctx.resume();
        } catch {
          return false;
        }
      }
      return this.state.ctx.state === "running";
    }

    try {
      const ctx = new AudioContext();
      const bpm = 108;
      const sixteenth = 60 / bpm / 4;
      const lookAhead = 0.18;
      let nextTime = ctx.currentTime + 0.05;
      let step = 0;

      const master = ctx.createGain();
      const compressor = ctx.createDynamicsCompressor();
      const bus = ctx.createGain();

      master.gain.setValueAtTime(0.0001, ctx.currentTime);
      compressor.threshold.value = -16;
      compressor.knee.value = 18;
      compressor.ratio.value = 3.5;
      compressor.attack.value = 0.006;
      compressor.release.value = 0.2;
      bus.gain.value = 0.78;

      bus.connect(compressor).connect(master).connect(ctx.destination);

      const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = noise;

      const playKick = (time: number, vel = 1) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(126, time);
        osc.frequency.exponentialRampToValueAtTime(46, time + 0.11);
        gain.gain.setValueAtTime(0.46 * vel, time);
        gain.gain.exponentialRampToValueAtTime(0.0008, time + 0.22);
        osc.connect(gain).connect(bus);
        osc.start(time);
        osc.stop(time + 0.24);
      };

      const playRim = (time: number) => {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(420, time);
        osc.frequency.exponentialRampToValueAtTime(195, time + 0.028);
        filter.type = "bandpass";
        filter.frequency.value = 1100;
        filter.Q.value = 1.4;
        gain.gain.setValueAtTime(0.16, time);
        gain.gain.exponentialRampToValueAtTime(0.0008, time + 0.055);
        osc.connect(filter).connect(gain).connect(bus);
        osc.start(time);
        osc.stop(time + 0.065);
      };

      const playShaker = (time: number, accent = false) => {
        if (!this.noiseBuffer) return;
        const src = ctx.createBufferSource();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        src.buffer = this.noiseBuffer;
        filter.type = "bandpass";
        filter.frequency.value = accent ? 6800 : 8200;
        filter.Q.value = 1.8;
        const dur = accent ? 0.065 : 0.032;
        gain.gain.setValueAtTime(accent ? 0.038 : 0.02, time);
        gain.gain.exponentialRampToValueAtTime(0.0008, time + dur);
        src.connect(filter).connect(gain).connect(bus);
        src.start(time);
        src.stop(time + dur + 0.01);
      };

      const playWarmBass = (time: number, midi: number, durSteps = 1.6) => {
        const osc = ctx.createOscillator();
        const sub = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        const hz = midiToHz(midi);
        const dur = sixteenth * durSteps;
        osc.type = "triangle";
        sub.type = "sine";
        osc.frequency.value = hz;
        sub.frequency.value = hz * 0.5;
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(520, time);
        filter.frequency.exponentialRampToValueAtTime(160, time + dur * 0.85);
        gain.gain.setValueAtTime(0.14, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
        osc.connect(filter);
        sub.connect(filter);
        filter.connect(gain).connect(bus);
        osc.start(time);
        sub.start(time);
        osc.stop(time + dur + 0.02);
        sub.stop(time + dur + 0.02);
      };

      const playRhodesChord = (time: number, notes: number[], durSteps = 3.5) => {
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        const dur = sixteenth * durSteps;
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(1550, time);
        filter.frequency.exponentialRampToValueAtTime(620, time + dur);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.linearRampToValueAtTime(0.034, time + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0008, time + dur);
        filter.connect(gain).connect(bus);

        for (const note of notes) {
          const osc = ctx.createOscillator();
          const tine = ctx.createOscillator();
          const tineGain = ctx.createGain();
          const hz = midiToHz(note);
          osc.type = "sine";
          osc.frequency.value = hz;
          tine.type = "triangle";
          tine.frequency.value = hz * 2;
          tineGain.gain.setValueAtTime(0.18, time);
          tineGain.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
          osc.connect(filter);
          tine.connect(tineGain).connect(filter);
          osc.start(time);
          tine.start(time);
          osc.stop(time + dur + 0.02);
          tine.stop(time + dur + 0.02);
        }
      };

      // Warm Fmaj9 -> Em7 -> Dm9 -> G13 progression
      const chords = [
        [60, 64, 67, 71], // Cmaj7/F feel
        [59, 62, 67, 71], // Em7
        [57, 60, 64, 69], // Dm9 upper
        [59, 62, 65, 69], // G13 upper
      ];
      const roots = [41, 40, 38, 43];
      const bassSteps: Array<number | null> = [
        0, null, null, 0, null, null, 7, null,
        0, null, 12, null, null, 7, null, null,
      ];

      const timer = window.setInterval(() => {
        if (ctx.state !== "running") return;
        while (nextTime < ctx.currentTime + lookAhead) {
          const s = step % 16;
          const bar = Math.floor(step / 16) % 4;
          const swing = s % 2 === 1 ? sixteenth * 0.14 : 0;
          const t = nextTime + swing;

          if (s === 0 || s === 10) playKick(t, s === 0 ? 1 : 0.78);
          if (s === 4 || s === 12) playRim(t);
          if (s % 2 === 1) playShaker(t, s === 7 || s === 15);
          const bOff = bassSteps[s];
          if (bOff !== null) playWarmBass(t, roots[bar] + bOff, s === 0 ? 2.2 : 1.4);
          if (s === 0) playRhodesChord(t, chords[bar], 5.5);
          if (s === 6 || s === 14) playRhodesChord(t, chords[bar], 2.2);

          step += 1;
          nextTime += sixteenth;
        }
      }, 75);

      this.state = { ctx, timer, master, bus };
      master.gain.exponentialRampToValueAtTime(0.24, ctx.currentTime + 0.12);
      try {
        await ctx.resume();
      } catch {}
      return ctx.state === "running";
    } catch {
      return false;
    }
  }

  stop(): void {
    if (!this.state) return;
    const { ctx, timer, master } = this.state;
    this.state = null;
    clearInterval(timer);
    const finish = () => {
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), now);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      window.setTimeout(() => void ctx.close(), 100);
    };
    if (ctx.state === "suspended") {
      void ctx.resume().then(finish).catch(() => void ctx.close());
    } else {
      finish();
    }
  }

  suspend(): void {
    if (this.state && this.state.ctx.state === "running") {
      void this.state.ctx.suspend();
    }
  }

  resume(): void {
    if (this.state && this.state.ctx.state === "suspended") {
      void this.state.ctx.resume();
    }
  }

  playSwitchTick(): void {
    if (!this.state || this.state.ctx.state !== "running") return;
    const { ctx, bus } = this.state;
    const now = ctx.currentTime + 0.005;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(780, now + 0.045);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.06);
    osc.connect(gain).connect(bus);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  playCharacterAccent(id: CharacterId): void {
    if (!this.state || this.state.ctx.state !== "running") return;
    const { ctx, bus } = this.state;
    const now = ctx.currentTime + 0.01;

    const notePluck = (midi: number, offset: number, dur = 0.16, type: OscillatorType = "triangle", vol = 0.065) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(midiToHz(midi), now + offset);
      gain.gain.setValueAtTime(vol, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + offset + dur);
      osc.connect(gain).connect(bus);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    };

    switch (id) {
      case "avo":
        notePluck(65, 0, 0.14, "sine");
        notePluck(72, 0.06, 0.16, "sine");
        notePluck(77, 0.12, 0.22, "triangle");
        break;
      case "apricot":
        [60, 64, 67, 72, 76].forEach((n, i) => notePluck(n, i * 0.048, 0.22, "triangle", 0.055));
        break;
      case "hatopus":
        [67, 71, 74, 79, 76, 72].forEach((n, i) => notePluck(n, i * 0.042, 0.15, "sine", 0.06));
        break;
      case "pm1":
        // Classic boot-up fifths shimmer
        [55, 62, 67, 74, 79].forEach((n, i) => notePluck(n, i * 0.035, 0.34, "sine", 0.05));
        break;
      case "routary":
        // Dual-tone brass telephone bell shimmer
        for (let i = 0; i < 5; i += 1) {
          notePluck(79, i * 0.055, 0.06, "triangle", 0.05);
          notePluck(83, i * 0.055 + 0.025, 0.06, "sine", 0.05);
        }
        break;
      case "potato":
        notePluck(69, 0, 0.12, "triangle", 0.07);
        notePluck(76, 0.07, 0.14, "triangle", 0.07);
        notePluck(81, 0.14, 0.26, "sine", 0.075);
        break;
    }
  }
}
