import { depoisDeCarregar, depoisDoDesenho } from './depoisDeCarregar';
import { marcarNoClarity } from './clarity';
/**
 * ============================================================================
 *  CAMADA DE ANALYTICS — EVENTOS PREPARADOS PARA GA4 / GOOGLE ADS / META PIXEL
 * ============================================================================
 * Nenhum ID de conta/pixel foi inserido (nenhum valor fictício é aceitável).
 * Preencha as variáveis de ambiente abaixo (arquivo .env, não versionado) e
 * este serviço passará a disparar os eventos automaticamente para as
 * plataformas configuradas.
 *
 *   VITE_GA4_MEASUREMENT_ID=              (ex: G-XXXXXXXXXX)
 *   VITE_GOOGLE_ADS_CONVERSION_ID=         (ex: AW-XXXXXXXXX)
 *   VITE_GOOGLE_ADS_LEAD_LABEL=            (rótulo da ação de conversão "Envio de simulação")
 *   VITE_GOOGLE_ADS_WHATSAPP_LABEL=        (opcional — rótulo da ação de conversão "Clique no WhatsApp")
 *   VITE_GOOGLE_ADS_SCHEDULE_LABEL=        (rótulo da ação de conversão "Consultoria agendada")
 *   VITE_META_PIXEL_ID=                    (ex: 000000000000000)
 *
 * O Google Tag Manager NÃO usa variável de ambiente — o snippet oficial do
 * Google (fornecido pelo gestor de tráfego) já está fixo no <head>/<body> de
 * cada página HTML (ver index.html, calculo.html, crm.html, privacidade.html
 * e termos.html), exatamente como o próprio painel do GTM instrui ("cole em
 * todas as páginas do seu site"). O `window.dataLayer` criado por esse
 * snippet já existe antes deste arquivo rodar, então os eventos abaixo são
 * sempre enviados a ele também — sem precisar de nenhuma configuração extra.
 *
 * IMPORTANTE sobre o Google Ads: uma simples chamada de evento com o ID de
 * conversão (AW-XXXXXXXXX) NÃO é suficiente para o Google Ads contabilizar
 * uma conversão — é preciso o par "ID/RÓTULO" de uma ação de conversão
 * criada dentro da conta do Google Ads (Ferramentas e configurações →
 * Conversões → Nova ação de conversão → Site). Sem o rótulo, o evento chega
 * ao Google Ads mas não é registrado como conversão em lugar nenhum do
 * painel. Por isso os eventos de conversão (`calculator_completed` e,
 * opcionalmente, `whatsapp_clicked`) só são enviados ao Google Ads quando o
 * rótulo correspondente está configurado — os demais eventos (ex:
 * `calculator_started`) continuam indo só para o GA4, que não exige rótulo.
 * ============================================================================
 */

export type AnalyticsEventName =
  | 'click_simular'
  | 'calculator_started'
  | 'calculator_step_1_completed'
  | 'calculator_step_2_completed'
  | 'calculator_completed'
  | 'whatsapp_sem_conta'
  | 'whatsapp_clicked'
  | 'faq_opened'
  | 'pdf_baixado'
  | 'guia_caminho_baixado'
  | 'ebook_baixado'
  | 'click_ebook'
  | 'click_agendar'
  | 'agenda_horario_escolhido'
  | 'consultoria_agendada'
  | 'click_avaliacoes_google';

export interface AnalyticsEventPayload {
  [key: string]: string | number | boolean | undefined;
}

const GA4_ID = import.meta.env.VITE_GA4_MEASUREMENT_ID as string | undefined;
const GOOGLE_ADS_ID = import.meta.env.VITE_GOOGLE_ADS_CONVERSION_ID as string | undefined;
const GOOGLE_ADS_LEAD_LABEL = import.meta.env.VITE_GOOGLE_ADS_LEAD_LABEL as string | undefined;
const GOOGLE_ADS_WHATSAPP_LABEL = import.meta.env.VITE_GOOGLE_ADS_WHATSAPP_LABEL as string | undefined;
const GOOGLE_ADS_SCHEDULE_LABEL = import.meta.env.VITE_GOOGLE_ADS_SCHEDULE_LABEL as string | undefined;
const META_PIXEL_ID = import.meta.env.VITE_META_PIXEL_ID as string | undefined;

/** Mapa evento → rótulo da ação de conversão correspondente no Google Ads (quando configurado). */
const GOOGLE_ADS_CONVERSION_LABEL_BY_EVENT: Partial<Record<AnalyticsEventName, string | undefined>> = {
  calculator_completed: GOOGLE_ADS_LEAD_LABEL,
  whatsapp_clicked: GOOGLE_ADS_WHATSAPP_LABEL,
  consultoria_agendada: GOOGLE_ADS_SCHEDULE_LABEL,
};

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
  }
}

function isAnalyticsAvailable(): boolean {
  return typeof window !== 'undefined';
}

let analyticsInitialized = false;

/**
 * Carrega as bibliotecas de analytics (gtag.js para GA4/Google Ads, e o Meta Pixel)
 * de forma dinâmica — SOMENTE se o respectivo ID estiver configurado nas variáveis
 * de ambiente. Sem nenhum ID configurado, nada é carregado e nada é enviado.
 *
 * Chame esta função uma única vez, no início da aplicação (ver src/main.tsx).
 */
