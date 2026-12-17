// Last page of sign-in started from the embedded site (a popup). Hands the result to the
// embedded page that opened it: same origin only, matched by its random channel.
(function () {
  var el = document.getElementById('hex-auth');
  var data = null;
  try { data = JSON.parse(el.getAttribute('data-payload')); } catch (e) { data = null; }
  if (data && window.opener && !window.opener.closed) {
    window.opener.postMessage(data, window.location.origin);
    if (!data.error) setTimeout(function () { window.close(); }, 300);
  } else if (data && !data.error) {
    // Opened without the embedded page (e.g. it was closed): continue on the full site.
    window.location.replace('/#/me');
  }
})();
