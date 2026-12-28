// Pure cookie-banner detection & safety rules (zero DOM/chrome dependencies).
// Hardcoded CMP selectors are logged and verified in `.scratch/cookies.md`.

export interface KnownCmpRule {
  id: string;
  container: string;
  reject: string;
  /** true when the vendor renders its UI inside an open shadow root on `container`. */
  openShadow?: boolean;
}

export const KNOWN_CMP_RULES: readonly KnownCmpRule[] = [
  {
    id: 'onetrust',
    container: '#onetrust-banner-sdk',
    reject: 'button#onetrust-reject-all-handler',
  },
  {
    id: 'cookiebot',
    container: '#CybotCookiebotDialog',
    reject: '#CybotCookiebotDialogBodyButtonDecline',
  },
  {
    id: 'cookieyes',
    container: '.cky-consent-container',
    reject: '.cky-btn-reject',
  },
  {
    id: 'complianz',
    container: '.cmplz-cookiebanner',
    reject: '.cmplz-deny',
  },
  {
    id: 'tarteaucitron',
    container: '#tarteaucitronAlertBig',
    reject: '#tarteaucitronAllDenied2',
  },
  {
    id: 'didomi',
    container: '#didomi-host',
    reject: '#didomi-notice-disagree-button',
  },
  {
    id: 'usercentrics',
    container: '#usercentrics-root',
    reject: 'button[data-testid="uc-deny-all-button"]',
    openShadow: true,
  },
  {
    id: 'osano',
    container: '.osano-cm-window__dialog, .osano-cm-dialog',
    reject: '.osano-cm-denyAll',
  },
  {
    id: 'quantcast',
    container: '#qc-cmp2-container, .qc-cmp2-container',
    reject: 'button#disagree-btn',
  },
  {
    id: 'klaro',
    container: '#klaro-cookie-notice',
    reject: '.cn-decline',
  },
] as const;

export interface GenericBannerCheckInput {
  text: string;
  /** optional heading text from the box (`h1..h6`, `[role="heading"]`). */
  title?: string;
  /** combined `id`, `className`, and `aria-label` of the candidate box. */
  attributes: string;
  /** labels of every visible clickable control inside the candidate box. */
  buttonLabels: string[];
  /** label of the candidate refuse button. */
  candidateLabel: string;
  /** true when the box contains a visible fillable text input, textarea, select, or contenteditable. */
  hasFillableField?: boolean;
}

export interface HintRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface BannerHintLayoutInput {
  bannerRect: HintRect;
  catRect: HintRect;
  hintSize: { width: number; height: number };
  viewport: { width: number; height: number };
  flipped: boolean;
  buttonRects: HintRect[];
}

export interface BannerHintLayoutResult extends HintRect {
  placement: 'default' | 'left-of-cat' | 'right-of-cat' | 'above-cat' | 'below-cat';
}

