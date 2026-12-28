import { describe, expect, it } from 'vitest';
import {
  KNOWN_CMP_RULES,
  computeBannerHintPosition,
  evaluateGenericBanner,
  hasCookieAttrHint,
  isAllowedRejectHref,
  isClearRefuseButtonText,
  isConsentAcceptCheckboxLabel,
  isCookieBannerText,
  isExcludedPopupText,
  isForbiddenButtonText,
  isPayOrAcceptText,
  isShortRefuseButtonText,
  isSureRefuseButtonText,
} from '~/content/cookie-banner-rules';

describe('cookie banner text classification (9 languages)', () => {
  it('recognizes cookie banner copy across all 9 languages', () => {
    const samples = [
      'We value your privacy. We and our 847 partners use cookies to personalise ads.',
      'Nous utilisons des cookies et traceurs pour mesurer l’audience.',
      'Utilizamos cookies y tecnologías similares para personalizar anuncios.',
      'Wir verwenden Cookies und ähnliche Technologien für Analyse und Werbung.',
      'Utilizziamo i cookie per migliorare la tua esperienza.',
      'Usamos cookies para personalizar conteúdo e anúncios.',
      '当サイトではクッキー（Cookie）を使用しています。',
      '당사는 쿠키를 사용하여 서비스를 개선합니다.',
      '我们使用 Cookie 来改善您的体验。',
    ];
    for (const s of samples) {
      expect(isCookieBannerText(s), s).toBe(true);
    }
    const nonCookieSamples = [
      'consent',
      'consentement',
      'datenschutz',
      'privacidad',
      'datos personales',
      'personalise ads',
      'we value your privacy',
    ];
    for (const s of nonCookieSamples) {
      expect(isCookieBannerText(s), `non-cookie(${s})`).toBe(false);
    }
  });

  it('rejects generic consent/privacy words that do not name cookies or trackers', () => {
    expect(isCookieBannerText('do you consent to start your internship on 4 january? this answer is final.')).toBe(false);
    expect(isCookieBannerText('dr. martin asks for your consent to share your file.')).toBe(false);
    expect(isCookieBannerText('möchten sie den arbeitsvertrag annehmen? bitte beachten sie unseren datenschutz.')).toBe(false);
    expect(isCookieBannerText('¿aceptas la invitación de equipo? consulta nuestra política de privacidad.')).toBe(false);
  });

  it('separates sure refuse labels from short refuse labels (including i decline and i refuse)', () => {
    const sure = [
      'Reject all',
      'Reject cookies',
      'Only necessary',
      'Continue without accepting',
      'Tout refuser',
      'Continuer sans accepter',
      'Rechazar todo',
      'Alle ablehnen',
      'Rifiuta tutto',
      'Rejeitar tudo',
      'すべて拒否',
      '모두 거부',
      '全部拒绝',
    ];
    for (const label of sure) {
      expect(isSureRefuseButtonText(label), `sure(${label})`).toBe(true);
      expect(isShortRefuseButtonText(label), `!short(${label})`).toBe(false);
    }
    const short = [
      'Decline',
      'I decline',
      'Refuse',
      'I refuse',
      'Reject',
      'Deny',
      'Refuser',
      'Ablehnen',
      'Rechazar',
      'Rifiuta',
      'Recusar',
    ];
    for (const label of short) {
      expect(isSureRefuseButtonText(label), `!sure(${label})`).toBe(false);
      expect(isShortRefuseButtonText(label), `short(${label})`).toBe(true);
    }
  });

  it('blocks the 4 reported traps and 4 extra traps (including de and es) in generic banner evaluation', () => {
    const traps = [
      // 4 exact traps from user report
      {
        name: 'internship consent',
        text: 'do you consent to start your internship on 4 january? this answer is final.',
        attributes: 'modal',
        buttonLabels: ['sign', 'decline'],
        candidateLabel: 'decline',
      },
      {
        name: 'doctor share file',
        text: 'dr. martin asks for your consent to share your file.',
        attributes: 'modal',
        buttonLabels: ['accept', 'refuse'],
        candidateLabel: 'refuse',
      },
      {
        name: 'friend request with privacy and cookies policy link',
        text: 'lea sent you a friend request. see our privacy and cookies policy.',
        attributes: 'friend-modal',
        buttonLabels: ['accept', 'decline'],
        candidateLabel: 'decline',
      },
      {
        name: 'french 2 euro subscription wall',
        text: 'nous utilisons des cookies. pour refuser, il faut un abonnement à 2 €.',
        attributes: 'cookie-banner',
        buttonLabels: ['accepter', 'continuer sans accepter'],
        candidateLabel: 'continuer sans accepter',
      },
      // 4 extra traps (EN, FR, DE, ES)
      {
        name: 'en contract mentioning cookies with unknown sign button',
        text: 'we use cookies on this portal. please sign your contract before monday.',
        attributes: 'consent-modal',
        buttonLabels: ['sign', 'decline'],
        candidateLabel: 'decline',
      },
      {
        name: 'fr master enrolment mentioning rgpd',
        text: 'confirmez-vous votre inscription au master ? voir notre politique rgpd.',
        attributes: 'inscription-box',
        buttonLabels: ['valider', 'refuser'],
        candidateLabel: 'refuser',
      },
      {
        name: 'de employment contract mentioning datenschutz',
        text: 'möchten sie den arbeitsvertrag annehmen? bitte beachten sie unseren datenschutz.',
        attributes: 'vertrag-dialog',
        buttonLabels: ['unterschreiben', 'ablehnen'],
        candidateLabel: 'ablehnen',
      },
      {
        name: 'es team invite mentioning privacidad',
        text: '¿aceptas la invitación de equipo? consulta nuestra política de privacidad.',
        attributes: 'invite-box',
        buttonLabels: ['responder', 'rechazar'],
        candidateLabel: 'rechazar',
      },
    ];
    for (const trap of traps) {
      expect(evaluateGenericBanner(trap), trap.name).toBe(false);
    }

    // Positive generic cases must still pass:
    expect(
      evaluateGenericBanner({
        text: 'we use cookies to improve your experience.',
        attributes: 'banner',
        buttonLabels: ['accept all', 'decline'],
        candidateLabel: 'decline',
      }),
    ).toBe(true);
    expect(
      evaluateGenericBanner({
        text: 'this page uses cookies.',
        attributes: 'cookie-notice',
        buttonLabels: ['accept', 'settings', 'i decline'],
        candidateLabel: 'i decline',
      }),
    ).toBe(true);
    expect(
      evaluateGenericBanner({
        text: 'nous utilisons des traceurs sur ce site.',
        attributes: 'bandeau',
        buttonLabels: ['tout accepter', 'tout refuser'],
        candidateLabel: 'tout refuser',
      }),
    ).toBe(true);
    // Sure label with cookie name works even without "uses cookies":
    expect(
      evaluateGenericBanner({
        text: 'cookies preferences',
        attributes: 'notice',
        buttonLabels: ['accept all', 'reject all'],
        candidateLabel: 'reject all',
      }),
    ).toBe(true);
    // Short label + cookie attr + unknown button must still fail:
    expect(
      evaluateGenericBanner({
        text: 'we use cookies.',
        attributes: 'cookie-modal',
        buttonLabels: ['accept', 'reply', 'decline'],
        candidateLabel: 'decline',
      }),
    ).toBe(false);
    // Short label + "accept friend request" (not exact known button) must fail:
    expect(
      evaluateGenericBanner({
        text: 'we use cookies.',
        attributes: 'cookie-modal',
        buttonLabels: ['accept friend request', 'decline'],
        candidateLabel: 'decline',
      }),
    ).toBe(false);
  });

  it('blocks price, currency, subscription, and /month anywhere in the box', () => {
    const paid = [
      'nous utilisons des cookies. pour refuser, il faut un abonnement à 2 €.',
      'to reject cookies, subscribe here.',
      "s'abonner pour continuer sans publicite",
      'cookies or $1.99/month',
      '2€ par mois sans traceurs',
      'monthly subscription required to turn off cookies',
      '5 € / mois',
    ];
    for (const s of paid) {
      expect(isPayOrAcceptText(s), s).toBe(true);
    }
  });

  it('recognizes clear refuse-all button labels across all 9 languages', () => {
    const refuseLabels = [
      'Reject all',
      'reject',
      'Decline all',
      'Decline',
      'Only necessary',
      'Essential only',
      'Necessary cookies only',
      'Continue without accepting',
      'Refuse all',
      'Deny all',
      'Tout refuser',
      'Refuser',
      'Continuer sans accepter',
      'Uniquement nécessaires',
      'Rechazar todo',
      'Rechazar',
      'Solo necesarias',
      'Continuar sin aceptar',
      'Alle ablehnen',
      'Ablehnen',
      'Nur notwendige',
      'Nur erforderliche',
      'Ohne Zustimmung fortfahren',
      'Rifiuta tutto',
      'Rifiuta',
      'Solo necessari',
      'Continua senza accettare',
      'Rejeitar tudo',
      'Recusar tudo',
      'Apenas necessários',
      'Continuar sem aceitar',
      'すべて拒否',
      'すべて拒否する',
      '拒否',
      '同意せずに続行',
      '必要なもののみ',
      '모두 거부',
      '거부',
      '필수 쿠키만',
      '동의하지 않고 계속',
      '全部拒绝',
      '拒绝全部',
      '仅必要',
      '仅限必要 Cookie',
      '拒绝',
    ];
    for (const label of refuseLabels) {
      expect(isClearRefuseButtonText(label), `refuse(${label})`).toBe(true);
      expect(isForbiddenButtonText(label), `!forbidden(${label})`).toBe(false);
    }
  });

  it('never accepts accept, save choices, or settings buttons', () => {
    const forbidden = [
      'Accept all',
      'Accept',
      'Agree',
      'Save choices',
      'Save preferences',
      'Save & exit',
      'Manage settings',
      'Cookie settings',
      'Customize',
      'More options',
      'Preferences',
      'Tout accepter',
      'Accepter',
      'Enregistrer mes choix',
      'Paramétrer',
      'Personnaliser',
      'Aceptar todo',
      'Configurar',
      'Guardar preferencias',
      'Alle akzeptieren',
      'Einstellungen',
      'Auswahl speichern',
      'Accetta tutto',
      'Impostazioni',
      'Salva preferenze',
      'Aceitar tudo',
      'Configurações',
      'すべて同意',
      '設定',
      '모두 동의',
      '설정',
      '全部接受',
      '设置',
      'Subscribe to reject',
      'Pay to reject',
      'S’abonner pour refuser',
      'Payer pour refuser',
    ];
    for (const label of forbidden) {
      expect(isClearRefuseButtonText(label), `!refuse(${label})`).toBe(false);
    }
  });

  it('blocks pay-or-accept walls across languages', () => {
    const walls = [
      'Accept cookies or subscribe for €2.99/month to continue without tracking.',
      'Subscribe to reject cookies.',
      'Pay to reject',
      'Acceptez les cookies ou abonnez-vous pour refuser.',
      'Abonnez-vous pour continuer sans cookies.',
      'Suscríbete para rechazar las cookies.',
      'Abo abschließen, um Cookies abzulehnen.',
      'Abbonati per rifiutare i cookie.',
      'Assine para recusar os cookies.',
      '購読してクッキーを拒否',
      '구독하여 쿠키 거부',
      '订阅以拒绝 Cookie',
    ];
    for (const text of walls) {
      expect(isPayOrAcceptText(text), text).toBe(true);
    }
    expect(isPayOrAcceptText('we and our 847 partners use cookies to personalise ads and content.')).toBe(false);
  });

  it('excludes newsletter popups, login boxes, and chat widgets', () => {
    expect(isExcludedPopupText('Subscribe to our newsletter for 10% off')).toBe(true);
    expect(isExcludedPopupText('Inscrivez-vous à notre newsletter')).toBe(true);
    expect(isExcludedPopupText('Sign in to your account')).toBe(true);
    expect(isExcludedPopupText('Connectez-vous pour continuer')).toBe(true);
    expect(isExcludedPopupText('Chat with us! Support is online')).toBe(true);
    expect(isExcludedPopupText('we value your privacy. we use cookies to personalise ads.')).toBe(false);
  });

  it('rejects links that navigate away from the page', () => {
    const pageUrl = 'https://example.com/apply';
    expect(isAllowedRejectHref(null, pageUrl)).toBe(true);
    expect(isAllowedRejectHref('', pageUrl)).toBe(true);
    expect(isAllowedRejectHref('#', pageUrl)).toBe(true);
    expect(isAllowedRejectHref('#reject', pageUrl)).toBe(true);
    expect(isAllowedRejectHref('javascript:void(0)', pageUrl)).toBe(true);
    expect(isAllowedRejectHref('https://example.com/subscribe', pageUrl)).toBe(false);
    expect(isAllowedRejectHref('/privacy', pageUrl)).toBe(false);
    expect(isAllowedRejectHref('https://other.example/opt-out', pageUrl)).toBe(false);
  });

  it('lists only verified CMP rules and never includes axeptio_btn_dismiss or mode="secondary"', () => {
    const allSelectors = KNOWN_CMP_RULES.flatMap((r) => [r.container, r.reject]).join(' ');
    expect(allSelectors).not.toContain('axeptio');
    expect(allSelectors).not.toContain('mode="secondary"');
    expect(KNOWN_CMP_RULES.map((r) => r.id)).toEqual([
      'onetrust',
      'cookiebot',
      'cookieyes',
      'complianz',
      'tarteaucitron',
      'didomi',
      'usercentrics',
      'osano',
      'quantcast',
      'klaro',
    ]);
  });
});

