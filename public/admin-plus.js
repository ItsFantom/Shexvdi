(() => {
  const $ = (id) => document.getElementById(id);
  $('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('out');
    out.textContent = 'Working…';
    try {
      const r = await fetch('/api/admin/plus-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': $('key').value },
        body: JSON.stringify({ days: Number($('days').value), code: $('code').value }),
      });
      const j = await r.json();
      if (!r.ok) { out.textContent = r.status === 403 ? 'Wrong admin key.' : 'Something went wrong.'; return; }
      out.textContent = `Code: ${j.code} — Plus until ${new Date(j.until).toLocaleString()}`;
    } catch {
      out.textContent = 'Network error.';
    }
  });
})();
