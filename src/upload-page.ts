// A tiny phone-friendly page for adding files, links or notes to the library.
export const UPLOAD_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Research RAG: add to library</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { max-width: 34rem; margin: 0 auto; padding: 1rem; }
  label { display: block; margin: .9rem 0 .3rem; font-weight: 600; }
  input, textarea, button { width: 100%; box-sizing: border-box; font: inherit; padding: .6rem; border-radius: .5rem; border: 1px solid #8886; }
  textarea { min-height: 8rem; }
  button { margin-top: 1.2rem; font-weight: 600; cursor: pointer; }
  .hint { font-size: .85rem; opacity: .7; }
  pre { white-space: pre-wrap; word-break: break-word; background: #8882; padding: .8rem; border-radius: .5rem; }
</style>
</head>
<body>
<h1>Add to research library</h1>
<form id="f">
  <label for="token">Access token</label>
  <input id="token" type="password" autocomplete="current-password" required>
  <div class="hint">Your MCP_TOKEN. Saved on this device only.</div>

  <label for="file">File (PDF, DOCX, HTML, Markdown, text)</label>
  <input id="file" name="file" type="file">

  <label for="url">Or a link</label>
  <input id="url" name="url" type="url" placeholder="https://...">

  <label for="text">Or paste text</label>
  <textarea id="text" name="text"></textarea>

  <label for="title">Title (optional)</label>
  <input id="title" name="title">

  <label for="source">Source label (optional)</label>
  <input id="source" name="source" placeholder="papers, notes, project-x">

  <label for="tags">Tags (optional, comma separated)</label>
  <input id="tags" name="tags">

  <button id="go" type="submit">Add</button>
</form>
<pre id="out" hidden></pre>
<script>
  const t = document.getElementById("token");
  t.value = localStorage.getItem("rag_token") || "";
  document.getElementById("f").addEventListener("submit", async (e) => {
    e.preventDefault();
    localStorage.setItem("rag_token", t.value);
    const out = document.getElementById("out");
    const go = document.getElementById("go");
    go.disabled = true; go.textContent = "Adding...";
    out.hidden = false; out.textContent = "Working...";
    try {
      const body = new FormData(e.target);
      const res = await fetch("/api/upload", { method: "POST", headers: { authorization: "Bearer " + t.value }, body });
      const data = await res.json();
      out.textContent = res.ok
        ? "Added \\"" + data.added.title + "\\" (" + data.added.chunks + " chunks, id " + data.added.id + ")"
        : "Error: " + (data.error || res.status);
      if (res.ok) { e.target.reset(); t.value = localStorage.getItem("rag_token"); }
    } catch (err) {
      out.textContent = "Error: " + err;
    } finally {
      go.disabled = false; go.textContent = "Add";
    }
  });
</script>
</body>
</html>`;
