import type { ErrorClass } from './types.ts';

/** HTTP-hiba osztályozása a szolgáltatótól kapott státusz és szöveg alapján. */
export function classifyHttpError(status: number, body: string): ErrorClass {
  const b = body.toLowerCase();
  // Kifogyott kredit gyakran 429-cel vagy 400-zal érkezik: ezt előbb vizsgáljuk.
  if (status === 402 || /insufficient[_ ]quota|billing|credit balance|exceeded your current quota|out of credits|payment required/.test(b)) {
    return 'billing';
  }
  if (status === 401 || /invalid[_ ]api[_ ]key|incorrect api key|api key not valid|authentication_error|permission_denied/.test(b)) {
    return 'auth';
  }
  if (status === 404 || status === 410 ||
      /model[^"]{0,60}(not found|does not exist|not exist|deprecated|decommission|retired|no longer|not supported|unavailable)|(deprecated|decommissioned|retired|no longer available)[^"]{0,60}model|model_not_found|not_found_error/.test(b)) {
    return 'model_gone';
  }
  if (status === 403) return 'auth';
  if (status === 408 || status === 409 || status === 425 || status === 429 || status >= 500) return 'transient';
  return 'rejected';
}
