// Open a certificate in a new tab. The file is served by this site to its owner and
// HETMA staff only (checked on every request), so a plain link is enough.
export function openFile(url) {
  const a = document.createElement('a');
  a.href = url; a.target = '_blank'; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
}
