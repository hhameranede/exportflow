export const visualContextFixtures = Object.freeze([
  {
    id: "editorial-article",
    url: "https://fixtures.exportflow.invalid/news/forest-restoration",
    expectedPhrase: "independent research teams measured forest recovery",
    requiredContent: ["independent research teams measured forest recovery","Native trees are returning to the restored hillside.","Median change across the monitored sites","Canopy cover"],
    forbiddenPhrase: null,
    html: `<!doctype html>
<html lang="en"><head>
<title>Forest restoration: five years of evidence</title>
<meta name="description" content="A field report on forest recovery and biodiversity">
<meta name="author" content="Mira Haddad">
<meta property="og:site_name" content="Field Notes">
<meta property="og:image" content="https://fixtures.exportflow.invalid/images/forest.webp">
<meta property="article:published_time" content="2026-10-18T08:30:00Z">
<link rel="canonical" href="https://fixtures.exportflow.invalid/news/forest-restoration">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"Forest restoration: five years of evidence","author":{"@type":"Person","name":"Mira Haddad"},"datePublished":"2026-10-18","image":"https://fixtures.exportflow.invalid/images/forest.webp"}</script>
</head><body>
<header><nav><a href="/">Home</a><a href="/topics">Topics</a><a href="/subscribe">Subscribe</a></nav></header>
<main><article>
<h1>Forest restoration: five years of evidence</h1>
<p class="byline">By Mira Haddad <time datetime="2026-10-18">October 18, 2026</time></p>
<figure><img src="/images/forest.webp" alt="Young trees growing across a restored hillside"><figcaption>Native trees are returning to the restored hillside.</figcaption></figure>
<p>After five years of monitoring, independent research teams measured forest recovery across twelve restoration sites. The study combines biodiversity counts, soil samples, and repeat photographs from the same locations.</p>
<p>Researchers found that native plant diversity increased steadily where local communities maintained the young trees. Sites without follow-up care recovered more slowly, even when the initial planting numbers were similar.</p>
<h2>What the measurements show</h2>
<p>The strongest gains appeared in shaded plots with mixed native species. The team recommends tracking survival, canopy cover, and soil moisture rather than reporting the number of seedlings planted as the only success measure.</p>
<table><caption>Median change across the monitored sites</caption><thead><tr><th>Measure</th><th>Year one</th><th>Year five</th></tr></thead><tbody><tr><td>Native species</td><td>14</td><td>29</td></tr><tr><td>Canopy cover</td><td>8%</td><td>31%</td></tr></tbody></table>
<svg role="img" aria-label="Forest recovery trend chart"><title>Forest recovery trend</title><desc>Native species counts rose each year.</desc><text x="10" y="20">Species count</text><text x="10" y="40">Year five</text></svg>
<p>The report concludes that long-term stewardship matters as much as planting. The complete dataset and methods are available in the public field report.</p>
</article></main><footer>Copyright Field Notes</footer>
</body></html>`,
  },
  {
    id: "product-detail",
    url: "https://fixtures.exportflow.invalid/store/solar-lantern",
    expectedPhrase: "The solar lantern stores energy during the day",
    requiredContent: ["The solar lantern stores energy during the day","4,000 mAh","Up to 18 hours","USB-C"],
    forbiddenPhrase: null,
    html: `<!doctype html>
<html lang="en"><head>
<title>Trail Solar Lantern | Northstar Supply</title>
<meta name="description" content="A compact rechargeable lantern for campsites">
<meta property="og:site_name" content="Northstar Supply">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Trail Solar Lantern","description":"A compact solar lantern for outdoor use","sku":"NS-LANTERN-04","offers":{"@type":"Offer","price":"39.00","priceCurrency":"USD","availability":"https://schema.org/InStock"}}</script>
</head><body><header><nav>Northstar Supply | Shop | Help | Account</nav></header>
<main><section class="product">
<h1>Trail Solar Lantern</h1>
<img src="/assets/lantern.webp" alt="Yellow Trail Solar Lantern with handle">
<p class="price">$39.00</p><p class="availability">In stock</p>
<p>The solar lantern stores energy during the day and provides warm campsite lighting after sunset. Its folding handle makes it easy to hang inside a tent or carry between picnic tables.</p>
<h2>Product specifications</h2>
<table><tr><th>Battery</th><td>4,000 mAh</td></tr><tr><th>Runtime</th><td>Up to 18 hours</td></tr><tr><th>Charging</th><td>Solar or USB-C</td></tr></table>
<h2>What's included</h2><ul><li>Trail Solar Lantern</li><li>USB-C charging cable</li><li>Quick-start guide</li></ul>
</section></main><footer>Shipping | Returns | Privacy</footer></body></html>`,
  },
  {
    id: "technical-documentation",
    url: "https://fixtures.exportflow.invalid/docs/worker-context",
    expectedPhrase: "A Worker should treat retrieved page content as untrusted input",
    requiredContent: ["A Worker should treat retrieved page content as untrusted input","heading hierarchy","Source and location","Static extraction cannot reconstruct a view"],
    forbiddenPhrase: null,
    html: `<!doctype html>
<html lang="en"><head><title>Building a safe page context | Developer Guide</title>
<meta name="description" content="A short guide to deterministic page extraction"></head>
<body><header><nav>Documentation | API | Changelog</nav></header>
<main class="docs-content"><h1>Building a safe page context</h1>
<p>This guide explains how to turn static HTML into a compact, evidence-backed context object.</p>
<h2>1. Retrieve bounded HTML</h2>
<p>A Worker should treat retrieved page content as untrusted input and enforce response-size, timeout, and redirect limits before parsing it.</p>
<pre><code class="language-js">const response = await fetch(url);
const html = await response.text();</code></pre>
<h2>2. Preserve page structure</h2>
<p>Keep the heading hierarchy, figure captions, table headers, and source URL so downstream agents can understand where each fact came from.</p>
<table><thead><tr><th>Field</th><th>Purpose</th></tr></thead><tbody><tr><td>heading</td><td>Section context</td></tr><tr><td>caption</td><td>Image or table explanation</td></tr><tr><td>evidence</td><td>Source and location</td></tr></tbody></table>
<h2>3. Report limitations</h2>
<p>Static extraction cannot reconstruct a view that is generated only after client-side JavaScript runs.</p>
</main><aside>On this page: Retrieve, Preserve, Limitations</aside></body></html>`,
  },
  {
    id: "arabic-article",
    url: "https://fixtures.exportflow.invalid/ar/research/static-web",
    expectedPhrase: "التحليل البنيوي للصفحات العامة",
    requiredContent: ["التحليل البنيوي للصفحات العامة","العناوين الرئيسية والفرعية","تنفيذ JavaScript"],
    forbiddenPhrase: null,
    html: `<!doctype html>
<html lang="ar" dir="rtl"><head><title>كيف نفهم الصفحات العامة دون متصفح</title>
<meta name="description" content="دليل حول استخراج بنية الصفحة ومحتواها">
<meta property="og:site_name" content="مختبر المعرفة"></head>
<body><header><nav>الرئيسية | الأبحاث | حول المشروع</nav></header>
<main><article><h1>كيف نفهم الصفحات العامة دون متصفح</h1>
<p>يعتمد التحليل البنيوي للصفحات العامة على قراءة HTML المتاح عبر طلب HTTP عادي، ثم استخراج العناوين والفقرات والجداول والبيانات الوصفية بصورة منظمة.</p>
<p>يساعد هذا الأسلوب أنظمة الذكاء الاصطناعي على تحديد مصدر المعلومة وسياقها، مع الاحتفاظ بالرابط الأصلي وتوضيح حدود الاستخراج ودرجة اكتمال المحتوى.</p>
<h2>ما الذي يمكن استخراجه؟</h2>
<p>يمكن جمع العناوين الرئيسية والفرعية، ونص المقال، ووصف الصور، وتسميات الرسوم المتجهة، وخلايا الجداول، والروابط المهمة. يجب التعامل مع كل هذه البيانات على أنها مدخلات غير موثوقة.</p>
<p>أما العناصر التي لا تظهر إلا بعد تنفيذ JavaScript، أو الرسوم التي لا تحتوي على وصف نصي، فلا يمكن إعادة بنائها من HTML ثابت وحده. يجب الإبلاغ عن ذلك بدلاً من تخمين محتواها.</p>
</article></main><footer>مختبر المعرفة</footer></body></html>`,
  },
  {
    id: "directory-listing",
    url: "https://fixtures.exportflow.invalid/catalog/providers",
    expectedPhrase: "Provider directory for regional research services",
    requiredContent: ["Provider directory for regional research services","Atlas Research","Blue River Labs","Northwind Institute","Open Terrain Group"],
    forbiddenPhrase: null,
    html: `<!doctype html>
<html lang="en"><head><title>Regional provider directory</title>
<meta name="description" content="Browse public research providers by category"></head>
<body><header><nav>Home | Categories | Contact</nav></header>
<main><h1>Provider directory for regional research services</h1>
<p>Browse public organizations and compare their published capabilities.</p>
<section class="cards">
<article><h2>Atlas Research</h2><p>Environmental field surveys and regional data collection.</p><a href="/providers/atlas">View profile</a></article>
<article><h2>Blue River Labs</h2><p>Water quality analysis and sample processing services.</p><a href="/providers/blue-river">View profile</a></article>
<article><h2>Northwind Institute</h2><p>Climate observation and open research datasets.</p><a href="/providers/northwind">View profile</a></article>
<article><h2>Open Terrain Group</h2><p>Public geospatial mapping and land-use studies.</p><a href="/providers/terrain">View profile</a></article>
</section></main><footer>Directory updated monthly</footer></body></html>`,
  },
  {
    id: "javascript-only-shell",
    url: "https://fixtures.exportflow.invalid/app/dashboard",
    expectedPhrase: "This dashboard needs JavaScript to load live account data.",
    requiredContent: ["This dashboard needs JavaScript to load live account data.","Loading account data"],
    forbiddenPhrase: "DYNAMIC_ONLY_NEVER_EXECUTED_9F3A",
    html: `<!doctype html><html lang="en"><head><title>Account dashboard</title></head>
<body><header><h1>Account dashboard</h1></header>
<main><p>This dashboard needs JavaScript to load live account data.</p><div id="app">Loading account data…</div></main>
<script>document.querySelector("#app").textContent = "DYNAMIC_ONLY_NEVER_EXECUTED_9F3A";</script>
</body></html>`,
  },
]);
