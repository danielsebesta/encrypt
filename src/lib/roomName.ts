const DIACRITICS: Record<string, string> = {
  'á':'a','à':'a','â':'a','ä':'a','ã':'a','å':'a','ą':'a',
  'č':'c','ć':'c','ç':'c',
  'ď':'d','đ':'d',
  'é':'e','è':'e','ê':'e','ë':'e','ě':'e','ę':'e',
  'í':'i','ì':'i','î':'i','ï':'i',
  'ľ':'l','ĺ':'l','ł':'l',
  'ň':'n','ń':'n','ñ':'n',
  'ó':'o','ò':'o','ô':'o','ö':'o','õ':'o','ø':'o',
  'ř':'r','ŕ':'r',
  'š':'s','ś':'s','ß':'ss',
  'ť':'t','ţ':'t',
  'ú':'u','ù':'u','û':'u','ü':'u','ů':'u',
  'ý':'y','ÿ':'y',
  'ž':'z','ź':'z','ż':'z',
};

function stripDiacritics(s: string): string {
  return s.split('').map(c => DIACRITICS[c] || c).join('');
}

// The result is part of what the room key is derived from: a change here locks people out of existing rooms.
export function sanitizeRoomId(input: string, final = false): string {
  let s = stripDiacritics(input.toLowerCase())
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .slice(0, 48);
  if (final) s = s.replace(/^-|-$/g, '');
  return s;
}
