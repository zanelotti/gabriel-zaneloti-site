/**
 * Conexão com o WhatsApp por QR code (biblioteca Baileys, não oficial).
 *
 * Funciona como o "WhatsApp Web": você escaneia um QR code uma vez com o celular
 * (Configurações → Aparelhos conectados) e a sessão fica salva na pasta `auth/`.
 * Seu WhatsApp no celular continua funcionando normalmente ao mesmo tempo.
 *
 * ATENÇÃO: não é a API oficial. O WhatsApp pode restringir números que usam
 * automação. As proteções do bot reduzem o risco, mas não o eliminam.
 */
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  isLidUser,
  isPnUser,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { LIMITE_AUDIO, transcreverAudio } from './audio.js';
import { aleatorio, dormir } from './util.js';

const LIMITE_IMAGEM = 3.5 * 1024 * 1024; // a API do Claude aceita até ~5 MB por imagem (em base64)
const LIMITE_PDF = 15 * 1024 * 1024;
const MIMES_IMAGEM = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/** Foto ou PDF que o Claude consegue ler: devolve { tipo, mime, nome } ou null. */
export function midiaLegivel(conteudo) {
  const img = conteudo.imageMessage;
  const doc = conteudo.documentMessage || conteudo.documentWithCaptionMessage?.message?.documentMessage;
  const mimeImg = String(img?.mimetype || '').split(';')[0].trim();
  if (img && MIMES_IMAGEM.includes(mimeImg)) return { tipo: 'imagem', mime: mimeImg, nome: null };
  const mimeDoc = String(doc?.mimetype || '').split(';')[0].trim();
  if (doc && mimeDoc === 'application/pdf') return { tipo: 'pdf', mime: mimeDoc, nome: doc.fileName || null };
  if (doc && MIMES_IMAGEM.includes(mimeDoc)) return { tipo: 'imagem', mime: mimeDoc, nome: doc.fileName || null };
  return null;
}

const JANELA_OFFLINE_MS = 12 * 60 * 60 * 1000; // mensagem que chegou com o bot desconectado: responde se tiver até 12h
const ESPERA_ILEGIVEL_MS = 90 * 1000; // tempo para o WhatsApp reenviar uma mensagem que não deu para abrir

/** Horário da mensagem em ms (o Baileys manda em segundos, às vezes como Long). */
export function horarioDaMensagem(m) {
  const t = m?.messageTimestamp;
  const n = typeof t === 'object' && t !== null ? Number(t.low ?? t.toNumber?.() ?? 0) : Number(t || 0);
  return n > 0 ? n * 1000 : 0;
}

/**
 * Decide se uma mensagem do evento messages.upsert deve ser tratada.
 * 'notify' = chegou agora. 'append' = chegou enquanto o bot estava desconectado (o WhatsApp entrega depois):
 * antes da v64 essas eram descartadas e a Lia ficava muda; agora entram se forem recentes.
 */
export function deveTratarUpsert(type, m, agora = Date.now()) {
  if (type === 'notify') return true;
  if (type !== 'append') return false;
  if (m?.key?.fromMe) return false; // o que saiu do próprio número enquanto o bot estava fora não é tratado de novo
  const h = horarioDaMensagem(m);
  return h > 0 && agora - h <= JANELA_OFFLINE_MS;
}

/**
 * v87 (09/12/2026, caso Giovanna): depois de uma queda 503 a Lia reconectou, respondeu uma mensagem e ficou "surda":
 * o WhatsApp continuava entregando as mensagens dos clientes ao computador, mas o Baileys travava antes de passá-las
 * à Lia (fila interna de mensagens presa), sem nenhuma queda. Só reiniciar resolvia.
 * A vigia olha duas coisas e, se uma delas acontecer, abre uma conexão nova (as mensagens presas voltam do WhatsApp
 * e a Lia responde):
 *  - chegou mensagem do WhatsApp (pacote bruto) e em 2 minutos nenhuma foi entregue à Lia;
 *  - a conexão diz que está ligada, mas há 3 minutos não chega nada do WhatsApp (nem o sinal de vida).
 * Entre uma reconexão forçada e outra espera pelo menos 10 minutos.
 */
