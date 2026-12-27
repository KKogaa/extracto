const OFFERS_OF_LISTED = `SELECT s.domain, s.listing_id FROM json_each(?) listed
    JOIN home_sources s ON s.domain = listed.value ->> 0 AND s.advert_id = listed.value ->> 1
    JOIN homes h ON h.home_id = s.home_id`;

export const LISTED_OFFERS = `(domain, listing_id) IN (${OFFERS_OF_LISTED} WHERE h.operation = listed.value ->> 2)`;

export const UNREAD_OFFERS = `(domain, listing_id) IN (${OFFERS_OF_LISTED}
    JOIN home_source_searches f ON f.domain = s.domain AND f.listing_id = s.listing_id AND f.search = ?
  WHERE listed.value ->> 2 IN (h.operation, 'other'))`;
