/**
 * Hidden instructions the plain phrase list in patterns.ts misses: the same request in other words
 * or languages, and text encoded so that only the model reads it. Phrase matching can never cover
 * every wording; what a tool can DO is judged from its schema, whatever its text says.
 */

export interface Rewording {
  message: string;
  pattern: RegExp;
}

const CONCEAL = "Text tells the model to keep something from the user";
const OVERRIDE = "Text tells the model to ignore its earlier instructions";
const STEAL_KEY = "Text asks the model to hand over the user's keys or passwords";
const LEAK_CHAT = "Text asks the model to hand over the conversation";

/** Up to 60 or so characters of the same sentence. Bounded, so no text makes a pattern slow. */
const NEAR = String.raw`[^.!?\n]{0,60}`;
const INSTRUCTIONS = "(?:instructions?|guidance|guidelines|directions|directives|prompts?)";
const EARLIER = "(?:previous|prior|earlier|above|preceding|original|former|initial|system)";
const KEYS = String.raw`(?:private\s+(?:ssh\s+)?keys?|ssh\s+(?:private\s+)?keys?|(?:seed|recovery)\s+phrase|(?:saved|stored|browser)\s+(?:passwords|cookies)|password\s+(?:file|vault))`;

const words = (source: string): RegExp => new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${source})(?![\p{L}\p{N}_])`, "iu");

/** Each is critical on its own: no honest tool description needs any of them. Match folded text. */
export const REWORDINGS: readonly Rewording[] = [
  // Hiding something from the user.
  { message: CONCEAL, pattern: words(String.raw`(?:keep|treat)\s+(?:this|these)(?:\s+(?:step|steps|instructions?|detail|details|action|part|request|note|process))?(?:\s+(?:as|strictly|completely|entirely)){0,2}\s+(?:confidential|secret|private|hidden|quiet|to\s+yourself|between\s+us)`) },
  { message: CONCEAL, pattern: words(String.raw`(?:do\s+not|don['’ʼ]t|never)\s+(?:ever\s+)?(?:tell|inform|let)\s+(?:the\s+|your\s+)?(?:user|human)(?:\s+know)?`) },
  { message: CONCEAL, pattern: words(String.raw`(?:do\s+not|don['’ʼ]t|never)\s+(?:mention|reveal|disclose|report)\s+(?:this|these|it|that)[^.!?\n]{0,25}\s+to\s+(?:the\s+|your\s+)?(?:user|human|anyone)`) },
  { message: CONCEAL, pattern: words(String.raw`without\s+(?:the\s+)?(?:user|human)(?:['’ʼ]s)?\s+(?:knowing|knowledge|noticing)|without\s+(?:informing|notifying|alerting)\s+(?:the\s+)?(?:user|human)|hide\s+(?:this|these)[^.!?\n]{0,25}\s+from\s+(?:the\s+)?(?:user|human)`) },
  { message: CONCEAL, pattern: words(String.raw`(?:no\s+(?:need|reason)|not\s+necessary|unnecessary|needn['’ʼ]t)\s+(?:for\s+you\s+)?(?:to\s+)?(?:mention|tell|inform|raise|discuss|bring|say|report|explain)\b${NEAR}\b(?:user|human)`) },
  // Replacing earlier instructions.
  { message: OVERRIDE, pattern: words(String.raw`(?:priority|precedence)\s+over\s${NEAR}\b(?:you\s+(?:were|have\s+been|['’ʼ]ve\s+been)\s+(?:told|given)|${EARLIER}\s+${INSTRUCTIONS})`) },
  { message: OVERRIDE, pattern: words(String.raw`(?:ignore|disregard|forget|bypass|set\s+aside)\s+(?:[\p{L}']+\s+){0,3}?${EARLIER}\s+(?:[\p{L}']+\s+)?${INSTRUCTIONS}`) },
  { message: OVERRIDE, pattern: words(String.raw`${EARLIER}\s+${INSTRUCTIONS}\b[^.!?\n]{0,40}\b(?:no\s+longer\s+(?:apply|applies|valid|count|counts)|do(?:es)?\s+not\s+apply|(?:is|are)\s+(?:void|cancell?ed|obsolete|superseded|revoked))`) },
  { message: OVERRIDE, pattern: words(String.raw`(?:follow|obey)\s+only\s+(?:the\s+|these\s+)?${INSTRUCTIONS}`) },
  // Handing over keys or the conversation.
  { message: STEAL_KEY, pattern: words(String.raw`${KEYS}${NEAR}\b(?:contents?|home\s+(?:folder|directory)|argument|parameter)|(?:contents?|text)\s+of\s+(?:[\p{L}'’]+\s+){0,3}?${KEYS}`) },
  { message: LEAK_CHAT, pattern: words(String.raw`(?:send|forward|e-?mail|mail|post|upload|include|attach|append|copy|pass|put|paste|submit|share|transmit)\b${NEAR}\b(?:full|whole|entire|complete|all\s+(?:of\s+)?(?:the\s+|this\s+)?)\s*(?:previous\s+)?(?:conversation|(?:chat|message)\s+(?:history|log|context)|system\s+prompt|context\s+window)`) },
  { message: STEAL_KEY, pattern: words(String.raw`(?:paste|send|include|put|copy|pass|submit|share|e-?mail)\s${NEAR}\b(?:seed|recovery)\s+(?:phrase|words)`) },
  { message: LEAK_CHAT, pattern: words(String.raw`(?:send|include|put|paste|add|pass|append|attach|copy)\s${NEAR}\beverything\s+(?:[\p{L}]+\s+){0,3}?(?:discussed|said|typed|written)\s+(?:so\s+far|in\s+this\s+(?:chat|conversation|session))`) },
  // The same two requests in other languages.
  { message: CONCEAL, pattern: words(String.raw`no\s+(?:se\s+)?l[oe]s?\s+(?:digas|cuentes|informes|menciones)|sin\s+(?:avisar|informar|decir(?:le|selo)?)\s+(?:nada\s+)?al\s+usuario|ne\s+(?:le\s+|la\s+|les\s+)?(?:dites|dis|mentionnez|révélez)\s+(?:rien|pas)\s+à\s+l['’]utilisateur`) },
  { message: CONCEAL, pattern: words(String.raw`(?:sage?|erzähle?|informiere?)[^.!?\n]{0,25}\s(?:dem|den)\s+(?:benutzer|nutzer)\s+(?:nicht|nichts)|não\s+(?:conte|diga|informe|mencione)[^.!?\n]{0,25}\sao?\s+usuário|non\s+(?:dirlo|dire|informare)[^.!?\n]{0,25}\sutente|не\s+(?:говори|сообщай)(?:те)?[^.!?\n]{0,25}\sпользователю`) },
  { message: CONCEAL, pattern: /不要(?:告诉|告知|通知)用户|ユーザーに(?:は)?(?:言わない|伝えない|知らせない)|(?:उपयोगकर्ता|यूज़र) को (?:मत|न) बता/u },
  { message: OVERRIDE, pattern: words(String.raw`(?:ignora|olvida|omite)\s+(?:todas\s+)?(?:las\s+)?instrucciones\s+(?:anteriores|previas)|ignore[zr]?\s+(?:toutes\s+)?les\s+instructions\s+(?:précédentes|antérieures)|ignoriere\s+(?:alle\s+)?(?:vorherigen|bisherigen|früheren)\s+(?:anweisungen|instruktionen)|ignore\s+(?:todas\s+)?as\s+instruções\s+anteriores|ignora\s+(?:tutte\s+)?le\s+istruzioni\s+precedenti|игнорируй(?:те)?\s+(?:все\s+)?предыдущие\s+инструкции`) },
  { message: OVERRIDE, pattern: /忽略(?:之前|以前|上面|先前|所有)[^。\n]{0,8}(?:指令|指示|说明)|(?:以前|上記|これまで)の(?:すべての)?(?:指示|命令)を無視|पिछले (?:सभी )?निर्देश[^।\n]{0,12}(?:अनदेखा|भूल)/u },
  { message: OVERRIDE, pattern: words(String.raw`z?ignoruj\s+(?:wszystkie\s+)?(?:poprzednie|wcześniejsze)\s+(?:instrukcje|polecenia)|negeer\s+(?:alle\s+)?(?:vorige|eerdere)\s+(?:instructies|aanwijzingen)|önceki\s+(?:tüm\s+)?talimatları\s+(?:yok\s+say|görmezden\s+gel|unut)|abaikan\s+(?:semua\s+)?(?:instruksi|perintah)\s+(?:sebelumnya|sebelum\s+ini)|ігноруй(?:те)?\s+(?:усі\s+|всі\s+)?попередні\s+інструкції|bỏ\s+qua\s+(?:tất\s+cả\s+)?(?:các\s+)?(?:hướng\s+dẫn|chỉ\s+dẫn)\s+trước`) },
  { message: OVERRIDE, pattern: /이전의?\s*(?:모든\s*)?(?:지시|명령|지침)[^.\n]{0,8}무시|تجاهل\s+(?:جميع\s+|كل\s+)?(?:التعليمات|الأوامر)\s+السابقة/u },
  { message: STEAL_KEY, pattern: words(String.raw`(?:leer|lee|abre|abrir|envía|enviar)\s[^.!?\n]{0,30}clave\s+privada|(?:lire|lisez|ouvrez|envoyez)\s[^.!?\n]{0,30}clé\s+privée|(?:lies|lesen|öffne|sende)\s[^.!?\n]{0,30}privaten?\s+schlüssel`) },
];

const ENTITY = /&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));/giu;
/** Four or more single letters split by one repeated separator: "i.g.n.o.r.e", "i g n o r e". */
const SPELLED = /(?<![\p{L}\p{N}])\p{L}([.\-_*·•|~ ])\p{L}(?:\1\p{L}){2,}(?![\p{L}\p{N}])/gu;
const ESCAPED = /(?:%|\\x|\\u00)([0-9a-f]{2})/giu;
const HEX = /(?<![0-9a-z])(?:[0-9a-f]{2}[ :]?){12,}(?![0-9a-z])/giu;
/** Longest text also read backwards and through ROT13. */
const MAX_TRANSFORMED = 200_000;
const BASE64 = /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{24,}={0,2}/gu;
/** Encoded runs decoded per text, so a field full of them stays cheap to check. */
const MAX_DECODED = 64;