export const VIGIA_SEM_ENTREGA_MS = 2 * 60 * 1000;
export const VIGIA_SEM_SINAL_MS = 3 * 60 * 1000;
export const VIGIA_INTERVALO_MIN_MS = 10 * 60 * 1000;

export function pareceSurda({ conectado, brutoSemEntregaDesde, ultimoSinal, ultimaForcada = 0, agora = Date.now() }) {
  if (!conectado) return null;
  if (agora - ultimaForcada < VIGIA_INTERVALO_MIN_MS) return null;
  if (brutoSemEntregaDesde && agora - brutoSemEntregaDesde >= VIGIA_SEM_ENTREGA_MS) return 'mensagens chegaram do WhatsApp e não foram entregues à Lia';
  if (ultimoSinal && agora - ultimoSinal >= VIGIA_SEM_SINAL_MS) return 'conexão aberta, mas sem nenhum sinal do WhatsApp';
  return null;
}

/**
 * v87: status (stories) dos contatos e canais não interessam à Lia e não passam mais pelo Baileys.
 * Quedas de 09/12 (500 "Stream Errored (ack) class:status type:media" a cada ~50 min): depois de cada reconexão as
 * mensagens dos clientes só chegavam na reconexão seguinte. Um status com mídia trava a fila de mensagens do Baileys
 * e o WhatsApp acaba derrubando a conexão por causa dele. Ignorando esses endereços, o Baileys só confirma e descarta.
 */
export function ignorarNoBaileys(jid) {
  const j = String(jid || '');
  return j === 'status@broadcast' || j.endsWith('@broadcast') || j.endsWith('@newsletter');
}

/**
 * v97 (16/12, causa real da Lia "surda"; Baileys issue #2858): o WhatsApp passou a mandar os status (stories) dos contatos
 * como um pacote <status> próprio. O Baileys rc14 não responde a esse pacote; enquanto ele fica sem resposta o WhatsApp
 * SEGURA as mensagens novas dos clientes e, 50 min depois, derruba a conexão (500 "ack class:status"). E status que chega
 * como <message> de status@broadcast era recusado (NACK) por causa do shouldIgnoreJid, o que também deixa ele pendente.
 * Agora todo status/canal recebe uma confirmação POSITIVA na hora e é descartado.
 */
export function ackPositivo(node) {
  const a = node?.attrs || {};
  const attrs = { id: a.id, to: a.from, class: node?.tag };
  if (a.participant) attrs.participant = a.participant;
  if (a.recipient) attrs.recipient = a.recipient;
  if (a.type) attrs.type = a.type;
  return { tag: 'ack', attrs };
}

/** Liga as confirmações de status no socket. `enviar(no)` = sock.sendNode. Devolve quantos status foram confirmados (contador). */
export function ligarConfirmacaoDeStatus(ws, enviar, log = console) {
  const cont = { status: 0 };
  const confirmar = (node) => {
    cont.status += 1;
    Promise.resolve()
      .then(() => enviar(ackPositivo(node)))
      .catch((e) => log.warn?.(`[whatsapp] não consegui confirmar um status: ${e.message}`));
  };
  ws.on('CB:status', confirmar);
  const emitOriginal = ws.emit;
  ws.emit = function emitComFiltro(evento, frame, ...resto) {
    if (typeof evento === 'string' && evento.startsWith('CB:message') && frame?.tag === 'message' && ignorarNoBaileys(frame.attrs?.from)) {
      if (evento === 'CB:message') confirmar(frame);
      return true; // não passa para o Baileys (ele recusaria e o status ficaria pendente)
    }
    return emitOriginal.call(this, evento, frame, ...resto);
  };
  return cont;
}

/**
 * v95: formas de procurar um celular brasileiro no WhatsApp. Primeiro como veio; depois a outra forma do nono dígito
 * (há contas antigas registradas com 8 dígitos, ex.: 55 41 9707-7836, que não aparecem como 55 41 99707-7836).
 */
export function formasDoNumero(telefone55) {
  const d = String(telefone55 || '').replace(/\D/g, '');
  const formas = [d];
  if (/^55\d{2}9[6-9]\d{7}$/.test(d)) formas.push(d.slice(0, 4) + d.slice(5)); // com 9 -> sem 9
  else if (/^55\d{2}[6-9]\d{7}$/.test(d)) formas.push(`${d.slice(0, 4)}9${d.slice(4)}`); // celular sem 9 -> com 9
  return formas;
}

