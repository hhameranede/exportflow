import { renderDocument, escapeHtml } from "./layout.js";
import { SITE_META } from "./data.js";
import { AUTH_ROUTES, renderAuthPage, getAuthCopy } from "./auth-pages.js";
import { renderUnifiedRichRoute } from "./marketing-pages.js";
import { renderBrandCatSvg, renderFeatureIcon } from "./icons.js";
import { getLocaleData } from "./i18n.js";
import { renderLegalDocument } from "./legal-documents.js";
import { getFreemiusPreviewOrigin } from "../core/freemius-preview-origin.js";
import { renderPricingPreviewStrip, renderSaasPricingPage, renderSaasCheckoutPage } from "./saas-pages.js";

const LANGUAGES = ["en", "ar", "fr", "es", "de", "pt", "zh", "ja"];

const LANGUAGE_LABELS = [
  ["en", "English"],
  ["ar", "العربية"],
  ["fr", "Français"],
  ["es", "Español"],
  ["de", "Deutsch"],
  ["pt", "Português"],
  ["zh", "中文"],
  ["ja", "日本語"],
];

const COPY = {
  en: { product: "Product", platform: "Platform", useCases: "Use cases", solutions: "Solutions", developers: "Developers", pricing: "Pricing", resources: "Resources", about: "About", contact: "Contact", signIn: "Sign in", start: "Get started", eyebrow: "AGENT EXECUTION INFRASTRUCTURE", hero: "Give AI the Power to Execute.", lead: "From public-web intelligence to request-first execution, ExportFlow provides the infrastructure that helps AI agents turn bounded tasks into verifiable results.", explore: "Explore the platform", available: "Production verified", development: "In development", planned: "Planned", capabilities: "Execution, with boundaries.", capabilitiesLead: "A unified execution layer for bounded retrieval, structured extraction, and verifiable results.", how: "From intent to evidence.", steps: ["AI defines the task.", "ExportFlow validates and coordinates execution.", "Specialized engines perform permitted operations.", "Results are collected and validated.", "Structured outputs and evidence are returned."], developersTitle: "Built for developers. Designed for agents.", developersLead: "A contract-first foundation for predictable integrations, structured results, and observable execution.", illustrative: "Example request and response", trust: "Designed for controlled execution.", trustLead: "Reliable infrastructure starts with explicit boundaries, visible outcomes, and careful handling of every request.", finalTitle: "Move from AI reasoning to controlled execution.", finalCta: "Start building with ExportFlow", learn: "Learn more", footer: "The execution layer for AI.", footerLegal: "Legal", footerBottomNote: "Built for clear, bounded execution.", footerSocialNote: "Questions about the platform or integrations? Contact the ExportFlow project.", legendTitle: "Status legend", legendAvailable: "Production verified for the stated scope", legendDev: "Active architecture and contract work", legendPlanned: "Designed path; not yet enabled", notFoundTitle: "This execution route does not exist.", notFoundDesc: "The requested path is not part of the ExportFlow site or API surface.", returnHome: "Return home", placeholder: "Explore the ExportFlow platform, its execution model, and the developer resources for integrating bounded workflows.", contactIntro: "Contact the ExportFlow team. After you submit the form, your email app opens with the message ready to send. The website does not transmit or store the message.", formName: "Name", formEmail: "Email", formSubject: "Subject", formMessage: "Message", send: "Prepare message", consent: "I understand that submitting this form opens my email app and that the website does not transmit or store my message.", locale: "Language", exploreDocs: "Explore developer resources" },
  fr: { product: "Produit", platform: "Plateforme", useCases: "Cas d’usage", solutions: "Solutions", developers: "Développeurs", pricing: "Tarifs", resources: "Ressources", about: "À propos", contact: "Contact", signIn: "Connexion", start: "Commencer", eyebrow: "INFRASTRUCTURE D’EXÉCUTION POUR AGENTS", hero: "Donnez à l’IA le pouvoir d’agir.", lead: "De l’intelligence web à l’exécution HTTP directe, ExportFlow aide les agents IA à transformer des demandes bornées en résultats vérifiables.", explore: "Explorer la plateforme", available: "Vérifié en production", development: "En développement", planned: "Prévu", capabilities: "L’exécution, avec des limites.", capabilitiesLead: "Une couche d’exécution unifiée pour la récupération contrôlée, l’extraction structurée et les résultats vérifiables.", how: "De l’intention aux preuves.", steps: ["L’IA définit la tâche.", "ExportFlow valide et coordonne l’exécution.", "Des moteurs spécialisés réalisent les opérations autorisées.", "Les résultats sont collectés et validés.", "Les sorties structurées et les preuves sont renvoyées."], developersTitle: "Conçu pour les développeurs. Pensé pour les agents.", developersLead: "Une base fondée sur des contrats, des résultats structurés et une exécution observable.", illustrative: "Exemple de requête et de réponse", trust: "Pensé pour une exécution contrôlée.", trustLead: "Une infrastructure fiable repose sur des limites explicites et des résultats transparents.", finalTitle: "Au-delà du raisonnement. Passez à l’exécution.", finalCta: "Commencer avec ExportFlow", learn: "En savoir plus", footer: "La couche d’exécution pour l’IA.", footerLegal: "Mentions légales", footerBottomNote: "Conçu pour une exécution claire et bornée.", footerSocialNote: "Une question sur la plateforme ou les intégrations ? Contactez le projet ExportFlow.", legendTitle: "Légende des statuts", legendAvailable: "Vérifié en production pour le périmètre indiqué", legendDev: "Architecture et contrats en cours", legendPlanned: "Trajectoire prévue, non activée", notFoundTitle: "Cette route d’exécution n’existe pas.", notFoundDesc: "Le chemin demandé ne fait pas partie du site ou de l’API ExportFlow.", returnHome: "Retour à l’accueil", placeholder: "Découvrez la plateforme ExportFlow, son modèle d’exécution et les ressources développeur pour intégrer des workflows maîtrisés.", contactIntro: "Contactez l’équipe ExportFlow. Après validation, votre application e-mail s’ouvre avec le message prêt à envoyer. Le site ne transmet ni ne stocke le message.", formName: "Nom", formEmail: "E-mail", formSubject: "Sujet", formMessage: "Message", send: "Préparer le message", consent: "Je comprends que ce formulaire ouvre mon application e-mail et que le site ne transmet ni ne stocke mon message.", locale: "Langue", exploreDocs: "Explorer les ressources développeur" },
  es: { product: "Producto", platform: "Plataforma", useCases: "Casos de uso", solutions: "Soluciones", developers: "Desarrolladores", pricing: "Precios", resources: "Recursos", about: "Acerca de", contact: "Contacto", signIn: "Iniciar sesión", start: "Empezar", eyebrow: "INFRAESTRUCTURA DE EJECUCIÓN PARA AGENTES", hero: "Dale a la IA el poder de ejecutar.", lead: "Desde inteligencia web hasta ejecución HTTP directa, ExportFlow ayuda a los agentes de IA a convertir solicitudes acotadas en resultados verificables.", explore: "Explorar la plataforma", available: "Vérifié en production", development: "En desarrollo", planned: "Planificado", capabilities: "Ejecución con límites claros.", capabilitiesLead: "Una capa de ejecución unificada para recuperación controlada, extracción estructurada y resultados verificables.", how: "De la intención a la evidencia.", steps: ["La IA define la tarea.", "ExportFlow valida y coordina la ejecución.", "Los motores especializados realizan las operaciones permitidas.", "Los resultados se recopilan y validan.", "Se devuelven resultados estructurados y evidencias."], developersTitle: "Para desarrolladores. Diseñado para agentes.", developersLead: "Una base basada en contratos para integraciones predecibles y resultados estructurados.", illustrative: "Ejemplo de solicitud y respuesta", trust: "Diseñado para una ejecución controlada.", trustLead: "La infraestructura fiable empieza con límites explícitos y resultados transparentes.", finalTitle: "Más allá del razonamiento. A la ejecución.", finalCta: "Empieza a crear con ExportFlow", learn: "Más información", footer: "La capa de ejecución para IA.", footerLegal: "Legal", footerBottomNote: "Diseñado para una ejecución clara y acotada.", footerSocialNote: "¿Tienes preguntas sobre la plataforma o las integraciones? Contacta con el proyecto ExportFlow.", legendTitle: "Leyenda de estados", legendAvailable: "Verificado en producción para el alcance indicado", legendDev: "Arquitectura y contrato en desarrollo", legendPlanned: "Ruta diseñada; aún no habilitada", notFoundTitle: "Esta ruta de ejecución no existe.", notFoundDesc: "La ruta solicitada no forma parte del sitio ni de la API de ExportFlow.", returnHome: "Volver al inicio", placeholder: "Explora la plataforma ExportFlow, su modelo de ejecución y los recursos para integrar flujos de trabajo controlados.", contactIntro: "Contacta con el equipo de ExportFlow. Al enviar el formulario, se abrirá tu aplicación de correo con el mensaje listo para enviar. El sitio no transmite ni almacena el mensaje.", formName: "Nombre", formEmail: "Correo electrónico", formSubject: "Asunto", formMessage: "Mensaje", send: "Preparar mensaje", consent: "Entiendo que este formulario abre mi aplicación de correo y que el sitio no transmite ni almacena mi mensaje.", locale: "Idioma", exploreDocs: "Explorar recursos para desarrolladores" },
  de: { product: "Produkt", platform: "Plattform", useCases: "Anwendungsfälle", solutions: "Lösungen", developers: "Entwickler", pricing: "Preise", resources: "Ressourcen", about: "Über uns", contact: "Kontakt", signIn: "Anmelden", start: "Loslegen", eyebrow: "AUSFÜHRUNGSINFRASTRUKTUR FÜR AGENTEN", hero: "Gib KI die Fähigkeit zur Ausführung.", lead: "Von Web-Intelligence bis zur direkten HTTP-Ausführung: ExportFlow hilft KI-Agenten, begrenzte Anfragen in überprüfbare Ergebnisse umzusetzen.", explore: "Plattform entdecken", available: "In Produktion verifiziert", development: "In Entwicklung", planned: "Geplant", capabilities: "Ausführung mit klaren Grenzen.", capabilitiesLead: "Eine einheitliche Ausführungsebene für kontrollierten Abruf, strukturierte Extraktion und überprüfbare Ergebnisse.", how: "Von der Absicht zum Nachweis.", steps: ["Die KI definiert die Aufgabe.", "ExportFlow validiert und koordiniert die Ausführung.", "Spezialisierte Engines führen erlaubte Vorgänge aus.", "Ergebnisse werden gesammelt und validiert.", "Strukturierte Ergebnisse und Nachweise werden zurückgegeben."], developersTitle: "Für Entwickler gebaut. Für Agenten gedacht.", developersLead: "Eine vertragsorientierte Grundlage für vorhersehbare Integrationen und strukturierte Ergebnisse.", illustrative: "Beispiel für Anfrage und Antwort", trust: "Für kontrollierte Ausführung entwickelt.", trustLead: "Zuverlässige Infrastruktur beginnt mit klaren Grenzen und transparenten Ergebnissen.", finalTitle: "Weiter als KI-Reasoning. Hin zur Ausführung.", finalCta: "Mit ExportFlow starten", learn: "Mehr erfahren", footer: "Die Ausführungsebene für KI.", footerLegal: "Rechtliches", footerBottomNote: "Für klare, begrenzte Ausführung entwickelt.", footerSocialNote: "Fragen zur Plattform oder Integration? Kontaktiere das ExportFlow-Projekt.", legendTitle: "Statuslegende", legendAvailable: "Für den angegebenen Umfang in Produktion verifiziert", legendDev: "Aktive Architektur- und Vertragsarbeit", legendPlanned: "Geplanter Pfad; noch nicht aktiviert", notFoundTitle: "Diese Ausführungsroute existiert nicht.", notFoundDesc: "Der angeforderte Pfad ist nicht Teil der ExportFlow-Website oder -API.", returnHome: "Zur Startseite", placeholder: "Entdecken Sie die ExportFlow-Plattform, ihr Ausführungsmodell und die Entwicklerressourcen für klar begrenzte Workflows.", contactIntro: "Kontaktiere das ExportFlow-Team. Nach dem Absenden öffnet sich deine E-Mail-App mit der Nachricht zum Senden. Die Website überträgt oder speichert die Nachricht nicht.", formName: "Name", formEmail: "E-Mail", formSubject: "Betreff", formMessage: "Nachricht", send: "Nachricht vorbereiten", consent: "Ich verstehe, dass dieses Formular meine E-Mail-App öffnet und die Website meine Nachricht weder überträgt noch speichert.", locale: "Sprache", exploreDocs: "Entwicklerressourcen entdecken" },
  pt: { product: "Produto", platform: "Plataforma", useCases: "Casos de uso", solutions: "Soluções", developers: "Desenvolvedores", pricing: "Preços", resources: "Recursos", about: "Sobre", contact: "Contato", signIn: "Entrar", start: "Começar", eyebrow: "INFRAESTRUTURA DE EXECUÇÃO PARA AGENTES", hero: "Dê à IA o poder de executar.", lead: "Da inteligência web à execução HTTP direta, o ExportFlow ajuda agentes de IA a transformar solicitações delimitadas em resultados verificáveis.", explore: "Explorar a plataforma", available: "Verificado em produção", development: "Em desenvolvimento", planned: "Planejado", capabilities: "Execução com limites claros.", capabilitiesLead: "Uma camada unificada para recuperação controlada, extração estruturada e resultados verificáveis.", how: "Da intenção à evidência.", steps: ["A IA define a tarefa.", "O ExportFlow valida e coordena a execução.", "Mecanismos especializados realizam operações permitidas.", "Os resultados são coletados e validados.", "Resultados estruturados e evidências são retornados."], developersTitle: "Feito para desenvolvedores. Projetado para agentes.", developersLead: "Uma base orientada a contratos para integrações previsíveis e resultados estruturados.", illustrative: "Exemplo ilustrativo · não é um contrato de API ativo", trust: "Projetado para execução controlada.", trustLead: "Infraestrutura confiável começa com limites explícitos e resultados transparentes.", finalTitle: "Além do raciocínio. Parta para a execução.", finalCta: "Comece a criar com ExportFlow", learn: "Saiba mais", footer: "A camada de execução para IA.", footerLegal: "Legal", footerBottomNote: "Construído para execução clara e limitada.", footerSocialNote: "Dúvidas sobre a plataforma ou integrações? Entre em contato com o projeto ExportFlow.", legendTitle: "Legenda de status", legendAvailable: "Verificado em produção para o escopo indicado", legendDev: "Arquitetura e contrato ativos", legendPlanned: "Caminho planejado; ainda não ativo", notFoundTitle: "Esta rota de execução não existe.", notFoundDesc: "O caminho solicitado não faz parte do site ou da API do ExportFlow.", returnHome: "Voltar ao início", placeholder: "Explore a plataforma ExportFlow, seu modelo de execução e os recursos para integrar fluxos de trabalho controlados.", contactIntro: "Entre em contato com a equipe ExportFlow. Ao enviar o formulário, seu aplicativo de e-mail será aberto com a mensagem pronta para envio. O site não transmite nem armazena a mensagem.", formName: "Nome", formEmail: "E-mail", formSubject: "Assunto", formMessage: "Mensagem", send: "Preparar mensagem", consent: "Entendo que este formulário abre meu aplicativo de e-mail e que o site não transmite nem armazena minha mensagem.", locale: "Idioma", exploreDocs: "Explorar recursos para desenvolvedores" },
  ar: { product: "المنتج", platform: "المنصة", useCases: "حالات الاستخدام", solutions: "الحلول", developers: "للمطورين", pricing: "الأسعار", resources: "الموارد", about: "من نحن", contact: "اتصل بنا", signIn: "تسجيل الدخول", start: "ابدأ الآن", eyebrow: "بنية تنفيذ الوكلاء", hero: "امنح الذكاء الاصطناعي القدرة على التنفيذ.", lead: "من ذكاء الويب إلى تنفيذ HTTP المباشر، تساعد ExportFlow وكلاء الذكاء الاصطناعي على تحويل الطلبات المحددة إلى نتائج قابلة للتحقق.", explore: "استكشف المنصة", available: "مُتحقق منه في Production", development: "قيد التطوير", planned: "مخطط له", capabilities: "تنفيذ ضمن حدود واضحة.", capabilitiesLead: "طبقة تنفيذ موحدة للاسترجاع المنضبط والاستخراج المنظم والنتائج القابلة للتحقق.", how: "من النية إلى الدليل.", steps: ["يحدد الذكاء الاصطناعي المهمة.", "تتحقق ExportFlow من التنفيذ وتنسقه.", "تنفذ المحركات المتخصصة العمليات المسموح بها.", "تُجمع النتائج ويُتحقق منها.", "تُعاد المخرجات المنظمة والأدلة."], developersTitle: "مصممة للمطورين. ومهيأة للوكلاء.", developersLead: "أساس قائم على العقود لتكاملات متوقعة ونتائج منظمة.", illustrative: "مثال على الطلب والاستجابة", trust: "مصممة لتنفيذ منضبط.", trustLead: "تبدأ البنية الموثوقة بحدود واضحة ونتائج شفافة.", finalTitle: "تجاوز التفكير إلى التنفيذ.", finalCta: "ابدأ البناء مع ExportFlow", learn: "اعرف المزيد", footer: "طبقة التنفيذ للذكاء الاصطناعي.", footerLegal: "قانوني", footerBottomNote: "مصممة لتنفيذ واضح ومنضبط الحدود.", footerSocialNote: "للاستفسارات حول المنصة أو التكاملات، تواصل مع مشروع ExportFlow.", legendTitle: "دليل الحالات", legendAvailable: "مُتحقق منه في الإنتاج ضمن النطاق المحدد", legendDev: "عمل نشط على البنية والعقود", legendPlanned: "مسار مصمم ولم يُفعّل بعد", notFoundTitle: "مسار التنفيذ هذا غير موجود.", notFoundDesc: "المسار المطلوب ليس جزءًا من موقع ExportFlow أو واجهة برمجة التطبيقات.", returnHome: "العودة للرئيسية", placeholder: "استكشف منصة ExportFlow ونموذج التنفيذ والموارد التقنية اللازمة لدمج مهام محددة الحدود.", contactIntro: "تواصل مع فريق ExportFlow. بعد إرسال النموذج، سيفتح تطبيق البريد لديك والرسالة جاهزة للإرسال. الموقع لا يرسل الرسالة بنفسه ولا يخزّنها.", formName: "الاسم", formEmail: "البريد الإلكتروني", formSubject: "الموضوع", formMessage: "الرسالة", send: "إعداد الرسالة", consent: "أفهم أن النموذج يفتح تطبيق البريد لدي، وأن الموقع لا يرسل الرسالة بنفسه ولا يخزّنها.", locale: "اللغة", exploreDocs: "استكشف موارد المطورين" },
  zh: { product: "产品", platform: "平台", useCases: "使用场景", solutions: "解决方案", developers: "开发者", pricing: "定价", resources: "资源", about: "关于", contact: "联系", signIn: "登录", start: "开始使用", eyebrow: "智能体执行基础设施", hero: "赋予 AI 执行的能力。", lead: "从网络智能到直接 HTTP 执行，ExportFlow 帮助 AI 智能体将有界请求转化为可验证的结果。", explore: "探索平台", available: "已在生产环境验证", development: "开发中", planned: "计划中", capabilities: "有边界的执行。", capabilitiesLead: "统一执行层，提供受控检索、结构化提取和可验证结果。", how: "从意图到证据。", steps: ["AI 定义任务。", "ExportFlow 验证并协调执行。", "专用引擎执行获准的操作。", "收集并验证结果。", "返回结构化输出和证据。"], developersTitle: "为开发者构建，为智能体设计。", developersLead: "以契约为先，为可预测集成、结构化结果和可观察执行提供基础。", illustrative: "请求与响应示例", trust: "为受控执行而设计。", trustLead: "可靠基础设施始于明确边界与透明结果。", finalTitle: "超越 AI 推理，迈向执行。", finalCta: "开始构建 ExportFlow", learn: "了解更多", footer: "AI 的执行层。", footerLegal: "法律条款", footerBottomNote: "专为清晰、有边界的执行而构建。", footerSocialNote: "如需了解平台或集成信息，请联系 ExportFlow 项目。", legendTitle: "状态说明", legendAvailable: "已在生产环境验证所述范围", legendDev: "正在进行架构与契约开发", legendPlanned: "已规划路径，尚未启用", notFoundTitle: "该执行路由不存在。", notFoundDesc: "请求的路径不属于 ExportFlow 站点或 API 表面。", returnHome: "返回首页", placeholder: "了解 ExportFlow 平台、执行模型以及用于集成受控工作流的开发者资源。", contactIntro: "联系 ExportFlow 团队。提交表单后，邮件应用将打开并显示准备发送的消息。网站不会传输或存储该消息。", formName: "姓名", formEmail: "邮箱", formSubject: "主题", formMessage: "信息", send: "准备信息", consent: "我了解此表单会打开我的邮件应用，网站不会传输或存储我的消息。", locale: "语言", exploreDocs: "浏览开发者资源" },
  ja: { product: "プロダクト", platform: "プラットフォーム", useCases: "ユースケース", solutions: "ソリューション", developers: "開発者", pricing: "料金", resources: "リソース", about: "会社概要", contact: "お問い合わせ", signIn: "サインイン", start: "始める", eyebrow: "AIエージェント実行基盤", hero: "AIに実行する力を。", lead: "Webインテリジェンスから直接HTTP実行まで、ExportFlowは範囲の定まった要求を検証可能な結果へ変えます。", explore: "プラットフォームを見る", available: "本番環境で検証済み", development: "開発中", planned: "計画中", capabilities: "境界のある実行。", capabilitiesLead: "制御された取得、構造化抽出、検証可能な結果を提供する統合実行レイヤーです。", how: "意図から証拠まで。", steps: ["AIがタスクを定義します。", "ExportFlowが検証し実行を調整します。", "専用エンジンが許可された操作を行います。", "結果を収集して検証します。", "構造化された出力と証拠を返します。"], developersTitle: "開発者のために構築し、エージェントのために設計。", developersLead: "予測可能な統合、構造化された結果、可観測な実行のための契約中心の基盤です。", illustrative: "リクエストとレスポンスの例", trust: "制御された実行のために設計。", trustLead: "信頼できる基盤は明確な境界と透明な結果から始まります。", finalTitle: "AIの推論を超えて、実行へ。", finalCta: "ExportFlowで開発を始める", learn: "詳しく見る", footer: "AIの実行レイヤー。", footerLegal: "法的情報", footerBottomNote: "明確で境界のある実行のために構築。", footerSocialNote: "プラットフォームや連携に関するお問い合わせは ExportFlow プロジェクトまで。", legendTitle: "ステータス凡例", legendAvailable: "記載された範囲で本番環境にて検証済み", legendDev: "アーキテクチャおよび契約を開発中", legendPlanned: "設計済みパス（未有効化）", notFoundTitle: "この実行ルートは存在しません。", notFoundDesc: "リクエストされたパスは ExportFlow サイトまたは API にはありません。", returnHome: "ホームに戻る", placeholder: "ExportFlow のプラットフォーム、実行モデル、制御されたワークフローを統合するための開発者向け資料をご覧ください。", contactIntro: "ExportFlowチームにお問い合わせください。フォーム送信後、メールアプリが開き、送信できる状態のメッセージが表示されます。サイトはメッセージを送信・保存しません。", formName: "氏名", formEmail: "メールアドレス", formSubject: "件名", formMessage: "メッセージ", send: "メッセージを準備", consent: "このフォームはメールアプリを開き、サイトはメッセージを送信・保存しないことを理解しました。", locale: "言語", exploreDocs: "開発者向けリソースを見る" },
};

