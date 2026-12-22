/**
 * Executive SaaS Pricing & Checkout pages for ExportFlow.
 * Grounded in real repository plan policies (free: 1,000 req/mo, developer: 5,000 req/mo,

 */

export const SAAS_PLANS = Object.freeze({
  free: {
    id: "free",
    creditsPerMonth: "1,000",
    monthlyPrice: "$0",
    badge: null,
  },
  developer: {
    id: "developer",
    creditsPerMonth: "5,000",
    monthlyPrice: "$9.99",
    badge: "popular",
  },
  pro: {
    id: "pro",
    creditsPerMonth: "25,000",
    monthlyPrice: "$29.99",
    badge: null,
  },
});


function checkIcon() {
  return `<svg class="ef-check-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="3" width="18" height="18" fill="var(--status-available-bg)" stroke="currentColor" stroke-width="1.6"/><polyline points="7.5 12.2 10.6 15.2 16.5 9.2" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"/></svg>`;
}

function minusIcon() {
  return `<svg class="ef-minus-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><line x1="7" y1="12" x2="17" y2="12"/></svg>`;
}

function getSaasCopy(locale) {
  if (locale === "fr") {
    return {
      pricingTitle: "Des tarifs clairs, conçus pour passer à l’échelle.",
      pricingLead: "Choisissez le forfait adapté à vos agents IA avec un solde EF Credits unique, une sécurité SSRF intégrée et une facturation transparente par Freemius.",
      pricingKicker: "Abonnements SaaS · Sans engagement",
      monthly: "Mensuel",
      checkoutCycleLabel: "Abonnement mensuel",
      priceOnCheckout: "Developer : 9,99 $ / mois · Pro : 29,99 $ / mois",

      perMonth: "/ mois",
      freeLabel: "Gratuit à vie",
      mostPopular: "Le plus choisi",
      creditsUnit: "EF Credits / mois",
      plans: {
        free: {
          name: "Starter",
          tagline: "Pour les développeurs indépendants qui intègrent leurs premiers workflows délimités.",
          cta: "Démarrer gratuitement",
          features: [
            "1 000 EF Credits inclus",
            "Opérations Fetch & Map bornées",
            "Protection SSRF et blocage IP privées",
            "Rétention durable des tâches (24 h)",
            "Clés API par espace de travail",
          ],
        },
        developer: {
          name: "Developer",
          tagline: "Idéal pour les applications en production et les développeurs exigeants.",
          cta: "Choisir Developer",
          ctaLive: "S’abonner à Developer",
          ctaSandbox: "Tester Developer (Sandbox)",
          features: [
            "5 000 EF Credits / mois",
            "Les 5 opérations (Fetch, Map, Crawl, Extract, Research)",
            "Idempotence native & historique d’exécution",
            "Limiteur de rafale partagé REST & MCP",
            "Support prioritaire par e-mail",
          ],
        },
        pro: {
          name: "Pro",
          tagline: "Conçu pour les équipes IA, automatisations intensives et multi-clients.",
          cta: "Choisir Pro",
          ctaLive: "S’abonner à Pro",
          ctaSandbox: "Tester Pro (Sandbox)",
          features: [
            "25 000 EF Credits / mois",
            "Débit élevé et rafales prioritaires",
            "OAuth 2.0 & connecteurs MCP multi-espaces",
            "Surveillance de sites web (monitoring)",
            "Journaux d’audit & accompagnement dédié",
          ],
        },
      },
      previewNote: "Developer coûte 9,99 $/mois et Pro 29,99 $/mois. Freemius affiche les taxes applicables avant confirmation.",
      liveNote: "Prix mensuels publiés : Developer 9,99 $ et Pro 29,99 $. Freemius affiche les taxes applicables avant validation.",
      sandboxNote: "Environnement Sandbox actif : testez le parcours d’abonnement intégré sans aucun débit bancaire réel.",



      oneTime: "Achat unique",
      benefitsTitle: "Pourquoi s’abonner à ExportFlow ?",
      benefitsLead: "Un solde EF Credits unique : une couche d’infrastructure fiable qui fait gagner des semaines d’ingénierie à votre équipe.",
      benefits: [
        ["Coûts et limites prévisibles", "Chaque tâche déclare ses plafonds (1 MiB, 8 s, 3 redirections). Aucune mauvaise surprise sur votre facture en fin de mois."],
        ["Sécurité zéro-confiance intégrée", "Le garde-fou SSRF bloque automatiquement les réseaux privés, métadonnées cloud et adresses IP brutes avant tout appel réseau."],
        ["Preuves vérifiables attachées", "Chaque résultat retourne l’URL finale, le statut HTTP, les redirections suivies et l’horodatage exact pour vos audits IA."],
        ["Agnostique de vos modèles IA", "Connectez librement Claude, Gemini, GPT ou vos orchestrateurs internes via REST JSON ou le protocole MCP."],
        ["Liberté totale d’annulation", "Changez de formule ou annulez votre abonnement à tout moment depuis votre espace compte, sans frais cachés."],
      ],
      compareTitle: "Comparer les fonctionnalités",
      compareLead: "Tout ce qui est inclus dans chaque forfait, en toute transparence.",
      colFeature: "Fonctionnalité",
      compareRows: [
        ["EF Credits mensuels", "1 000", "5 000", "25 000"],
        ["HTTP Fetch borné (1 MiB / 8 s / 3 sauts)", true, true, true],
        ["Map, Crawl & Extract structuré", false, true, true],
        ["URL-first Research (1–3 URLs)", false, true, true],
        ["Clés idempotentes & état durable (24 h)", true, true, true],
        ["Protection SSRF fail-closed", true, true, true],
        ["OAuth 2.0 / MCP multi-espaces", false, true, true],
        ["Support prioritaire & audit", false, "E-mail", "Prioritaire"],
      ],
      faqTitle: "Questions fréquentes sur les abonnements",
      faqs: [
        ["Puis-je changer de forfait à tout moment ?", "Oui. Vous pouvez passer à une formule supérieure ou inférieure dès que vos besoins évoluent. Votre allocation mensuelle EF Credits suit la formule active."],
        ["Comment les paiements sont-ils sécurisés ?", "Les transactions commerciales sont gérées par Freemius (marchand de référence). ExportFlow ne stocke jamais vos numéros de carte bancaire."],
        ["Que se passe-t-il si mon solde EF Credits est épuisé ?", "Les opérations facturables sont bloquées avant exécution jusqu’au renouvellement mensuel ou à l’ajout d’un pack EF Credits."],

      ],
      checkoutTitle: "Finaliser votre abonnement",
      checkoutLead: "Vérifiez votre formule, choisissez votre cycle de facturation et préparez l’activation de votre espace ExportFlow.",
      step1: "1. Choisissez votre formule",
      step2: "2. Cycle de facturation",
      step3: "3. Pack EF Credits optionnel",

      step4: "4. Informations de l’espace de travail",
      fullName: "Nom complet",
      workEmail: "E-mail professionnel",
      company: "Organisation / Espace",
      country: "Pays",
      vatId: "Numéro de TVA (optionnel)",
      termsLabel: "J’accepte les Conditions d’utilisation et la Politique de confidentialité d’ExportFlow.",
      submitCheckout: "Continuer vers le paiement sécurisé",
      summaryTitle: "Récapitulatif de commande",
      subtotal: "Total estimé",

      dueToday: "Montant affiché",
      includedTitle: "Inclus immédiatement",
      trustLine: "Traitement chiffré via Freemius · Sans engagement · Accès immédiat après vérification",
      checkoutConfirmed: "Votre récapitulatif est prêt. Dans cet environnement d’aperçu, aucun débit réel n’est effectué — créez votre compte pour activer immédiatement votre espace.",
      createAccountCta: "Créer mon compte maintenant",
      backToPricing: "Comparer les plans",
      refreshSub: "Actualiser le statut de l’abonnement",
      bannerAlt: "Niveaux d’infrastructure SaaS modulaires ExportFlow",
      trustAlt: "Architecture de paiement et sécurité chiffrée ExportFlow",
    };
  }

  if (locale === "ar") {
    return {
      pricingTitle: "أسعار واضحة مصممة للنمو والتوسع.",
      pricingLead: "اختر الخطة المناسبة لوكلاء الذكاء الاصطناعي لديك. شغّل مهام الذكاء الاصطناعي في الإنتاج بحدود استخدام واضحة وحماية SSRF مدمجة ودفع آمن عبر Freemius.",
      pricingKicker: "اشتراكات SaaS · بدون التزام",
      monthly: "شهري",
      checkoutCycleLabel: "اشتراك شهري",
      priceOnCheckout: "Developer: ‏9.99$ شهرياً · Pro: ‏29.99$ شهرياً",

      perMonth: "/ شهر",
      freeLabel: "مجاني دائماً",
      mostPopular: "الأكثر اختياراً",
      creditsUnit: "EF Credits / شهر",
      plans: {
        free: {
          name: "Starter",
          tagline: "لاستكشاف واجهة API وبناء أولى تجاربك.",
          cta: "ابدأ مجاناً",
          features: [
            "1,000 EF Credits شهرياً",
            "عمليات Fetch وMap محددة الحدود",
            "حماية SSRF وحظر الشبكات الخاصة",
            "حفظ حالة المهام لمدة 24 ساعة",
            "مفاتيح API خاصة بمساحة العمل",
          ],
        },
        developer: {
          name: "Developer",
          tagline: "مثالية للتطبيقات الإنتاجية والمطورين المستقلين.",
          cta: "اختر Developer",
          ctaLive: "اشترك في Developer",
          ctaSandbox: "اختبر Developer (Sandbox)",
          features: [
            "5,000 EF Credits / شهر",
            "العمليات الخمس (Fetch, Map, Crawl, Extract, Research)",
            "منع التكرار (Idempotency) وسجل الأدلة الكامل",
            "محدد معدل مشترك عبر REST وMCP",
            "دعم فني ذو أولوية عبر البريد الإلكتروني",
          ],
        },
        pro: {
          name: "Pro",
          tagline: "مصممة للفرق والأعمال عالية الكثافة.",
          cta: "اختر Pro",
          ctaLive: "اشترك في Pro",
          ctaSandbox: "اختبر Pro (Sandbox)",
          features: [
            "25,000 EF Credits / شهر",
            "سعة أعلى وأولوية في التنفيذ",
            "OAuth 2.0 واتصالات MCP متعددة المساحات",
            "مراقبة المواقع الإلكترونية",
            "سجلات تدقيق ومرافقة مخصصة",
          ],
        },
      },
      previewNote: "سعر Developer هو 9.99$ شهرياً وPro هو 29.99$ شهرياً. يعرض Freemius الضرائب قبل تأكيد الدفع.",
      liveNote: "الأسعار الشهرية: Developer بـ 9.99$ وPro بـ 29.99$. يعرض Freemius الضرائب قبل تأكيد الدفع.",
      sandboxNote: "بيئة Sandbox مفعلة: اختبر الدفع المدمج دون أي رسوم حقيقية.",



      oneTime: "دفعة واحدة",
      benefitsTitle: "لماذا تشترك في ExportFlow؟",
      benefitsLead: "رصيد EF Credits موحد لكل العمليات: بنية تنفيذ موثوقة توفر أسابيع من العمل الهندسي.",
      benefits: [
        ["تكاليف وحدود واضحة", "كل مهمة تحدد سقفها مسبقاً (1 MiB، 8 ثوانٍ، 3 تحويلات) دون فواتير مفاجئة."],
        ["حماية SSRF مدمجة", "حظر تلقائي للشبكات الخاصة وعناوين IP المباشرة قبل أي اتصال خارجي."],
        ["أدلة قابلة للتحقق", "كل استجابة تتضمن الرابط النهائي والحالة والتوقيت الدقيق."],
        ["مستقلة عن نماذج الذكاء الاصطناعي", "اعمل مع أي نموذج أو إطار عمل عبر REST JSON أو MCP."],
        ["إلغاء في أي وقت", "تحكم كامل باشتراكك من صفحة الحساب بدون شروط مخفية."],
      ],
      compareTitle: "مقارنة الميزات والخطط",
      compareLead: "نظرة شاملة على كل ما تتضمنه كل باقة.",
      colFeature: "الميزة",
      compareRows: [
        ["EF Credits الشهرية", "1,000", "5,000", "25,000"],
        ["HTTP Fetch المحدود (1 MiB / 8s)", true, true, true],
        ["Map وCrawl وExtract المنظم", false, true, true],
        ["Research المعتمد على الروابط (1–3 URLs)", false, true, true],
        ["Idempotency وحفظ الحالة (24 ساعة)", true, true, true],
        ["حماية SSRF التلقائية", true, true, true],
        ["OAuth 2.0 / MCP متعدد المساحات", false, true, true],
        ["الدعم الفني والأولوية", false, "بريد إلكتروني", "أولوية عالية"],
      ],
      faqTitle: "الأسئلة الشائعة حول الاشتراكات",
      faqs: [
        ["هل يمكنني تغيير خطتي في أي وقت؟", "نعم، يمكنك الترقية أو التعديل بسهولة من صفحة الحساب وفق احتياجك."],
        ["هل بيانات الدفع آمنة؟", "تُعالج المدفوعات عبر Freemius ولا تخزّن ExportFlow بيانات بطاقتك."],
        ["ماذا يحدث عند بلوغ الحد الشهري؟", "تُرفض الطلبات التي تتجاوز الحصة حتى موعد التجديد الشهري أو ترقية الخطة."],
        ["هل يمكن الإلغاء بدون رسوم؟", "نعم، جميع الاشتراكات مرنة ويمكن إلغاؤها في أي وقت."],
      ],
      checkoutTitle: "إتمام الاشتراك",
      checkoutLead: "راجع خطتك المختارة ودورة الفوترة وجهّز تفعيل مساحة عملك في ExportFlow.",
      step1: "1. اختر الخطة",
      step2: "2. دورة الفوترة",
      step3: "3. حزمة EF Credits اختيارية",

      step4: "4. بيانات مساحة العمل",
      fullName: "الاسم الكامل",
      workEmail: "البريد الإلكتروني المهني",
      company: "اسم الشركة أو مساحة العمل",
      country: "الدولة",
      vatId: "الرقم الضريبي (اختياري)",
      termsLabel: "أوافق على شروط الاستخدام وسياسة الخصوصية في ExportFlow.",
      submitCheckout: "المتابعة إلى الدفع الآمن",
      summaryTitle: "ملخص الطلب",
      subtotal: "الإجمالي التقديري",

      dueToday: "المبلغ الموضح",
      includedTitle: "متاح فوراً",
      trustLine: "دفع مشفّر عبر Freemius · بدون التزام · تفعيل فوري بعد التحقق",
      checkoutConfirmed: "ملخص طلبك جاهز. في بيئة المعاينة لا يتم خصم أي مبلغ — أنشئ حسابك لفتح مساحة العمل فوراً.",
      createAccountCta: "إنشاء الحساب الآن",
      backToPricing: "العودة للخطط",
      refreshSub: "تحديث حالة الاشتراك",
      bannerAlt: "مستويات البنية السحابية القابلة للتوسع في ExportFlow",
      trustAlt: "الأمان والدفع المشفر في ExportFlow",
    };
  }

  return {
    pricingTitle: "Simple, predictable pricing built to scale.",
    pricingLead: "Run production AI workflows with one EF Credits balance, fail-closed SSRF guardrails, and secure billing processed by Freemius.",
    pricingKicker: "SaaS Subscriptions · Cancel anytime",
    monthly: "Monthly",
    checkoutCycleLabel: "Monthly subscription",
    priceOnCheckout: "Developer: $9.99 / month · Pro: $29.99 / month",

    perMonth: "/ mo",
    freeLabel: "Free forever",
    mostPopular: "Most popular",
    creditsUnit: "EF Credits / month",
    plans: {
      free: {
        name: "Starter",
        tagline: "Explore the API and validate bounded execution in your first workspace.",
        cta: "Start for free",
        features: [
          "1,000 EF Credits included",
          "Bounded Fetch & Map operations",
          "Fail-closed SSRF & private IP protection",
          "24-hour durable task retention",
          "Workspace-scoped API keys",
        ],
      },
      developer: {
        name: "Developer",
        tagline: "Built for production apps, solo builders, and reliable agent pipelines.",
        cta: "Choose Developer",
        ctaLive: "Subscribe to Developer",
        ctaSandbox: "Test Developer (Sandbox)",
        features: [
          "5,000 EF Credits / month",
          "All 5 operations (Fetch, Map, Crawl, Extract, Research)",
          "Idempotent retries & provenance ledger",
          "Shared REST & MCP burst limiter",
          "Priority email support",
        ],
      },
      pro: {
        name: "Pro",
        tagline: "Designed for AI teams, high-volume workloads, and multi-tenant workflows.",
        cta: "Choose Pro",
        ctaLive: "Subscribe to Pro",
        ctaSandbox: "Test Pro (Sandbox)",
        features: [
          "25,000 EF Credits / month",
          "Higher concurrency & burst headroom",
          "Multi-tenant OAuth 2.0 & MCP connections",
          "Website monitoring readiness",
          "Audit logs & dedicated onboarding guidance",
        ],
      },
    },
    previewNote: "Developer is $9.99/month and Pro is $29.99/month. Freemius displays applicable taxes before you confirm payment.",
    liveNote: "Published monthly prices: Developer $9.99 and Pro $29.99. Freemius displays applicable taxes before payment confirmation.",
    sandboxNote: "Sandbox lane active: test embedded checkout without processing any live charge.",



    oneTime: "One-time",
    benefitsTitle: "Why teams subscribe to ExportFlow",
    benefitsLead: "One EF Credits balance across operations — production execution guardrails that save weeks of custom infrastructure work.",
    benefits: [
      ["Predictable costs & ceilings", "Every request enforces explicit bounds (1 MiB, 8s timeout, 3 redirects). Zero runaway bills at month end."],
      ["Built-in zero-trust security", "SSRF egress guards block private networks, cloud metadata endpoints, and raw IP literals before connecting."],
      ["Verifiable source evidence", "Every task envelope preserves final URLs, HTTP status codes, redirect hops, and UTC timestamps."],
      ["Model-agnostic REST & MCP", "Connect any model provider or custom agent orchestrator through one stable JSON contract."],
      ["Cancel or switch anytime", "No long-term lock-in. Manage your plan, seats, and sessions directly from your account settings."],
    ],
    compareTitle: "Compare plan features",
    compareLead: "A transparent breakdown of EF Credits, operations, and governance across every tier.",
    colFeature: "Capability",
    compareRows: [
      ["Monthly EF Credits", "1,000", "5,000", "25,000"],
      ["Bounded HTTP Fetch (1 MiB / 8 s / 3 hops)", true, true, true],
      ["Map, Crawl & structured Extract", false, true, true],
      ["URL-first Research (1–3 URLs)", false, true, true],
      ["Idempotency & durable state (24 h)", true, true, true],
      ["Fail-closed SSRF egress protection", true, true, true],
      ["Multi-tenant OAuth 2.0 / MCP access", false, true, true],
      ["Support level", false, "Email", "Priority"],
    ],
    faqTitle: "Subscription FAQ",
    faqs: [
      ["Can I switch plans at any time?", "Yes. Upgrade or adjust your subscription as workloads grow; your monthly EF Credits allocation follows the active plan."],
      ["How are payments handled?", "Commercial checkout is processed securely by Freemius. ExportFlow never receives or stores raw card numbers."],
      ["What happens when my EF Credits balance is empty?", "Billable operations are blocked before execution until your monthly EF Credits allocation renews or you add a top-up pack."],
      ["Is there any lock-in or hidden fee?", "No. Subscriptions are flexible and can be canceled anytime from your Account page."],
    ],
    checkoutTitle: "Complete your subscription",
    checkoutLead: "Review your selected plan, choose a billing cycle, and prepare your ExportFlow workspace activation.",
    step1: "1. Select your plan",
    step2: "2. Billing cycle",
    step3: "3. Optional EF Credits pack",

    step4: "4. Workspace billing details",
    fullName: "Full name",
    workEmail: "Work email",
    company: "Company or workspace name",
    country: "Country",
    vatId: "VAT / Tax ID (optional)",
    termsLabel: "I agree to the ExportFlow Terms of Service and Privacy Policy.",
    submitCheckout: "Continue to secure checkout",
    summaryTitle: "Order summary",
    subtotal: "Estimated total",

    dueToday: "Displayed total",
    includedTitle: "Included with your plan",
    trustLine: "Encrypted checkout via Freemius · Cancel anytime · Instant workspace setup",
    checkoutConfirmed: "Your order summary is verified. In this local preview, no card is charged — create your account to unlock your workspace right away.",
    createAccountCta: "Create account now",
    backToPricing: "Compare plans",
    refreshSub: "Refresh subscription status",
    bannerAlt: "Ascending modular cloud tiers representing ExportFlow SaaS plans",
    trustAlt: "Precision dark slate and sapphire glass symbolizing ExportFlow checkout security",
  };
}