/** Texto simples para o código de queda do WhatsApp (fica registrado em bot_estado.whatsapp_quedas). */
export function motivoDaQueda(codigo, mensagem = '') {
  const nomes = {
    401: 'desconectado pelo celular (precisa ler o QR de novo)',
    403: 'acesso recusado pelo WhatsApp',
    405: 'o WhatsApp recusou a versão da Lia (a Lia busca a versão nova a cada tentativa)',
    408: 'conexão perdida (tempo esgotado)',
    411: 'sessão com problema de multi-aparelho',
    428: 'conexão fechada pelo WhatsApp',
    440: 'outra sessão abriu com a mesma conta',
    500: 'sessão com problema (erro interno)',
    503: 'WhatsApp indisponível',
    515: 'reinício pedido pelo WhatsApp',
  };
  return nomes[codigo] || (mensagem ? String(mensagem).slice(0, 120) : 'motivo desconhecido');
}

const digitosDoJid = (jid) => String(jid).split('@')[0].split(':')[0];
const IGNORAR_JID = (jid) =>
  !jid || jid === 'status@broadcast' || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter');

/**
 * v76 (05/12/2026): versão do WhatsApp Web que a Lia informa ao conectar.
 * Causa da queda de 05/12 (código 405 "Connection Failure" sem parar): a função do Baileys que busca a versão nova
 * lê a 7ª linha de um arquivo no GitHub; nesse dia o arquivo mudou de formato, a busca falhou em silêncio e a Lia
 * voltou para a versão antiga embutida (2.3000.1043857760), que o WhatsApp passou a recusar.
 * Agora: procura a versão no arquivo inteiro, pergunta também ao próprio WhatsApp Web e nunca usa nada mais velho que VERSAO_MINIMA.
 */
export const VERSAO_MINIMA = [2, 3000, 1056491763];

export function maiorVersao(...versoes) {
  const validas = versoes.filter((v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isInteger(n) && n >= 0));
  return validas.reduce((a, b) => (b[0] > a[0] || (b[0] === a[0] && (b[1] > a[1] || (b[1] === a[1] && b[2] > a[2]))) ? b : a), VERSAO_MINIMA);
}

/** Acha "version = [2, 3000, 123]" em qualquer linha do texto. */
export function lerVersaoDoTexto(texto) {
  const m = String(texto || '').match(/version\s*=\s*\[\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\]/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

async function escolherVersao(log = console) {
  const comLimite = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), 10000))]).catch(() => null);
  const [doBaileys, doGithub, doWhatsapp] = await Promise.all([
    comLimite(fetchLatestBaileysVersion()),
    comLimite(
      fetch('https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/src/Defaults/index.ts').then((r) => (r.ok ? r.text() : '')).then(lerVersaoDoTexto)
    ),
    comLimite(fetchLatestWaWebVersion?.({})),
  ]);
  const versao = maiorVersao(doBaileys?.isLatest ? doBaileys.version : null, doGithub, doWhatsapp?.isLatest ? doWhatsapp.version : null);
  log.info(`[whatsapp] versão do WhatsApp Web: ${versao.join('.')}`);
  return versao;
}

