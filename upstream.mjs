// Upstream API: Anivexa API (https://github.com/walterwhite-69/Anivexa-API), self-hosted — see
// anivexa-api/ in this repo. Episode lists and watch links only; catalog (home/search/categories/
// post info) comes straight from AniList's GraphQL API client-side (src/api.ts), not through here.
// Set ANIVEXA_API_BASE to point at your own instance, e.g. http://localhost:4000/
export const UPSTREAM_BASE = (process.env.ANIVEXA_API_BASE || "http://localhost:4000/").replace(/\/?$/, "/");

export const UPSTREAM_HEADERS = {
  Accept: "application/json",
};