export function initAnalytics(): void {
  if (analyticsInitialized || typeof window === 'undefined') return;
  analyticsInitialized = true;

  // GA4 e/ou Google Ads compartilham a mesma biblioteca (gtag.js).
  if (GA4_ID || GOOGLE_ADS_ID) {
    // `||` (e não `??`): se a variável existir mas estiver vazia, não carrega um gtag.js sem ID (era baixado à toa).
    const loaderId = (GA4_ID || GOOGLE_ADS_ID)!;
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${loaderId}`;
    // Os comandos ficam na fila (dataLayer) e são enviados quando o script chega: nada se perde.
    depoisDeCarregar(() => document.head.appendChild(script));

    window.dataLayer = window.dataLayer ?? [];
    // IMPORTANTE: o gtag.js só reconhece comandos empurrados como o objeto
    // `arguments` (igual ao snippet oficial do Google). Empurrar um array comum
    // (ex: rest parameters) faz o Google IGNORAR o comando em silêncio.
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer!.push(arguments);
    };
    window.gtag('js', new Date());

    if (GA4_ID) window.gtag('config', GA4_ID);
    if (GOOGLE_ADS_ID) window.gtag('config', GOOGLE_ADS_ID);
  }

  // Meta Pixel — loader padrão fornecido pela Meta.
  if (META_PIXEL_ID) {
    type FbqFn = ((...args: unknown[]) => void) & {
      callMethod?: (...args: unknown[]) => void;
      queue?: unknown[];
      loaded?: boolean;
      version?: string;
    };

    const win = window as typeof window & {
      fbq: FbqFn;
      _fbq?: unknown;
    };

    if (!win.fbq) {
      const fbqFn: FbqFn = function fbq(...args: unknown[]) {
        if (fbqFn.callMethod) {
          fbqFn.callMethod(...args);
        } else {
          fbqFn.queue!.push(args);
        }
      } as FbqFn;
      fbqFn.queue = [];
      fbqFn.loaded = true;
      fbqFn.version = '2.0';
      win.fbq = fbqFn;
      win._fbq = fbqFn;

      const script = document.createElement('script');
      script.async = true;
      script.src = 'https://connect.facebook.net/en_US/fbevents.js';
      depoisDeCarregar(() => document.head.appendChild(script));
    }

    window.fbq?.('init', META_PIXEL_ID);
    window.fbq?.('track', 'PageView');
  }
}

/**
 * Conversões otimizadas (Enhanced Conversions): informa ao gtag o e-mail e o
 * telefone de quem acabou de converter. O Google faz o hash (SHA-256) no
 * navegador antes de enviar — ajuda a atribuir a conversão ao anúncio mesmo
 * quando o cookie de clique se perdeu. Chame ANTES de `trackEvent` da conversão.
 */
export function setEnhancedConversionData(data: { email?: string; whatsappDigits?: string }): void {
  if (!isAnalyticsAvailable() || typeof window.gtag !== 'function') return;
  const userData: Record<string, string> = {};
  if (data.email) userData.email = data.email.trim().toLowerCase();
  if (data.whatsappDigits) userData.phone_number = `+55${data.whatsappDigits}`;
  if (Object.keys(userData).length > 0) window.gtag('set', 'user_data', userData);
}

/**
 * Dispara um evento de analytics para todas as plataformas configuradas.
 * Se nenhum ID estiver configurado, o evento é apenas registrado no console
 * (modo desenvolvimento), sem erros — nada é enviado para lugar nenhum.
 */
export function trackEvent(name: AnalyticsEventName, payload: AnalyticsEventPayload = {}): void {
  if (!isAnalyticsAvailable()) return;
  // v49: o aviso aos scripts de fora (Clarity, Google, Meta, Tag Manager) vai DEPOIS que a tela responde ao
  // toque. Antes ia no mesmo instante do clique e o Tag Manager rodava as etiquetas dele antes de a tela mudar.
  depoisDoDesenho(() => enviarEvento(name, payload));
}

function enviarEvento(name: AnalyticsEventName, payload: AnalyticsEventPayload): void {
  marcarNoClarity(name);

  if (GA4_ID && typeof window.gtag === 'function') {
    window.gtag('event', name, payload);
  }

  // Google Ads só contabiliza como conversão o evento padrão "conversion" enviado
  // com "send_to: ID/RÓTULO" — nunca um evento nomeado livremente. Por isso, só
  // disparamos esse evento quando existe um rótulo configurado para este evento
  // (ver GOOGLE_ADS_CONVERSION_LABEL_BY_EVENT no topo do arquivo).
  const conversionLabel = GOOGLE_ADS_CONVERSION_LABEL_BY_EVENT[name];
  if (GOOGLE_ADS_ID && conversionLabel && typeof window.gtag === 'function') {
    window.gtag('event', 'conversion', { ...payload, send_to: `${GOOGLE_ADS_ID}/${conversionLabel}` });
  }

  if (META_PIXEL_ID && typeof window.fbq === 'function') {
    window.fbq('trackCustom', name, payload);
    // Evento padrão da Meta para agendamentos (permite otimizar anúncios por ele).
    if (name === 'consultoria_agendada') window.fbq('track', 'Schedule');
    // Evento padrão da Meta para cadastros (e-book): permite criar anúncios otimizados por Lead.
    if (name === 'ebook_baixado') window.fbq('track', 'Lead');
    // Clique no WhatsApp = contato iniciado (evento padrão da Meta, útil para otimizar anúncios).
    if (name === 'whatsapp_clicked') window.fbq('track', 'Contact');
  }

  // Alimenta o dataLayer do Tag Manager (criado pelo snippet fixo no HTML de
  // cada página) com o mesmo evento — assim dá para criar gatilhos no painel
  // do GTM (por nome de evento) sem precisar mexer em código para cada tag nova.
  window.dataLayer = window.dataLayer ?? [];
  window.dataLayer.push({ event: name, ...payload });

  if (import.meta.env.DEV) {
    // eslint-disable-next-line no-console
    console.debug(`[analytics] ${name}`, payload);
  }
}
