import { PRESETS } from "@earlydays/engine";

export const SITE = "https://earlydays.dev";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHOWN = 20;

export type ListedProject = { name: string; url: string; description: string | null; gained: number; stars: number };
export type PageContent = {
  path: string;
  title: string;
  description: string;
  heading: string;
  intro: string;
  projects: ListedProject[];
  measuredOn: string;
  indexable: boolean;
  more?: string;
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
const fmt = (n: number) => n.toLocaleString("en-US");
const short = (name: string) => name.split("/")[1] ?? name;
const monthYear = (isoDay: string) => `${MONTHS[Number(isoDay.slice(5, 7)) - 1]} ${isoDay.slice(0, 4)}`;
const capitalised = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ranked(results: ListedProject[], drop: ReadonlySet<string> = new Set()): ListedProject[] {
  return results.filter((r) => !drop.has(r.name)).sort((a, b) => b.gained - a.gained).slice(0, SHOWN);
}

function leaders(projects: ListedProject[]): string {
  return projects
    .slice(0, 3)
    .map((p) => `${short(p.name)} (+${fmt(p.gained)})`)
    .join(", ");
}

export function categoryPage(key: string, title: string, blurb: string, projects: ListedProject[], measuredOn: string): PageContent {
  return {
    path: `/c/${key}`,
    title: `${title}: trending open source projects, ${monthYear(measuredOn)} | earlydays`,
    description: `${projects.length} ${title.toLowerCase()} projects ranked by GitHub stars gained in the last 30 days, updated daily. Leading now: ${leaders(projects)}.`,
    heading: `Trending ${title.toLowerCase()}`,
    intro: `${blurb} Ranked by GitHub stars gained in the last 30 days.`,
    projects,
    measuredOn,
    indexable: true,
  };
}

export function searchPage(slug: string, query: string, projects: ListedProject[], measuredOn: string, indexable: boolean): PageContent {
  return {
    path: `/s/${slug}`,
    title: `${capitalised(query)}: trending open source projects, ${monthYear(measuredOn)} | earlydays`,
    description: `The open source ${query} projects gaining the most GitHub stars in the last 30 days. Leading now: ${leaders(projects)}.`,
    heading: `“${query}”`,
    intro: `The ${projects.length} open source projects matching “${query}” that gained the most GitHub stars in the last 30 days.`,
    projects,
    measuredOn,
    indexable,
  };
}

function listHTML(projects: ListedProject[]): string {
  return `<ol class="ssr-list">${projects
    .map(
      (p) =>
        `<li><a href="${esc(p.url)}">${esc(p.name)}</a>: ${esc(p.description ?? "No description on GitHub.")} <b>+${fmt(p.gained)} stars in 30 days</b>, ${fmt(p.stars)} in total.</li>`,
    )
    .join("")}</ol>`;
}

function mainHTML(page: PageContent): string {
  return `<section class="board l1 ssr"><h3>${esc(page.heading)}</h3><p class="blurb">${esc(page.intro)}</p>${listHTML(page.projects)}<p>Measured ${esc(page.measuredOn)} from GitHub star history.</p></section>`;
}

function homeHTML(categories: PageContent[]): string {
  return categories
    .map(
      (c) =>
        `<section class="board l1 ssr"><h3><a href="${c.path}">${esc(c.heading)}</a></h3><p class="blurb">${esc(c.intro)}</p>${listHTML(c.projects.slice(0, 5))}<p><a href="${c.path}">See all ${c.projects.length}</a></p></section>`,
    )
    .join("");
}

function itemList(page: PageContent) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: page.heading,
    description: page.description,
    url: SITE + page.path,
    itemListElement: page.projects.map((p, i) => ({ "@type": "ListItem", position: i + 1, name: p.name, url: p.url })),
  };
}

const categoryLinks = () => PRESETS.map((p) => `<a class="tlink" href="/c/${p.key}">${esc(p.title)}</a>`).join("");

/** Fills the shared page shell with one page's head tags, content and links, so crawlers get it without running JavaScript. */
export function renderPage(shell: Response, page: PageContent | null, home: PageContent[] = []): Response {
  const edit = (change: (e: Element) => unknown) => ({ element: (e: Element) => void change(e) });
  const content = (value: string) => edit((e) => e.setAttribute("content", value));
  let rewriter = new HTMLRewriter().on("#foot-cats", edit((e) => e.append(categoryLinks(), { html: true })));
  if (page) {
    const jsonLd = JSON.stringify(itemList(page)).replace(/</g, "\\u003c");
    rewriter = rewriter
      .on("title", edit((e) => e.setInnerContent(page.title)))
      .on('meta[name="description"]', content(page.description))
      .on('meta[property="og:description"]', content(page.description))
      .on('meta[property="og:title"]', content(page.title.replace(/ \| earlydays$/, "")))
      .on('meta[property="og:url"]', content(SITE + page.path))
      .on('link[rel="canonical"]', edit((e) => e.setAttribute("href", SITE + page.path)))
      .on("head", edit((e) => e.append(`<script type="application/ld+json">${jsonLd}</script>`, { html: true })))
      .on("#main", edit((e) => e.setInnerContent(mainHTML(page), { html: true })));
  } else if (home.length) {
    rewriter = rewriter.on("#main", edit((e) => e.setInnerContent(homeHTML(home), { html: true })));
  }
  const res = rewriter.transform(shell);
  const headers = new Headers(res.headers);
  if (page && !page.indexable) headers.set("X-Robots-Tag", "noindex");
  headers.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, headers });
}

export function sitemap(entries: { path: string; lastmod: string }[]): Response {
  const urls = entries.map((e) => `<url><loc>${SITE}${e.path}</loc><lastmod>${e.lastmod}</lastmod><changefreq>daily</changefreq></url>`).join("");
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