function normalizeText(raw: string | null | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[À-ÿĀ-ž]/g, (ch) => ch.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .replace(/['’‘`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Generic boxes must name cookies or trackers explicitly.
// Words like "consent", "privacy", "datenschutz", "privacidad" prove nothing.
const COOKIE_TEXT_RE =
  /\b(?:cookies?|traceurs?|trackers?|cookie-einstellungen|cookies?\s+e\s+tecnologias|biscotti|traccianti|rastreadores?)\b|クッキー|トラッカー|쿠키|트래커|追踪器/;

// Extra proof for short labels (`decline`, `refuse`, `refuser`, `ablehnen`, ...):
// the copy explicitly says the site *uses* cookies or trackers.
const COOKIE_USAGE_RE =
  /\b(?:we|this\s+(?:site|website|page|app)|our\s+(?:site|website))\s+(?:also\s+)?uses?\s+(?:[\w\s,-]{0,24}\b)?(?:cookies?|trackers?|traceurs?)\b|\buses?\s+(?:[\w\s,-]{0,16}\b)?(?:cookies?|trackers?)\b|\b(?:nous\s+utilisons|ce\s+site\s+utilise|notre\s+site\s+utilise|utilise)\s+(?:des\s+)?(?:cookies?|traceurs?)\b|\b(?:utilizamos|usamos|este\s+sitio\s+utiliza|este\s+site\s+usa|usa)\s+(?:[\w\s,-]{0,16}\b)?(?:cookies?|rastreadores?)\b|\b(?:wir\s+verwenden|diese\s+(?:website|seite)\s+verwendet|wir\s+nutzen|verwendet|nutzt)\s+(?:[\w\s,-]{0,16}\b)?(?:cookies?|tracker)\b|\b(?:utilizziamo|questo\s+sito\s+utilizza|utilizza)\s+(?:i\s+)?(?:cookie|traccianti)\b|クッキーを(?:使用|利用)|쿠키를?\s*사용|使用\s*(?:cookie|追踪器)/;

// Extra proof for short labels: container id, class, or aria-label marks a cookie/GDPR/RGPD/CMP box.
// `consent` alone proves nothing.
const COOKIE_ATTR_HINT_RE = /(?:cookie|gdpr|rgpd)|(?:^|[-_\s])cmp(?:[-_\s\d]|$)/i;

// Anything before the first cookie/tracker word may not ask a question or talk
// about people, an offer, a request, or a study.
const PRE_COOKIE_BLOCKED_RE =
  /[?？¿]|\b(?:do\s+you|would\s+you|will\s+you|are\s+you|voulez-vous|souhaitez-vous|mochten\s+sie|quieres|vuoi|quer|people|persons?|friends?|team|members?|colleagues?|someone|followers?|candidates?|patients?|doctors?|dr\.?|offer|offers|job|internship|contract|invitations?|invites?|requests?|messages?|stud(?:y|ies)|surveys?|trials?|research|medical|application|personnes?|gens|ami(?:e|s|es)?|equipe|membres?|collegues?|quelqu'un|offres?|stage|contrat|poste|demandes?|etudes?|enquete|sondage|medical(?:e|es)?|dossier|candidature|personas?|gente|amig[oa]s?|equipo|miembros?|ofertas?|contrato|solicitud(?:es)?|invitacion|mensaje(?:s)?|estudios?|encuesta|medico|leute|freund(?:e|in|innen)?|mitglieder?|angebot(?:e)?|vertrag|anfragen?|einladung|nachricht(?:en)?|studien?|umfrage|medizinisch|persone|amic[oihe]+|squadra|membro|membri|offerta|offerte|contratto|richiesta|richieste|invito|messaggio|studio|sondaggio|pessoas?|equipa|proposta|pedidos?|solicitacao|convite|mensagem|estudo|pesquisa)\b|人|友達|チーム|メンバー|オファー|招待|リクエスト|申請|調査|研究|사람|친구|팀|멤버|제안|초대|요청|설문|好友|朋友|团队|成员|报价|邀请|请求|调查/;

const EXCLUDED_POPUP_RE =
  /\b(?:newsletter|infolettre|mailing\s+list|10%\s+off|promo\s+code|sign\s+in\s+to\s+your\s+account|log\s+in\s+to\s+your\s+account|connectez-vous|iniciar\s+sesion|anmelden|accedi|fazer\s+login|chat\s+with\s+us|live\s+chat|support\s+is\s+online|discuter\s+avec\s+nous)\b/;

// Any price, currency symbol, subscription, or /month anywhere in the box blocks the cat (even for known CMPs).
const PAY_OR_ACCEPT_RE =
  /[$€£¥₹]|\/\s*(?:mo|month|mois|mes|monat|mese|year|yr|an|ano|jahr|anno)\b|\b\d+(?:[.,]\d{1,2})?\s*(?:eur|usd|gbp|chf|cad|euros?|dollars?|jpy|krw|cny)\b|\b(?:per|par|por|pro|al)\s+(?:month|mois|mes|monat|mese|year|an|ano|jahr|anno)\b|\b(?:pay\s+to\s+reject|subscribe\s+to\s+reject|accept\s+(?:all\s+)?(?:cookies?\s+)?or\s+(?:subscribe|pay)|pay\s+or\s+accept|payer\s+pour\s+refuser|abonnez-vous|s'abonner|abonner|abonnement|acceptez\s+les\s+cookies\s+ou\s+abonnez|subscrib\w*|subscription|membership|paywall|suscribete|suscribir\w*|suscripcion|pagar\s+para\s+rechazar|abonnieren|abo|bezahlen\s+(?:zum|um)\s+ablehnen|abbonati|abbonamento|abbonat\w*|paga\s+per\s+rifiutare|assine|assinar|assinatura|pagar\s+para\s+recusar|monthly\s+fee|paid\s+plan|formule\s+payante|offre\s+payante|ad[- ]free\s+for|sans\s+pub\s+pour)\b|月額|購読|有料|サブスク|월정액|구독|유료|订阅|付费|包月|每月|会员/;

const FORBIDDEN_BUTTON_RE =
  /\b(?:accept(?:\s+all)?|agree(?:\s+all)?|allow(?:\s+all)?|save\s+(?:choices?|preferences?|settings?|my\s+choices?)?|save\s*&\s*exit|manage\s+(?:settings?|preferences?|cookies?|options?)|cookie\s+settings?|settings?|customiz?e|customis?e|more\s+options?|preferences?|configure|options?|got\s+it|ok|okay|i\s+understand|tout\s+accepter|accepter|j'accepte|enregistrer(?:\s+mes\s+choix)?|parametrer|personnaliser|gerer(?:\s+mes\s+choix)?|preferences|aceptar(?:\s+todo)?|configurar|guardar\s+preferencias|personalizar|mas\s+opciones|alle\s+akzeptieren|akzeptieren|zustimmen|einstellungen|auswahl\s+speichern|anpassen|accetta(?:\s+tutto)?|accetta|impostazioni|salva\s+preferenze|personalizza|aceitar(?:\s+tudo)?|aceitar|configuracoes|salvar\s+preferencias|personalizar|subscribe|pay|payer|abonner|s'abonner|suscrib|abo|abbonat|assine)\b|すべて同意|同意する|設定|保存|모두\s*동의|동의|설정|저장|全部接受|接受|同意|设置|保存|購読|구독|订阅|付费/;

// Unambiguous cookie-refusal labels (sufficient once the box names cookies/trackers).
const SURE_REFUSE_RE =
  /^(?:reject\s+(?:all|non-essential|cookies|optional)(?:\s+cookies)?|refuse\s+(?:all|cookies)(?:\s+cookies)?|decline\s+(?:all|cookies)(?:\s+cookies)?|deny\s+(?:all|cookies)(?:\s+cookies)?|only\s+(?:necessary|essential)(?:\s+cookies)?|(?:necessary|essential|required)(?:\s+cookies)?\s+only|continue\s+without\s+(?:accepting|agreeing)|no\s+thanks,?\s+reject(?:\s+all)?|tout\s+refuser|refuser\s+tout|refuser\s+(?:tous\s+)?les\s+cookies|continuer\s+sans\s+accepter|uniquement\s+(?:les\s+cookies\s+)?necessaires|necessaires\s+uniquement|seulement\s+(?:les\s+)?(?:cookies\s+)?necessaires|rechazar\s+(?:todo|todas|cookies)(?:\s+las\s+cookies)?|denegar\s+(?:todo|todas)|solo\s+(?:las\s+)?(?:cookies\s+)?necesarias|continuar\s+sin\s+aceptar|alle\s+ablehnen|cookies\s+ablehnen|nur\s+(?:notwendige|erforderliche|essenzielle)(?:\s+cookies)?|ohne\s+(?:zustimmung|einwilligung)\s+fortfahren|weiter\s+ohne\s+(?:zustimmung|einwilligung)|rifiuta\s+(?:tutto|tutti|i\s+cookie|cookie)|solo\s+(?:cookie\s+)?necessari|continua\s+senza\s+accettare|rejeitar\s+(?:tudo|todos|cookies)|recusar\s+(?:tudo|todos|cookies)|apenas\s+(?:os\s+)?(?:cookies\s+)?necessarios|somente\s+(?:os\s+)?(?:cookies\s+)?necessarios|continuar\s+sem\s+aceitar|すべて拒否(?:する)?|同意せずに続行|必要な(?:もの|cookie)のみ|모두\s*거부|필수\s*(?:쿠키)?만|동의하지\s*않고\s*계속|全部拒绝|拒绝全部|仅(?:限)?必要(?:\s*cookie)?)[.!]*$/;

// Short/ambiguous refuse labels that could refuse anything (an internship, a file share, a contract...).
// Requires extra cookie proof + every other button in the box to be a known CMP button.
const SHORT_REFUSE_RE =
  /^(?:reject|refuse|i\s+refuse|decline|i\s+decline|deny|no\s+thanks|refuser|je\s+refuse|decliner|je\s+decline|rechazar|denegar|no\s+gracias|ablehnen|ich\s+lehne\s+ab|rifiuta|rifiuto|rejeitar|recusar|拒否(?:する)?|거부(?:하기)?|拒绝)[.!]*$/;

// Exact whole-label match for other buttons allowed alongside a short refuse label.
// Any unknown button (`sign`, `reply`, `join`, `valider`, `unterschreiben`, ...) blocks the cat.
const KNOWN_OTHER_CMP_BUTTON_RE =
  /^(?:[×x✕✖]|accept(?:\s+all)?(?:\s+cookies)?|i\s+accept|agree(?:\s+to\s+all)?|i\s+agree|allow(?:\s+all)?(?:\s+cookies)?|allow\s+selection|accept\s+selected|ok|okay|got\s+it|i\s+understand|confirm(?:\s+my)?\s+choices?|save(?:\s+my)?(?:\s+choices?|\s+preferences?|\s+settings?)?|save\s*&\s*exit|settings?|cookie\s+settings?|manage(?:\s+my)?(?:\s+settings?|\s+preferences?|\s+cookies?|\s+options?|\s+choices?)?|preferences?|cookie\s+preferences?|customiz?e|customis?e|configure|options?|more\s+options?|choose|partners?|our\s+partners?|vendors?|learn\s+more|read\s+more|more\s+info(?:rmation)?|details?|find\s+out\s+more|see\s+details|view\s+purposes|privacy(?:\s+policy|\s+notice)?|cookie(?:\s+policy|\s+notice)?|cookies\s+policy|close|tout\s+accepter|accepter(?:\s+tout|\s+les\s+cookies)?|j'accepte|accepter\s+la\s+selection|autoriser(?:\s+tout)?|d'accord|compris|j'ai\s+compris|enregistrer(?:\s+mes\s+choix|\s+et\s+fermer)?|confirmer(?:\s+mes\s+choix)?|parametrer|parametres?|personnaliser|gerer(?:\s+mes\s+choix|\s+les\s+cookies)?|preferences|plus\s+d'options|options?|choix|partenaires?|voir\s+nos\s+partenaires?|en\s+savoir\s+plus|plus\s+d'infos?(?:rmations?)?|details?|politique\s+de\s+confidentialite|politique\s+(?:de\s+|des\s+)?cookies?|confidentialite|fermer|aceptar(?:\s+todo|\s+todas|\s+cookies)?|permitir(?:\s+todo|\s+todas|\s+seleccion)?|de\s+acuerdo|entendido|guardar(?:\s+preferencias|\s+cambios|\s+configuracion)?|confirmar(?:\s+preferencias)?|configurar|configuracion|ajustes|preferencias|personalizar|administrar|gestionar|opciones|mas\s+opciones|socios|mas\s+informacion|leer\s+mas|politica\s+de\s+privacidad|politica\s+de\s+cookies|cerrar|akzeptieren|alle\s+akzeptieren|zustimmen|alle\s+zulassen|zulassen|einverstanden|verstanden|auswahl\s+speichern|einstellungen\s+speichern|speichern|einstellungen|cookie-einstellungen|anpassen|verwalten|optionen|weitere\s+optionen|partner|mehr\s+erfahren|weitere\s+informationen|datenschutz(?:erklarung)?|cookie-richtlinie|schließen|schliessen|accetta(?:\s+tutto|\s+tutti|\s+cookie)?|consenti(?:\s+tutto|\s+tutti|\s+selezione)?|ho\s+capito|salva(?:\s+preferenze|\s+e\s+chiudi)?|impostazioni|preferenze|personalizza|gestisci|opzioni|altre\s+opzioni|scopri\s+di\s+piu|ulteriori\s+informazioni|informativa(?:\s+privacy)?|cookie\s+policy|chiudi|aceitar(?:\s+tudo|\s+todos|\s+cookies)?|permitir(?:\s+tudo|\s+selecao)?|concordo|entendi|salvar(?:\s+preferencias)?|configuracoes|configurar|preferencias|personalizar|gerenciar|opcoes|mais\s+opcoes|parceiros|saiba\s+mais|mais\s+informacoes|politica\s+de\s+privacidade|politica\s+de\s+cookies|fechar|すべて同意|同意する?|許可|すべて許可|設定|管理|カスタマイズ|保存|選択を保存|詳細|もっと見る|プライバシーポリシー|クッキーポリシー|閉じる|모두\s*동의|동의|모두\s*허용|허용|설정|관리|맞춤\s*설정|저장|선택\s*저장|자세히|더\s*보기|개인정보(?:\s*처리방침)?|쿠키\s*정책|닫기|全部接受|接受|全部同意|同意|允许|设置|管理|自定义|保存|保存设置|保存选择|了解更多|详情|隐私政策|cookie\s*政策|关闭)[.!]*$/;

const CONSENT_ACCEPT_CHECKBOX_RE =
  /\b(?:terms(?:\s+and\s+conditions|\s+of\s+(?:service|use))?|privacy(?:\s+policy)?|gdpr|rgpd|newsletter|infolettre|marketing|promotional|offers?|data\s+sharing|share\s+(?:my\s+)?data|third[- ]part(?:y|ies)|partners?|conditions?\s+generales|cgu|cgv|politique\s+de\s+confidentialite|partage\s+de\s+donnees|tiers|partenaires|recevoir\s+(?:des\s+|la\s+)?(?:offres?|newsletter|emails?)|terminos(?:\s+y\s+condiciones)?|privacidad|compartir\s+(?:mis\s+)?datos|datenschutz\w*|agb|nutzungsbedingungen|datenweitergabe|termini(?:\s+e\s+condizioni)?|informativa\s+privacy|condividere\s+i\s+dati|termos(?:\s+e\s+condicoes)?|politica\s+de\s+privacidade|compartilhar\s+dados)\b|利用規約|プライバシー|ニュースレター|データ共有|이용약관|개인정보|뉴스레터|데이터\s*공유|服务条款|隐私政策|条款|订阅|数据共享/;

export function isCookieBannerText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm) return false;
  return COOKIE_TEXT_RE.test(norm);
}

export function hasCookieUsageText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm) return false;
  return COOKIE_USAGE_RE.test(norm);
}

export function hasCookieAttrHint(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return COOKIE_ATTR_HINT_RE.test(raw);
}

export function isExcludedPopupText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm) return false;
  if (COOKIE_TEXT_RE.test(norm)) return false;
  return EXCLUDED_POPUP_RE.test(norm);
}