function renderCell(val, escapeHtml) {
  if (val === true) {
    return `<span class="ef-cmp-yes" aria-label="Included">${checkIcon()}</span>`;
  }
  if (val === false) {
    return `<span class="ef-cmp-no" aria-label="Not included">${minusIcon()}</span>`;
  }
  return `<span class="ef-cmp-val">${escapeHtml(val)}</span>`;
}

export function renderPricingPreviewStrip({ locale, hrefFor, escapeHtml, arrowRightIcon }) {
  const c = getSaasCopy(locale);
  const plans = [SAAS_PLANS.free, SAAS_PLANS.developer, SAAS_PLANS.pro];

  return `<section class="ef-section ef-section-tinted" aria-labelledby="home-pricing-heading">
    <div class="ef-container">
      <div class="ef-section-head-split">
        <div class="ef-section-head">
          <p class="ef-kicker">${escapeHtml(c.pricingKicker)}</p>
          <h2 id="home-pricing-heading" class="ef-section-title">${escapeHtml(c.pricingTitle)}</h2>
          <p class="ef-section-lead">${escapeHtml(c.pricingLead)}</p>
        </div>
      </div>

      <div class="ef-pricing-grid">
        ${plans.map((plan) => {
          const copy = c.plans[plan.id];
          const isFeatured = plan.id === "developer";
          const href = plan.id === "free"
            ? hrefFor("/signup", locale)
            : `${hrefFor("/checkout", locale)}?plan=${plan.id}&billing=monthly`;
          return `<article class="ef-plan-card${isFeatured ? " is-featured" : ""}">
            <div class="ef-plan-head">
              <div class="ef-plan-title-row">
                <h3>${escapeHtml(copy.name)}</h3>
                ${isFeatured ? `<span class="ef-plan-tag">${escapeHtml(c.mostPopular)}</span>` : ""}
              </div>
              <p class="ef-plan-tagline">${escapeHtml(copy.tagline)}</p>
            </div>
            <div class="ef-plan-price">
              <span class="ef-price-amount">${plan.id === "free" ? escapeHtml(c.freeLabel) : escapeHtml(plan.monthlyPrice + " " + c.perMonth)}</span>
            </div>
            <div class="ef-plan-quota">
              <strong>${escapeHtml(plan.creditsPerMonth)}</strong> ${escapeHtml(c.creditsUnit)}
            </div>
            <ul class="ef-plan-features">
              ${copy.features.slice(0, 4).map((f) => `<li>${checkIcon()}<span>${escapeHtml(f)}</span></li>`).join("")}
            </ul>
            <a class="ef-btn ${isFeatured ? "ef-btn-primary" : "ef-btn-secondary"} ef-plan-cta" href="${escapeHtml(href)}"${plan.id !== "free" ? ` data-plan-checkout-link="${plan.id}" data-checkout-base="${escapeHtml(hrefFor("/checkout", locale))}"` : ""}>
              <span>${escapeHtml(copy.cta)}</span>
              ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}
            </a>
          </article>`;
        }).join("")}
      </div>

      <div class="ef-pricing-footer-link">
        <a class="ef-text-link" href="${hrefFor("/pricing", locale)}">
          <span>${escapeHtml(c.compareTitle)}</span>
          ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}
        </a>
      </div>
    </div>
  </section>`;
}

