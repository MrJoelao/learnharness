export type TimerPreset = "focus" | "short" | "long";

export const PRESET_SECONDS: Record<TimerPreset, number> = {
  focus: 25 * 60,
  short: 5 * 60,
  long: 15 * 60,
};

export const PRESET_LABELS: Record<TimerPreset, { short: string; full: string }> = {
  focus: { short: "Focus", full: "Focus · 25m" },
  short: { short: "Short", full: "Short break · 5m" },
  long: { short: "Long", full: "Long break · 15m" },
};

export interface PersistedTimerState {
  version: 1;
  preset: TimerPreset;
  totalSeconds: number;
  remainingSeconds: number;
  running: boolean;
  endsAtMs: number | null;
  completedToday: number;
  dayKey: string;
}

export interface TimerSnapshot {
  preset: TimerPreset;
  totalSeconds: number;
  remainingSeconds: number;
  running: boolean;
  progress: number;
  completedToday: number;
  finished: boolean;
}

const STORAGE_KEY = "lh:focus-timer:v1";

function localDayKey(nowMs: number): string {
  const date = new Date(nowMs);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function createInitialState(nowMs = Date.now()): PersistedTimerState {
  return {
    version: 1,
    preset: "focus",
    totalSeconds: PRESET_SECONDS.focus,
    remainingSeconds: PRESET_SECONDS.focus,
    running: false,
    endsAtMs: null,
    completedToday: 0,
    dayKey: localDayKey(nowMs),
  };
}

function isPreset(value: unknown): value is TimerPreset {
  return value === "focus" || value === "short" || value === "long";
}

export function parsePersistedState(raw: string | null, nowMs = Date.now()): PersistedTimerState {
  const fallback = createInitialState(nowMs);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedTimerState> | null;
    if (!parsed || parsed.version !== 1 || !isPreset(parsed.preset)) return fallback;
    const today = localDayKey(nowMs);
    const completedToday = parsed.dayKey === today && typeof parsed.completedToday === "number" && parsed.completedToday >= 0
      ? Math.floor(parsed.completedToday)
      : 0;
    const totalSeconds = typeof parsed.totalSeconds === "number" && parsed.totalSeconds > 0
      ? Math.floor(parsed.totalSeconds)
      : PRESET_SECONDS[parsed.preset];
    const remainingSeconds = typeof parsed.remainingSeconds === "number" && parsed.remainingSeconds >= 0
      ? Math.min(totalSeconds, Math.floor(parsed.remainingSeconds))
      : totalSeconds;
    const running = parsed.running === true && typeof parsed.endsAtMs === "number" && Number.isFinite(parsed.endsAtMs);
    return {
      version: 1,
      preset: parsed.preset,
      totalSeconds,
      remainingSeconds,
      running,
      endsAtMs: running ? parsed.endsAtMs! : null,
      completedToday,
      dayKey: today,
    };
  } catch {
    return fallback;
  }
}

export function computeSnapshot(state: PersistedTimerState, nowMs = Date.now()): TimerSnapshot {
  const remainingSeconds = state.running && state.endsAtMs !== null
    ? Math.max(0, Math.ceil((state.endsAtMs - nowMs) / 1000))
    : state.remainingSeconds;
  const totalSeconds = Math.max(1, state.totalSeconds);
  const progress = Math.max(0, Math.min(1, (totalSeconds - remainingSeconds) / totalSeconds));
  return {
    preset: state.preset,
    totalSeconds,
    remainingSeconds,
    running: state.running && remainingSeconds > 0,
    progress,
    completedToday: state.completedToday,
    finished: remainingSeconds === 0,
  };
}

function playGentleChime(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const closeTimer = window.setTimeout(() => {
      if (ctx.state !== "closed") void ctx.close().catch(() => {});
    }, 1500);
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {
        window.clearTimeout(closeTimer);
        void ctx.close().catch(() => {});
      });
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(528, ctx.currentTime);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.65);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.7);
    osc.onended = () => {
      window.clearTimeout(closeTimer);
      void ctx.close().catch(() => {});
    };
  } catch {
    /* Audio is best-effort and never required. */
  }
}

export interface FocusTimerStore {
  getSnapshot(): TimerSnapshot;
  subscribe(listener: () => void): () => void;
  toggle(): void;
  reset(): void;
  selectPreset(preset: TimerPreset): void;
  cyclePreset(): void;
  extend(extraSeconds?: number): void;
  dispose(): void;
}

