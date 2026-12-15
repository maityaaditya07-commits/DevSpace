import { useRef, useState, useSyncExternalStore } from "react";

type Recognition = {
  lang: string;
  interimResults: boolean;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void;
  onerror: () => void;
  start: () => void;
  stop: () => void;
};

const noop = () => () => {};
const supports = () => typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);

/** Browser dictation (Chrome, Edge, Safari). `supported` is false where the browser has no speech recognition. */
export function useDictation(onText: (text: string) => void) {
  const supported = useSyncExternalStore(noop, supports, () => false);
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);

  function toggle() {
    if (listening) return rec.current?.stop();
    const Ctor = (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition: new () => Recognition }).webkitSpeechRecognition;
    const r = new Ctor();
    r.lang = navigator.language || "en-US";
    r.interimResults = false;
    r.onresult = (e) => onText(Array.from(e.results).map((x) => x[0].transcript).join(" "));
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  }
  return { supported, listening, toggle };
}
