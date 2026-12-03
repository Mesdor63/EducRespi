import { clamp } from './storage.js';

/** Moteur audio enrichi : sons guidés (nappe harmonique, gongs, carillons) avec limiteur. */
export class AudioEngine {
  constructor(getPreferences) {
    this.getPreferences = getPreferences;
    this.context = null;
    this.guided = null;
    this.generation = 0;
  }

  async #ensureContext() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!this.context || this.context.state === 'closed') {
      this.context = new AudioContextClass();
    }
    if (this.context.state !== 'running') {
      try { await this.context.resume(); } catch { /* reprise refusée */ }
    }
    return this.context;
  }

  #teardown(session) {
    if (!session) return;
    const context = this.context;
    const now = context ? context.currentTime : 0;
    const fade = context && context.state === 'running';
    if (fade && session.output) {
      session.output.gain.cancelScheduledValues(now);
      session.output.gain.setValueAtTime(session.output.gain.value, now);
      session.output.gain.linearRampToValueAtTime(0, now + 0.3);
      for (const source of session.sources) {
        try { source.stop(now + 0.4); } catch { /* déjà arrêtée */ }
      }
      setTimeout(() => {
        try { session.output.disconnect(); } catch { /* déjà déconnectée */ }
      }, 500);
    } else {
      try { session.output?.disconnect(); } catch { /* déjà déconnectée */ }
      for (const source of session.sources) {
        try { source.stop(); } catch { /* déjà arrêtée */ }
      }
    }
  }

  async start() {
    const generation = ++this.generation;
    const prefs = this.getPreferences();
    if (!prefs.enabled) {
      this.#teardown(this.guided);
      this.guided = null;
      return;
    }
    const context = await this.#ensureContext();
    if (!context || generation !== this.generation) return;
    try {
      this.#teardown(this.guided);
      const output = context.createGain();
      const volume = context.createGain();

      // Limiteur anti-saturation en sortie
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -2;
      limiter.knee.value = 4;
      limiter.ratio.value = 16;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.12;

      volume.gain.value = 0;
      volume.connect(output);
      output.connect(limiter);
      limiter.connect(context.destination);

      output.gain.setValueAtTime(0, context.currentTime);
      output.gain.linearRampToValueAtTime(1, context.currentTime + 0.25);
      volume.gain.setValueAtTime(clamp(prefs.volume, 0, 100) / 100, context.currentTime);

      const session = { output, volume, sources: [], mode: prefs.mode };

      if (prefs.mode === 'pad') {
        // Note fondamentale amplifiée (174 Hz)
        const osc1 = context.createOscillator();
        const gain1 = context.createGain();
        osc1.type = 'sine';
        osc1.frequency.value = 174;
        gain1.gain.value = 0;
        osc1.connect(gain1);
        gain1.connect(volume);
        osc1.start();
        gain1.gain.setTargetAtTime(1.2, context.currentTime, 0.12);

        // Seconde harmonique douce à l'octave supérieure (348 Hz)
        const osc2 = context.createOscillator();
        const gain2 = context.createGain();
        osc2.type = 'triangle';
        osc2.frequency.value = 348;
        gain2.gain.value = 0;
        osc2.connect(gain2);
        gain2.connect(volume);
        osc2.start();
        gain2.gain.setTargetAtTime(0.35, context.currentTime, 0.15);

        session.sources.push(osc1, osc2);
        session.pad = { osc1, osc2, gain1, gain2 };
      }

      this.guided = session;
    } catch (error) {
      console.warn("EducRespi : sons guidés indisponibles.", error);
      this.#teardown(this.guided);
      this.guided = null;
    }
  }

  stop() {
    this.generation++;
    this.#teardown(this.guided);
    this.guided = null;
  }

  /** Renvoie true si un son de transition a effectivement été déclenché. */
  transition(type) {
    const session = this.guided;
    if (!session || !['gong', 'chime'].includes(session.mode) || !this.context) return false;

    const isChime = session.mode === 'chime';
    const frequencies = isChime
      ? { inhale: 784, holdFull: 988, exhale: 659, holdEmpty: 523 }
      : { inhale: 396, holdFull: 432, exhale: 285, holdEmpty: 256 };

    const baseFreq = frequencies[type] || 330;
    const now = this.context.currentTime;
    const duration = isChime ? 2.8 : 2.0;

    // Voix principale amplifiée
    const osc1 = this.context.createOscillator();
    const gain1 = this.context.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseFreq, now);
    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.linearRampToValueAtTime(isChime ? 1.3 : 1.6, now + 0.05);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc1.connect(gain1);
    gain1.connect(session.volume);

    // Harmonique d'attaque (octave supérieure)
    const osc2 = this.context.createOscillator();
    const gain2 = this.context.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(baseFreq * 2, now);
    gain2.gain.setValueAtTime(0.001, now);
    gain2.gain.linearRampToValueAtTime(isChime ? 0.45 : 0.55, now + 0.03);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.55);
    osc2.connect(gain2);
    gain2.connect(session.volume);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + duration + 0.1);
    osc2.stop(now + duration * 0.6);
    return true;
  }

  update(type, progress) {
    const session = this.guided;
    if (!session?.pad || !this.context) return;
    const ease = clamp(progress, 0, 1);
    const baseFreq = type === 'inhale' ? 174 + 87 * ease :
      type === 'holdFull' ? 261 : type === 'exhale' ? 261 - 87 * ease : 174;
    session.pad.osc1.frequency.setTargetAtTime(baseFreq, this.context.currentTime, 0.04);
    session.pad.osc2.frequency.setTargetAtTime(baseFreq * 2, this.context.currentTime, 0.04);
  }

  setVolume(value) {
    if (this.guided && this.context) {
      this.guided.volume.gain.setTargetAtTime(clamp(value, 0, 100) / 100, this.context.currentTime, 0.03);
    }
  }
}