export function isFreemiusSandboxPreviewHost(value, env = {}) {
  if (env.FREEMIUS_SANDBOX_ENABLED !== "true") return false;
  const previewOrigin = getFreemiusPreviewOrigin(env.FREEMIUS_PREVIEW_ORIGIN);
  const configuredAuthOrigin = getFreemiusPreviewOrigin(env.BETTER_AUTH_URL);
  if (!previewOrigin || previewOrigin !== configuredAuthOrigin) return false;
  try {
    const requestOrigin = getFreemiusPreviewOrigin(new URL(value).origin);
    return requestOrigin === previewOrigin;
  } catch {
    return false;
  }
}

export function isFreemiusProductionHost(value, env = {}) {
  if (env.FREEMIUS_PRODUCTION_ENABLED !== "true" ||
      env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED !== "true" ||
      env.EF_CREDITS_BILLING_ENABLED !== "true" ||
      env.BETTER_AUTH_URL !== "https://exportflow.me") return false;
  try {
    return new URL(value).origin === "https://exportflow.me";
  } catch {
    return false;
  }
}

export function isFreemiusProductionSandboxHost(value, env = {}) {
  if (env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED !== "true" ||
      env.FREEMIUS_PRODUCTION_ENABLED === "true" ||
      env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED === "true" ||
      env.EF_CREDITS_BILLING_ENABLED === "true" ||
      env.BETTER_AUTH_URL !== "https://exportflow.me") return false;
  try {
    return new URL(value).origin === "https://exportflow.me";
  } catch {
    return false;
  }
}