export function renderSaasPricingPage({
  locale,
  hrefFor,
  escapeHtml,
  arrowRightIcon,
  productionCheckout = false,
  productionSandboxCheckout = false,
  previewSandboxCheckout = false,
}) {
  const c = getSaasCopy(locale);
  const plans = [SAAS_PLANS.free, SAAS_PLANS.developer, SAAS_PLANS.pro];
  const modeNote = productionCheckout ? c.liveNote : productionSandboxCheckout ? c.sandboxNote : c.previewNote;

  const checkoutActionButton = (plan) => {
    const copy = c.plans[plan.id];
    const isFeatured = plan.id === "developer";
    if (plan.id === "free") {
      return `<a class="ef-btn ef-btn-secondary ef-plan-cta" href="${hrefFor("/signup", locale)}"><span>${escapeHtml(copy.cta)}</span>${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a>`;
    }
    if (productionCheckout) {
      return `<button type="button" class="ef-btn ${isFeatured ? "ef-btn-primary" : "ef-btn-secondary"} ef-plan-cta" data-freemius-production-plan="${plan.id}">${escapeHtml(copy.ctaLive || copy.cta)}</button><p class="ef-plan-status" data-freemius-production-status aria-live="polite"></p>`;
    }
    if (productionSandboxCheckout) {
      return `<button type="button" class="ef-btn ${isFeatured ? "ef-btn-primary" : "ef-btn-secondary"} ef-plan-cta" data-freemius-production-sandbox-plan="${plan.id}">${escapeHtml(copy.ctaSandbox || copy.cta)}</button><p class="ef-plan-status" data-freemius-production-sandbox-status aria-live="polite"></p>`;
    }
    if (previewSandboxCheckout && plan.id === "developer") {
      return `<button type="button" class="ef-btn ef-btn-primary ef-plan-cta" data-freemius-sandbox-plan="developer">${escapeHtml(copy.ctaSandbox || copy.cta)}</button><p class="ef-plan-status" data-freemius-status aria-live="polite"></p>`;
    }
    return `<a class="ef-btn ${isFeatured ? "ef-btn-primary" : "ef-btn-secondary"} ef-plan-cta" href="${escapeHtml(`${hrefFor("/checkout", locale)}?plan=${plan.id}&billing=monthly`)}" data-plan-checkout-link="${plan.id}" data-checkout-base="${escapeHtml(hrefFor("/checkout", locale))}"><span>${escapeHtml(copy.cta)}</span>${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a>`;
  };

  return `
  <section class="ef-saas-hero">
    <div class="ef-container ef-pricing-hero-single">
      <p class="ef-kicker">${escapeHtml(c.pricingKicker)}</p>
      <h1 class="ef-saas-h1">${escapeHtml(c.pricingTitle)}</h1>
      <p class="ef-page-lead">${escapeHtml(c.pricingLead)}</p>
      <div class="ef-pricing-hero-controls">
      </div>
    </div>
  </section>

  <section class="ef-section ef-section-tinted" aria-label="Subscription plans">
    <div class="ef-container">
      <p class="ef-form-banner ef-mb-20" data-freemius-pricing-state role="status" aria-live="polite" hidden></p>
      <div class="ef-profile-actions ef-mb-20">
        <button type="button" class="ef-btn ef-btn-secondary ef-btn-sm" data-freemius-pricing-refresh hidden>${escapeHtml(c.refreshSub)}</button>
      </div>

      <div class="ef-pricing-grid">
        ${plans.map((plan) => {
          const copy = c.plans[plan.id];
          const isFeatured = plan.id === "developer";
          return `<article class="ef-plan-card${isFeatured ? " is-featured" : ""}">
            <div class="ef-plan-head">
              <div class="ef-plan-title-row">
                <h2>${escapeHtml(copy.name)}</h2>
                ${isFeatured ? `<span class="ef-plan-tag">${escapeHtml(c.mostPopular)}</span>` : ""}
              </div>
              <p class="ef-plan-tagline">${escapeHtml(copy.tagline)}</p>
            </div>
            <div class="ef-plan-price">
              <span class="ef-price-amount">${plan.id === "free" ? escapeHtml(c.freeLabel) : escapeHtml(plan.monthlyPrice + " " + c.perMonth)}</span>
            </div>
            <div class="ef-plan-quota">
              <strong>${escapeHtml(plan.creditsPerMonth)}</strong> ${escapeHtml(c.creditsUnit)}
            </div>
            <ul class="ef-plan-features">
              ${copy.features.map((f) => `<li>${checkIcon()}<span>${escapeHtml(f)}</span></li>`).join("")}
            </ul>
            ${checkoutActionButton(plan)}
          </article>`;
        }).join("")}
      </div>

      <p class="ef-pricing-disclaimer">${escapeHtml(modeNote)}</p>
    </div>
  </section>


  <section class="ef-section ef-section-tinted" aria-labelledby="benefits-heading">
    <div class="ef-container">
      <div class="ef-section-head">
        <h2 id="benefits-heading" class="ef-section-title">${escapeHtml(c.benefitsTitle)}</h2>
        <p class="ef-section-lead">${escapeHtml(c.benefitsLead)}</p>
      </div>
      <div class="ef-benefits-grid">
        ${c.benefits.map(([title, desc], idx) => `<article class="ef-benefit-item">
          <span class="ef-benefit-index">0${idx + 1}</span>
          <h3>${escapeHtml(title)}</h3>
          <p>${escapeHtml(desc)}</p>
        </article>`).join("")}
      </div>
    </div>
  </section>

  <section class="ef-section" aria-labelledby="compare-heading">
    <div class="ef-container">
      <div class="ef-section-head">
        <h2 id="compare-heading" class="ef-section-title">${escapeHtml(c.compareTitle)}</h2>
        <p class="ef-section-lead">${escapeHtml(c.compareLead)}</p>
      </div>
      <div class="ef-table-wrap">
        <table class="ef-compare-table">
          <thead>
            <tr>
              <th scope="col">${escapeHtml(c.colFeature)}</th>
              <th scope="col">${escapeHtml(c.plans.free.name)}</th>
              <th scope="col" class="is-featured">${escapeHtml(c.plans.developer.name)}</th>
              <th scope="col">${escapeHtml(c.plans.pro.name)}</th>
            </tr>
          </thead>
          <tbody>
            ${c.compareRows.map(([label, freeVal, devVal, proVal]) => `<tr>
              <th scope="row">${escapeHtml(label)}</th>
              <td>${renderCell(freeVal, escapeHtml)}</td>
              <td class="is-featured">${renderCell(devVal, escapeHtml)}</td>
              <td>${renderCell(proVal, escapeHtml)}</td>
            </tr>`).join("")}
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <section class="ef-section ef-section-tinted" aria-labelledby="pricing-faq-heading">
    <div class="ef-container">
      <div class="ef-section-head">
        <h2 id="pricing-faq-heading" class="ef-section-title">${escapeHtml(c.faqTitle)}</h2>
      </div>
      <div class="ef-faq-list">
        ${c.faqs.map(([q, a], idx) => `<details class="ef-info-card ef-faq-item"${idx === 0 ? " open" : ""}>
          <summary class="ef-faq-summary">${escapeHtml(q)}</summary>
          <div class="ef-faq-answer"><p>${escapeHtml(a)}</p></div>
        </details>`).join("")}
      </div>
    </div>
  </section>`;
}

