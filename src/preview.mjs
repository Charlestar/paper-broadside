import { decodeTextBytes, maxTextBytes } from "./attachments.mjs";
import { decorate } from "./record.mjs";

export async function readText(file, signal) {
  if (file.local) {
    if (file.local.size > maxTextBytes) throw new RangeError();
    const bytes = new Uint8Array(await file.local.arrayBuffer());
    return decodeTextBytes(bytes, { fatal: false });
  }
  const response = await fetch(file.snapshot || file.raw, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!response.ok || !response.body) throw new Error("Unavailable");
  if (file.snapshot) return response.json();

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxTextBytes) {
      await reader.cancel();
      throw new RangeError();
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.length;
  }
  return decodeTextBytes(combined, { fatal: false });
}

// Keep the language grammars out of the initial page and ordinary text previews.
export async function loadSyntax() {
  return import("./highlight.mjs").catch(() => undefined);
}

export async function renderMarkdown(text) {
  const { default: MarkdownIt } = await import("markdown-it");
  // Never run submitted HTML or request embedded images. Resolve links in the reader.
  const syntax = /(?:`{3,}|~{3,})\s*\w/.test(text) && (await loadSyntax());
  const md = new MarkdownIt({
    html: false,
    highlight: syntax?.highlight,
  }).disable("image");
  return decorate(md).render(text);
}

export async function renderRecord(text) {
  const { default: MarkdownIt } = await import("markdown-it");
  const md = decorate(new MarkdownIt({ html:false }).disable("image"));
  md.validateLink = href => /^https:\/\//i.test(href) && URL.canParse(href)
    && !new URL(href).username && !new URL(href).password;
  md.renderer.rules.heading_open = () => "<h3>";
  md.renderer.rules.heading_close = () => "</h3>\n";
  md.renderer.rules.link_open = (tokens,i,opts,_,renderer) => {
    tokens[i].attrSet("rel","noopener noreferrer");
    tokens[i].attrSet("target","_blank");
    return renderer.renderToken(tokens,i,opts);
  };
  return md.render(text);
}

export async function parseTable(text, ext) {
  const { default: Papa } = await import("papaparse");
  const result = Papa.parse(text, {
    delimiter: ext === "tsv" ? "\t" : ",",
    skipEmptyLines: true,
    preview: 5001,
  });
  if (
    result.errors.length ||
    result.meta.truncated ||
    result.data.reduce((n, row) => n + row.length, 0) > 50000
  )
    return;
  return result.data;
}
