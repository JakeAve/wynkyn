// renderer/build-id.ts — names the layout code a cached preview page came
// from: the first 16 hex of SHA-256 over vendor/pagedjs/paged.js,
// renderer/folios.js, renderer/plates.js and web/src/frame/main.ts.
// build-id_test.ts fails when it is stale;
// `UPDATE_GOLDEN=1 deno test -A renderer/build-id_test.ts` rewrites it.
export const BUILD_ID = "a22cd27bbb7d1df6";
