// A model stream can start its reply over: when a reply was cut off partway and is answered again from the start
// (by the same model or the next one), RESTART is yielded first. Whoever collects the text then drops what came
// before, so the result is one clean answer. Shared by every mode; free of providers and React.

export const RESTART = "\u0000restart\u0000";

/** Adds a streamed chunk to the text so far, honouring RESTART. */
export const joinChunk = (text: string, chunk: string): string => (chunk === RESTART ? "" : text + chunk);
