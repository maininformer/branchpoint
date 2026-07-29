import hljs from 'highlight.js/lib/core';
import { Marked } from 'marked';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

// The full highlight.js bundle is ~190 languages and roughly a megabyte.
// These are the ones that actually turn up in a Claude Code transcript.
for (const [name, language] of Object.entries({
  bash, c, cpp, csharp, css, diff, go, ini, java, javascript, json, markdown,
  php, python, ruby, rust, sql, swift, typescript, xml, yaml,
})) {
  hljs.registerLanguage(name, language);
}
hljs.registerAliases(['sh', 'shell', 'zsh', 'console'], { languageName: 'bash' });
hljs.registerAliases(['js', 'jsx', 'mjs'], { languageName: 'javascript' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['py'], { languageName: 'python' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['html', 'svg'], { languageName: 'xml' });
hljs.registerAliases(['toml'], { languageName: 'ini' });
hljs.registerAliases(['rs'], { languageName: 'rust' });
hljs.registerAliases(['patch'], { languageName: 'diff' });

/**
 * Markdown rendering for assistant text.
 *
 * Raw HTML in the model's output is escaped rather than passed through: this
 * is a local app rendering text a model produced, and there is no feature
 * worth the injection surface.
 */
const marked = new Marked({
  gfm: true,
  breaks: false,
});

marked.use({
  renderer: {
    html(token: { text: string }) {
      return escapeHtml(token.text);
    },
    code(token: { text: string; lang?: string | undefined }) {
      const lang = (token.lang ?? '').split(/\s+/)[0] ?? '';
      const valid = lang && hljs.getLanguage(lang);
      const highlighted = valid
        ? hljs.highlight(token.text, { language: lang }).value
        : escapeHtml(token.text);
      return `<pre><code class="hljs${valid ? ` language-${lang}` : ''}">${highlighted}</code></pre>`;
    },
    link(
      this: { parser: { parseInline(tokens: unknown[]): string } },
      token: { href: string; title?: string | null; tokens: unknown[] },
    ) {
      const href = safeHref(token.href);
      const text = this.parser.parseInline(token.tokens);
      if (!href) return text;
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
      return `<a href="${escapeHtml(href)}"${title} target="_blank" rel="noreferrer noopener">${text}</a>`;
    },
  },
});

export function renderMarkdown(source: string): string {
  return marked.parse(source, { async: false });
}

function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (/^(https?:|mailto:|#|\/)/i.test(trimmed)) return trimmed;
  return null;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
