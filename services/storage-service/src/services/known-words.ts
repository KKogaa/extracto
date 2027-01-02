const KNOWN_WORDS = new Set(
  `
  a article aside body button dd div dl dt em footer form h head header html i iframe img input label li link
  main meta nav test ol p script section source span strong table tbody td template tr ul
  json ld state store app props page pages next data nuxt redux apollo initial preloaded window config settings query
  queries context payload response result results search list listing listings item items element elements entity
  entities graph node nodes edge edges offered by about has part content children value values default
  posting postings post posts property properties propiedad propiedades aviso avisos advert adverts ad ads anuncio
  anuncios snippet card cards box wrap wrapper container row col column grid inner detail details info
  room rooms habitacion habitaciones estate real place places residence accommodation apartment house home homes
  map maps mapa marker markers pin pins google static embed leaflet homey center centre bounds zoom src srcset href
  url image point points position coordinates coordinate coords coord geo geolocation geocode geometry location
  locations localizacion ubicacion address direccion lat latitude latitud lng lon long longitude longitud missing
  north south east west
  approx approximate aprox aproximado aproximada exact exacta exacto precise precision accurate accuracy visibility
  visible hidden is show type mode radius
  `
    .trim()
    .split(/\s+/),
);
const WORD = /\p{Lu}?\p{Ll}+|\p{L}+|\d+/gu;
const DIGITS = /^\d+$/;

export function hideUnknownWords(name: string): string {
  return name.replace(WORD, (word) => {
    if (DIGITS.test(word)) return 'N';
    return KNOWN_WORDS.has(word.toLowerCase()) ? word : '?';
  });
}
