export type AlertSoundProfile = "chime" | "urgent" | "bell";

const SOUND_PREF_KEY = "selam_sound_alert_prefs_v1";

export interface LocalSoundPreferences {
  soundEnabled: boolean;
  browserPushEnabled: boolean;
  profile: AlertSoundProfile;
  minSeverity: "low" | "medium" | "high" | "critical";
}

export function loadLocalSoundPrefs(): LocalSoundPreferences {
  try {
    const raw = localStorage.getItem(SOUND_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalSoundPreferences>;
      return {
        soundEnabled: parsed.soundEnabled ?? true,
        browserPushEnabled: parsed.browserPushEnabled ?? false,
        profile: parsed.profile ?? "chime",
        minSeverity: parsed.minSeverity ?? "medium",
      };
    }
  } catch {
    // ignore storage read errors
  }
  return {
    soundEnabled: true,
    browserPushEnabled: false,
    profile: "chime",
    minSeverity: "medium",
  };
}

export function saveLocalSoundPrefs(prefs: LocalSoundPreferences): void {
  try {
    localStorage.setItem(SOUND_PREF_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage write errors
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export async function unlockAudioEngine(): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }
  return ctx.state === "running";
}

export async function playAlertTone(
  severity: "low" | "medium" | "high" | "critical" = "high",
  profile: AlertSoundProfile = "chime"
): Promise<{ played: boolean; reason?: string }> {
  const ctx = getAudioContext();
  if (!ctx) {
    return { played: false, reason: "Web Audio API not supported in this browser." };
  }
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      return { played: false, reason: "Browser autoplay blocked audio until user interaction." };
    }
  }
  if (ctx.state !== "running") {
    return { played: false, reason: "Audio context requires a click or tap to activate." };
  }

  const now = ctx.currentTime;
  const notes =
    severity === "critical" || profile === "urgent"
      ? [
          { freq: 880, start: 0, dur: 0.14 },
          { freq: 659.25, start: 0.16, dur: 0.14 },
          { freq: 987.77, start: 0.34, dur: 0.22 },
        ]
      : profile === "bell"
      ? [
          { freq: 1046.5, start: 0, dur: 0.25 },
          { freq: 1318.5, start: 0.18, dur: 0.32 },
        ]
      : [
          { freq: 587.33, start: 0, dur: 0.14 },
          { freq: 880, start: 0.14, dur: 0.24 },
        ];

  for (const n of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = severity === "critical" ? "triangle" : "sine";
    osc.frequency.setValueAtTime(n.freq, now + n.start);
    gain.gain.setValueAtTime(0.001, now + n.start);
    gain.gain.exponentialRampToValueAtTime(0.18, now + n.start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + n.start);
    osc.stop(now + n.start + n.dur + 0.02);
  }
  return { played: true };
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | "unsupported"> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  if (Notification.permission === "granted") return "granted";
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function showBrowserAlertNotification(title: string, body: string): boolean {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  if (Notification.permission !== "granted") return false;
  try {
    new Notification(title, { body, tag: "selam-cafeteria-alert" });
    return true;
  } catch {
    return false;
  }
}