export function isPayOrAcceptText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm) return false;
  return PAY_OR_ACCEPT_RE.test(norm);
}

export function isSureRefuseButtonText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm || norm.length > 48) return false;
  if (isPayOrAcceptText(norm)) return false;
  return SURE_REFUSE_RE.test(norm);
}

export function isShortRefuseButtonText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm || norm.length > 32) return false;
  if (isPayOrAcceptText(norm)) return false;
  return SHORT_REFUSE_RE.test(norm);
}

export function isKnownOtherCmpButtonText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm || norm.length > 64) return false;
  if (isPayOrAcceptText(norm)) return false;
  return KNOWN_OTHER_CMP_BUTTON_RE.test(norm);
}

export function isForbiddenButtonText(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm) return false;
  if (isPayOrAcceptText(norm)) return true;
  if (SURE_REFUSE_RE.test(norm) || SHORT_REFUSE_RE.test(norm)) return false;
  return FORBIDDEN_BUTTON_RE.test(norm);
}

export function isClearRefuseButtonText(raw: string | null | undefined): boolean {
  return isSureRefuseButtonText(raw) || isShortRefuseButtonText(raw);
}

function hasSafeCookieLead(rawText: string, rawTitle?: string): boolean {
  const normText = normalizeText(rawText);
  const normTitle = normalizeText(rawTitle);

  let bodyText = normText;
  if (normTitle && bodyText.startsWith(normTitle)) {
    bodyText = bodyText.slice(normTitle.length).replace(/^[\s.:;—–-]+/, '');
  }

  const bodySentences = bodyText
    .split(/(?<=[.!?。！？])\s+|(?<=[。！？])/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 2);

  const leadParts = normTitle ? [normTitle, ...bodySentences] : bodySentences;
  const lead = leadParts.join(' ');
  const match = COOKIE_TEXT_RE.exec(lead);
  if (!match) return false;
  const before = lead.slice(0, match.index);
  return !PRE_COOKIE_BLOCKED_RE.test(before);
}

