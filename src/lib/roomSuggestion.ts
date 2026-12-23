import { randomIndex } from './random';

const MOODS = ['amber', 'breezy', 'bright', 'cosy', 'cloudy', 'gentle', 'golden', 'happy', 'lively', 'lucky', 'mellow', 'misty', 'quiet', 'silver', 'sleepy', 'snowy', 'sunny', 'velvet', 'warm', 'windy'];
const PLACES = ['attic', 'balcony', 'bakery', 'cabin', 'cafe', 'campfire', 'cinema', 'garden', 'harbour', 'island', 'kitchen', 'library', 'lighthouse', 'meadow', 'orchard', 'pier', 'rooftop', 'studio', 'terrace', 'treehouse'];

/** A readable room name to start with. It is not secret, and two rooms may share it, because the password tells them apart. */
export function suggestRoomName(): string {
  return `${MOODS[randomIndex(MOODS.length)]}-${PLACES[randomIndex(PLACES.length)]}-${randomIndex(90) + 10}`;
}
