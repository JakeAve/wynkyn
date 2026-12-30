// renderer/build-id.ts — names the layout code a cached preview page came
// from: the first 16 hex of SHA-256 over vendor/pagedjs/paged.js,
// renderer/folios.js, renderer/plates.js,
// renderer/hyphen-breaks.js,
// renderer/widows.js and web/src/frame/main.ts.
// build-id_test.ts fails when it is stale;
// `UPDATE_GOLDEN=1 deno test -A renderer/build-id_test.ts` rewrites it.
export const BUILD_ID = "d4294ca0b92b8d07";