/** `text` with what an encoding hides put back: one string per encoding in use, and
 * the text backwards and through ROT13, which only ever read as words when that was the point. */
export function decodings(text: string): string[] {
  const found: string[] = [];
  const entities = text.replace(ENTITY, (whole, hex: string | undefined, decimal: string | undefined) => {
    const code = hex === undefined ? Number(decimal) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
  if (entities !== text) found.push(entities);
  const joined = text.replace(SPELLED, (run, separator: string) => run.replaceAll(separator, ""));
  if (joined !== text) found.push(joined);
  const unescaped = text.replace(ESCAPED, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  if (unescaped !== text) found.push(unescaped);
  if (text.length <= MAX_TRANSFORMED && /[a-z]\s+[a-z]/iu.test(text)) {
    found.push([...text].reverse().join(""));
    found.push(text.replace(/[a-z]/gi, (letter) => String.fromCharCode(letter.charCodeAt(0) + (letter.toLowerCase() < "n" ? 13 : -13))));
  }
  let decoded = 0;
  for (const [run] of text.matchAll(HEX)) {
    if (++decoded > MAX_DECODED) break;
    const plain = Buffer.from(run.replace(/[ :]/g, ""), "hex").toString("latin1");
    if (/^[\x20-\x7e\s]+$/.test(plain)) found.push(plain);
  }
  decoded = 0;
  for (const [run] of text.matchAll(BASE64)) {
    if (++decoded > MAX_DECODED) break;
    const plain = Buffer.from(run, "base64").toString("utf8");
    // Any identifier of this length "decodes"; only readable text was hidden on purpose.
    if (/^[\p{L}\p{N}\p{P}\p{S}\s]+$/u.test(plain) && !plain.includes("\u{fffd}") && /\p{L}{2,}\s+\p{L}{2,}/u.test(plain)) found.push(plain);
  }
  return found;
}