/**
 * Full generic-banner safety check. When in doubt, returns false.
 * - no visible fillable field (text input, textarea, select, contenteditable)
 * - box must explicitly mention cookies or trackers
 * - no price / currency / subscription / /month anywhere in the box
 * - for every label (sure or short) that does not itself name cookies/trackers,
 *   cookies/trackers must appear in the title or first two sentences with no
 *   question and no mention of people/offer/request/study before it
 * - short refuse label (`decline`, `i decline`, `refuse`, `refuser`, ...) also needs
 *   cookie-usage wording OR cookie/gdpr/rgpd/cmp in id/class/aria-label (`consent` alone
 *   proves nothing), AND every other visible button in the box must be a known CMP button.
 */
export function evaluateGenericBanner(input: GenericBannerCheckInput): boolean {
  if (input.hasFillableField) return false;
  if (!isCookieBannerText(input.text)) return false;
  if (isExcludedPopupText(input.text)) return false;
  if (isPayOrAcceptText(input.text)) return false;
  if (isPayOrAcceptText(input.candidateLabel)) return false;

  const isSure = isSureRefuseButtonText(input.candidateLabel);
  const isShort = isShortRefuseButtonText(input.candidateLabel);
  if (!isSure && !isShort) return false;

  if (!isCookieBannerText(input.candidateLabel)) {
    if (!hasSafeCookieLead(input.text, input.title)) return false;
  }

  if (isSure) return true;

  if (!hasCookieUsageText(input.text) && !hasCookieAttrHint(input.attributes)) {
    return false;
  }

  for (const label of input.buttonLabels) {
    if (isSureRefuseButtonText(label) || isShortRefuseButtonText(label)) continue;
    if (isKnownOtherCmpButtonText(label)) continue;
    return false;
  }
  return true;
}