const ROUTES = [
  ["/", "Give AI the Power to Execute", "ExportFlow is model-agnostic AI agent execution infrastructure for bounded public-web intelligence, HTTP execution, and source-backed results through REST and MCP.", "home"],
  ["/product", "Product", "One execution layer. Multiple engines. Verifiable outcomes."],
  ["/pricing", "Pricing", "Plan allowances and billing terms are confirmed before checkout."],
  ["/compare", "Compare Pricing", "Compare published web-intelligence pricing and usage units across ExportFlow and other providers."],
  ["/checkout", "Checkout", "Continue with a monthly Developer or Pro subscription through Freemius."],
  ["/about", "About ExportFlow", "An individually operated project building model-agnostic agent execution infrastructure."],
  ["/contact", "Contact", "Contact the ExportFlow project.", "contact"],
  ["/product/web-intelligence", "Web Intelligence", "Production-verified bounded retrieval, same-origin Map/Crawl, and supported Extract.", "available"],
  ["/product/execution-orchestration", "Execution Orchestration", "Tenant authorization, quotas, idempotency, and durable task status/results.", "available"],
  ["/product/persistent-intelligence", "Durable Task Lifecycle", "Tenant-scoped task records, idempotency, and 24-hour logical result availability.", "available"],
  ["/developers", "Developer Center", "Build on a contract-first execution foundation.", "developers"],
  ["/api-reference", "API Reference", "Current REST task operations, tenant scopes, and execution limits."],
  ["/faq", "Frequently Asked Questions", "Answers about ExportFlow capabilities, security boundaries, and current product status.", "faq"],
  ["/legal/terms", "Terms of Service", "Terms and conditions for use of ExportFlow."],
  ["/legal/privacy", "Privacy Policy", "How information is handled when using ExportFlow."],
  ["/legal/cookies", "Cookie Policy", "Information about cookies and similar technologies."],
  ["/legal/refund-policy", "Refund Policy", "Refund and cancellation terms for monthly subscriptions."],
  ["/legal/acceptable-use", "Acceptable Use", "Responsible use principles for ExportFlow."],
  ["/legal/security", "Security", "Security practices and responsible disclosure information."],
  ...AUTH_ROUTES,
];

