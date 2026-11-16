/* The browser offers to install the app exactly once per page load, by firing
 * `beforeinstallprompt` — and on a returning visit (service worker already
 * active) it fires about half a second after navigation starts, long before
 * the React bundle that holds the install button has run. A listener added by
 * a component is too late: the event is gone, the button has nothing to
 * prompt with, and every click falls back to written instructions.
 *
 * So the event is caught here instead, by a few lines inlined at the very top
 * of the document. They park it on `window.__vfInstall`, where the button
 * picks it up whenever it mounts, and announce it with a DOM event for a
 * button that is already on screen. The same lines register the service
 * worker straight away: on a first visit Chrome only offers the install once
 * it has seen one. */

export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export type InstallStore = {
  /** The parked install offer; null until the browser makes one, and again once it is used. */
  event: InstallPromptEvent | null;
  /** The browser reported a finished install during this page load. */
  installed: boolean;
};

declare global {
  interface Window {
    __vfInstall?: InstallStore;
  }
}

export const INSTALLABLE_EVENT = "vf:installable";
export const INSTALLED_EVENT = "vf:installed";

/** Plain ES5 on purpose: it runs before anything else, in every browser. */
export const PWA_EARLY_SCRIPT = `(function(){
var w=window,s=w.__vfInstall=w.__vfInstall||{event:null,installed:false};
function tell(n){try{w.dispatchEvent(new Event(n))}catch(e){}}
w.addEventListener("beforeinstallprompt",function(e){e.preventDefault();s.event=e;tell("${INSTALLABLE_EVENT}")});
w.addEventListener("appinstalled",function(){s.event=null;s.installed=true;tell("${INSTALLED_EVENT}")});
if("serviceWorker" in navigator){try{navigator.serviceWorker.register("/sw.js").catch(function(){})}catch(e){}}
})();`;
