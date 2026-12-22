/**
 * Live transcription of the local microphone with the browser's speech
 * recognition (Chrome, Edge, Safari). Each participant transcribes only their own
 * voice, so every line in the transcript has the right speaker.
 */
const SR = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export const speechSupported = () => !!SR;

export const TRANSCRIPT_LANGS = [
  ['en-IN', 'English (India)'],
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
  ['hi-IN', 'हिन्दी Hindi'],
  ['gu-IN', 'ગુજરાતી Gujarati'],
  ['mr-IN', 'मराठी Marathi'],
  ['ta-IN', 'தமிழ் Tamil'],
  ['te-IN', 'తెలుగు Telugu'],
  ['kn-IN', 'ಕನ್ನಡ Kannada'],
  ['ml-IN', 'മലയാളം Malayalam'],
  ['bn-IN', 'বাংলা Bengali'],
  ['pa-IN', 'ਪੰਜਾਬੀ Punjabi'],
];

/**
 * onText(text, final): interim results while speaking, a final one per sentence.
 * The recogniser stops by itself after silence or about a minute, so it restarts
 * until stop() is called.
 */
export function createTranscriber({ lang = 'en-IN', onText, onError }) {
  if (!SR) return null;
  let rec = null;
  let running = false;
  let restartTimer = null;
  let fatal = false;

  const make = () => {
    const r = new SR();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const text = res[0]?.transcript?.trim();
        if (!text) continue;
        if (res.isFinal) onText(text, true);
        else interim += `${text} `;
      }
      if (interim.trim()) onText(interim.trim(), false);
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'language-not-supported') {
        fatal = true;
        running = false;
        onError?.(e.error);
      }
    };
    r.onend = () => {
      if (!running || fatal) return;
      clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        if (!running) return;
        try {
          rec = make();
          rec.start();
        } catch {
          /* already started */
        }
      }, 250);
    };
    return r;
  };

  return {
    start() {
      if (running) return;
      running = true;
      fatal = false;
      try {
        rec = make();
        rec.start();
      } catch {
        /* ignore */
      }
    },
    stop() {
      running = false;
      clearTimeout(restartTimer);
      try {
        rec?.stop();
      } catch {
        /* ignore */
      }
      rec = null;
    },
    get running() {
      return running;
    },
  };
}
