// Lazy loaders for the export engines. pdfmake + the embedded fonts (~2.5 MB of
// base64 TTFs), pdf-lib, the logo and the QR codes together weigh several MB of
// JavaScript — far more than the rest of the app. They are only needed when
// someone actually exports, so they live in separate chunks fetched on demand
// instead of blocking the first paint of the site.

export const loadPdf = () => import("../pdf/generatePdf");
export const loadHtml = () => import("../html/generateHtml");
export const loadPrint = () => import("../html/printHtml");

let warmed = false;

/** Download the export chunks in the background once the browser is idle, so
 *  the first export click is still instant. Safe to call many times. */
export function prefetchExporters(): void {
  if (warmed) return;
  warmed = true;
  // Respect data-saver / slow connections: those users fetch on first click.
  const conn = (navigator as any).connection;
  if (conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || ""))) return;
  const go = () => {
    loadPdf().catch(() => {});
    loadHtml().catch(() => {});
    loadPrint().catch(() => {});
  };
  const ric = (window as any).requestIdleCallback as
    | ((cb: () => void, o?: { timeout: number }) => number)
    | undefined;
  // Give the editor a few seconds to settle before competing for bandwidth.
  window.setTimeout(() => (ric ? ric(go, { timeout: 5000 }) : go()), 4000);
}