const UNIFIED_NON_SITEMAP_ROUTES = [
  ["/platform", "Platform Architecture", "Seven execution layers from Agent Interface to bounded Evidence & Provenance.", "platform"],
  ["/use-cases", "Use Cases & Workflows", "Four production-verified agent workflows showing the problem solved, agent role, and ExportFlow execution boundary.", "use-cases"],
];

function hrefFor(path, locale) {
  return locale === "en" ? path : `/${locale}${path === "/" ? "" : path}`;
}

function statusFor(key, t) {
  return key === "available" ? t.available : key === "development" ? t.development : t.planned;
}

function statusBadgeHtml(state, t) {
  const variant = state === "available" ? "available" : state === "development" ? "dev" : "planned";
  return `<span class="ef-badge ef-badge-${variant}"><span>${escapeHtml(statusFor(state, t))}</span></span>`;
}

function arrowRightIcon(cls = "ef-icon ef-icon-sm ef-btn-arrow ef-dir-arrow") {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>`;
}

function arrowUpRightIcon(cls = "ef-icon ef-icon-sm ef-btn-arrow ef-dir-arrow") {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>`;
}

function logo(locale = "en") {
  return `<a class="ef-brand ef-brand-new" href="${hrefFor("/", locale)}" aria-label="ExportFlow home">
    <span class="ef-mark ef-mark-cat" aria-hidden="true">
      ${renderBrandCatSvg("ef-brand-cat-svg")}
    </span>
    <span>Export<span class="ef-brand-muted">Flow</span></span>
  </a>`;
}

function languageSwitcherHtml(locale, t, idSuffix) {
  const currentLabel = LANGUAGE_LABELS.find(([code]) => code === locale)?.[1] ?? "English";
  return `<div class="ef-lang-switcher" data-lang-switcher>
    <button
      type="button"
      class="ef-lang-trigger"
      data-lang-trigger
      aria-haspopup="listbox"
      aria-expanded="false"
      aria-controls="ef-lang-menu-${idSuffix}"
      aria-label="${escapeHtml(t.locale)}: ${escapeHtml(currentLabel)}"
    >
      <svg class="ef-icon ef-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/>
        <line x1="3" y1="12" x2="21" y2="12"/>
        <path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>
      </svg>
      <span>${escapeHtml(currentLabel)}</span>
      <svg class="ef-icon ef-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
    </button>
    <ul id="ef-lang-menu-${idSuffix}" class="ef-lang-menu" role="listbox" aria-label="${escapeHtml(t.locale)}" data-lang-menu hidden>
      ${LANGUAGE_LABELS.map(([code, label]) => `<li role="none">
        <button type="button" class="ef-lang-option" role="option" data-lang-option="${code}" aria-selected="${code === locale ? "true" : "false"}">
          <span>${escapeHtml(label)}</span>
          <span class="ef-lang-code">${code}</span>
        </button>
      </li>`).join("")}
    </ul>
  </div>`;
}

function themeToggleButton(ld) {
  const label = ld?.themeAriaLight || "Switch to dark theme";
  return `<button type="button" class="ef-icon-btn" data-theme-toggle aria-pressed="false" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
    <svg data-icon-moon class="ef-icon ef-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
    </svg>
    <svg data-icon-sun class="ef-icon ef-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden>
      <circle cx="12" cy="12" r="4"/>
      <line x1="12" y1="2" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="22"/>
      <line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.07" y2="19.07"/>
      <line x1="2" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="22" y2="12"/>
      <line x1="4.93" y1="19.07" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.07" y2="4.93"/>
    </svg>
  </button>`;
}

function header(path, locale, t) {
  const at = getAuthCopy(locale);
  const ld = getLocaleData(locale);
  const nav = [
    ["/product", t.product],
    ["/platform", t.platform],
    ["/use-cases", t.useCases],
    ["/developers", t.developers],
    ["/pricing", t.pricing],
    ["/compare", locale === "ar" ? "مقارنة الأسعار" : "Compare"],
  ];

  const drawerNav = [
    ["/product", t.product],
    ["/platform", t.platform],
    ["/use-cases", t.useCases],
    ["/developers", t.developers],
    ["/pricing", t.pricing],
    ["/compare", locale === "ar" ? "مقارنة الأسعار" : "Compare"],
  ];

  return `<header class="ef-header ef-header-new" data-site-header>
    <div class="ef-container ef-header-inner">
      ${logo(locale)}
      <nav class="ef-nav" aria-label="Primary navigation">
        ${nav.map(([href, label]) => `<a href="${hrefFor(href, locale)}"${path === href ? ` aria-current="page"` : ""}>${escapeHtml(label)}</a>`).join("")}
      </nav>
      <div class="ef-header-actions">
        ${languageSwitcherHtml(locale, t, "header")}
        ${themeToggleButton(ld)}
        <a class="ef-signin-link ef-workspace-nav-link" href="${hrefFor("/workspace", locale)}" data-auth-workspace-link hidden${path === "/workspace" ? ` aria-current="page"` : ""}>${escapeHtml(at.workspaceNavLabel)}</a>
        <a class="ef-signin-link" href="${hrefFor("/signin", locale)}" data-auth-header-link data-signin-href="${hrefFor("/signin", locale)}" data-account-href="${hrefFor("/account", locale)}" data-signin-label="${escapeHtml(t.signIn)}"${path === "/signin" || path === "/account" ? ` aria-current="page"` : ""}>${escapeHtml(t.signIn)}</a>
        <a class="ef-btn ef-btn-primary ef-btn-sm ef-header-cta" data-auth-header-guest-cta href="${hrefFor("/pricing", locale)}">
          <span>${escapeHtml(t.start)}</span>
          ${arrowUpRightIcon("ef-icon ef-icon-xs ef-btn-arrow ef-dir-arrow")}
        </a>
        <button class="ef-menu-toggle" type="button" data-menu-toggle aria-expanded="false" aria-controls="mobile-nav-drawer" aria-label="Open navigation menu">
          <svg class="ef-icon ef-icon-md" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <line x1="4" y1="7" x2="20" y2="7"/>
            <line x1="4" y1="12" x2="20" y2="12"/>
            <line x1="4" y1="17" x2="20" y2="17"/>
          </svg>
        </button>
      </div>
    </div>
  </header>
  <div class="ef-drawer-backdrop" data-drawer-backdrop></div>
  <aside class="ef-mobile-drawer" id="mobile-nav-drawer" data-mobile-drawer role="dialog" aria-modal="true" aria-label="Mobile navigation" hidden>
    <div class="ef-drawer-head">
      ${logo(locale)}
      <button type="button" class="ef-icon-btn" data-drawer-close aria-label="Close navigation menu">
        <svg class="ef-icon ef-icon-md" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>
    <nav class="ef-drawer-nav" aria-label="Mobile links">
      ${drawerNav.map(([href, label]) => `<a href="${hrefFor(href, locale)}"${path === href ? ` aria-current="page"` : ""}><span>${escapeHtml(label)}</span>${arrowRightIcon("ef-icon ef-icon-sm ef-dir-arrow")}</a>`).join("")}
      <a href="${hrefFor("/workspace", locale)}" data-auth-drawer-workspace hidden${path === "/workspace" ? ` aria-current="page"` : ""}><span>${escapeHtml(at.workspaceNavLabel)}</span>${arrowRightIcon("ef-icon ef-icon-sm ef-dir-arrow")}</a>
      <a href="${hrefFor("/signin", locale)}" data-auth-drawer-signin${path === "/signin" ? ` aria-current="page"` : ""}><span>${escapeHtml(t.signIn)}</span>${arrowRightIcon("ef-icon ef-icon-sm ef-dir-arrow")}</a>
      <a href="${hrefFor("/account", locale)}" data-auth-drawer-account${path === "/account" ? ` aria-current="page"` : ""}><span>${escapeHtml(at.accountNavLabel)}</span>${arrowRightIcon("ef-icon ef-icon-sm ef-dir-arrow")}</a>
      <a href="${hrefFor("/contact", locale)}"${path === "/contact" ? ` aria-current="page"` : ""}><span>${escapeHtml(t.contact)}</span>${arrowRightIcon("ef-icon ef-icon-sm ef-dir-arrow")}</a>
    </nav>
    <div class="ef-drawer-actions">
      <div class="ef-drawer-guest-actions" data-auth-drawer-guest-actions hidden>
        <a class="ef-btn ef-btn-primary" href="${hrefFor("/pricing", locale)}">
          <span>${escapeHtml(t.start)}</span>
          ${arrowUpRightIcon()}
        </a>
        <a class="ef-btn ef-btn-secondary" href="${hrefFor("/signin", locale)}">
          <span>${escapeHtml(t.signIn)}</span>
        </a>
      </div>
    </div>
  </aside>`;
}

