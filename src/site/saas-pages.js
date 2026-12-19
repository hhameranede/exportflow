/**
 * Executive SaaS Pricing & Checkout pages for ExportFlow.
 * Grounded in real repository plan policies (free: 1,000 req/mo, developer: 5,000 req/mo,
 * pro: 25,000 req/mo) and EF Credit top-up packs (1,500 / 2,000 / 3,000 / 4,000).
 */

export const SAAS_PLANS = Object.freeze({
  free: {
    id: "free",
    requestsPerMonth: "1,000",
    creditsPerMonth: "1,000",
    badge: null,
  },
  developer: {
    id: "developer",
    requestsPerMonth: "5,000",
    creditsPerMonth: "5,000",
    badge: "popular",
  },
  pro: {
    id: "pro",
    requestsPerMonth: "25,000",
    creditsPerMonth: "25,000",
    badge: null,
  },
});

export const EF_TOPUP_PACKS = Object.freeze([
  { credits: 1500, label: "1,500" },
  { credits: 2000, label: "2,000" },
  { credits: 3000, label: "3,000" },
  { credits: 4000, label: "4,000" },
]);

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
      pricingLead: "Choisissez le forfait adapté à vos agents IA. Passez de la découverte à la production avec des quotas prévisibles, une sécurité SSRF intégrée et la facturation transparente par Freemius.",
      pricingKicker: "Abonnements SaaS · Sans engagement",
      monthly: "Mensuel",
      priceOnCheckout: "Prix confirmé dans Freemius avant paiement",
      noTopup: "Sans recharge",
      perMonth: "/ mois",
      freeLabel: "Gratuit à vie",
      mostPopular: "Le plus choisi",
      requestsUnit: "requêtes / mois",
      creditsUnit: "EF Credits / mois",
      plans: {
        free: {
          name: "Starter",
          tagline: "Pour explorer l’API et prototyper vos premiers workflows IA.",
          cta: "Démarrer gratuitement",
          features: [
            "1 000 requêtes mensuelles incluses",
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
            "5 000 requêtes / mois + 5 000 EF Credits",
            "Toutes les 6 opérations (Fetch, Map, Crawl, Extract, Search, Research)",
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
            "25 000 requêtes / mois + 25 000 EF Credits",
            "Débit élevé et rafales prioritaires",
            "OAuth 2.0 & connecteurs MCP multi-espaces",
            "Surveillance de sites web (monitoring)",
            "Journaux d’audit & accompagnement dédié",
          ],
        },
      },
      previewNote: "Les prix des abonnements ne sont pas publiés ici. Freemius confirme le montant final et les taxes avant le paiement.",
      liveNote: "Facturation sécurisée par Freemius. Le prix final et les taxes applicables sont confirmés dans la fenêtre Freemius avant validation.",
      sandboxNote: "Environnement Sandbox actif : testez le parcours d’abonnement intégré sans aucun débit bancaire réel.",
      topupsTitle: "Packs de recharge EF Credits",
      topupsLead: "Besoin de capacité ponctuelle lors d’un pic d’extraction ou de recherche ? Ajoutez des crédits à la demande sans changer d’abonnement.",
      topupsCta: "Ajouter au paiement",
      oneTime: "Achat unique",
      benefitsTitle: "Pourquoi s’abonner à ExportFlow ?",
      benefitsLead: "Bien plus qu’un quota de requêtes : une couche d’infrastructure fiable qui fait gagner des semaines d’ingénierie à votre équipe.",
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
        ["Requêtes mensuelles", "1 000", "5 000", "25 000"],
        ["EF Credits mensuels (selon activation)", "1 000", "5 000", "25 000"],
        ["HTTP Fetch borné (1 MiB / 8 s / 3 sauts)", true, true, true],
        ["Map, Crawl & Extract structuré", false, true, true],
        ["ExportFlow Search & Research (1–3 URLs)", false, true, true],
        ["Clés idempotentes & état durable (24 h)", true, true, true],
        ["Protection SSRF fail-closed", true, true, true],
        ["OAuth 2.0 / MCP multi-espaces", false, true, true],
        ["Support prioritaire & audit", false, "E-mail", "Prioritaire"],
      ],
      faqTitle: "Questions fréquentes sur les abonnements",
      faqs: [
        ["Puis-je changer de forfait à tout moment ?", "Oui. Vous pouvez passer à une formule supérieure ou inférieure dès que vos besoins évoluent. Vos quotas s’ajustent immédiatement à la période en cours."],
        ["Comment les paiements sont-ils sécurisés ?", "Les transactions commerciales sont gérées par Freemius (marchand de référence). ExportFlow ne stocke jamais vos numéros de carte bancaire."],
        ["Que se passe-t-il si j’atteins mon quota ?", "Les requêtes dépassant votre plafond retournent un code HTTP explicite avec l’en-tête de réinitialisation. Vous pouvez attendre le renouvellement mensuel ou changer de formule."],
        ["Puis-je annuler sans engagement ?", "Oui. Tous les abonnements mensuels et annuels sont sans engagement caché et gérables depuis la page Compte."],
      ],
      checkoutTitle: "Finaliser votre abonnement",
      checkoutLead: "Vérifiez votre formule, choisissez votre cycle de facturation et préparez l’activation de votre espace ExportFlow.",
      step1: "1. Choisissez votre formule",
      step2: "2. Cycle de facturation",
      step3: "3. Pack EF Credits optionnel",
      noTopup: "Aucun pack supplémentaire",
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
      topupLine: "Pack EF Credits (unique)",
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
      priceOnCheckout: "السعر النهائي يؤكده Freemius قبل الدفع",
      noTopup: "بدون شحن",
      perMonth: "/ شهر",
      freeLabel: "مجاني دائماً",
      mostPopular: "الأكثر اختياراً",
      requestsUnit: "طلب / شهر",
      creditsUnit: "EF Credits / شهر",
      plans: {
        free: {
          name: "Starter",
          tagline: "لاستكشاف واجهة API وبناء أولى تجاربك.",
          cta: "ابدأ مجاناً",
          features: [
            "1,000 طلب شهرياً مشمول",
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
            "5,000 طلب / شهر + 5,000 EF Credits",
            "جميع العمليات الست (Fetch, Map, Crawl, Extract, Search, Research)",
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
            "25,000 طلب / شهر + 25,000 EF Credits",
            "سعة أعلى وأولوية في التنفيذ",
            "OAuth 2.0 واتصالات MCP متعددة المساحات",
            "مراقبة المواقع الإلكترونية",
            "سجلات تدقيق ومرافقة مخصصة",
          ],
        },
      },
      previewNote: "لا ننشر أسعار الاشتراكات هنا؛ يؤكد Freemius السعر النهائي والضرائب قبل الدفع.",
      liveNote: "الدفع يتم عبر Freemius. يُعرض السعر النهائي قبل تأكيد عملية الدفع.",
      sandboxNote: "بيئة Sandbox مفعلة: اختبر الدفع المدمج دون أي رسوم حقيقية.",
      topupsTitle: "حزم شحن EF Credits الإضافية",
      topupsLead: "هل تحتاج رصيداً إضافياً وقت الذروة؟ أضف رصيداً لمرة واحدة دون ترقية اشتراكك.",
      topupsCta: "إضافة إلى الدفع",
      oneTime: "دفعة واحدة",
      benefitsTitle: "لماذا تشترك في ExportFlow؟",
      benefitsLead: "أكثر من مجرد حصص طلبات: بنية تنفيذ موثوقة توفر على فريقك أسابيع من العمل الهندسي.",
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
        ["الطلبات الشهرية", "1,000", "5,000", "25,000"],
        ["EF Credits الشهرية", "1,000", "5,000", "25,000"],
        ["HTTP Fetch المحدود (1 MiB / 8s)", true, true, true],
        ["Map وCrawl وExtract المنظم", false, true, true],
        ["ExportFlow Search وResearch", false, true, true],
        ["Idempotency وحفظ الحالة (24 ساعة)", true, true, true],
        ["حماية SSRF التلقائية", true, true, true],
        ["OAuth 2.0 / MCP متعدد المساحات", false, true, true],
        ["الدعم الفني والأولوية", false, "بريد إلكتروني", "أولوية عالية"],
      ],
      faqTitle: "الأسئلة الشائعة حول الاشتراكات",
      faqs: [
        ["هل يمكنني تغيير خطتي في أي وقت؟", "نعم، يمكنك الترقية أو التعديل بسهولة من صفحة الحساب وفق احتياجك."],
        ["هل بيانات الدفع آمنة؟", "تُعالج المدفوعات عبر Freemius ولا تخزّن ExportFlow بيانات بطاقتك."],
        ["ماذا يحدث عند بلوغ الحد الشهري؟", "تعود الطلبات الإضافية برمز واضح مع موعد التجديد، ويمكنك انتظار تجديد الحصة الشهرية أو ترقية خطتك."],
        ["هل يمكن الإلغاء بدون رسوم؟", "نعم، جميع الاشتراكات مرنة ويمكن إلغاؤها في أي وقت."],
      ],
      checkoutTitle: "إتمام الاشتراك",
      checkoutLead: "راجع خطتك المختارة ودورة الفوترة وجهّز تفعيل مساحة عملك في ExportFlow.",
      step1: "1. اختر الخطة",
      step2: "2. دورة الفوترة",
      step3: "3. حزمة EF Credits اختيارية",
      noTopup: "بدون حزمة إضافية",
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
      topupLine: "حزمة EF Credits (مرة واحدة)",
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
    pricingLead: "Run production AI workflows with clear monthly quotas, fail-closed SSRF guardrails, and secure billing processed by Freemius.",
    pricingKicker: "SaaS Subscriptions · Cancel anytime",
    monthly: "Monthly",
    priceOnCheckout: "Final price confirmed in Freemius before payment",
    noTopup: "No top-up",
    perMonth: "/ mo",
    freeLabel: "Free forever",
    mostPopular: "Most popular",
    requestsUnit: "requests / month",
    creditsUnit: "EF Credits / month",
    plans: {
      free: {
        name: "Starter",
        tagline: "Explore the API and validate bounded execution in your first workspace.",
        cta: "Start for free",
        features: [
          "1,000 monthly requests included",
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
          "5,000 requests / mo + 5,000 EF Credits",
          "All 6 operations (Fetch, Map, Crawl, Extract, Search, Research)",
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
          "25,000 requests / mo + 25,000 EF Credits",
          "Higher concurrency & burst headroom",
          "Multi-tenant OAuth 2.0 & MCP connections",
          "Website monitoring readiness",
          "Audit logs & dedicated onboarding guidance",
        ],
      },
    },
    previewNote: "Subscription prices are not published here. Freemius confirms the final amount and applicable taxes before payment.",
    liveNote: "Checkout is processed by Freemius. Final price and applicable taxes are confirmed inside Freemius before payment.",
    sandboxNote: "Sandbox lane active: test embedded checkout without processing any live charge.",
    topupsTitle: "EF Credits Top-Up Packs",
    topupsLead: "Need extra headroom for a burst of extraction or research tasks? Add one-off credits without changing your subscription.",
    topupsCta: "Add to checkout",
    oneTime: "One-time",
    benefitsTitle: "Why teams subscribe to ExportFlow",
    benefitsLead: "More than request quotas — production execution guardrails that save weeks of custom infrastructure work.",
    benefits: [
      ["Predictable costs & ceilings", "Every request enforces explicit bounds (1 MiB, 8s timeout, 3 redirects). Zero runaway bills at month end."],
      ["Built-in zero-trust security", "SSRF egress guards block private networks, cloud metadata endpoints, and raw IP literals before connecting."],
      ["Verifiable source evidence", "Every task envelope preserves final URLs, HTTP status codes, redirect hops, and UTC timestamps."],
      ["Model-agnostic REST & MCP", "Connect any model provider or custom agent orchestrator through one stable JSON contract."],
      ["Cancel or switch anytime", "No long-term lock-in. Manage your plan, seats, and sessions directly from your account settings."],
    ],
    compareTitle: "Compare plan features",
    compareLead: "A transparent breakdown of quotas, operations, and governance across every tier.",
    colFeature: "Capability",
    compareRows: [
      ["Monthly request quota", "1,000", "5,000", "25,000"],
      ["Bounded HTTP Fetch (1 MiB / 8 s / 3 hops)", true, true, true],
      ["Map, Crawl & structured Extract", false, true, true],
      ["ExportFlow Search & Research (1–3 URLs)", false, true, true],
      ["Idempotency & durable state (24 h)", true, true, true],
      ["Fail-closed SSRF egress protection", true, true, true],
      ["Multi-tenant OAuth 2.0 / MCP access", false, true, true],
      ["Support level", false, "Email", "Priority"],
    ],
    faqTitle: "Subscription FAQ",
    faqs: [
      ["Can I switch plans at any time?", "Yes. Upgrade or adjust your subscription as workloads grow; quotas apply cleanly to the active billing window."],
      ["How are payments handled?", "Commercial checkout is processed securely by Freemius. ExportFlow never receives or stores raw card numbers."],
      ["What happens if I hit my monthly quota?", "Requests above your plan limit return an explicit quota error with reset timing. Wait for the monthly quota reset or upgrade your plan."],
      ["Is there any lock-in or hidden fee?", "No. Subscriptions are flexible and can be canceled anytime from your Account page."],
    ],
    checkoutTitle: "Complete your subscription",
    checkoutLead: "Review your selected plan, choose a billing cycle, and prepare your ExportFlow workspace activation.",
    step1: "1. Select your plan",
    step2: "2. Billing cycle",
    step3: "3. Optional EF Credits pack",
    noTopup: "No extra credits",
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
    topupLine: "EF Credits pack (one-time)",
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
              <span class="ef-price-amount">${plan.id === "free" ? escapeHtml(c.freeLabel) : escapeHtml(c.priceOnCheckout)}</span>
            </div>
            <div class="ef-plan-quota">
              <strong>${escapeHtml(plan.requestsPerMonth)}</strong> ${escapeHtml(c.requestsUnit)}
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
              <span class="ef-price-amount">${plan.id === "free" ? escapeHtml(c.freeLabel) : escapeHtml(c.priceOnCheckout)}</span>
            </div>
            <div class="ef-plan-quota">
              <strong>${escapeHtml(plan.requestsPerMonth)}</strong> ${escapeHtml(c.requestsUnit)}
              <span aria-hidden="true">·</span>
              <span>${escapeHtml(plan.creditsPerMonth)} ${escapeHtml(c.creditsUnit)}</span>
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
  const quota = SAAS_PLANS[planId].requestsPerMonth;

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

  return `
    <section class="ef-page-hero ef-checkout-hero">
      <div class="ef-container">
        <p class="ef-kicker">ExportFlow · ${escapeHtml(c.monthly)} subscription</p>
        <h1>${escapeHtml(c.checkoutTitle)} — ${escapeHtml(selected.name)}</h1>
        <p class="ef-page-lead">${escapeHtml(c.checkoutLead)}</p>
      </div>
    </section>
    <section class="ef-section ef-section-tinted" aria-label="Secure subscription checkout">
      <div class="ef-container ef-checkout-layout">
        <article class="ef-checkout-summary">
          <h2>${escapeHtml(selected.name)}</h2>
          <p class="ef-plan-tagline">${escapeHtml(selected.tagline)}</p>
          <p class="ef-plan-quota"><strong>${escapeHtml(quota)}</strong> ${escapeHtml(c.requestsUnit)}</p>
          <p class="ef-pricing-disclaimer">${escapeHtml(c.liveNote)}</p>
          <div class="ef-hero-actions">
            ${checkoutButton}
            <a class="ef-btn ef-btn-secondary" href="${hrefFor("/pricing", locale)}">${escapeHtml(c.backToPricing)}</a>
          </div>
          <p class="ef-plan-status" data-freemius-production-status aria-live="polite"></p>
          <p class="ef-summary-trust">${escapeHtml(c.trustLine)}</p>
        </article>
      </div>
    </section>`;
}
