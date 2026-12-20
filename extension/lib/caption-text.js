// The text sent as a caption. Zoom shows third-party captions under a generic
// captioner label, not the signer's name, so the signer can choose to put
// their name in front of each caption: "Alok: Hello everyone!".

export const MAX_NAME_LENGTH = 32;

/** Tidy a display name: single spaces, no trailing colon, at most 32 characters. */
export function cleanName(name) {
  return String(name ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s:]+$/, "")
    .slice(0, MAX_NAME_LENGTH)
    .trim();
}

/** The caption for a sentence: "Name: sentence", or just the sentence when no name is set. */
export function captionText(text, name) {
  const who = cleanName(name);
  return who ? `${who}: ${text}` : text;
}