function footer(locale, t) {
  const at = getAuthCopy(locale);
  const ld = getLocaleData(locale);
  const groups = [
    [t.platform, [["/product", t.product], ["/platform", t.platform], ["/pricing", t.pricing]]],
    [t.developers, [["/developers", t.developers], ["/api-reference", "API Reference"], ["/workspace", at.workspaceNavLabel], ["/faq", ld.footerFaq]]],
    [t.footerLegal, [
      ["/legal/terms", ld.footerTerms],
      ["/legal/privacy", ld.footerPrivacy],
      ["/legal/cookies", ld.footerCookies],
      ["/legal/refund-policy", ld.footerRefund],
      ["/legal/acceptable-use", ld.footerAcceptableUse],
      ["/legal/security", ld.footerSecurity],
    ]],
  ];

  return `<footer class="ef-footer ef-footer-new">
    <div class="ef-container">
      <div class="ef-footer-grid">
        <div class="ef-footer-brand-col">
          ${logo(locale)}
          <p class="ef-footer-brand-desc">${escapeHtml(t.footer)}<br>${escapeHtml(ld.tagline)}</p>
        </div>
        ${groups.map(([title, links]) => `<div class="ef-footer-col">
          <h2>${escapeHtml(title)}</h2>
          <ul>
            ${links.map(([href, label]) => `<li><a href="${hrefFor(href, locale)}">${escapeHtml(label)}</a></li>`).join("")}
          </ul>
        </div>`).join("")}
      </div>
      <div class="ef-footer-bottom">
        <span>© 2026 ExportFlow</span>
        <span>${escapeHtml(t.footerBottomNote)}</span>
      </div>
    </div>
  </footer>`;
}