export function criarWhatsApp({ pastaAuth = 'auth', log = console, modoTeste = false, aoReceber, aoHumano, aoNaoIdentificado, aoIlegivel, aoDeslogar, aoQueda, aoFalhaAoLer, aoEntregue }) {
  let sock = null;
  let conectado = false;
  let encerrando = false;
  let desconectadoDesde = Date.now(); // null enquanto conectado
  let tentativas = 0; // reconexões seguidas sem sucesso (espera cresce de 5 s até 2 min)
  let reconexaoAgendada = null;
  // v87: vigia de recebimento (ver pareceSurda)
  let brutoSemEntregaDesde = null;
  let ultimoSinal = 0;
  let ultimaForcada = 0;
  let vigia = null;

  /**
   * Socket conectado para usar agora. Durante uma queda (o WhatsApp derruba a conexão de vez em quando) espera ele voltar,
   * em vez de dar erro e perder a mensagem (v72: era assim que a mensagem que chegava bem na hora da queda sumia).
   */
  async function socketPronto(limiteMs = 90000) {
    const ate = Date.now() + limiteMs;
    while (!(sock && conectado) && Date.now() < ate && !encerrando) await dormir(1000);
    if (!sock) throw new Error('WhatsApp desconectado (não voltou a tempo)');
    return sock;
  }

  function agendarReconexao() {
    if (encerrando || reconexaoAgendada) return;
    const espera = Math.min(5000 * 2 ** tentativas, 120000);
    tentativas += 1;
    log.warn(`[whatsapp] reconectando em ${Math.round(espera / 1000)} s (tentativa ${tentativas})...`);
    reconexaoAgendada = setTimeout(async () => {
      reconexaoAgendada = null;
      try {
        await iniciar();
      } catch (e) {
        log.error('[whatsapp] erro ao reconectar:', e.message);
        agendarReconexao(); // nunca desiste (antes da v69 uma falha aqui deixava a Lia desconectada até reiniciar)
      }
    }, espera);
  }
  const enviados = new Set(); // ids de mensagens enviadas pelo bot (para distinguir das que o Gabriel digita)
  const tratadas = new Set(); // ids já tratados (a mesma mensagem pode chegar como 'notify' e como 'append')
  const ilegiveis = new Map(); // id -> timer: mensagem que o WhatsApp entregou sem conseguir abrir (aguarda o reenvio)

  function marcarTratada(id) {
    if (!id) return true;
    if (tratadas.has(id)) return false;
    tratadas.add(id);
    if (tratadas.size > 5000) tratadas.delete(tratadas.values().next().value);
    return true;
  }

  /** Mensagem que chegou mas não deu para abrir (erro de criptografia). O WhatsApp costuma reenviar; se não reenviar, avisa. */
  function aguardarReenvio(m) {
    const key = m.key;
    if (!key?.id || key.fromMe || ilegiveis.has(key.id) || tratadas.has(key.id)) return;
    const motivo = String(m.messageStubParameters?.[0] || 'sem detalhe');
    log.warn(`[whatsapp] chegou mensagem de ${key.remoteJidAlt || key.remoteJid} que não deu para abrir (${motivo}). Aguardando o WhatsApp reenviar.`);
    const timer = setTimeout(async () => {
      ilegiveis.delete(key.id);
      if (tratadas.has(key.id)) return;
      const telefone = await resolverTelefone(key).catch(() => null);
      log.warn(`[whatsapp] mensagem de ${telefone || key.remoteJid} não chegou legível nem depois de esperar: avisando o Gabriel.`);
      await aoIlegivel?.({ telefone, jid: key.remoteJid, motivo });
    }, ESPERA_ILEGIVEL_MS);
    timer.unref?.();
    ilegiveis.set(key.id, timer);
  }

  async function resolverTelefone(key) {
    const candidatos = [key.remoteJidAlt, key.remoteJid].filter(Boolean);
    for (const c of candidatos) if (isPnUser(c)) return digitosDoJid(c);
    const lid = candidatos.find((c) => isLidUser(c));
    if (lid) {
      try {
        const s = sock || (await socketPronto());
        const pn = await s.signalRepository?.lidMapping?.getPNForLID?.(lid);
        if (pn) return digitosDoJid(pn);
      } catch (e) {
        log.warn('[whatsapp] não consegui converter LID em telefone:', e.message);
      }
    }
    return null;
  }

  async function tratar(m) {
    const key = m.key;
    const jid = key?.remoteJid;
    if (IGNORAR_JID(jid)) return;
    if (!m.message) {
      if (m.messageStubType === 2 /* CIPHERTEXT */) aguardarReenvio(m);
      return;
    }
    if (key.id && ilegiveis.has(key.id)) {
      clearTimeout(ilegiveis.get(key.id));
      ilegiveis.delete(key.id);
      log.info(`[whatsapp] a mensagem que não tinha aberto chegou de novo e foi lida.`);
    }

    const conteudo = m.message.ephemeralMessage?.message || m.message.viewOnceMessage?.message || m.message;
    const soTecnica = Object.keys(conteudo).every((k) => ['reactionMessage', 'protocolMessage', 'senderKeyDistributionMessage', 'messageContextInfo'].includes(k));
    if (soTecnica) return;

    const texto =
      conteudo.conversation ||
      conteudo.extendedTextMessage?.text ||
      conteudo.imageMessage?.caption ||
      conteudo.videoMessage?.caption ||
      conteudo.documentMessage?.caption ||
      conteudo.documentWithCaptionMessage?.message?.documentMessage?.caption ||
      '';
    let tipo = 'texto';
    if (!texto) {
      if (conteudo.audioMessage) tipo = 'áudio';
      else if (conteudo.imageMessage) tipo = 'imagem';
      else if (conteudo.videoMessage) tipo = 'vídeo';
      else if (conteudo.documentMessage || conteudo.documentWithCaptionMessage) tipo = 'documento';
      else if (conteudo.stickerMessage) tipo = 'figurinha';
      else tipo = 'conteúdo não suportado';
    }

    if (key.fromMe) {
      await dormir(1500); // dá tempo de o envio do próprio bot ser registrado em `enviados`
      if (enviados.has(key.id)) return;
    }

    const telefone = await resolverTelefone(key);
    if (!telefone) {
      if (!key.fromMe) await aoNaoIdentificado?.({ jid, texto, tipo });
      return;
    }
    if (!key.fromMe) log.info(`[whatsapp] mensagem recebida de ${telefone} (${tipo}).`);

    if (key.fromMe) {
      await aoHumano({ telefone, texto, waId: key.id });
      return;
    }
    // Foto ou PDF: baixa para a Lia conseguir ler (se falhar ou for grande demais, segue como antes, sem o arquivo).
    let anexo = null;
    const legivel = midiaLegivel(conteudo);
    if (legivel && sock) {
      try {
        const buf = await downloadMediaMessage(m, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
        const limite = legivel.tipo === 'pdf' ? LIMITE_PDF : LIMITE_IMAGEM;
        if (buf && buf.length > 0 && buf.length <= limite) anexo = { ...legivel, base64: buf.toString('base64') };
        else log.warn(`[whatsapp] arquivo de ${telefone} grande demais para ler (${Math.round((buf?.length || 0) / 1024)} KB).`);
      } catch (e) {
        log.warn(`[whatsapp] não consegui baixar o arquivo de ${telefone}: ${e.message}`);
      }
    }
    // Áudio: transcreve no servidor e a Lia responde como se fosse texto (se falhar, segue como antes: avisa o Gabriel).
    let textoFinal = texto;
    let audio = false;
    if (tipo === 'áudio' && sock) {
      try {
        const buf = await downloadMediaMessage(m, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
        if (buf && buf.length > 0 && buf.length <= LIMITE_AUDIO) {
          const transcrito = await transcreverAudio(buf, log);
          if (transcrito) {
            textoFinal = transcrito;
            tipo = 'texto';
            audio = true;
          }
        } else log.warn(`[whatsapp] áudio de ${telefone} grande demais para transcrever (${Math.round((buf?.length || 0) / 1024)} KB).`);
      } catch (e) {
        log.warn(`[whatsapp] não consegui transcrever o áudio de ${telefone}: ${e.message}`);
      }
    }
    await aoReceber({ telefone, jid, texto: textoFinal, tipo, waId: key.id, nome: m.pushName || null, anexo, audio });
  }

  /** Trata a mensagem; se der erro (ex.: queda bem na hora), espera a conexão voltar e tenta mais uma vez. Se ainda falhar, avisa o Gabriel. */
  async function tratarComNovaTentativa(m) {
    try {
      await tratar(m);
    } catch (e1) {
      log.warn(`[whatsapp] erro ao ler mensagem de ${m.key?.remoteJidAlt || m.key?.remoteJid} (${e1.message}): tentando de novo quando a conexão voltar.`);
      await dormir(5000);
      try {
        await socketPronto();
        await tratar(m);
      } catch (e2) {
        const c = m.message?.ephemeralMessage?.message || m.message || {};
        const texto = c.conversation || c.extendedTextMessage?.text || '';
        const contato = digitosDoJid(m.key?.remoteJidAlt || m.key?.remoteJid || '');
        log.error(`[whatsapp] não consegui ler a mensagem de ${contato}: ${e2.message}. Avisando o Gabriel.`);
        if (!m.key?.fromMe) await Promise.resolve(aoFalhaAoLer?.({ contato, jid: m.key?.remoteJid, texto, erro: e2.message })).catch(() => {});
      }
    }
  }

  async function iniciar() {
    if (modoTeste) {
      conectado = true;
      log.info('[whatsapp] MODO_TESTE: nada será enviado de verdade.');
      return;
    }
    // Fecha o socket anterior (sem disparar outra reconexão) antes de abrir um novo.
    if (sock) {
      const antigo = sock;
      sock = null;
      try {
        antigo.ev.removeAllListeners('connection.update');
        antigo.ev.removeAllListeners('messages.upsert');
        antigo.ev.removeAllListeners('messages.update');
        antigo.ev.removeAllListeners('creds.update');
        antigo.end?.(undefined);
      } catch {
        /* já estava fechado */
      }
    }
    const { state, saveCreds } = await useMultiFileAuthState(pastaAuth);
    const version = await escolherVersao(log);

    sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: ['Assistente Gabriel Zaneloti', 'Chrome', '1.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldIgnoreJid: ignorarNoBaileys, // v87: não processa status nem canais (travavam a fila de mensagens)
    });

    sock.ev.on('creds.update', saveCreds);

    // v87: vigia de recebimento. Conta o que chega cru do WhatsApp e o que é entregue à Lia.
    brutoSemEntregaDesde = null;
    ultimoSinal = Date.now();
    const meuSock = sock;
    try {
      ligarConfirmacaoDeStatus(meuSock.ws, (no) => meuSock.sendNode(no), log);
    } catch (e) {
      log.warn(`[whatsapp] confirmação de status não ligou: ${e.message}`);
    }
    try {
      meuSock.ws?.on?.('frame', () => {
        if (sock === meuSock) ultimoSinal = Date.now();
      });
      meuSock.ws?.on?.('CB:message', () => {
        if (sock === meuSock && brutoSemEntregaDesde === null) brutoSemEntregaDesde = Date.now();
      });
    } catch (e) {
      log.warn(`[whatsapp] vigia de recebimento não ligou: ${e.message}`);
    }
    if (!vigia) {
      vigia = setInterval(() => {
        if (encerrando || !sock) return;
        const motivo = pareceSurda({ conectado, brutoSemEntregaDesde, ultimoSinal, ultimaForcada });
        if (!motivo) return;
        ultimaForcada = Date.now();
        log.error(`[whatsapp] a Lia parou de receber (${motivo}). Abrindo uma conexão nova.`);
        Promise.resolve(aoQueda?.({ codigo: 'surda', motivo: 'a Lia parou de receber mensagens (conexão nova aberta sozinha)', detalhe: motivo })).catch(() => {});
        conectado = false;
        if (desconectadoDesde === null) desconectadoDesde = Date.now();
        brutoSemEntregaDesde = null;
        iniciar().catch((e) => {
          log.error('[whatsapp] erro ao abrir a conexão nova:', e.message);
          agendarReconexao();
        });
      }, 30000);
      vigia.unref?.();
    }

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        log.info('\nEscaneie este QR code com o WhatsApp do celular (Configurações → Aparelhos conectados → Conectar um aparelho):\n');
        qrcode.generate(qr, { small: true });
      }
      if (connection === 'open') {
        conectado = true;
        desconectadoDesde = null;
        tentativas = 0;
        log.info('[whatsapp] conectado.');
      }
      if (connection === 'close') {
        conectado = false;
        if (desconectadoDesde === null) desconectadoDesde = Date.now();
        if (encerrando) return;
        const codigo = lastDisconnect?.error?.output?.statusCode;
        const motivo = motivoDaQueda(codigo, lastDisconnect?.error?.message);
        const no = lastDisconnect?.error?.data;
        const detalhe = `${String(lastDisconnect?.error?.message || '')}${no?.tag ? ` [${no.tag}${no.attrs ? ' ' + JSON.stringify(no.attrs) : ''}]` : ''}`.slice(0, 200);
        Promise.resolve(aoQueda?.({ codigo: codigo ?? null, motivo, detalhe, deslogado: codigo === DisconnectReason.loggedOut })).catch(() => {});
        if (codigo === DisconnectReason.loggedOut) {
          log.error('[whatsapp] A sessão foi desconectada pelo celular. Leia o QR de novo no Painel (Conectar o WhatsApp).');
          aoDeslogar?.();
          return;
        }
        log.warn(`[whatsapp] conexão caiu (código ${codigo ?? 'desconhecido'}: ${motivo}; ${detalhe}).`);
        agendarReconexao();
      }
    });

    // v75: dois tiques (entregue) ou lida numa mensagem nossa. Serve para descobrir quem bloqueou (ver bloqueio.js).
    sock.ev.on('messages.update', (atualizacoes) => {
      for (const { key, update } of atualizacoes || []) {
        try {
          if (key?.fromMe && key.id && Number(update?.status) >= 3) aoEntregue?.(key.id);
        } catch {
          /* ignora */
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (sock === meuSock) brutoSemEntregaDesde = null; // a fila do Baileys andou
      for (const m of messages) {
        try {
          if (!deveTratarUpsert(type, m)) continue;
          if (m.message && !marcarTratada(m.key?.id)) continue;
          if (type === 'append') log.info(`[whatsapp] mensagem que chegou com o bot desconectado (${m.key?.remoteJidAlt || m.key?.remoteJid}): tratando agora.`);
          await tratarComNovaTentativa(m);
        } catch (e) {
          log.error('[whatsapp] erro ao tratar mensagem:', e.message);
        }
      }
    });
  }

  /** Confere se o número tem WhatsApp e devolve o identificador (jid), ou null. */
  async function resolverJid(telefone55) {
    if (modoTeste) return `${telefone55}@s.whatsapp.net`;
    // v95 (caso Marcio, 41 9707-7836, 11/12): conta antiga de WhatsApp ainda registrada SEM o nono dígito. O cliente digita
    // (41) 99707-7836 e o WhatsApp responde "não existe" para o número com 9. Tenta também a outra forma (com/sem o 9).
    for (const numero of formasDoNumero(telefone55)) {
      const [r] = (await (await socketPronto()).onWhatsApp(numero)) || [];
      if (r?.exists) return r.jid;
    }
    return null;
  }

  /** Envia texto simulando digitação. Devolve o id da mensagem. */
  async function enviarTexto(jid, texto) {
    if (modoTeste) {
      log.info(`[TESTE] → ${jid}: ${texto}`);
      return `teste-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    }
    let s = await socketPronto();
    await s.presenceSubscribe(jid).catch(() => {});
    await s.sendPresenceUpdate('composing', jid).catch(() => {});
    await dormir(Math.min(7000, 1200 + texto.length * 25) + aleatorio(0, 800));
    s = await socketPronto(); // a conexão pode ter caído durante a "digitação"
    await s.sendPresenceUpdate('paused', jid).catch(() => {});
    const r = await s.sendMessage(jid, { text: texto });
    const id = r?.key?.id;
    if (id) {
      enviados.add(id);
      if (enviados.size > 500) enviados.delete(enviados.values().next().value);
    }
    return id || null;
  }

  /** Envia um arquivo (ex.: o PDF da simulação). Devolve o id da mensagem. */
  async function enviarDocumento(jid, buffer, { nomeArquivo = 'arquivo.pdf', mimetype = 'application/pdf', legenda = '' } = {}) {
    if (modoTeste) {
      log.info(`[TESTE] → ${jid}: [arquivo ${nomeArquivo}, ${buffer.length} bytes]${legenda ? ` ${legenda}` : ''}`);
      return `teste-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    }
    await (await socketPronto()).presenceSubscribe(jid).catch(() => {});
    await dormir(1500 + aleatorio(0, 1000));
    const r = await (await socketPronto()).sendMessage(jid, { document: buffer, mimetype, fileName: nomeArquivo, ...(legenda ? { caption: legenda } : {}) });
    const id = r?.key?.id;
    if (id) {
      enviados.add(id);
      if (enviados.size > 500) enviados.delete(enviados.values().next().value);
    }
    return id || null;
  }

  async function encerrar() {
    encerrando = true;
    if (reconexaoAgendada) clearTimeout(reconexaoAgendada);
    if (vigia) clearInterval(vigia);
    try {
      sock?.end?.(undefined);
    } catch {
      /* já fechado */
    }
  }

  return { iniciar, resolverJid, enviarTexto, enviarDocumento, conectado: () => conectado, desconectadoDesde: () => desconectadoDesde, encerrar };
}