export function createFocusTimerStore(options?: {
  now?: () => number;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  chime?: () => void;
}): FocusTimerStore {
  const now = options?.now ?? (() => Date.now());
  const storage = options?.storage !== undefined
    ? options.storage
    : (typeof window !== "undefined" ? window.localStorage : null);
  const chime = options?.chime ?? playGentleChime;

  let state = parsePersistedState(storage?.getItem(STORAGE_KEY) ?? null, now());
  const listeners = new Set<() => void>();
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  const persist = () => {
    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* Ignore quota or private-mode errors. */
    }
  };

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const stopTicking = () => {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };

  const syncDay = (ts: number) => {
    const today = localDayKey(ts);
    if (state.dayKey !== today) {
      state = { ...state, dayKey: today, completedToday: 0 };
    }
  };

  const checkCompletion = (ts: number): boolean => {
    if (!state.running || state.endsAtMs === null) return false;
    if (ts < state.endsAtMs) return false;
    syncDay(ts);
    const wasFocus = state.preset === "focus";
    state = {
      ...state,
      running: false,
      endsAtMs: null,
      remainingSeconds: 0,
      completedToday: wasFocus ? state.completedToday + 1 : state.completedToday,
    };
    stopTicking();
    persist();
    chime();
    return true;
  };

  let lastEmittedRemaining = computeSnapshot(state, now()).remainingSeconds;

  const ensureTicking = () => {
    if (disposed || !state.running || intervalId !== null) return;
    lastEmittedRemaining = computeSnapshot(state, now()).remainingSeconds;
    intervalId = setInterval(() => {
      const ts = now();
      const completed = checkCompletion(ts);
      const nextRemaining = computeSnapshot(state, ts).remainingSeconds;
      if (completed || nextRemaining !== lastEmittedRemaining) {
        lastEmittedRemaining = nextRemaining;
        emit();
      }
    }, 500);
  };

  // Reconcile if the timer completed while the app was closed.
  checkCompletion(now());
  if (state.running) ensureTicking();

  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    state = parsePersistedState(event.newValue, now());
    checkCompletion(now());
    if (state.running) ensureTicking();
    else stopTicking();
    emit();
  };

  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }

  return {
    getSnapshot() {
      return computeSnapshot(state, now());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggle() {
      const ts = now();
      syncDay(ts);
      if (state.running) {
        const remaining = state.endsAtMs !== null ? Math.max(0, Math.ceil((state.endsAtMs - ts) / 1000)) : state.remainingSeconds;
        state = { ...state, running: false, endsAtMs: null, remainingSeconds: remaining };
        stopTicking();
      } else {
        const startFrom = state.remainingSeconds > 0 ? state.remainingSeconds : state.totalSeconds;
        state = {
          ...state,
          running: true,
          remainingSeconds: startFrom,
          endsAtMs: ts + startFrom * 1000,
        };
        ensureTicking();
      }
      persist();
      emit();
    },
    reset() {
      const ts = now();
      syncDay(ts);
      const duration = PRESET_SECONDS[state.preset];
      state = {
        ...state,
        totalSeconds: duration,
        remainingSeconds: duration,
        running: false,
        endsAtMs: null,
      };
      stopTicking();
      persist();
      emit();
    },
    selectPreset(preset) {
      const ts = now();
      syncDay(ts);
      const duration = PRESET_SECONDS[preset];
      state = {
        ...state,
        preset,
        totalSeconds: duration,
        remainingSeconds: duration,
        running: false,
        endsAtMs: null,
      };
      stopTicking();
      persist();
      emit();
    },
    cyclePreset() {
      const order: readonly TimerPreset[] = ["focus", "short", "long"];
      const next = order[(order.indexOf(state.preset) + 1) % order.length]!;
      this.selectPreset(next);
    },
    extend(extraSeconds = 5 * 60) {
      const ts = now();
      syncDay(ts);
      const currentRemaining = state.running && state.endsAtMs !== null
        ? Math.max(0, Math.ceil((state.endsAtMs - ts) / 1000))
        : state.remainingSeconds;
      const nextRemaining = currentRemaining + extraSeconds;
      const nextTotal = Math.max(state.totalSeconds, nextRemaining);
      state = {
        ...state,
        totalSeconds: nextTotal,
        remainingSeconds: nextRemaining,
        endsAtMs: state.running ? ts + nextRemaining * 1000 : null,
      };
      persist();
      emit();
    },
    dispose() {
      disposed = true;
      stopTicking();
      listeners.clear();
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", onStorage);
      }
    },
  };
}