function homeBody(t, locale) {
  const ld = getLocaleData(locale);
  const { cards, featuredSpecs, stepSpecs } = ld;
  const activeCapabilities = cards.filter((card) => card[3] !== "planned");

  return `
  <div class="ef-hybrid-home" data-hybrid-hero>
    <section class="ef-hybrid-hero" id="hybrid-home-title" aria-label="${escapeHtml(t.eyebrow)}">
      <div class="ef-container ef-hybrid-hero-grid">
        <div class="ef-hybrid-copy">
          <p class="ef-hybrid-eyebrow"><span class="ef-hybrid-eyebrow-mark" aria-hidden="true"></span>${escapeHtml(t.eyebrow)}</p>
          <h1 class="ef-hero-title">${escapeHtml(t.hero)}</h1>
          <p class="ef-hybrid-lead">${escapeHtml(t.lead)}</p>
          <div class="ef-hybrid-actions">
            <a class="ef-btn ef-btn-primary" href="${hrefFor("/pricing", locale)}">
              <span>${escapeHtml(t.start)}</span>
              ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}
            </a>
            <a class="ef-hybrid-text-link" href="${hrefFor("/developers", locale)}">
              <span>${escapeHtml(t.exploreDocs)}</span>
              ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}
            </a>
          </div>
          <div class="ef-hybrid-proofline">
            <span class="ef-hybrid-proof-dot" aria-hidden="true"></span>
            <span>${escapeHtml(t.trust)}</span>
            <span class="ef-hybrid-proof-separator" aria-hidden="true"></span>
            <span>REST · MCP · API</span>
          </div>
        </div>

        <div class="ef-hybrid-scene" data-parallax-target>
          <div class="ef-hybrid-scene-orbit ef-hybrid-scene-orbit-a" aria-hidden="true"></div>
          <div class="ef-hybrid-scene-orbit ef-hybrid-scene-orbit-b" aria-hidden="true"></div>
          <div class="ef-hybrid-scene-header">
            <div>
              <span class="ef-hybrid-scene-kicker">EXPORTFLOW / EXECUTION LAYER</span>
              <span class="ef-hybrid-scene-title">${escapeHtml(t.illustrative)}</span>
            </div>
            <span class="ef-hybrid-scene-state"><i aria-hidden="true"></i> EXAMPLE</span>
          </div>

          <div class="ef-hybrid-route" aria-label="Request to evidence execution flow">
            ${stepSpecs.map((step, i) => `<div class="ef-hybrid-route-node" data-scene-stage="${i}">
              <span class="ef-hybrid-route-index">0${i + 1}</span>
              <span class="ef-hybrid-route-name">${escapeHtml(step.phase)}</span>
              <span class="ef-hybrid-route-indicator" aria-hidden="true"></span>
            </div>`).join("")}
          </div>

          <div class="ef-hybrid-terminal-wrap">
            <div class="ef-hybrid-terminal-label">
              <span class="ef-hybrid-terminal-led" aria-hidden="true"></span>
              <span data-hybrid-trace-label>ILLUSTRATIVE EXECUTION TRACE · NOT LIVE TELEMETRY</span>
            </div>
            <div class="ef-code-card ef-code-card-hero" data-typewriter-card>
              <div class="ef-code-head">
                <div class="ef-code-tabs" role="tablist" aria-label="API Request and Response">
                  <button type="button" class="ef-code-tab" role="tab" data-code-tab="request" aria-selected="true">POST /v1/tasks</button>
                  <button type="button" class="ef-code-tab" role="tab" data-code-tab="response" aria-selected="false">200 Response</button>
                </div>
                <div class="ef-code-tools">
                  <button type="button" class="ef-code-btn" data-copy-code aria-label="${escapeHtml(ld.copyLabel)}">
                    <svg data-icon-copy class="ef-icon ef-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                    <svg data-icon-check class="ef-icon ef-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><polyline points="20 6 9 17 4 12"/></svg>
                    <span data-copy-label>${escapeHtml(ld.copyLabel)}</span>
                  </button>
                </div>
              </div>
              <pre class="ef-code-pre" dir="ltr"><code><span data-typewriter-target></span><span class="ef-type-cursor" data-type-cursor aria-hidden="true"></span></code></pre>
              <div class="ef-code-result" data-typewriter-result aria-live="polite">
                <div class="ef-code-result-bar">
                  <span class="ef-code-result-status" data-code-status><span>Example result · structured evidence attached</span></span>
                  <span class="ef-code-result-note" data-code-adapter dir="ltr">POST /v1/tasks</span>
                </div>
              </div>
            </div>
          </div>
          <p class="ef-hybrid-scene-footnote">A conceptual view of bounded execution. Actual output depends on the requested operation and its policy.</p>
        </div>
      </div>
    </section>

    <div class="ef-container ef-kpi-strip" aria-label="Execution limits">
    ${featuredSpecs.map(([num, unit, label]) => `<div class="ef-kpi-cell">
      <div class="ef-kpi-val"><span class="ef-spec-num">${escapeHtml(num)}</span><span class="ef-spec-unit">${escapeHtml(unit)}</span></div>
      <span class="ef-kpi-label">${escapeHtml(label)}</span>
    </div>`).join("")}
  </div>

  <section class="ef-hybrid-capability-index" aria-label="${escapeHtml(t.platform)}" data-capability-index>
      <div class="ef-container ef-hybrid-capability-inner">
        <span class="ef-hybrid-capability-label">${escapeHtml(t.platform)}</span>
        <div class="ef-hybrid-capability-links">
          ${activeCapabilities.map((card) => `<a href="${hrefFor(card[4], locale)}"><span class="ef-hybrid-capability-dot" aria-hidden="true"></span>${escapeHtml(card[1])}</a>`).join("")}
        </div>
        <a class="ef-hybrid-capability-all" href="${hrefFor("/platform", locale)}">${escapeHtml(t.learn)} ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a>
      </div>
    </section>

    <section class="ef-hybrid-story ef-section" aria-labelledby="hybrid-story-title">
      <div class="ef-container">
        <div class="ef-hybrid-story-heading">
          <div>
            <p class="ef-kicker">${escapeHtml(t.platform)}</p>
            <h2 id="cap-heading" class="ef-section-title">${escapeHtml(t.capabilities)}</h2>
          </div>
          <p class="ef-section-lead">${escapeHtml(t.capabilitiesLead)}</p>
        </div>
        <div class="ef-bento-grid">
          ${activeCapabilities.map((card, i) => `<a class="ef-cap-card ef-hybrid-capability-card" href="${hrefFor(card[4], locale)}">
            <span class="ef-hybrid-card-index">0${i + 1}</span>
            <div class="ef-cap-top">${renderFeatureIcon(card[6])}</div>
            <h3>${escapeHtml(card[1])}</h3>
            <span class="ef-hybrid-card-description">${escapeHtml(card[2])}</span>
            <span class="ef-hybrid-card-meta">${card[5].slice(0, 2).map((item) => escapeHtml(item)).join(" · ")}</span>
            <span class="ef-hybrid-card-arrow" aria-hidden="true">${arrowRightIcon("ef-icon ef-icon-sm ef-dir-arrow")}</span>
          </a>`).join("")}
        </div>
      </div>
    </section>

    <section class="ef-hybrid-process" aria-labelledby="hybrid-process-title" data-hybrid-execution-rail>
      <div class="ef-container">
        <div class="ef-hybrid-process-heading">
          <p class="ef-kicker ef-kicker-light">REST &amp; MCP</p>
          <h2 id="hybrid-process-title" class="ef-section-title">${escapeHtml(t.how)}</h2>
        </div>
        <ol class="ef-steps-row">
          ${t.steps.map((step, i) => `<li class="ef-step-card ef-hybrid-stage" data-execution-stage="${i}">
            <span class="ef-hybrid-stage-number">0${i + 1}</span>
            <span class="ef-hybrid-stage-name">${escapeHtml(stepSpecs[i].phase)}</span>
            <span class="ef-hybrid-stage-copy">${escapeHtml(step)}</span>
          </li>`).join("")}
        </ol>
      </div>
    </section>

    <section class="ef-section ef-hybrid-pricing">
      <div class="ef-container">${renderPricingPreviewStrip({ locale, hrefFor, escapeHtml, arrowRightIcon })}</div>
    </section>

    <section class="ef-hybrid-close" aria-labelledby="hybrid-close-title">
      <div class="ef-container ef-hybrid-close-inner">
        <div>
          <p class="ef-kicker ef-kicker-light">EXPORTFLOW / BUILD</p>
          <h2 id="hybrid-close-title">${escapeHtml(t.finalTitle)}</h2>
          <p>${escapeHtml(t.lead)}</p>
        </div>
        <div class="ef-hybrid-actions">
          <a class="ef-btn ef-btn-primary" href="${hrefFor("/pricing", locale)}"><span>${escapeHtml(t.finalCta)}</span>${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a>
          <a class="ef-hybrid-close-link" href="${hrefFor("/developers", locale)}">${escapeHtml(t.exploreDocs)}</a>
        </div>
      </div>
    </section>
  </div>`;
}
function genericBody(route, path, t, locale, oauthDetails = {}, requestUrl = "", runtimeEnv = {}) {
  const [url, title, description, type] = route;
  const isLegal = path.startsWith("/legal/");
  const isAr = locale === "ar";
  const ld = getLocaleData(locale);

  if (type && type.startsWith("auth-")) {
    return renderAuthPage(type, t, locale, hrefFor, escapeHtml, arrowRightIcon, arrowUpRightIcon, oauthDetails);
  }

  if (type === "faq") {
    const faqKicker = isAr ? "الأسئلة الشائعة" : ld.footerFaq;
    const faqTitle = isAr ? "الأسئلة الشائعة" : title;
    const faqLead = isAr
      ? "إجابات واضحة حول قدرات ExportFlow وحدود التنفيذ والأمان والاشتراكات."
      : description;
    const questions = isAr
      ? [
          ["ما هي منصة ExportFlow؟", "ExportFlow بنية تنفيذ للويب مستقلة عن المزود؛ تفصل منطق الوكيل الذكي عن التنفيذ المنضبط على الويب وتطبيق السياسات وإرجاع النتائج المهيكلة مع سجل الأدلة."],
          ["ما الذي صُممت ExportFlow لتنفيذه؟", "ExportFlow طبقة تنفيذ واستخبارات ويب لوكلاء الذكاء الاصطناعي وخدمات المطورين، وليست خدمة شحن أو تتبع طرود."],
          ["ما القدرات المفعلة حالياً؟", "توفّر REST وMCP عمليات Fetch وMap وCrawl وExtract وURL-first Research. EF Credits هي مقياس الاستهلاك التجاري الوحيد؛ لا توجد حصص ثابتة لعدد الروابط أو الصفحات أو العمق أو حجم المهمة في مسارات Map وCrawl وResearch الدائمة. تبقى قيود الأمان والموارد الفعلية لـCloudflare سارية."],
          ["من يزوّد ExportFlow بروابط المصادر؟", "الـAI Agent المتصل أو المستدعي هو المسؤول عن اختيار روابط المصادر. تتحقق ExportFlow من روابط HTTP(S) العامة، ثم تنفذ Fetch وMap وCrawl وExtract وResearch عليها ضمن حدود الأمان والموارد."],
          ["هل تتجاوز المنصة تسجيل الدخول أو الحمايات؟", "لا. المنصة مصممة للموارد العامة المتاحة عبر HTTP(S) ولا تتجاوز المصادقة أو الجدران المدفوعة أو اختبارات CAPTCHA."],
          ["هل تعتمد ExportFlow على مزود نموذج ذكاء اصطناعي واحد؟", "لا. عقد التنفيذ محايد تماماً عن النماذج؛ يرسل الوكيل النية والحدود فتتولى النواة التحقق والتوجيه وإرجاع النتائج."],
          ["هل تنفذ ExportFlow JavaScript داخل صفحات الويب؟", "لا. التنفيذ Request-first عبر HTTP(S) فقط. يمكن جلب public API endpoints والبيانات العامة مباشرة؛ أما المحتوى الذي يتطلب تشغيل JavaScript ولا يملك endpoint عاماً قابلاً للجلب فيُعتبر unsupported."],
          ["هل ExportFlow جاهزة للإنتاج الكامل؟", "عمليات REST وMCP الأساسية متاحة ضمن حدود كل عملية موثقة. يمكنك البدء بالخطة المجانية مباشرة عبر إنشاء حساب، بينما تتم اشتراكات Developer وPro الشهرية بأمان عبر Freemius."],
          ["أين يطلع المطورون على العقد الحالي؟", "ابدأ بصفحة المطورين ومرجع API للاطلاع على عقد المهام وأمثلة الطلبات والاستجابات."],
        ]
      : [
          ["What is ExportFlow?",  "ExportFlow is an independent, model-agnostic AI Agent Execution Infrastructure platform for bounded public-web intelligence and request-first execution, returning structured results with source provenance."],
          ["What is ExportFlow built to do?", "ExportFlow is an execution layer and web-intelligence platform for AI agents and developer services. It is not a logistics, shipping, or parcel-tracking service."],
          ["Which capabilities are currently available?", "The REST/MCP task surface exposes Fetch, same-origin Map/Crawl, supported Extract, and URL-first Research. EF Credits are the only commercial usage meter: durable Map, Crawl, and Research have no fixed product-level URL, page, depth, frontier, or aggregate-task quota. Cloudflare Free capacity and technical safety safeguards still apply. Screenshot is a separate screenshot-only capability, not general browser interaction."],
          ["Who supplies the source URLs?", "The connected AI Agent or caller supplies the source URLs. ExportFlow validates public HTTP(S) destinations, enforces egress and resource limits, then performs bounded Fetch, same-origin Map/Crawl, structured Extract, or URL-first Research."],
          ["Can ExportFlow interact with logged-in websites or bypass protections?", "No. The platform is designed for eligible public HTTP(S) resources. It does not bypass authentication, paywalls, CAPTCHAs, or anti-bot controls, and it must enforce destination and redirect restrictions."],
          ["Does ExportFlow depend on one AI model provider?", "No. The execution contract is model-agnostic. Agents supply task intent through the documented interface; the Core validates the request, applies policy, routes supported work, and returns normalized output with provenance."],
          ["Does ExportFlow execute JavaScript inside websites?", "No. Execution is request-first over HTTP(S). Public API endpoints and public data can be retrieved directly; content that exists only after client-side JavaScript execution and has no usable public HTTP endpoint is unsupported."],
          ["Is ExportFlow ready for production customers?", "Core REST/MCP operations are available for documented task paths. Free accounts start directly through registration; Developer and Pro subscriptions are monthly and processed securely by Freemius. EF Credits govern commercial usage while technical safety and Cloudflare capacity safeguards remain in force."],
          ["Where can developers see the current contract?", "Start with the Developers page and API Reference. Use the published request and response examples as integration references; EF Credits are the only commercial usage meter, alongside technical safety safeguards."],
        ];
    return `<section class="ef-page-hero">
      <div class="ef-container">
        <div class="ef-section-title-row">
          
          <h1>${escapeHtml(faqTitle)}</h1>
        </div>
        <p class="ef-page-lead">${escapeHtml(faqLead)}</p>
      </div>
    </section>
    <section class="ef-section">
      <div class="ef-container">
        <div class="ef-faq-list" aria-label="${isAr ? "الأسئلة الشائعة" : "Frequently asked questions"}">
          ${questions.map(([question, answer], index) => `<details class="ef-info-card ef-faq-item" data-faq-item${index === 0 ? " open" : ""}>
            <summary class="ef-faq-summary">${escapeHtml(question)}</summary>
            <div class="ef-faq-answer"><p>${escapeHtml(answer)}</p></div>
          </details>`).join("")}
        </div>
      </div>
    </section>`;
  }

  if (path === "/api-reference") {
    const heading = isAr ? "مرجع REST API" : "REST API Reference";
    const intro = isAr
      ? "ملخص عملي للعقد الحالي. راجع Developer Center للحصول على نماذج الطلبات والاستجابات وأكواد الأخطاء."
      : "A practical overview of the current task contract. Use the Developer Center for request and response examples and the error reference.";
    const sections = isAr
      ? [["إنشاء مهمة", "POST /api/v1/tasks — يتطلب Bearer API key أو تفويض tenant عبر OAuth، مع operation وURL أو URLs التي يقدّمها المستدعي."], ["قراءة حالة المهمة", "GET /api/v1/tasks/{taskId} — يتطلب scope: tasks:read، ويعيد فقط المهام التابعة لنفس tenant."], ["العمليات المدعومة", "fetch وmap وcrawl وextract وresearch. يزوّد AI Agent أو المستدعي المنصة بروابط المصادر العامة. لا تفرض مسارات Map وCrawl وResearch الدائمة سقفاً تجارياً ثابتاً لعدد الروابط أو الصفحات أو العمق أو حجم المهمة؛ EF Credits هي مقياس الاستهلاك الوحيد، مع بقاء قيود الأمان والموارد التقنية."], ["حدود التنفيذ", "JSON request body: حتى 32 KiB لكل طلب. Fetch: حتى 1 MiB و8 ثوانٍ و3 redirects. Map: لا يوجد سقف إجمالي ثابت للروابط أو ملفات sitemap؛ يدعم المعالجة الدائمة والترقيم، ويمكن للمستدعي تحديد maxUrls اختيارياً. Crawl: لا يوجد سقف ثابت لعدد الصفحات أو العمق أو frontier أو إجمالي حجم المهمة؛ تتم المعالجة على دفعات مع سقف أمان 128 KiB لكل صفحة وإيقاف جزئي عند ضغط التخزين. PDF Extract: حتى 1 MiB و10 صفحات و65,536 حرفاً خلال 5 ثوانٍ، دون OCR. Research: لا يوجد سقف ثابت لعدد المصادر؛ تُقبل القوائم على دفعات ويُخصم 1 EF Credit لكل مصدر جُلب بنجاح."]]
      : [["Create a task", "POST /api/v1/tasks — requires a Bearer API key or OAuth tenant authorization, plus an operation and caller-supplied public URL(s)."], ["Read task status", "GET /api/v1/tasks/{taskId} — requires the tasks:read scope and returns only tasks belonging to the authenticated tenant."], ["Supported operations", "fetch, map, crawl, extract, and research. The connected AI Agent or caller supplies source URLs; Research has no fixed source-count ceiling; source manifests are accepted in bounded idempotent chunks and each successfully fetched source costs 1 EF Credit."], ["Execution bounds", "JSON request body: 32 KiB per request. Fetch: up to 1 MiB, 8 seconds, and 3 redirects. Durable Map has no fixed total URL or sitemap-count ceiling and supports optional caller-supplied maxUrls plus keyset pagination. Durable Crawl has no fixed task page, depth, frontier, link-count, or aggregate-byte ceiling; it uses bounded alarm batches, a 128 KiB per-page safety cap, rolling EF Credit reservations, and storage-aware partial completion. PDF text extraction retains parser safety ceilings: up to 1 MiB input, 10 pages, 65,536 characters, and a 5-second parser deadline; no OCR. Research has no fixed source-count ceiling; source manifests are accepted in bounded idempotent chunks and each successfully fetched source costs 1 EF Credit."]];
    return `<section class="ef-page-hero"><div class="ef-container"><h1>${escapeHtml(heading)}</h1><p class="ef-page-lead">${escapeHtml(intro)}</p></div></section>
      <section class="ef-section"><div class="ef-container"><div class="ef-sub-grid">${sections.map(([title, body]) => `<article class="ef-info-card"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p></article>`).join("")}</div>
      <div class="ef-status-banner ef-mt-20"><span class="ef-badge ef-badge-available">${isAr ? "عقد منشور" : "Published contract"}</span><span>${isAr ? "استخدم مرجع المطورين للتحقق من الحقول والأمثلة الدقيقة قبل التكامل." : "Use the Developer Center to verify exact fields and examples before integrating."}</span></div>
      <div class="ef-hero-actions ef-mt-28"><a class="ef-btn ef-btn-primary" href="${hrefFor("/developers", locale)}">${isAr ? "افتح Developer Center" : "Open Developer Center"}</a><a class="ef-btn ef-btn-secondary" href="${hrefFor("/pricing", locale)}">${isAr ? "الأسعار والخطط" : "View pricing"}</a></div></div></section>`;
  }

  if (path === "/pricing") {
    return renderSaasPricingPage({
      locale,
      hrefFor,
      escapeHtml,
      arrowRightIcon,
      productionCheckout: isFreemiusProductionHost(requestUrl, runtimeEnv),
      productionSandboxCheckout: isFreemiusProductionSandboxHost(requestUrl, runtimeEnv),
      previewSandboxCheckout: isFreemiusSandboxPreviewHost(requestUrl, runtimeEnv),
    });
  }

  if (path === "/checkout") {
    const checkoutPlan = new URL(requestUrl).searchParams.get("plan") || "developer";
    return renderSaasCheckoutPage({
      locale,
      hrefFor,
      escapeHtml,
      arrowRightIcon,
      productionCheckout: isFreemiusProductionHost(requestUrl, runtimeEnv),
      productionSandboxCheckout: isFreemiusProductionSandboxHost(requestUrl, runtimeEnv),
      plan: checkoutPlan,
    });
  }

  if (type === "contact") {
    return `<section class="ef-page-hero">
      <div class="ef-container">
        <div class="ef-section-title-row">
          
          <h1>${escapeHtml(isAr ? t.contact : title)}</h1>
        </div>
        <p class="ef-page-lead">${escapeHtml(t.contactIntro)}</p>
      </div>
    </section>
    <section class="ef-section">
      <div class="ef-container ef-contact-layout">
        <div>
          <h2 class="ef-section-title">${isAr ? "اختر قناة التواصل" : "Choose a channel"}</h2>
          <article class="ef-channel-item">
            <div>
              <h3>${isAr ? "الدعم الفني وخدمة العملاء" : "Customer support"}</h3>
              <p><a href="mailto:support@exportflow.me">support@exportflow.me</a></p>
              <p>${isAr ? "راسل فريق الدعم للمساعدة التقنية ومشاكل الحساب والاشتراكات. سيصلك رد عبر البريد." : "Email our support team for technical help, account questions, and subscription issues. You will receive a reply by email."}</p>
            </div>
            <span class="ef-badge ef-badge-available">${isAr ? "متاح" : "Available"}</span>
          </article>
          <article class="ef-channel-item">
            <div>
              <h3>${isAr ? "التواصل العام" : "General contact"}</h3>
              <p><a href="mailto:contact@exportflow.me">contact@exportflow.me</a></p>
              <p>${isAr ? "للاستفسارات العامة والتعاون والملاحظات حول ExportFlow." : "For general inquiries, collaboration, and feedback about ExportFlow."}</p>
            </div>
            <span class="ef-badge ef-badge-available">${isAr ? "متاح" : "Available"}</span>
          </article>
        </div>

        <form class="ef-contact-form" data-contact-form novalidate>
          <div class="ef-field">
            <label for="cf-name">${escapeHtml(t.formName)}</label>
            <input id="cf-name" name="name" autocomplete="name" required maxlength="120" aria-describedby="err-name">
            <span id="err-name" class="ef-field-error" data-error-for="name"></span>
          </div>
          <div class="ef-field">
            <label for="cf-email">${escapeHtml(t.formEmail)}</label>
            <input id="cf-email" class="ef-ltr-input" name="email" type="email" autocomplete="email" required maxlength="254" aria-describedby="err-email">
            <span id="err-email" class="ef-field-error" data-error-for="email"></span>
          </div>
          <div class="ef-field">
            <label for="cf-subject">${escapeHtml(t.formSubject)}</label>
            <select id="cf-subject" name="subject" required aria-describedby="err-subject">
              <option value="">${isAr ? "اختر نوع الاستفسار" : "Select an inquiry type"}</option>
              <option>${isAr ? "استفسار عام" : "General inquiry"}</option>
              <option>${isAr ? "دعم فني" : "Technical support"}</option>
              <option>${isAr ? "استفسار مطورين" : "Developer inquiry"}</option>
              <option>${isAr ? "استفسار أعمال" : "Business inquiry"}</option>
            </select>
            <span id="err-subject" class="ef-field-error" data-error-for="subject"></span>
          </div>
          <div class="ef-field">
            <label for="cf-message">${escapeHtml(t.formMessage)}</label>
            <textarea id="cf-message" name="message" rows="5" required maxlength="4000" aria-describedby="err-message"></textarea>
            <span id="err-message" class="ef-field-error" data-error-for="message"></span>
          </div>
          <div>
            <label class="ef-consent">
              <input type="checkbox" name="consent" required aria-describedby="err-consent">
              <span>${escapeHtml(t.consent)}</span>
            </label>
            <span id="err-consent" class="ef-field-error" data-error-for="consent"></span>
          </div>
          <button class="ef-btn ef-btn-primary" type="submit">
            <span>${escapeHtml(t.send)}</span>
            ${arrowRightIcon()}
          </button>
          <p class="ef-form-banner" role="status" data-form-status>${isAr ? "بعد التحقق من الحقول، سيفتح تطبيق البريد لديك برسالة جاهزة للإرسال إلى فريق التواصل." : "After validation, your email app opens with the message ready to send to our team."}</p>
        </form>
      </div>
    </section>`;
  }

  const richContent = renderUnifiedRichRoute(path, route, {
    t,
    locale,
    hrefFor,
    escapeHtml,
    arrowRightIcon,
    arrowUpRightIcon,
    statusBadgeHtml,
  });
  if (richContent) return richContent;

  const badgeState = type === "available" ? "available" : type === "development" || type === "developers" ? "development" : "planned";
  const legalTitleAr = {
    "/legal/terms": "شروط الاستخدام",
    "/legal/privacy": "سياسة الخصوصية",
    "/legal/cookies": "سياسة ملفات الارتباط",
    "/legal/refund-policy": "سياسة الاسترداد",
    "/legal/acceptable-use": "سياسة الاستخدام المقبول",
    "/legal/security": "الأمان والإفصاح المسؤول",
  }[path] || title;
  const displayTitle = isLegal && isAr ? legalTitleAr : title;
  const legalDocument = isLegal ? renderLegalDocument(path, isAr, escapeHtml) : null;
  const legalSectionLabels = legalDocument?.labels ?? [];
  const legalSectionIds = legalDocument?.sectionIds ?? [];
  const content = isLegal
    ? (legalDocument?.html ?? "")
    : `<div class="ef-status-banner">
         ${statusBadgeHtml(badgeState, t)}
         <span>${isAr ? "تُعرض حالة الميزات بشفافية وهي خاضعة للتحديث المستمر." : "Capability status is described conservatively and is subject to change."}</span>
       </div>
       <h2>${isAr ? "ماذا يعني هذا؟" : "What this means"}</h2>
       <p>${escapeHtml(description)}</p>
       <h2>${isAr ? "الأساس الحالي" : "Current foundation"}</h2>
       <p>${isAr ? "يتضمن المستودع محول جلب HTTP موثق محلياً مع حماية SSRF وحدود استجابة وإرفاق الأدلة." : "The repository includes a locally verified, authenticated HTTP Fetch adapter with egress controls, response limits, redirect validation, and source metadata. Production availability is not represented here."}</p>
       <div class="ef-sub-grid">
         <div class="ef-info-card">
           <div class="ef-title-icon-row">${renderFeatureIcon("developer-platform")}<h3>${escapeHtml(t.developers)}</h3></div>
           <p>${isAr ? "استعرض عقد المهام ومرجع المطورين وإرشادات التشغيل المحلي." : "Explore the current task contract, production-verified capability boundaries, and developer instructions."}</p>
           <p class="ef-mt-12"><a class="ef-cap-link" href="${hrefFor("/developers", locale)}">${escapeHtml(t.exploreDocs)} ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a></p>
         </div>
       </div>`;

  return `<section class="ef-page-hero">
    <div class="ef-container">
      <div class="ef-section-title-row">
        
        <h1>${escapeHtml(displayTitle)}</h1>
      </div>
      ${isLegal && isAr ? "" : `<p class="ef-page-lead">${escapeHtml(description)}</p>`}
    </div>
  </section>
  <section class="ef-section${isLegal ? " ef-legal-section" : ""}">
    <article class="ef-container ef-article${isLegal ? " ef-legal-document" : ""}"${isLegal ? " data-legal-document" : ""}>
      ${isLegal ? `<div class="ef-legal-progress" role="progressbar" aria-label="${isAr ? "تقدم القراءة" : "Reading progress"}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-reading-progress><span data-reading-progress-fill></span></div>
      <div class="ef-legal-layout">
        <aside class="ef-legal-toc" aria-label="${isAr ? "التنقل ضمن الوثيقة" : "Document navigation"}">
          <h2>${isAr ? "في هذه الصفحة" : "On this page"}</h2>
          <nav>${legalSectionLabels.map((label, index) => `<a href="#${legalSectionIds[index]}" data-legal-toc-link${index === 0 ? ' aria-current="location"' : ""}>${escapeHtml(label)}</a>`).join("")}</nav>
        </aside>
        <div class="ef-legal-body" data-legal-body>` : ""}
      ${content}
      ${isLegal ? "</div></div>" : ""}
    </article>
  </section>`;
}