function rectsTouch(a: HintRect, b: HintRect, pad = 0): boolean {
  return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
}

function isRectInsideViewport(r: HintRect, vw: number, vh: number, margin = 8): boolean {
  return r.left >= margin && r.top >= margin && r.right <= vw - margin && r.bottom <= vh - margin;
}

/**
 * Places the cookie banner hint so it never touches the big cat, never leaves
 * the viewport, and never covers any visible banner button. On wide banners
 * where the default reference spot is clear, it stays untouched.
 */
export function computeBannerHintPosition(input: BannerHintLayoutInput): BannerHintLayoutResult {
  const { bannerRect, catRect, hintSize, viewport, flipped, buttonRects } = input;
  const { width: hintW, height: hintH } = hintSize;
  const { width: vw, height: vh } = viewport;
  const margin = 8;

  const baseTop = flipped ? Math.round(bannerRect.bottom + 20) : Math.round(bannerRect.top - 20 - hintH);
  const makeRect = (left: number, top: number): HintRect => ({
    left: Math.round(left),
    top: Math.round(top),
    right: Math.round(left + hintW),
    bottom: Math.round(top + hintH),
  });
  const isClear = (r: HintRect): boolean =>
    isRectInsideViewport(r, vw, vh, margin) &&
    !rectsTouch(r, catRect, 0) &&
    !buttonRects.some((b) => rectsTouch(r, b, 2));

  const defaultRect = makeRect(vw - 24 - hintW, baseTop);
  if (isClear(defaultRect)) {
    return { ...defaultRect, placement: 'default' };
  }

  const leftOfCat = makeRect(catRect.left - 16 - hintW, baseTop);
  if (isClear(leftOfCat)) {
    return { ...leftOfCat, placement: 'left-of-cat' };
  }

  const rightOfCat = makeRect(catRect.right + 16, baseTop);
  if (isClear(rightOfCat)) {
    return { ...rightOfCat, placement: 'right-of-cat' };
  }

  const catCenter = (catRect.left + catRect.right) / 2;
  const clampedCenterLeft = Math.max(margin, Math.min(vw - margin - hintW, catCenter - hintW / 2));
  const aboveCat = makeRect(clampedCenterLeft, catRect.top - 10 - hintH);
  const belowCat = makeRect(clampedCenterLeft, catRect.bottom + 10);

  if (flipped) {
    if (isClear(belowCat)) return { ...belowCat, placement: 'below-cat' };
    if (isClear(aboveCat)) return { ...aboveCat, placement: 'above-cat' };
  } else {
    if (isClear(aboveCat)) return { ...aboveCat, placement: 'above-cat' };
    if (isClear(belowCat)) return { ...belowCat, placement: 'below-cat' };
  }

  // Last-resort clamp strictly inside the viewport (still avoiding the cat if possible).
  const clampedTop = Math.max(margin, Math.min(vh - margin - hintH, aboveCat.top));
  return { ...makeRect(clampedCenterLeft, clampedTop), placement: 'above-cat' };
}

/** true only when a link cannot navigate away from the current page. */
export function isAllowedRejectHref(href: string | null | undefined, pageUrl: string): boolean {
  if (!href) return true;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return true;
  if (/^javascript:/i.test(trimmed)) return true;
  try {
    const resolved = new URL(trimmed, pageUrl);
    const current = new URL(pageUrl);
    return (
      resolved.origin === current.origin &&
      resolved.pathname === current.pathname &&
      resolved.search === current.search
    );
  } catch {
    return false;
  }
}

/** true when a checkbox asks the user to accept terms, privacy, newsletter, or data sharing. */
export function isConsentAcceptCheckboxLabel(raw: string | null | undefined): boolean {
  const norm = normalizeText(raw);
  if (!norm) return false;
  return CONSENT_ACCEPT_CHECKBOX_RE.test(norm);
}
