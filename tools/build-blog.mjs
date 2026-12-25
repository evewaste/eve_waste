#!/usr/bin/env node
/**
 * tools/build-blog.mjs
 *
 * Builds the blog from Markdown. Run with `npm run blog`.
 *
 *     blog/posts/<slug>.md   ->   blog/<slug>.html   (one page per post)
 *                            ->   blog.html          (the list of posts)
 *                            ->   sitemap.xml        (blog entries refreshed)
 *
 * Each post is a Markdown file that starts with a short block of settings:
 *
 *     ---
 *     title: The headline
 *     date: 2026-11-08
 *     summary: One or two sentences for the blog list and search results.
 *     author: Kyla Fallis            (optional, defaults to EvE Waste)
 *     image: images/blog/photo.jpg   (optional cover photo)
 *     image_alt: What the photo shows (required when image is set)
 *     updated: 2026-11-20            (optional, when you edit a published post)
 *     draft: true                    (optional, keeps the post off the site)
 *     ---
 *
 * The file name is the web address: blog/posts/first-test-run.md is published
 * at evewaste.com/blog/first-test-run (the file is blog/first-test-run.html;
 * GitHub Pages serves it without the extension). Files starting with an underscore
 * (like _template.md) are never published.
 *
 * The header, menu and footer are copied from company.html at build time, so a
 * menu change on the rest of the site reaches the blog the next time this runs.
 *
 * If anything is wrong (a missing title, a bad date, an image that is not on
 * disk) the script lists every problem and writes nothing.
 */
import { readFile, writeFile, readdir, unlink, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const POSTS_DIR = path.join(ROOT, 'blog', 'posts');
const OUT_DIR = path.join(ROOT, 'blog');
const SITE = 'https://evewaste.com';
const CHROME_SOURCE = 'company.html';
const DEFAULT_OG = 'assets/og/home.png';

// ─── helpers ────────────────────────────────────────────────────────────────

const esc = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/** JSON for a <script type="application/ld+json"> block; "</" can't end it early. */
const ldJson = obj => JSON.stringify(obj, null, 2).replace(/<\//g, '<\\/');

const longDate = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
});

const isLocal = url => !/^([a-z][a-z0-9+.-]*:|\/|#|\.\.\/)/i.test(url);

/**
 * Pages in blog/ sit one folder down, so every site-relative link written as
 * if from the root ("css/theme.css", "platform.html", "images/blog/x.jpg")
 * needs a "../" in front. Absolute URLs, #anchors and mailto: are left alone.
 */
function rebase(html, prefix) {
  return html
    .replace(/\b(href|src)="([^"]*)"/g, (whole, attr, url) =>
      url && isLocal(url) ? `${attr}="${prefix}${url}"` : whole)
    .replace(/\bsrcset="([^"]*)"/g, (whole, set) =>
      `srcset="${set.split(',').map(part => {
        const [url, ...rest] = part.trim().split(/\s+/);
        return [isLocal(url) ? prefix + url : url, ...rest].join(' ');
      }).join(', ')}"`);
}

async function exists(file) {
  try { await access(file); return true; } catch { return false; }
}

// ─── Markdown ───────────────────────────────────────────────────────────────

const marked = new Marked({ gfm: true });
marked.use({
  renderer: {
    // The post title is the page's only h1, so a "#" heading in the body
    // becomes an h2 rather than a second h1.
    heading({ tokens, depth }) {
      const level = Math.min(Math.max(depth, 2), 4);
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
    },
    // ![alt text](images/blog/photo.jpg "Caption") renders as a captioned figure.
    image({ href, title, text }) {
      const img = `<img src="${esc(href)}" alt="${esc(text)}" loading="lazy" decoding="async">`;
      return title
        ? `<figure>${img}<figcaption>${esc(title)}</figcaption></figure>`
        : img;
    },
    // Links off the site open in a new tab, as they do everywhere else on it.
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const external = /^https?:\/\//i.test(href) && !href.startsWith(SITE);
      const t = title ? ` title="${esc(title)}"` : '';
      return external
        ? `<a href="${esc(href)}"${t} target="_blank" rel="noopener noreferrer">${text}</a>`
        : `<a href="${esc(href)}"${t}>${text}</a>`;
    }
  }
});

// A lone image on its own line comes out of marked wrapped in <p>; a <figure>
// inside a <p> is invalid HTML, so unwrap it.
const unwrapFigures = html => html.replace(/<p>(<figure>[\s\S]*?<\/figure>)<\/p>/g, '$1');