export function renderMarketingPage(requestUrl, routePath, locale = "en", oauthDetails = {}, runtimeEnv = {}) {
  const selectedLocale = LANGUAGES.includes(locale) ? locale : "en";
  const t = COPY[selectedLocale];
  const ld = getLocaleData(selectedLocale);
  const allRoutes = [...ROUTES, ...UNIFIED_NON_SITEMAP_ROUTES];
  const route = allRoutes.find(([path]) => path === routePath) || ROUTES[1];
  const title = route[1];
  const description = route[2];
  const isAuthRoute = AUTH_ROUTES.some(([authPath]) => authPath === routePath);

  const body = `${header(routePath, selectedLocale, t)}${
    routePath === "/" ? homeBody(t, selectedLocale) : genericBody(route, routePath, t, selectedLocale, oauthDetails, requestUrl, runtimeEnv)
  }${footer(selectedLocale, t)}`;

  const fontFamilies = {
    ar: "IBM+Plex+Sans+Arabic:wght@400;500;600;700",
    zh: "Noto+Sans+SC:wght@400;500;600;700",
    ja: "Noto+Sans+JP:wght@400;500;600;700",
  };
  const fontFamily = fontFamilies[selectedLocale];
  const extraHeadHtml = fontFamily
    ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${fontFamily}&display=swap">`
    : "";

  const ogEyebrow = routePath === "/"
    ? t.eyebrow
    : routePath.startsWith("/legal/")
      ? "EXPORTFLOW / LEGAL"
      : `EXPORTFLOW / ${routePath.replaceAll("/", " · ").slice(1).toUpperCase()}`;

  const seoTitle = routePath === "/" && selectedLocale === "en"
    ? "ExportFlow — AI Agent Execution Infrastructure"
    : `${title} — ExportFlow`;
  const seoOgTitle = routePath === "/" && selectedLocale === "en"
    ? "ExportFlow — AI Agent Execution Infrastructure"
    : routePath === "/" ? `${t.hero} — ExportFlow` : `${title} — ExportFlow`;

  return renderDocument({
    path: hrefFor(routePath, selectedLocale),
    requestUrl,
    title: seoTitle,
    description,
    bodyHtml: body,
    isMarketing: true,
    locale: selectedLocale,
    dir: selectedLocale === "ar" ? "rtl" : null,
    extraHeadHtml,
    ogTitle: seoOgTitle,
    ogEyebrow,
    includeAlternates: !isAuthRoute && routePath !== "/checkout",
    robots: isAuthRoute || routePath === "/checkout" ? "noindex, nofollow" : null,
    skipLabel: ld.skipToContent,
  });
}