describe('isConsentAcceptCheckboxLabel', () => {
  it('blocks terms, privacy, newsletter, and data sharing checkboxes from confirm-all', () => {
    const blocked = [
      'I agree to the Terms and Conditions',
      'Accept privacy policy',
      'Subscribe to our newsletter',
      'Share my data with partners',
      "J'accepte les conditions générales (CGU)",
      'Politique de confidentialité',
      "Recevoir la newsletter et les offres",
      'Partage de données avec des tiers',
      'Acepto los términos y condiciones',
      'Ich stimme der Datenschutzerklärung zu',
      'Accetto i termini e la privacy',
      'Aceito os termos e a política de privacidade',
      '利用規約に同意する',
      '이용약관에 동의합니다',
      '我同意服务条款和隐私政策',
    ];
    for (const label of blocked) {
      expect(isConsentAcceptCheckboxLabel(label), label).toBe(true);
    }
    expect(isConsentAcceptCheckboxLabel('Available immediately')).toBe(false);
    expect(isConsentAcceptCheckboxLabel('Remote work preferred')).toBe(false);
  });
});

describe('v14 retouches: 3 new traps, consent attr, fillable field, lead-sentence checks', () => {
  it('requires cookie/gdpr/rgpd/cmp in attributes — consent alone proves nothing', () => {
    expect(hasCookieAttrHint('consent-dialog')).toBe(false);
    expect(hasCookieAttrHint('consent-modal')).toBe(false);
    expect(hasCookieAttrHint('user-consent')).toBe(false);
    expect(hasCookieAttrHint('cookie-banner')).toBe(true);
    expect(hasCookieAttrHint('gdpr-notice')).toBe(true);
    expect(hasCookieAttrHint('rgpd-box')).toBe(true);
    expect(hasCookieAttrHint('qc-cmp2-container')).toBe(true);
  });

  it('blocks the 3 newly reported traps (study, offer+field, people/team)', () => {
    expect(
      evaluateGenericBanner({
        text: 'medical study. we store cookies on this site too. will you take part?',
        attributes: 'consent-dialog',
        buttonLabels: ['i agree', 'decline'],
        candidateLabel: 'decline',
      }),
    ).toBe(false);

    expect(
      evaluateGenericBanner({
        text: 'final answer about your offer. this site uses cookies.',
        attributes: 'modal',
        buttonLabels: ['accept', 'decline'],
        candidateLabel: 'decline',
        hasFillableField: true,
      }),
    ).toBe(false);

    // Also blocked even without the text field, because "offer" precedes "cookies".
    expect(
      evaluateGenericBanner({
        text: 'final answer about your offer. this site uses cookies.',
        attributes: 'cookie-banner',
        buttonLabels: ['accept', 'decline'],
        candidateLabel: 'decline',
        hasFillableField: false,
      }),
    ).toBe(false);

    // Even a sure label ("reject all") is blocked when "people" / "team" precedes "cookies".
    expect(
      evaluateGenericBanner({
        text: '3 people want to join your team. we use cookies to remember this list.',
        attributes: 'banner',
        buttonLabels: ['accept all', 'reject all'],
        candidateLabel: 'reject all',
      }),
    ).toBe(false);

    // Question before cookies blocks sure label too.
    expect(
      evaluateGenericBanner({
        text: 'do you want to join? we use cookies on this site.',
        attributes: 'banner',
        buttonLabels: ['accept all', 'reject all'],
        candidateLabel: 'reject all',
      }),
    ).toBe(false);

    // Cookies only in the 3rd sentence blocks non-cookie-labeled refuse buttons.
    expect(
      evaluateGenericBanner({
        text: 'welcome back. check your account. we use cookies here.',
        attributes: 'banner',
        buttonLabels: ['accept all', 'reject all'],
        candidateLabel: 'reject all',
      }),
    ).toBe(false);

    // Fillable field blocks even a clean cookie banner with reject all.
    expect(
      evaluateGenericBanner({
        text: 'we use cookies to improve experience.',
        attributes: 'cookie-banner',
        buttonLabels: ['accept all', 'reject all'],
        candidateLabel: 'reject all',
        hasFillableField: true,
      }),
    ).toBe(false);
  });

  it('keeps the 4 required real banners working', () => {
    expect(
      evaluateGenericBanner({
        text: 'we value your privacy. we use cookies to personalise ads.',
        attributes: 'banner',
        buttonLabels: ['accept all', 'reject all'],
        candidateLabel: 'reject all',
      }),
    ).toBe(true);
    expect(
      evaluateGenericBanner({
        text: "nous utilisons des cookies pour mesurer l'audience.",
        attributes: 'banner',
        buttonLabels: ['accepter', 'refuser', 'en savoir plus'],
        candidateLabel: 'refuser',
      }),
    ).toBe(true);
    expect(
      evaluateGenericBanner({
        text: 'diese website verwendet cookies.',
        attributes: 'banner',
        buttonLabels: ['alle akzeptieren', 'alle ablehnen'],
        candidateLabel: 'alle ablehnen',
      }),
    ).toBe(true);
    expect(
      evaluateGenericBanner({
        text: 'usamos cookies para melhorar a sua experiência.',
        attributes: 'banner',
        buttonLabels: ['aceitar', 'rejeitar'],
        candidateLabel: 'rejeitar',
      }),
    ).toBe(true);
  });
});