// ─── reading posts ──────────────────────────────────────────────────────────

const problems = [];
const problem = (file, msg) => problems.push(`  ${file}: ${msg}`);

function parseFrontMatter(src, file) {
  const m = src.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  if (!m) {
    problem(file, 'must start with a settings block between two lines of three dashes (---). Copy the top of _template.md.');
    return null;
  }
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const kv = line.match(/^\s*([A-Za-z_]+)\s*:\s*(.*)$/);
    if (!kv) { problem(file, `could not read the settings line "${line.trim()}". Each line should look like  name: value`); continue; }
    let value = kv[2].trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    data[kv[1].toLowerCase()] = value;
  }
  return { data, body: m[2] };
}

const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
  && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

async function loadPosts() {
  const files = (await readdir(POSTS_DIR)).filter(f => f.endsWith('.md') && !f.startsWith('_'));
  const posts = [];
  for (const file of files) {
    const slug = file.slice(0, -3);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      problem(file, 'file names become web addresses, so use only lowercase letters, numbers and single hyphens (e.g. first-test-run.md).');
      continue;
    }
    const parsed = parseFrontMatter(await readFile(path.join(POSTS_DIR, file), 'utf8'), file);
    if (!parsed) continue;
    const { data, body } = parsed;

    if (/^(true|yes)$/i.test(data.draft ?? '')) { console.log(`  skipped draft: ${file}`); continue; }

    for (const key of ['title', 'date', 'summary']) {
      if (!data[key]) problem(file, `is missing "${key}:" in its settings block.`);
    }
    if (data.date && !validDate(data.date)) problem(file, `date "${data.date}" should be written YYYY-MM-DD, e.g. 2026-11-08.`);
    if (data.updated && !validDate(data.updated)) problem(file, `updated "${data.updated}" should be written YYYY-MM-DD.`);
    if (data.image) {
      if (!isLocal(data.image)) problem(file, `image should be a file in the site folder, like images/blog/photo.jpg. Images from other websites are blocked by the site's security policy.`);
      else if (!await exists(path.join(ROOT, data.image))) problem(file, `image "${data.image}" was not found. Check the spelling and that the file is in the folder.`);
      if (!data.image_alt) problem(file, 'has an image but no "image_alt:" describing it for screen readers.');
    }
    if (!body.trim()) problem(file, 'has no text below the settings block.');

    const html = unwrapFigures(marked.parse(body));
    for (const [, src] of html.matchAll(/<img src="([^"]+)"/g)) {
      if (!isLocal(src)) problem(file, `the image ${src} is on another website. Save it into images/blog/ and link it from there; outside images are blocked by the site's security policy.`);
      else if (!await exists(path.join(ROOT, src.split(/[?#]/)[0]))) problem(file, `the image "${src}" was not found. Check the spelling and that the file is in the folder.`);
    }
    if (/\sstyle="/i.test(html)) problem(file, 'uses an HTML style="..." attribute. The site\'s security policy blocks those, so the styling would silently not appear.');
    if (/<(iframe|script)\b/i.test(html)) problem(file, 'contains an <iframe> or <script>. The site\'s security policy blocks embeds; link to the video or page instead.');

    posts.push({ slug, file, ...data, html });
  }
  return posts.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.slug.localeCompare(b.slug));
}

// ─── page shell ─────────────────────────────────────────────────────────────

async function loadChrome() {
  const src = await readFile(path.join(ROOT, CHROME_SOURCE), 'utf8');
  const top = src.match(/(  <a class="skip-link"[\s\S]*?<main id="main" tabindex="-1">)/);
  const bottom = src.match(/(  <\/main>[\s\S]*?<script src="js\/main\.js[^"]*"><\/script>)/);
  if (!top || !bottom) throw new Error(`Could not find the header and footer in ${CHROME_SOURCE}. Has its layout changed?`);
  return { top: top[1], bottom: bottom[1] };
}

function head({ title, description, url, ogImage, ogImageAlt, ogType, ld, noindex }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <!-- GENERATED by tools/build-blog.mjs. Do not edit this file: edit the
       Markdown in blog/posts/ and run  npm run blog  instead. -->
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">${noindex ? '\n  <meta name="robots" content="noindex">' : ''}
  <link rel="icon" href="assets/favicon.ico" sizes="any">
  <link rel="icon" href="assets/favicon-32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="assets/apple-touch-icon.png">
  <meta name="theme-color" content="#15342D">
  <link rel="canonical" href="${url}">

  <meta property="og:type" content="${ogType}">
  <meta property="og:site_name" content="EvE Waste">
  <meta property="og:locale" content="en_US">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:image" content="${SITE}/${ogImage}">
  <meta property="og:image:alt" content="${esc(ogImageAlt)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="@EvEWaste1">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${SITE}/${ogImage}">

  <script type="application/ld+json">
${ldJson(ld)}
  </script>

  <!-- Marks that scripting is live so the scroll-reveal styles can apply.
       Without it .fade-up stays at its visible resting state. -->
  <script>document.documentElement.classList.add('js');</script>

  <link rel="preload" href="assets/fonts/barlow-semi-condensed-latin-700.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="assets/fonts/barlow-latin-300.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="css/theme.css">
  <link rel="stylesheet" href="css/styles.css">
  <link rel="stylesheet" href="css/blog.css">
</head>
<body>
`;
}

const PUBLISHER = {
  '@type': 'Organization',
  '@id': `${SITE}/#organization`,
  name: 'EvE Waste LLC',
  url: `${SITE}/`,
  logo: { '@type': 'ImageObject', url: `${SITE}/assets/logo-512.png` }
};

function postRow(post) {
  return `        <li><a class="post-row" href="blog/${post.slug}">
          <span class="post-row__date"><time datetime="${post.date}">${longDate(post.date)}</time></span>
          <span class="post-row__main">
            <span class="post-row__title">${esc(post.title)}</span>
            <span class="post-row__summary">${esc(post.summary)}</span>
          </span>
          <span class="post-row__arrow" aria-hidden="true">&rarr;</span>
        </a></li>`;
}

// ─── pages ──────────────────────────────────────────────────────────────────

function indexPage(posts, chrome) {
  const url = `${SITE}/blog`;
  const description = 'Updates from the EvE Waste team as the bio-reactor and the waste-tracking model develop.';
  const list = posts.length
    ? `      <ul class="post-rows fade-up">\n${posts.map(postRow).join('\n')}\n      </ul>`
    : `      <div class="container">\n        <p class="blog-empty">No posts yet. Check back soon.</p>\n      </div>`;

  return head({
    title: 'Blog | EvE Waste',
    description,
    url,
    ogImage: DEFAULT_OG,
    ogImageAlt: 'EvE Waste. Modular bio-reactors.',
    ogType: 'website',
    noindex: posts.length === 0,
    ld: {
      '@context': 'https://schema.org',
      '@type': 'Blog',
      '@id': `${url}#blog`,
      url,
      name: 'EvE Waste Blog',
      description,
      publisher: PUBLISHER,
      blogPost: posts.map(p => ({
        '@type': 'BlogPosting',
        headline: p.title,
        url: `${SITE}/blog/${p.slug}`,
        datePublished: p.date
      }))
    }
  }) + `${chrome.top}

    <section class="page-hero">
      <div class="container">
        <div class="page-hero__strip">
          <a href="/" class="page-hero__back">Home</a>
          <span class="page-hero__sep">/</span>
          <h1 class="page-hero__title">Blog</h1>
        </div>
      </div>
    </section>

    <section class="blog-list">
      <div class="container">
        <p class="section__lead blog-list__lead">${esc(description)}</p>
      </div>
${list}
    </section>

${chrome.bottom}
</body>
</html>
`;
}

function postPage(post, posts, chrome) {
  const url = `${SITE}/blog/${post.slug}`;
  const byline = post.author ? ` &middot; ${esc(post.author)}` : '';
  const updated = post.updated && post.updated !== post.date
    ? ` &middot; Updated <time datetime="${post.updated}">${longDate(post.updated)}</time>` : '';
  const cover = post.image ? `
    <figure class="post-cover">
      <img src="${esc(post.image)}" alt="${esc(post.image_alt)}" decoding="async">
    </figure>
` : '';
  const others = posts.filter(p => p.slug !== post.slug).slice(0, 3);
  const more = `
    <nav class="post-more" aria-labelledby="post-more-heading">
      <div class="container">
        <h2 class="section__eyebrow" id="post-more-heading">${others.length ? 'More from the blog' : 'The blog'}</h2>
      </div>
      <ul class="post-rows">
${others.map(postRow).join('\n')}${others.length ? '\n' : ''}        <li><a class="post-row post-row--all" href="blog">
          <span class="post-row__main"><span class="post-row__title">All posts</span></span>
          <span class="post-row__arrow" aria-hidden="true">&rarr;</span>
        </a></li>
      </ul>
    </nav>
`;

  return head({
    title: `${post.title} | EvE Waste`,
    description: post.summary,
    url,
    ogImage: post.image || DEFAULT_OG,
    ogImageAlt: post.image ? post.image_alt : 'EvE Waste. Modular bio-reactors.',
    ogType: 'article',
    ld: {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      '@id': `${url}#post`,
      mainEntityOfPage: url,
      url,
      headline: post.title,
      description: post.summary,
      datePublished: post.date,
      dateModified: post.updated || post.date,
      author: post.author
        ? { '@type': 'Person', name: post.author }
        : { '@id': `${SITE}/#organization` },
      publisher: PUBLISHER,
      image: `${SITE}/${post.image || DEFAULT_OG}`,
      isPartOf: { '@id': `${SITE}/blog#blog` }
    }
  }) + `${chrome.top}

    <section class="page-hero post-hero">
      <div class="container">
        <div class="page-hero__strip">
          <a href="/" class="page-hero__back">Home</a>
          <span class="page-hero__sep">/</span>
          <a href="blog" class="page-hero__back">Blog</a>
        </div>
        <div class="post-hero__body">
          <p class="post-hero__meta"><time datetime="${post.date}">${longDate(post.date)}</time>${byline}${updated}</p>
          <h1 class="post-hero__title">${esc(post.title)}</h1>
          <p class="post-hero__summary">${esc(post.summary)}</p>
        </div>
      </div>
    </section>
${cover}
    <article class="section post-body">
      <div class="container container--narrow">
        <div class="prose">
${post.html.trim()}
        </div>
      </div>
    </article>
${more}
${chrome.bottom}
</body>
</html>
`;
}

// ─── sitemap ────────────────────────────────────────────────────────────────

async function updateSitemap(posts) {
  const file = path.join(ROOT, 'sitemap.xml');
  let xml = await readFile(file, 'utf8');
  const entry = (loc, lastmod, freq, priority) =>
    `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${freq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
  const entries = posts.length ? [
    entry(`${SITE}/blog`, posts.map(p => p.updated || p.date).sort().at(-1), 'weekly', '0.7'),
    ...posts.map(p => entry(`${SITE}/blog/${p.slug}`, p.updated || p.date, 'monthly', '0.6'))
  ] : [];
  const block = `  <!-- blog:start (written by tools/build-blog.mjs, do not edit by hand) -->\n${entries.join('\n')}${entries.length ? '\n' : ''}  <!-- blog:end -->`;
  xml = /  <!-- blog:start[\s\S]*?<!-- blog:end -->/.test(xml)
    ? xml.replace(/  <!-- blog:start[\s\S]*?<!-- blog:end -->/, block)
    : xml.replace('</urlset>', `${block}\n</urlset>`);
  await writeFile(file, xml);
}

// ─── run ────────────────────────────────────────────────────────────────────

const posts = await loadPosts();
if (problems.length) {
  console.error(`\nThe blog was NOT rebuilt. Fix these and run  npm run blog  again:\n\n${problems.join('\n')}\n`);
  process.exit(1);
}

const chrome = await loadChrome();
await writeFile(path.join(ROOT, 'blog.html'), indexPage(posts, chrome));

const published = new Set();
for (const post of posts) {
  const name = `${post.slug}.html`;
  published.add(name);
  await writeFile(path.join(OUT_DIR, name), rebase(postPage(post, posts, chrome), '../'));
}

// A post that was deleted, renamed or turned back into a draft leaves its old
// page behind; remove it so it stops being served.
for (const file of await readdir(OUT_DIR)) {
  if (file.endsWith('.html') && !published.has(file)) {
    await unlink(path.join(OUT_DIR, file));
    console.log(`  removed blog/${file} (no matching published post)`);
  }
}

await updateSitemap(posts);

console.log(posts.length
  ? `Built blog.html and ${posts.length} post page(s):\n${posts.map(p => `  blog/${p.slug}.html  (${p.date})  ${p.title}`).join('\n')}`
  : 'Built blog.html. There are no published posts yet, so it says "No posts yet" and asks search engines not to index it.');