export function renderMarketingNotFoundPage(requestUrl, locale = "en") {
  const selectedLocale = LANGUAGES.includes(locale) ? locale : "en";
  const t = COPY[selectedLocale];
  const ld = getLocaleData(selectedLocale);
  const body = `${header("/404", selectedLocale, t)}
    <section class="ef-page-hero">
      <div class="ef-container">
        <div class="ef-section-title-row">
          
          <h1>${escapeHtml(t.notFoundTitle)}</h1>
        </div>
        <p class="ef-page-lead">${escapeHtml(t.notFoundDesc)}</p>
        <div class="ef-hero-actions ef-mt-28">
          <a class="ef-btn ef-btn-primary" href="${hrefFor("/", selectedLocale)}">
            <span>${escapeHtml(t.returnHome)}</span>
            ${arrowRightIcon()}
          </a>
          <a class="ef-btn ef-btn-secondary" href="${hrefFor("/developers", selectedLocale)}">
            <span>${escapeHtml(t.exploreDocs)}</span>
          </a>
        </div>
      </div>
    </section>
  ${footer(selectedLocale, t)}`;

  return renderDocument({
    path: "/404",
    requestUrl,
    title: "Page not found — ExportFlow",
    description: "The requested ExportFlow page could not be found.",
    bodyHtml: body,
    isMarketing: true,
    locale: selectedLocale,
    dir: selectedLocale === "ar" ? "rtl" : null,
    ogEyebrow: "404 / ROUTE NOT FOUND",
    includeAlternates: false,
    robots: "noindex, nofollow",
    skipLabel: ld.skipToContent,
  });
}

export function resolveMarketingRoute(pathname) {
  let path = pathname;
  let locale = "en";
  const prefix = /^\/(en|ar|fr|es|de|pt|zh|ja)(\/.*)?$/.exec(pathname);
  if (prefix) {
    locale = prefix[1];
    path = prefix[2] || "/";
  }
  const allRoutes = [...ROUTES, ...UNIFIED_NON_SITEMAP_ROUTES];
  if (!allRoutes.some(([route]) => route === path)) return null;
  return { path, locale };
}

export const MARKETING_PATHS = [...ROUTES, ...UNIFIED_NON_SITEMAP_ROUTES]
  .filter(([path]) => path !== "/checkout" && !path.startsWith("/legal/") && !AUTH_ROUTES.some(([authPath]) => authPath === path))
  .map(([path]) => path)
  .flatMap((path) =>
    path === "/" ? ["/"] : [path, ...LANGUAGES.filter((locale) => locale !== "en").map((locale) => `/${locale}${path}`)],
  );