export function renderSaasCheckoutPage({
  locale,
  hrefFor,
  escapeHtml,
  arrowRightIcon,
  productionCheckout = false,
  productionSandboxCheckout = false,
  plan = "developer",
}) {
  const c = getSaasCopy(locale);
  const planId = plan === "pro" ? "pro" : plan === "free" ? "free" : "developer";
  const selected = c.plans[planId];
  const credits = SAAS_PLANS[planId].creditsPerMonth;
  const checkoutNotice = productionCheckout ? c.liveNote : productionSandboxCheckout ? c.sandboxNote : c.previewNote;
  const checkoutStatusAttribute = productionSandboxCheckout ? "data-freemius-production-sandbox-status" : "data-freemius-production-status";

  if (planId === "free") {
    return `
      <section class="ef-page-hero">
        <div class="ef-container">
          <p class="ef-kicker">ExportFlow · Free</p>
          <h1>${escapeHtml(selected.name)} — ${escapeHtml(c.freeLabel)}</h1>
          <p class="ef-page-lead">${escapeHtml(selected.tagline)}</p>
          <a class="ef-btn ef-btn-primary" href="${hrefFor("/signup", locale)}">${escapeHtml(selected.cta)} ${arrowRightIcon()}</a>
        </div>
      </section>`;
  }

  const checkoutButton = productionCheckout
    ? `<button type="button" class="ef-btn ef-btn-primary ef-checkout-submit" data-freemius-production-plan="${planId}">${escapeHtml(selected.ctaLive || selected.cta)}</button>`
    : productionSandboxCheckout
      ? `<button type="button" class="ef-btn ef-btn-primary ef-checkout-submit" data-freemius-production-sandbox-plan="${planId}">${escapeHtml(selected.ctaSandbox || selected.cta)}</button>`
      : `<p class="ef-pricing-disclaimer">${escapeHtml(c.previewNote)}</p>`;

  const featureRows = (selected.features || []).slice(0, 4).map((feature) =>
    `<li>${checkIcon()}<span>${escapeHtml(feature)}</span></li>`,
  ).join("");

  return `
    <section class="ef-page-hero ef-checkout-hero">
      <div class="ef-container ef-checkout-heading">
        <p class="ef-kicker"><span class="ef-checkout-kicker-mark" aria-hidden="true"></span>ExportFlow · ${escapeHtml(c.checkoutCycleLabel)}</p>
        <h1>${escapeHtml(c.checkoutTitle)}</h1>
        <p class="ef-page-lead">${escapeHtml(c.checkoutLead)}</p>
        <div class="ef-checkout-progress" aria-label="Checkout progress">
          <span class="is-current"><i>1</i><b>${escapeHtml(selected.name)}</b></span>
          <span><i>2</i><b>${escapeHtml(locale === "ar" ? "الدفع الآمن" : locale === "fr" ? "Paiement sécurisé" : "Secure payment")}</b></span>
          <span><i>3</i><b>${escapeHtml(locale === "ar" ? "التأكيد" : locale === "fr" ? "Confirmation" : "Confirmation")}</b></span>
        </div>
      </div>
    </section>
    <section class="ef-section ef-section-tinted ef-checkout-section" aria-label="Secure subscription checkout">
      <div class="ef-container ef-checkout-shell">
        <main class="ef-checkout-main">
          <article class="ef-checkout-plan-card" aria-labelledby="checkout-plan-title">
            <div class="ef-checkout-plan-topline">
              <span class="ef-checkout-eyebrow">${escapeHtml(locale === "ar" ? "خطتك المختارة" : locale === "fr" ? "VOTRE FORMULE" : "YOUR SELECTED PLAN")}</span>
              <span class="ef-checkout-cycle"><span aria-hidden="true"></span>${escapeHtml(locale === "ar" ? "اشتراك شهري" : locale === "fr" ? "ABONNEMENT MENSUEL" : "MONTHLY SUBSCRIPTION")}</span>
            </div>
            <div class="ef-checkout-plan-heading">
              <div>
                <h2 id="checkout-plan-title">${escapeHtml(selected.name)}</h2>
                <p>${escapeHtml(selected.tagline)}</p>
              </div>
              <div class="ef-checkout-price">
                <strong>${escapeHtml(SAAS_PLANS[planId].monthlyPrice)}</strong>
                <span>${escapeHtml(c.perMonth)}</span>
              </div>
            </div>
            <div class="ef-checkout-credit-band">
              <span class="ef-checkout-credit-icon" aria-hidden="true">EF</span>
              <span><strong>${escapeHtml(credits)}</strong><small>${escapeHtml(c.creditsUnit)}</small></span>
              <span class="ef-checkout-credit-note">${escapeHtml(locale === "ar" ? "تتجدد شهرياً" : locale === "fr" ? "Renouvellement mensuel" : "Renews monthly")}</span>
            </div>
            <div class="ef-checkout-includes">
              <h3>${escapeHtml(locale === "ar" ? "ماذا تتضمن خطتك" : locale === "fr" ? "INCLUS DANS VOTRE FORMULE" : "WHAT'S INCLUDED")}</h3>
              <ul class="ef-checkout-feature-list">${featureRows}</ul>
            </div>
          </article>
          <div class="ef-checkout-action-panel">
            <div class="ef-checkout-action-copy">
              <span class="ef-checkout-secure-icon" aria-hidden="true">✓</span>
              <span><strong>${escapeHtml(locale === "ar" ? "الدفع الآمن عبر Freemius" : locale === "fr" ? "Paiement sécurisé par Freemius" : "Secure checkout by Freemius")}</strong><small>${escapeHtml(locale === "ar" ? "ستفتح نافذة دفع آمنة داخل هذه الصفحة." : locale === "fr" ? "Une fenêtre de paiement sécurisée s’ouvrira sur cette page." : "A secure payment window opens right here.")}</small></span>
            </div>
            <div class="ef-checkout-action-controls">
              ${checkoutButton}
              <a class="ef-checkout-back-link" href="${hrefFor("/pricing", locale)}">${escapeHtml(c.backToPricing)}</a>
              <p class="ef-plan-status ef-checkout-status" ${checkoutStatusAttribute} aria-live="polite" role="status"></p>
            </div>
          </div>
        </main>
        <aside class="ef-checkout-summary" aria-labelledby="checkout-summary-title">
          <div class="ef-checkout-summary-header">
            <span class="ef-checkout-summary-icon" aria-hidden="true">↗</span>
            <span class="ef-checkout-eyebrow">${escapeHtml(locale === "ar" ? "ملخص الطلب" : locale === "fr" ? "RÉCAPITULATIF" : "ORDER SUMMARY")}</span>
          </div>
          <h2 id="checkout-summary-title">${escapeHtml(c.summaryTitle)}</h2>
          <dl class="ef-checkout-summary-rows">
            <div><dt>${escapeHtml(locale === "ar" ? "الخطة" : locale === "fr" ? "Formule" : "Plan")}</dt><dd>${escapeHtml(selected.name)}</dd></div>
            <div><dt>${escapeHtml(locale === "ar" ? "الفوترة" : locale === "fr" ? "Facturation" : "Billing")}</dt><dd>${escapeHtml(locale === "ar" ? "شهري" : locale === "fr" ? "Mensuelle" : "Monthly")}</dd></div>
            <div><dt>${escapeHtml(c.creditsUnit)}</dt><dd>${escapeHtml(credits)}</dd></div>
          </dl>
          <div class="ef-checkout-total">
            <span>${escapeHtml(locale === "ar" ? "السعر الشهري" : locale === "fr" ? "Prix mensuel" : "Monthly price")}</span>
            <strong>${escapeHtml(SAAS_PLANS[planId].monthlyPrice)}<small>${escapeHtml(c.perMonth)}</small></strong>
          </div>
          <p class="ef-checkout-tax-note">${escapeHtml(checkoutNotice)}</p>
          <div class="ef-checkout-provider-note">
            <span aria-hidden="true">▣</span>
            <p>${escapeHtml(locale === "ar" ? "Freemius يعالج الدفع والضرائب والفواتير. لا تخزن ExportFlow بيانات بطاقتك." : locale === "fr" ? "Freemius traite le paiement, les taxes et les factures. ExportFlow ne stocke pas les données de votre carte." : "Freemius handles payment processing, applicable taxes and receipts. ExportFlow never stores your card details.")}</p>
          </div>
          <p class="ef-summary-trust">${escapeHtml(c.trustLine)}</p>
        </aside>
      </div>
    </section>`;
}