describe('computeBannerHintPosition (hint never covers the cat or banner buttons)', () => {
  const hintSize = { width: 181, height: 43 };
  const overlaps = (
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number },
  ) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

  it('keeps exact reference position on a wide banner (900x620)', () => {
    const pos = computeBannerHintPosition({
      bannerRect: { left: 0, top: 488, right: 900, bottom: 620 },
      catRect: { left: 364, top: 410, right: 536, bottom: 488 },
      hintSize,
      viewport: { width: 900, height: 620 },
      flipped: false,
      buttonRects: [{ left: 740, top: 530, right: 860, bottom: 575 }],
    });
    expect(pos.placement).toBe('default');
    expect(pos.right).toBe(876);
    expect(pos.bottom).toBe(468);
  });

  it('places hint 16px to the left of the cat on a narrow bottom-right card (1100x760)', () => {
    const catRect = { left: 804, top: 482, right: 976, bottom: 560 };
    const pos = computeBannerHintPosition({
      bannerRect: { left: 700, top: 560, right: 1080, bottom: 740 },
      catRect,
      hintSize,
      viewport: { width: 1100, height: 760 },
      flipped: false,
      buttonRects: [{ left: 930, top: 680, right: 1060, bottom: 722 }],
    });
    expect(pos.placement).toBe('left-of-cat');
    expect(pos.right).toBe(catRect.left - 16);
    expect(overlaps(pos, catRect)).toBe(false);
    expect(pos.left).toBeGreaterThanOrEqual(8);
    expect(pos.right).toBeLessThanOrEqual(1092);
  });

  it('never touches the cat or leaves the viewport on narrow center (700px) and 500px window', () => {
    const centerCat = { left: 264, top: 342, right: 436, bottom: 420 };
    const centerPos = computeBannerHintPosition({
      bannerRect: { left: 160, top: 420, right: 540, bottom: 580 },
      catRect: centerCat,
      hintSize,
      viewport: { width: 700, height: 600 },
      flipped: false,
      buttonRects: [],
    });
    expect(overlaps(centerPos, centerCat)).toBe(false);
    expect(centerPos.left).toBeGreaterThanOrEqual(8);
    expect(centerPos.right).toBeLessThanOrEqual(692);

    const smallCat = { left: 164, top: 342, right: 336, bottom: 420 };
    const smallPos = computeBannerHintPosition({
      bannerRect: { left: 60, top: 420, right: 440, bottom: 580 },
      catRect: smallCat,
      hintSize,
      viewport: { width: 500, height: 620 },
      flipped: false,
      buttonRects: [],
    });
    expect(smallPos.placement).toBe('above-cat');
    expect(smallPos.bottom).toBe(smallCat.top - 10);
    expect(overlaps(smallPos, smallCat)).toBe(false);
    expect(smallPos.left).toBeGreaterThanOrEqual(8);
    expect(smallPos.right).toBeLessThanOrEqual(492);
  });
});
