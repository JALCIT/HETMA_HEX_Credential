// Open a certificate in a new tab. The file is served by this site to its owner and
// HETMA staff only (checked on every request). On the full site a plain link is enough
// (the session cookie goes with it). Inside the HETMA community the session lives in the
// page, so the file is fetched with it and shown from memory.
import { sessionToken } from './embed.js';
import { fetchFile } from '../api.js';
import { toast } from './dom.js';

export function openFile(url) {
  if (!sessionToken()) {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener';
    document.body.append(a); a.click(); a.remove();
    return;
  }
  const tab = window.open('', '_blank'); // opened now, while the click still counts, so it isn't blocked
  fetchFile(url).then(blob => {
    const href = URL.createObjectURL(blob);
    if (tab && !tab.closed) tab.location.href = href;
    else { const a = document.createElement('a'); a.href = href; a.download = 'certificate'; document.body.append(a); a.click(); a.remove(); }
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  }).catch(e => { try { tab?.close(); } catch { /* ignore */ } toast(e.message, 'error'); });
}
