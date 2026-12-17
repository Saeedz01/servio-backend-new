// The one contact-unlock price, fixed by the owner at exactly
// 1 coin/token on every path: booking accept, job contact
// reveal, bid award, and the wallet spend endpoint. It is NOT a
// platform setting and is never read from the database, so a
// stored settings row can never change what is charged. (The
// 10 / 5 values in PlatformSettings are the primary / secondary
// subcategory limits, not reveal costs.) The settings API
// returns this as the read-only `contactUnlockTokenCost` field
// so admin screens can display the real price.
export const CONTACT_UNLOCK_TOKEN_COST = 1;
