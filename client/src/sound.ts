type ClubAudioState = {
  ctx: AudioContext;
  timer: number;
  master: GainNode;
  accent: () => void;
};

const midiToFrequency = (note: number) => 440 * 2 ** ((note - 69) / 12);

export class StudioSound {
  private audio: ClubAudioState | null = null;

  get isRunning(): boolean {
    return this.audio?.ctx.state === "running";
  }

  async start(): Promise<boolean> {
    if (this.audio) {
      if (this.audio.ctx.state === "suspended") {
        try {
          await this.audio.ctx.resume();
        } catch {
          return false;
        }
      }
      return this.audio.ctx.state === "running";
    }

    try {
      const ctx = new AudioContext();
      const bpm = 118;
      const sixteenth = 60 / bpm / 4;
      const lookAhead = 0.2;
      let next = ctx.currentTime + 0.06;
      let step = 0;

      const master = ctx.createGain();
      const compressor = ctx.createDynamicsCompressor();
      const musicBus = ctx.createGain();
      master.gain.setValueAtTime(0.0001, ctx.currentTime);
      compressor.threshold.value = -18;
      compressor.knee.value = 14;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.18;
      musicBus.gain.value = 0.82;
      musicBus.connect(compressor).connect(master).connect(ctx.destination);

      const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const noiseData = noise.getChannelData(0);
      for (let i = 0; i < noiseData.length; i += 1) {
        noiseData[i] = Math.random() * 2 - 1;
      }

      const kick = (time: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(155, time);
        osc.frequency.exponentialRampToValueAtTime(44, time + 0.12);
        gain.gain.setValueAtTime(0.86, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.23);
        osc.connect(gain).connect(musicBus);
        osc.start(time);
        osc.stop(time + 0.25);
      };

      const hat = (time: number, open = false, velocity = 1) => {
        const source = ctx.createBufferSource();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        const duration = open ? 0.14 : 0.035;
        source.buffer = noise;
        filter.type = "highpass";
        filter.frequency.value = open ? 5200 : 7200;
        gain.gain.setValueAtTime((open ? 0.065 : 0.045) * velocity, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
        source.connect(filter).connect(gain).connect(musicBus);
        source.start(time);
        source.stop(time + duration + 0.01);
      };

      const clap = (time: number) => {
        const source = ctx.createBufferSource();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        source.buffer = noise;
        filter.type = "bandpass";
        filter.frequency.value = 1650;
        filter.Q.value = 0.7;
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.linearRampToValueAtTime(0.13, time + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.15);
        source.connect(filter).connect(gain).connect(musicBus);
        source.start(time);
        source.stop(time + 0.17);
      };

      const bassNote = (time: number, note: number) => {
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        const saw = ctx.createOscillator();
        const sine = ctx.createOscillator();
        const frequency = midiToFrequency(note);
        saw.type = "sawtooth";
        sine.type = "sine";
        saw.frequency.value = frequency;
        sine.frequency.value = frequency / 2;
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(950, time);
        filter.frequency.exponentialRampToValueAtTime(170, time + sixteenth * 0.82);
        gain.gain.setValueAtTime(0.13, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + sixteenth * 0.9);
        saw.connect(filter);
        sine.connect(filter);
        filter.connect(gain).connect(musicBus);
        saw.start(time);
        sine.start(time);
        saw.stop(time + sixteenth);
        sine.stop(time + sixteenth);
      };

      const chord = (time: number, notes: number[]) => {
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2100, time);
        filter.frequency.exponentialRampToValueAtTime(650, time + 0.13);
        gain.gain.setValueAtTime(0.027, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
        filter.connect(gain).connect(musicBus);
        for (const note of notes) {
          const osc = ctx.createOscillator();
          osc.type = "triangle";
          osc.frequency.value = midiToFrequency(note);
          osc.connect(filter);
          osc.start(time);
          osc.stop(time + 0.18);
        }
      };

      const flourish = (time: number) => {
        const gain = ctx.createGain();
        const osc = ctx.createOscillator();
        osc.type = "square";
        osc.frequency.setValueAtTime(midiToFrequency(69), time);
        osc.frequency.exponentialRampToValueAtTime(midiToFrequency(81), time + 0.18);
        gain.gain.setValueAtTime(0.035, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.21);
        osc.connect(gain).connect(musicBus);
        osc.start(time);
        osc.stop(time + 0.23);
      };

      const roots = [45, 41, 36, 43];
      const bassPattern: Array<number | null> = [
        0, null, 0, 7, null, 0, 12, null, 0, null, 7, null, 12, 7, null, 0,
      ];
      const chords = [
        [57, 60, 64, 67],
        [53, 57, 60, 64],
        [48, 52, 55, 59],
        [55, 59, 62, 65],
      ];

      const timer = window.setInterval(() => {
        if (ctx.state !== "running") return;
        while (next < ctx.currentTime + lookAhead) {
          const barStep = step % 16;
          const bar = Math.floor(step / 16) % 4;
          if (barStep % 4 === 0) kick(next);
          if (barStep === 4 || barStep === 12) clap(next);
          if (barStep % 2 === 1) hat(next, false, barStep % 4 === 1 ? 0.82 : 1);
          if (barStep === 6 || barStep === 14) hat(next, true, 0.8);
          const offset = bassPattern[barStep];
          if (offset !== null) bassNote(next, roots[bar] + offset);
          if (barStep === 2 || barStep === 10) chord(next, chords[bar]);
          if (step % 64 === 62) flourish(next);
          step += 1;
          next += sixteenth;
        }
      }, 80);

      this.audio = {
        ctx,
        timer,
        master,
        accent: () => flourish(ctx.currentTime + 0.015),
      };
      master.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 0.08);
      try {
        await ctx.resume();
      } catch {}
      return ctx.state === "running";
    } catch {
      return false;
    }
  }

  stop(): void {
    if (!this.audio) return;
    const { ctx, timer, master } = this.audio;
    this.audio = null;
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
    if (this.audio && this.audio.ctx.state === "running") {
      void this.audio.ctx.suspend();
    }
  }

  resume(): void {
    if (this.audio && this.audio.ctx.state === "suspended") {
      void this.audio.ctx.resume();
    }
  }

  playAccent(): void {
    if (this.audio && this.audio.ctx.state === "running") {
      this.audio.accent();
    }
  }
}
