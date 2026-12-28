import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const marked = new Marked({ gfm: true, breaks: true, renderer: {
  code: ({ text, lang }) => `<figure><figcaption><span>${escape(/^[\w+#.-]+/.exec(lang ?? '')?.[0] ?? '')}</span><button type="button" data-copy></button></figcaption><pre tabindex="0"><code>${escape(text)}</code></pre></figure>`,
  // Pictures are left out: loading one could carry text from the project to another computer in its address.
  image: ({ text }) => escape(text),
} });
const purify = DOMPurify();
purify.addHook('afterSanitizeAttributes', (node) => { if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noreferrer'); } });

/** What an AI writes is not trusted: only plain text formatting survives. */
export const toHtml = (text: string) => purify.sanitize(marked.parse(text, { async: false }), {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'figure', 'figcaption', 'span', 'button', 'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'input'],
  ALLOWED_ATTR: ['href', 'type', 'data-copy', 'tabindex', 'start', 'checked', 'disabled', 'align'], ALLOWED_URI_REGEXP: /^https?:/i,
});
