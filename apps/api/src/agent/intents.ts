export type Order = "dock" | "halt";

const VERB = "(?:go|head|return|get|come|walk|move)";

const TO_THE_BAY = new RegExp(
  `\\b${VERB}\\b[^.?!]{0,40}?\\b(?:rob\\w+|charging) (?:bay|dock|base)\\b|\\b${VERB}\\b[^.?!]{0,20}?\\bback to (?:the |your )?(?:bay|dock|base)\\b|\\bgo (?:back )?and charge\\b`,
);

const ASKING_ABOUT = /^(?:where|when|why|what|how|did|do|does|is|are|have|has)\b/;

const HALT = [
  /\b(?:don't|do not|no need to)(?: (?:need|want|have) to| wanna)? (?:go|walk|move|head)\b/,
  /\b(?:stay|remain|wait) (?:right )?(?:here|there|where you are)\b/,
  /\bstop (?:moving|walking|here|there|now|right there)\b/,
  /^(?:(?:pai|ami|amy|okay|ok|please|no|hey)[,.!]? +)*(?:stop|wait|hold on|halt|freeze)(?:[,]? +(?:please|ami|amy|a (?:second|moment|minute)))*[.!]*$/,
];

export function orderIn(heard: string): Order | null {
  const said = heard.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  if (HALT.some((pattern) => pattern.test(said))) return "halt";
  return TO_THE_BAY.test(said) && !ASKING_ABOUT.test(said) ? "dock" : null;
}

const CLAIMS_AT_BAY =
  /\b(?:i(?:'|’)m|i am) (?:already |now )?(?:back )?(?:at|in) (?:the |my )?(?:robot bay|charging dock|dock|bay)\b/i;

const CLAIMS_FULL =
  /(?<!\bnot |n(?:'|’)t |\bno longer )\b(?:over (?:its |the |our )?(?:safe )?capacity|too (?:crowded|busy)|room is (?:currently )?full)\b/i;

const CLAIMS_MOVING =
  /\b(?:i(?:'|’)m (?:now )?(?:returning|heading|walking|going back|on my way)|i(?:'|’)ll (?:take|walk|lead|guide) you|follow me|let(?:'|’)s head|(?:returning|heading) (?:back )?to (?:the |my )?(?:robot bay|dock))\b|^on my way\b/i;

export const claimsToBeMoving = (reply: string) => CLAIMS_MOVING.test(reply);
export const claimsToBeAtBay = (reply: string) => CLAIMS_AT_BAY.test(reply);
export const claimsRoomIsFull = (reply: string) => CLAIMS_FULL.test(reply);
