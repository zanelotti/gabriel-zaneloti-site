/**
 * Lógica principal do bot (independente de WhatsApp/Supabase/Claude reais, para
 * poder ser testada com simulações — ver test/simulate.js).
 *
 * Fluxo:
 *   1. A cada poucos segundos procura leads NOVOS (criados depois que o bot foi ligado).
 *   2. Para cada um: confere o número, cria a conversa no banco (isso impede envio
 *      duplicado) e manda a abertura.
 *   3. Quando o lead responde, espera ele terminar de escrever, pede a resposta ao
 *      Claude e envia. O Claude pode agendar a consultoria, passar para o Gabriel ou encerrar.
 *   4. Se o Gabriel responder à mão numa conversa, o bot se cala nela.
 */
export const MARCA_SERVICO_CONCLUIDO = '[Serviço concluído';
import { COLUNAS_COM_ACOMPANHAMENTO, horaDeBrasilia, MAX_FOLLOWUPS, NIVEIS_DESISTIU, msgDesistiuCurta, msgIndicacao, msgChecarNumero, msgReativacao, MARCA_REATIVACAO, msgRetornoCombinado, msgVouPensar, REGEX_VOU_PENSAR, situacaoDoRetorno, segurarAteOInicio, dentroDaJanelaAutomatica, lembreteDevido, montarFollowup, montarMensagemConsultoria, callManual, proximoFollowup } from './acompanhamento.js';
import { citouHonorarios, ehDocumentoDoLead, movimentoDaConsultoria, podeMover } from './funil.js';
import { citouNumerosDoCalculo, dividirMensagens, pediuParar, precisaExplicarNumeros, validarSaida } from './guards.js';
import { montarAbertura, perguntaDaObra } from './opening.js';
import { detectarOrigemSite, ehLeadExterno, idLeadEbook, montarBoasVindas, novoIdLeadExterno, origemDoLead, rotuloDaOrigem } from './origem.js';
import { mensagensDoParceiro } from './parceiros.js';
import { CONVITE_RESULTADO, gerarPdfSimulacao, MARCA_PDF, mensagensDaEconomia, nomeArquivoPdf, simulacaoDoLead } from './pdf-simulacao.js';
import { camposDoLead, montarEmailSimulacao, montarMensagemSimulacao, normalizarEntrada, simular } from './simulacao.js';
import { aleatorio, calcularHonorario, dormir, formatarReaisInteiros, leadValorAlto, limparNomeInformado, normalizarTelefoneBR, primeiroNomePessoa, soDigitos } from './util.js';

const VINTE_E_QUATRO_H = 24 * 60 * 60 * 1000;
const TRINTA_MIN = 30 * 60 * 1000;
const MAX_ANEXOS = 4; // fotos/PDFs lidos por resposta (os mais recentes)
const MSG_SO_TEXTO = 'Recebi o seu arquivo, mas por aqui eu consigo ler só texto. Consegue me escrever em poucas palavras?';
// v77 (Gabriel, 07/12): a simulação vai ESCRITA na conversa (valores em reais), sem PDF. Depois dela, o convite no lugar da pergunta do CNO/CND.
const ORIENTACAO_DEPOIS_DA_ECONOMIA =
  `A simulação JÁ foi mandada escrita na conversa, com os valores em reais e a porcentagem (está no histórico). NÃO repita nenhum número, NÃO fale de PDF nem de arquivo. Escreva SÓ esta mensagem, exatamente assim: "${CONVITE_RESULTADO}". NÃO pergunte agora sobre CNO, CND ou outro dado da obra (isso fica para depois, na conversa). Sem dizer que é estimativa nem que o Gabriel vai confirmar ou analisar. NÃO fale de honorário ainda.`;

export const MARCA_AUDIO = '[áudio transcrito] '; // a Lia sabe que veio de um áudio (a transcrição pode trocar alguma palavra)
const ehMarcaDeMidia = (t) => /^\[o lead enviou [^\]]+\]$/.test(String(t || '').trim());
const MARCA_ESPERA = 'ESPERA_GABRIEL: '; // guardada em observacao: a conversa segue 'ativa', mas já foi passada ao Gabriel

// Mensagens automáticas do WhatsApp Business (saudação e ausência) saem do mesmo número do Gabriel,
// mas não são ele digitando. Dá para acrescentar outras no .env: MENSAGENS_AUTOMATICAS=trecho1|trecho2
const AUTOMATICAS_PADRAO = [/obrigad[oa] pelo (seu )?contato/i, /responderei assim que poss[ií]vel/i, /no momento n[aã]o (estou|estamos) dispon[ií]ve/i];
export function ehMensagemAutomaticaDoWhatsApp(texto, config = {}) {
  const t = String(texto || '');
  if (!t.trim()) return false;
  const extras = String(config.mensagensAutomaticas || process.env.MENSAGENS_AUTOMATICAS || '')
    .split('|').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return AUTOMATICAS_PADRAO.some((r) => r.test(t)) || extras.some((x) => t.toLowerCase().includes(x));
}

export function criarBot({ store, wa, cerebro, site, notificar, config, log = console, dormirFn = dormir, parado = () => false }) {
  const timers = new Map(); // conversaId -> timeout do "espera o lead terminar de escrever"
  const emAndamento = new Set(); // conversas sendo respondidas agora
  const vistos = new Set(); // leads já tratados nesta execução
  const ebooksVistos = new Set(); // downloads do e-book já registrados nesta execução
  const falhasLead = new Map();
  const falhasEbook = new Map();
  const abrindoPorSite = new Map(); // telefone -> promessa (evita abrir duas conversas quando a pessoa manda duas mensagens seguidas)
  const falhasResposta = new Map();
  const simulacoesFeitas = new Map(); // conversaId -> quantas simulações o bot já mandou (trava contra repetição)
  const avisosEspera = new Map(); // conversaId -> quando avisamos que o lead está esperando
  const anexosPendentes = new Map(); // conversaId -> fotos/PDFs que o lead mandou e a Lia ainda não leu (só em memória)
  const avisosMidia = new Map(); // conversaId -> último aviso de mídia que o bot não lê (no máximo 1 a cada 30 min)
  const avisosDocumento = new Map(); // conversaId -> quando o lead mandou documento pela última vez (aviso + card)
  const cardsFeitos = new Set(); // 'card:agendamento:status'
  const followupsFeitos = new Set(); // 'conversa:nível:última mensagem' já enviados nesta execução (trava extra contra repetição)
  const lembretesFeitos = new Set(); // 'lembrete:agendamento:tipo'
  let inicioDoBot = null;
  let avisouTeto = false;

  async function abaixoDoTeto() {
    const desde = new Date(Date.now() - VINTE_E_QUATRO_H).toISOString();
    const enviadas = await store.contarMensagensBot(desde);
    const ok = enviadas < config.tetoMensagens24h;
    if (ok) avisouTeto = false;
    return ok;
  }

  async function avisarTeto() {
    if (avisouTeto) return;
    avisouTeto = true;
    log.warn('[bot] teto de mensagens em 24h atingido; pausando envios.');
    await notificar.enviar(
      'Bot WhatsApp: teto de mensagens atingido',
      `<p>O bot chegou ao teto de ${config.tetoMensagens24h} mensagens em 24 horas e pausou os envios. Isso é uma trava de segurança. Se for normal para o seu volume, aumente TETO_MENSAGENS_24H no arquivo .env.</p>`
    );
  }

  async function enviar(conversa, texto) {
    const waId = await wa.enviarTexto(conversa.jid, texto);
    await store.addMensagem({ conversa_id: conversa.id, direcao: 'bot', texto, wa_id: waId });
  }

  /**
   * Manda o PDF da simulação no WhatsApp (pedido do Gabriel, 25/11: vai junto com os números, no momento em que a Lia
   * mostra a simulação). Nunca derruba a conversa: se falhar, só registra no log.
   */
  async function enviarPdfSimulacao(conversa, { nome, dados, r }) {
    if (typeof wa.enviarDocumento !== 'function') return false;
    try {
      const pdf = await gerarPdfSimulacao({ nome, dados, r });
      const waId = await wa.enviarDocumento(conversa.jid, pdf, { nomeArquivo: nomeArquivoPdf(nome) });
      await store.addMensagem({ conversa_id: conversa.id, direcao: 'bot', texto: MARCA_PDF, wa_id: waId });
      log.info(`[bot] PDF da simulação enviado a ${conversa.telefone}.`);
      return true;
    } catch (e) {
      log.warn(`[bot] não consegui enviar o PDF da simulação: ${e.message}`);
      return false;
    }
  }

  /**
   * v77: mostra a simulação ESCRITA na conversa (valores em reais e %), sem PDF (Gabriel, 07/12). Sem economia, vai o texto
   * completo da simulação. Devolve true se mandou. Nunca derruba a conversa.
   */
  async function mostrarSimulacao(conversa, { nome, dados, r }) {
    try {
      // Obra de antes de 2021 não tem economia pelo Fator de Ajuste: vai o texto completo (só o INSS e as frentes de redução).
      const msgs = r?.regime === 'gfip_anterior_2021' ? [] : mensagensDaEconomia({ nome, r });
      const lista = msgs.length ? msgs : dados ? [montarMensagemSimulacao(dados, r, { nome })] : [];
      if (!lista.length) return false;
      for (const texto of lista) await enviar(conversa, texto);
      log.info(`[bot] simulação mandada na conversa para ${conversa.telefone} (sem PDF).`);
      return true;
    } catch (e) {
      log.warn(`[bot] não consegui mandar a simulação na conversa: ${e.message}`);
      return false;
    }
  }

  /**
   * Depois do PDF: a economia em % em mensagens curtas e separadas (pedido do Gabriel, 27/11). Devolve quantas foram.
   * Nunca derruba a conversa.
   */
  async function enviarMensagensDaEconomia(conversa, { nome, r }) {
    let n = 0;
    try {
      for (const texto of mensagensDaEconomia({ nome, r })) {
        await enviar(conversa, texto);
        n++;
      }
    } catch (e) {
      log.warn(`[bot] não consegui mandar as mensagens da economia: ${e.message}`);
    }
    return n;
  }

  /** Modo de teste: só fala com os números da lista (mesma regra da abertura). */
  function foraDaListaTeste(telefone) {
    return config.listaTeste.length > 0 && !config.listaTeste.some((n) => String(telefone).endsWith(n) || n.endsWith(String(telefone)));
  }

  /**
   * Lead de valor alto (honorário acima de R$ 1.300): avisa o Gabriel por e-mail, uma vez por tipo de aviso,
   * para ele entrar pessoalmente (áudio de 1 minuto ou ligação) enquanto o lead está quente.
   */
  async function avisarLeadGrande(conversa, lead, tipoAviso, historico = []) {
    try {
      if (!lead || lead.responsavel === 'PJ') return;
      const eco = Number(lead.economia_estimada);
      if (!Number.isFinite(eco) || !leadValorAlto(lead, config)) return; // mesma régua do "valor alto": honorário acima de R$ 1.300
      const chave = `grande:${conversa.id}:${tipoAviso}`;
      if (await store.lerEstado(chave)) return;
      await store.gravarEstado(chave, new Date().toISOString());
      const h = calcularHonorario(lead);
      const honor = h.economiaConhecida ? ` (honorário em torno de ${formatarReaisInteiros(h.valor)})` : '';
      const motivo =
        tipoAviso === 'resposta'
          ? `Lead de valor alto acabou de responder: economia estimada de ${formatarReaisInteiros(eco)}${honor}. Vale mandar um áudio seu de 1 minuto ou ligar enquanto ele está quente.`
          : `Lead de valor alto ficou sem responder: economia estimada de ${formatarReaisInteiros(eco)}${honor}. Vale um áudio seu de 1 minuto ou uma ligação para retomar.`;
      await notificar.avisar({ tipo: tipoAviso === 'resposta' ? 'Lead grande respondeu' : 'Lead grande sem resposta', lead, telefone: conversa.telefone, motivo, historico });
    } catch (e) {
      log.warn(`[bot] não consegui avisar sobre lead grande: ${e.message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // 1) Leads novos
  // ---------------------------------------------------------------------------
  async function abrirConversa(lead) {
    const idadeMs = Date.now() - Date.parse(lead.created_at);
    if (idadeMs > config.maxIdadeLeadHoras * 3600 * 1000) return;
    if (await store.conversaPorLead(lead.id)) return;

    const telefone = normalizarTelefoneBR(lead.whatsapp);
    if (!telefone) {
      await store.criarConversa({ lead_id: lead.id, telefone: String(lead.whatsapp ?? ''), jid: null, estado: 'encerrada', observacao: 'telefone inválido' });
      await notificar.avisar({ tipo: 'Bot não conseguiu contatar', lead, telefone: null, motivo: 'O telefone informado não parece válido.' });
      return;
    }

    if (config.listaTeste.length && !config.listaTeste.some((n) => telefone.endsWith(n) || n.endsWith(telefone))) {
      return; // modo de teste: só fala com a lista
    }

    if (!(await abaixoDoTeto())) {
      await avisarTeto();
      vistos.delete(lead.id); // tenta de novo mais tarde
      return;
    }

    const jid = await wa.resolverJid(telefone);
    if (!jid) {
      await store.criarConversa({ lead_id: lead.id, telefone, jid: null, estado: 'encerrada', observacao: 'número não está no WhatsApp' });
      await store.atualizarLead(lead.id, { nota: 'Número informado não tem WhatsApp.' });
      await notificar.avisar({ tipo: 'Bot não conseguiu contatar', lead, telefone, motivo: 'Esse número não está no WhatsApp. Tente outro meio de contato.' });
      return;
    }

    const digitosJid = jid.split('@')[0].split(':')[0];

    // Mesmo telefone que já tem conversa (a pessoa preencheu a calculadora de novo)? Não abre outra: seria falar duas vezes com o mesmo
    // lead, e a conversa antiga continuaria mandando acompanhamento mesmo com o Gabriel já conversando.
    const existente = await store.conversaPorTelefone(digitosJid);
    if (existente && ['ativa', 'humano', 'optout'].includes(existente.estado)) {
      const idadeDias = (Date.now() - Date.parse(existente.criado_em)) / 86400000;
      if (existente.estado === 'optout' || !(idadeDias > 60)) {
        const leadAntigo = existente.estado === 'ativa' ? await store.leadPorId(existente.lead_id) : null;

        // Quem veio pelo botão de WhatsApp (ou pelo e-book) e agora preencheu a simulação: a MESMA conversa continua, ligada ao lead
        // da calculadora (com os números dele). O card provisório some do quadro e a pessoa recebe um aviso curto.
        if (leadAntigo && ehLeadExterno(leadAntigo) && !ehLeadExterno(lead)) {
          const origem = origemDoLead(leadAntigo);
          await store.religarConversa(existente.id, lead.id);
          await store.apagarLead(leadAntigo.id);
          await store.atualizarLead(lead.id, {
            status: ['novo', 'contatado'].includes(leadAntigo.status) ? 'contatado' : leadAntigo.status,
            nota: `Já conversava com o bot pelo WhatsApp (origem: ${rotuloDaOrigem(origem)}) antes de preencher a simulação.`,
          });
          try {
            await enviar({ ...existente, lead_id: lead.id }, 'Recebi aqui os dados da sua obra que você preencheu no site, obrigada! Com eles consigo te orientar com mais precisão.');
          } catch (e) {
            log.warn(`[bot] não consegui avisar que recebi a simulação: ${e.message}`);
          }
          log.info(`[bot] lead ${lead.id} juntado à conversa que já existia (${origem}).`);
          return;
        }

        // Contato do e-book que já está falando com o bot por outro caminho: o card provisório é só ruído, some do quadro.
        if (ehLeadExterno(lead)) {
          await store.apagarLead(lead.id);
          try {
            await store.atualizarLead(existente.lead_id, { nota: 'Também baixou o e-book "Como reduzir o INSS da sua obra".' });
          } catch (e) {
            log.warn(`[bot] não consegui anotar o e-book no lead: ${e.message}`);
          }
          log.info(`[bot] contato do e-book ${lead.id} já tem conversa (${existente.estado}): não abri outra.`);
          return;
        }

        // O "telefone" da linha de controle leva um prefixo para ela NUNCA ser achada como a conversa deste número.
        await store.criarConversa({ lead_id: lead.id, telefone: `duplicado:${digitosJid}`, jid, estado: 'encerrada', observacao: `duplicado: este telefone já tem conversa (${existente.estado})` });
        await store.atualizarLead(lead.id, { nota: 'Telefone repetido: este número já tem conversa com o bot, então ele não abriu outra.' });
        log.info(`[bot] lead ${lead.id} repetido (telefone já tem conversa ${existente.estado}): não abri outra.`);
        return;
      }
    }

    const conversa = await store.criarConversa({ lead_id: lead.id, telefone: digitosJid, jid });
    if (!conversa) return; // já criada por outra execução

    const abertura = montarAbertura(lead, config.assistenteNome, config);
    const v = validarSaida(abertura.texto, lead);
    if (!v.ok) {
      await store.setEstado(conversa.id, 'encerrada', `abertura bloqueada: ${v.motivo}`);
      await notificar.avisar({ tipo: 'Bot não enviou a abertura', lead, telefone: digitosJid, motivo: `A mensagem inicial foi bloqueada (${v.motivo}). Chame o lead manualmente.` });
      return;
    }

    await dormirFn(aleatorio(config.aberturaMinMs, config.aberturaMaxMs));
    if (parado()) {
      await store.setEstado(conversa.id, 'encerrada', 'bot parado antes do envio');
      await notificar.avisar({ tipo: 'Bot parado: lead sem contato', lead, telefone: digitosJid, motivo: 'O bot foi parado antes de enviar a abertura. Chame o lead manualmente.' });
      return;
    }

    try {
      await enviar(conversa, abertura.texto);
    } catch (e) {
      await store.setEstado(conversa.id, 'encerrada', `falha ao enviar: ${e.message}`);
      await notificar.avisar({ tipo: 'Bot falhou ao enviar', lead, telefone: digitosJid, motivo: `Não consegui enviar a abertura (${e.message}). Chame o lead manualmente.` });
      return;
    }
    await store.atualizarLead(lead.id, { status: 'contatado', nota: `Abertura enviada pelo bot (${abertura.variante}).` });
    log.info(`[bot] abertura enviada para ${lead.nome || lead.id} (${abertura.variante})`);
    await mandarSimulacaoNaAbertura(conversa, lead);
  }

  /**
   * Lead da calculadora com economia: logo depois da abertura vai o PDF, a economia em % e a pergunta da obra, SEM pedir
   * para a pessoa confirmar os dados (pedido do Gabriel, 29/11: ela já mandou os dados, confirmar de novo é esquisito).
   * Se o PDF falhar, não manda mais nada: a Lia manda pelo caminho normal quando a pessoa responder.
   */
  async function mandarSimulacaoNaAbertura(conversa, lead) {
    if (config.pdfNaAbertura !== true || ehLeadExterno(lead) || !precisaExplicarNumeros(lead)) return;
    const sim = simulacaoDoLead(lead);
    if (!sim) return;
    const nome = primeiroNomePessoa(lead.nome) || '';
    const foi = await mostrarSimulacao(conversa, { nome, ...sim });
    if (!foi) return;
    const texto = CONVITE_RESULTADO;
    try {
      if (validarSaida(texto, lead).ok) await enviar(conversa, texto);
      await store.atualizarLead(lead.id, { nota: 'Simulação mandada na conversa logo depois da abertura (sem pedir confirmação dos dados).' });
    } catch (e) {
      log.warn(`[bot] não consegui mandar a pergunta depois do PDF: ${e.message}`);
    }
  }

  /**
   * Leads que o bot abordou há mais de `horas` e nunca responderam vão para a coluna
   * "Sem resposta" do CRM (ficam lá até responderem; a conversa continua ativa).
   */
  async function marcarSemResposta(horas = 24) {
    const ids = await store.leadsSemResposta(horas);
    for (const id of ids) {
      try {
        await store.atualizarLead(id, { status: 'sem_resposta', nota: `Lead não respondeu em ${horas}h.` });
        const conversa = await store.conversaPorLead(id);
        if (conversa) await avisarLeadGrande(conversa, await store.leadPorId(id), 'sumiu', await store.historico(conversa.id));
      } catch (e) {
        log.warn(`[bot] não consegui mover o card para "Sem resposta": ${e.message}`);
      }
    }
    return ids.length;
  }

  // v81: dias combinados com o cliente ("vou pensar" com dia marcado). Um registro só no bot_estado: { conversaId: { data, periodo, criado } }.
  const CHAVE_RETORNOS = 'retornos_combinados';
  async function lerRetornos() {
    try {
      const r = JSON.parse((await store.lerEstado(CHAVE_RETORNOS)) || '{}');
      return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
    } catch {
      return {};
    }
  }
  async function gravarRetornos(r) {
    await store.gravarEstado(CHAVE_RETORNOS, JSON.stringify(r));
  }

  /**
   * v81/v82: manda o retorno no dia combinado com o cliente ("vou pensar" com dia marcado ou "mais pra frente" com o mês, até 12 meses).
   * Percorre só a lista de retornos (a conversa pode ser antiga demais para a régua normal).
   */
  async function processarRetornos({ agora = new Date() } = {}) {
    const retornos = await lerRetornos();
    let mudou = false;
    let enviados = 0;
    for (const [id, retorno] of Object.entries(retornos)) {
      if (parado()) break;
      const situacao = situacaoDoRetorno(retorno, agora);
      if (situacao === 'espera') continue;
      delete retornos[id];
      mudou = true;
      if (!situacao) continue;
      const c = await store.conversaPorId(id);
      if (!c || c.estado !== 'ativa' || (c.observacao || '').startsWith(MARCA_ESPERA) || foraDaListaTeste(c.telefone)) continue;
      const historico = await store.historico(c.id);
      if (historico.some((m) => m.direcao === 'lead' && Date.parse(m.criado_em) > Number(retorno.criado || 0) + 5 * 60 * 1000)) continue; // ela já voltou a falar
      const lead = await store.leadPorId(c.lead_id);
      if (!lead || !COLUNAS_COM_ACOMPANHAMENTO.includes(lead.status || 'novo')) continue;
      if (!(await abaixoDoTeto())) {
        await avisarTeto();
        retornos[id] = retorno; // tenta de novo na próxima volta
        break;
      }
      const combinadoHaDias = Math.floor((agora.getTime() - Number(retorno.criado || agora.getTime())) / 86400000);
      const texto = msgRetornoCombinado({ lead, nomeContato: c.nome_contato || '', combinadoHaDias });
      if (!validarSaida(texto, lead).ok) continue;
      try {
        await enviar(c, texto);
        enviados += 1;
        log.info(`[bot] retorno combinado enviado para ${lead.nome || lead.id}`);
        if ((c.followup_nivel ?? 0) > 0) await store.zerarFollowup(c.id); // a régua recomeça a partir do retorno
      } catch (e) {
        log.warn(`[bot] falha ao enviar o retorno combinado: ${e.message}`);
      }
    }
    if (mudou) {
      try {
        await gravarRetornos(retornos);
      } catch (e) {
        log.warn(`[bot] não consegui guardar os retornos combinados: ${e.message}`);
      }
    }
    return enviados;
  }

  /**
   * Acompanhamento insistente de quem parou de responder. Quando o bot foi o último a falar, manda até 7 mensagens curtas
   * em ~6 semanas (modelos e tempos em acompanhamento.js). Respeita as travas (bot parado, horário 8h–20h, teto, lista de teste)
   * e nunca insiste com quem pediu para parar, com quem já agendou ou com conversa que está com o Gabriel.
   */
  async function processarFollowups({ agora = new Date() } = {}) {
    if (config.followupAtivo === false || parado() || !wa.conectado() || !dentroDaJanelaAutomatica(agora)) return 0;
    let enviados = await processarRetornos({ agora });
    const conversas = await store.conversasParaFollowup();
    const retornos = await lerRetornos();
    let retornosMudaram = false;
    for (const c of conversas) {
      if (enviados >= 5 || parado()) break;
      if ((c.observacao || '').startsWith(MARCA_ESPERA)) continue; // está esperando o Gabriel, não o lead
      if (emAndamento.has(c.id) || timers.has(c.id)) continue;
      if (foraDaListaTeste(c.telefone)) continue;
      // Já teve todos os lembretes e nada mudou desde o último (o Gabriel não assumiu nem devolveu): nem lê o histórico.
      if ((c.followup_nivel ?? 0) >= MAX_FOLLOWUPS && !(Date.parse(c.atualizado_em) > Date.parse(c.ultimo_followup_em))) continue;
      const historico = await store.historico(c.id);
      const ultima = historico[historico.length - 1];
      // v81: dia combinado com o cliente. Enquanto ele não chega, nenhum lembrete da régua normal (quem manda o retorno é processarRetornos).
      const retorno = retornos[c.id];
      if (retorno) {
        const respondeuDepois = historico.some((m) => m.direcao === 'lead' && Date.parse(m.criado_em) > Number(retorno.criado || 0) + 5 * 60 * 1000);
        if (respondeuDepois) {
          delete retornos[c.id];
          retornosMudaram = true;
        } else {
          continue;
        }
      }
      // v61 (Gabriel, 01/12): o Gabriel falou por último, depois do último lembrete (ex.: assumiu e devolveu a conversa)?
      // A Lia retoma o acompanhamento contando a partir da mensagem dele, do primeiro lembrete.
      let nivelAtual = c.followup_nivel ?? 0;
      if (ultima?.direcao === 'humano' && nivelAtual > 0 && !(Date.parse(c.ultimo_followup_em) >= Date.parse(ultima.criado_em))) {
        try {
          await store.zerarFollowup(c.id);
          nivelAtual = 0;
          c.followup_nivel = 0;
        } catch (e) {
          log.warn(`[bot] não consegui recomeçar o acompanhamento: ${e.message}`);
        }
      }
      if (nivelAtual >= MAX_FOLLOWUPS) continue;
      const nivel = proximoFollowup({ nivelAtual, ultimaDirecao: ultima?.direcao, ultimaEm: ultima?.criado_em, agora: agora.getTime() });
      const chaveFollowup = `${c.id}:${nivel}:${ultima?.id}`; // mesma conversa, mesmo nível, mesma última mensagem = já tratado
      if (!nivel || followupsFeitos.has(chaveFollowup)) continue;
      const lead = await store.leadPorId(c.lead_id);
      if (!lead || !COLUNAS_COM_ACOMPANHAMENTO.includes(lead.status || 'novo')) continue; // Agendamento, Fechado e Perdido: não insiste
      // Obra que ainda vai começar: depois de 2 lembretes, o próximo só sai 15 dias antes do início.
      if (segurarAteOInicio({ lead, nivelAtual, agora: agora.getTime() })) continue;
      // Mesmo telefone em outra conversa (lead repetido)? Quem manda é a conversa mais nova: se o Gabriel assumiu ou o lead já respondeu
      // lá, esta aqui (velha, só com mensagens do bot) não pode mandar acompanhamento nenhum. Fecha esta e segue.
      const principal = await store.conversaPorTelefone(c.telefone);
      if (principal && principal.id !== c.id) {
        try {
          await store.setEstado(c.id, 'encerrada', 'duplicada: o mesmo telefone tem uma conversa mais nova');
        } catch (e) {
          log.warn(`[bot] não consegui fechar a conversa duplicada: ${e.message}`);
        }
        continue;
      }
      if (!(await abaixoDoTeto())) {
        await avisarTeto();
        break;
      }
      followupsFeitos.add(chaveFollowup);
      try {
        await store.registrarFollowup(c.id, nivel); // registra ANTES de enviar: se falhar aqui, não envia (evita repetir)
      } catch (e) {
        log.warn(`[bot] não consegui registrar o acompanhamento (rodou o supabase_bot_painel.sql de novo?): ${e.message}`);
        continue;
      }
      const economiaTxt = Number(lead?.economia_estimada) > 0 ? formatarReaisInteiros(lead.economia_estimada) : '';
      const economiaApresentada = Boolean(economiaTxt) && historico.some((m) => m.direcao !== 'lead' && String(m.texto || '').includes(economiaTxt));
      // v81: cliente QUENTE = já viu o honorário (pelo card ou pela conversa). 1º lembrete para fechar, 2º oferece a ligação do Gabriel.
      const quente = ['proposta_enviada', 'decidindo'].includes(lead?.status) || historico.some((m) => m.direcao !== 'lead' && citouHonorarios(m.texto));
      const leadDoLembrete = quente && !['proposta_enviada', 'decidindo'].includes(lead?.status) ? { ...lead, status: 'proposta_enviada' } : lead;
      const pronto = () => montarFollowup({ lead: leadDoLembrete, nivel, respondeuAntes: historico.some((m) => m.direcao === 'lead'), nomeContato: c.nome_contato || '', economiaApresentada });
      let texto;
      if (nivel === MAX_FOLLOWUPS) texto = pronto(); // último: "você desistiu?" com a porta aberta
      else if (NIVEIS_DESISTIU.includes(nivel)) texto = msgDesistiuCurta({ lead, nomeContato: c.nome_contato || '' });
      // v77: 1º lembrete de quem já viu os valores e ainda não viu o preço = economia em reais (mensagem pronta, sem gastar crédito).
      else if (nivel === 1 && economiaApresentada && !quente) texto = pronto();
      else if (quente && (nivel === 1 || nivel === 2 || nivel === 4)) texto = pronto();
      // v82: "vou pensar" sem dia marcado: no dia seguinte, "Conseguiu pensar? Qual ponto mais te deixou em dúvida?".
      else if (nivel === 1 && REGEX_VOU_PENSAR.test([...historico].reverse().find((m) => m.direcao === 'lead')?.texto || '')) texto = msgVouPensar({ lead, nomeContato: c.nome_contato || '' });
      else {
        // v55: a Lia escreve o lembrete a partir da conversa (retoma o ponto em que parou). Se não der, vai o pronto.
        const g = cerebro.gerarAcompanhamento ? await cerebro.gerarAcompanhamento({ lead, historico, nivel, nomeContato: c.nome_contato || '', log }) : null;
        if (g?.parar) {
          try {
            await store.registrarFollowup(c.id, MAX_FOLLOWUPS);
            await store.atualizarLead(lead.id, { nota: `A Lia parou o acompanhamento: ${g.parar}.` });
          } catch (e) {
            log.warn(`[bot] não consegui encerrar o acompanhamento: ${e.message}`);
          }
          log.info(`[bot] acompanhamento encerrado para ${lead.nome || lead.id}: ${g.parar}`);
          continue;
        }
        texto = g?.texto || pronto();
      }
      const v = validarSaida(texto, lead);
      if (!v.ok) {
        log.error(`[bot] acompanhamento bloqueado (${v.motivo})`);
        continue;
      }
      try {
        await enviar(c, texto);
        enviados += 1;
        log.info(`[bot] acompanhamento ${nivel} enviado para ${lead.nome || lead.id}`);
      } catch (e) {
        log.warn(`[bot] falha ao enviar acompanhamento: ${e.message}`);
      }
    }
    if (retornosMudaram) {
      try {
        await gravarRetornos(retornos);
      } catch (e) {
        log.warn(`[bot] não consegui guardar os retornos combinados: ${e.message}`);
      }
    }
    return enviados;
  }

  /**
   * v84 (kit do curso, "nem visualizou"): chamada por verificarBloqueios quando as mensagens estão com um tique só há 24h.
   * Pergunta UMA vez por conversa se aquele é o melhor número. Se ela não chegar também, a v75 põe o card em Perdido depois.
   */
  async function checarNumero(c, lead, { agora = new Date() } = {}) {
    if (parado() || !wa.conectado() || !dentroDaJanelaAutomatica(agora) || foraDaListaTeste(c.telefone)) return false;
    if ((c.observacao || '').startsWith(MARCA_ESPERA) || emAndamento.has(c.id) || timers.has(c.id)) return false;
    let feitos;
    try {
      feitos = new Set(JSON.parse((await store.lerEstado('checagem_numero')) || '[]'));
    } catch {
      feitos = new Set();
    }
    if (feitos.has(c.id)) return false;
    if (!(await abaixoDoTeto())) return false;
    feitos.add(c.id);
    await store.gravarEstado('checagem_numero', JSON.stringify([...feitos].slice(-3000)));
    const texto = msgChecarNumero({ lead, nomeContato: c.nome_contato || '' });
    if (!validarSaida(texto, lead).ok) return false;
    try {
      await enviar(c, texto);
      log.info(`[bot] mensagens sem chegar há 24h: perguntei se é o melhor número (${lead.nome || lead.id}).`);
      return true;
    } catch (e) {
      log.warn(`[bot] falha ao perguntar o número: ${e.message}`);
      return false;
    }
  }

  /**
   * v84 (kit do curso, reativação): card em Perdido há mais de 6 meses (criado há mais de 180 dias e conversa parada há mais de 180 dias)
   * recebe UMA mensagem: "você ainda quer regularizar ou posso arquivar?". Fora: quem pediu para parar, quem bloqueou, sem WhatsApp.
   * Poucas por dia (3) e espalhadas (2h entre uma e outra), das 9h às 18h. Se responder, a conversa segue normal e o card volta para Contatado.
   */
  async function processarReativacoes({ agora = new Date() } = {}) {
    if (config.followupAtivo === false || config.reativacaoAtiva === false || parado() || !wa.conectado() || typeof store.leadsPerdidosAntigos !== 'function') return 0;
    const minutos = horaDeBrasilia(agora);
    if (minutos < 9 * 60 || minutos >= 18 * 60) return 0;
    let estado;
    try {
      estado = JSON.parse((await store.lerEstado('reativacao')) || 'null') || {};
    } catch {
      estado = {};
    }
    const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora);
    const doDia = estado.dia === hoje ? Number(estado.n) || 0 : 0;
    if (doDia >= 3 || agora.getTime() - (Number(estado.ultimo) || 0) < 2 * 3600 * 1000) return 0;
    const feitos = new Set(estado.feitos || []);
    const seisMeses = 180 * 86400000;
    for (const lead of await store.leadsPerdidosAntigos(180)) {
      if (feitos.has(lead.id)) continue;
      if (lead.motivo_perda === 'pediu_para_parar' || /bloque|PARAR|não quer|engano/i.test(lead.notas || '')) {
        feitos.add(lead.id);
        continue;
      }
      const c = await store.conversaPorLead(lead.id);
      if (!c || !c.jid || c.estado === 'optout' || c.estado === 'humano' || /bloque|inválido|não está no WhatsApp|duplicad/i.test(c.observacao || '') || foraDaListaTeste(c.telefone)) {
        feitos.add(lead.id);
        continue;
      }
      const ultima = (await store.historico(c.id, 1))[0];
      if (!ultima || agora.getTime() - Date.parse(ultima.criado_em) < seisMeses) continue;
      if (!(await abaixoDoTeto())) break;
      feitos.add(lead.id);
      const texto = msgReativacao({ lead, nomeContato: c.nome_contato || '' });
      if (!validarSaida(texto, lead).ok) continue;
      await store.gravarEstado('reativacao', JSON.stringify({ dia: hoje, n: doDia + 1, ultimo: agora.getTime(), feitos: [...feitos].slice(-5000) }));
      try {
        await store.setEstado(c.id, 'ativa', `${MARCA_REATIVACAO}${hoje}`);
        await enviar(c, texto);
        await store.atualizarLead(lead.id, { nota: 'A Lia mandou a mensagem de reativação (Perdido há mais de 6 meses).' });
        log.info(`[bot] reativação enviada para ${lead.nome || lead.id}`);
        return 1;
      } catch (e) {
        log.warn(`[bot] falha na reativação: ${e.message}`);
        return 0;
      }
    }
    await store.gravarEstado('reativacao', JSON.stringify({ dia: estado.dia === hoje ? hoje : estado.dia, n: doDia, ultimo: estado.ultimo || 0, feitos: [...feitos].slice(-5000) }));
    return 0;
  }

  /**
   * v81 (curso Máquina de Vendas, Gabriel 09/12): depois que o card vai para Fechado, UMA mensagem pedindo indicação
   * (programa de parceiros). Sai 24h depois de a Lia ver o card em Fechado, no horário das mensagens automáticas.
   * Na primeira vez que roda, os clientes que JÁ estavam em Fechado ficam de fora (não recebem nada).
   */
  /** v92: marca que o CRM grava nas anotações quando o Gabriel toca em "Serviço concluído". */
  const servicoConcluido = (notas) => String(notas || '').includes(MARCA_SERVICO_CONCLUIDO);

  async function processarIndicacoes({ agora = new Date() } = {}) {
    if (config.followupAtivo === false || parado() || !wa.conectado() || typeof store.leadsFechados !== 'function') return 0;
    let estado;
    try {
      estado = JSON.parse((await store.lerEstado('indicacoes')) || 'null');
    } catch {
      estado = null;
    }
    const fechados = await store.leadsFechados();
    if (!estado || typeof estado !== 'object') {
      await store.gravarEstado('indicacoes', JSON.stringify({ desde: agora.getTime(), vistos: {}, feitos: fechados.map((l) => l.id) }));
      return 0;
    }
    const feitos = new Set(estado.feitos || []);
    const vistos = estado.vistos || {};
    let mudou = false;
    let enviados = 0;
    for (const lead of fechados) {
      if (feitos.has(lead.id)) continue;
      // v92 (Gabriel, 11/12, caso Cleverson): Fechado não quer dizer serviço pronto. A indicação só é pedida depois que o
      // Gabriel marca "Serviço concluído" no card do CRM (marca nas anotações) e nunca em conversa que está com ele.
      if (!servicoConcluido(lead.notas)) continue;
      if (!vistos[lead.id]) {
        vistos[lead.id] = agora.getTime();
        mudou = true;
        continue;
      }
      if (agora.getTime() - vistos[lead.id] < 24 * 3600 * 1000 || !dentroDaJanelaAutomatica(agora) || enviados >= 3) continue;
      feitos.add(lead.id); // uma vez só, mesmo se falhar
      delete vistos[lead.id];
      mudou = true;
      const conversa = await store.conversaPorLead(lead.id);
      if (!conversa || conversa.estado !== 'ativa' || foraDaListaTeste(conversa.telefone)) {
        if (conversa?.estado === 'humano') log.info(`[bot] indicação de ${lead.nome || lead.id} não enviada: a conversa está com o Gabriel.`);
        continue;
      }
      const texto = msgIndicacao({ lead, nomeContato: conversa.nome_contato || '' });
      if (!validarSaida(texto, lead).ok) continue;
      try {
        await enviar(conversa, texto);
        enviados += 1;
        await store.atualizarLead(lead.id, { nota: 'A Lia pediu indicação depois do contrato fechado.' });
        log.info(`[bot] pedido de indicação enviado para ${lead.nome || lead.id}`);
      } catch (e) {
        log.warn(`[bot] falha ao pedir indicação: ${e.message}`);
      }
    }
    if (mudou) await store.gravarEstado('indicacoes', JSON.stringify({ desde: estado.desde, vistos, feitos: [...feitos].slice(-2000) }));
    return enviados;
  }

  /**
   * Quadro do CRM x consultoria gratuita: quando a consultoria é marcada, o card vai para "Agendamento"; "Realizado" na aba Agenda
   * leva para "Decidindo"; "Não compareceu" devolve para "Contatado" (e avisa o Gabriel). Cada mudança de situação vale uma só vez,
   * então se o Gabriel arrastar o card à mão depois, o bot não desfaz. Funciona só para quem já tem conversa com o bot.
   */
  async function sincronizarCardsConsultorias() {
    const lista = (await store.agendamentosRecentes()).sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
    let movidos = 0;
    for (const a of lista) {
      if (!['agendado', 'realizado', 'nao_compareceu'].includes(a.status)) continue;
      const chave = `card:${a.id}:${a.status}`;
      if (cardsFeitos.has(chave)) continue;
      const telefone = normalizarTelefoneBR(a.whatsapp);
      if (!telefone) continue;
      const conversa = await store.conversaPorTelefone(telefone);
      if (!conversa) continue;
      if (await store.lerEstado(chave)) {
        cardsFeitos.add(chave);
        continue;
      }
      const lead = await store.leadPorId(conversa.lead_id);
      if (!lead) continue;
      const mov = movimentoDaConsultoria(a.status, lead.status);
      if (mov) {
        await store.atualizarLead(lead.id, { status: mov.status, nota: mov.nota, regredirDe: mov.regredirDe });
        movidos += 1;
        if (mov.avisar) {
          await notificar.avisar({ tipo: 'Lead faltou à consultoria', lead, telefone: conversa.telefone, motivo: 'O lead não compareceu à consultoria gratuita. O card voltou para "Contatado". O bot oferece remarcar.' });
        }
      }
      await store.gravarEstado(chave, new Date().toISOString());
      cardsFeitos.add(chave);
    }
    return movidos;
  }

  /**
   * Mensagens ligadas à consultoria gratuita (tabela agendamentos): lembrete 24h e 1h antes; pós-consultoria quando o Gabriel marca
   * "Realizado" na aba Agenda; oferta de remarcar quando marca "Não compareceu". Só para quem já tem conversa ativa com o bot.
   */
  async function processarConsultorias({ agora = new Date() } = {}) {
    if (config.lembretesAtivo === false || parado() || !wa.conectado() || !dentroDaJanelaAutomatica(agora)) return 0;
    const lista = await store.agendamentosRecentes();
    let enviados = 0;
    for (const a of lista) {
      const call = callManual(a.observacoes);
      const devidos = lembreteDevido({ status: a.status, inicio: a.inicio, fim: a.fim, criadoEm: a.created_at, agora: agora.getTime(), call });
      if (!devidos.length) continue;
      const telefone = normalizarTelefoneBR(a.whatsapp);
      if (!telefone) continue;
      const conversa = await store.conversaPorTelefone(telefone);
      if (!conversa || conversa.estado !== 'ativa' || foraDaListaTeste(conversa.telefone)) continue;
      const lead = await store.leadPorId(conversa.lead_id);
      for (const tipo of devidos) {
        const chave = `lembrete:${a.id}:${tipo}`;
        if (lembretesFeitos.has(chave)) continue;
        lembretesFeitos.add(chave);
        if (await store.lerEstado(chave)) continue;
        if (!(await abaixoDoTeto())) {
          await avisarTeto();
          lembretesFeitos.delete(chave);
          return enviados;
        }
        try {
          await store.gravarEstado(chave, new Date().toISOString()); // registra ANTES de enviar
        } catch (e) {
          log.warn(`[bot] não consegui registrar o lembrete: ${e.message}`);
          continue;
        }
        const texto = montarMensagemConsultoria({ tipo, lead, inicio: a.inicio, nomeContato: conversa.nome_contato || '', agora, call });
        const v = validarSaida(texto, lead || {});
        if (!v.ok) {
          log.error(`[bot] lembrete bloqueado (${v.motivo})`);
          continue;
        }
        try {
          await enviar(conversa, texto);
          enviados += 1;
          log.info(`[bot] mensagem da consultoria (${tipo}) enviada para ${a.nome}`);
        } catch (e) {
          log.warn(`[bot] falha ao enviar mensagem da consultoria: ${e.message}`);
        }
      }
    }
    return enviados;
  }

  /**
   * Parceiro novo (cadastro em /parceiros.html, até 48h): a Lia manda no WhatsApp dele o link exclusivo e a mensagem pronta
   * para os clientes (pedido do Gabriel, 30/11). Uma vez só por parceiro (lista em bot_estado "parceiros_avisados").
   */
  async function processarNovosParceiros() {
    if (parado() || !wa.conectado() || typeof store.parceirosNovos !== 'function') return 0;
    inicioDoBot ??= await store.inicioDoBot();
    const limite = new Date(Date.now() - config.maxIdadeLeadHoras * 3600 * 1000).toISOString();
    const desde = inicioDoBot > limite ? inicioDoBot : limite;
    const novos = await store.parceirosNovos(desde);
    if (!novos.length) return 0;
    let avisados = [];
    try {
      avisados = JSON.parse((await store.lerEstado('parceiros_avisados')) || '[]');
    } catch {
      avisados = [];
    }
    let n = 0;
    for (const p of novos) {
      if (avisados.includes(p.codigo) || vistos.has(`parceiro:${p.codigo}`)) continue;
      vistos.add(`parceiro:${p.codigo}`);
      const telefone = normalizarTelefoneBR(p.whatsapp);
      if (!telefone) continue;
      if (config.listaTeste.length && !config.listaTeste.some((x) => telefone.endsWith(x) || x.endsWith(telefone))) continue;
      if (!(await abaixoDoTeto())) {
        vistos.delete(`parceiro:${p.codigo}`);
        return n;
      }
      const jid = await wa.resolverJid(telefone);
      avisados.push(p.codigo); // marca antes de enviar: nunca repete, mesmo se cair no meio
      await store.gravarEstado('parceiros_avisados', JSON.stringify(avisados.slice(-500)));
      if (!jid) {
        log.warn(`[parceiro] ${p.nome} (${telefone}) não tem WhatsApp: boas-vindas não enviadas.`);
        continue;
      }
      try {
        for (const texto of mensagensDoParceiro({ nome: p.nome, codigo: p.codigo, assistente: config.assistenteNome || 'Lia' })) {
          if (!validarSaida(texto, {}).ok) continue;
          await wa.enviarTexto(jid, texto);
          await dormirFn(aleatorio(1200, 2500));
        }
        n++;
        log.info(`[parceiro] boas-vindas enviadas a ${p.nome} (${telefone}).`);
      } catch (e) {
        log.warn(`[parceiro] falha ao mandar as boas-vindas a ${p.nome}: ${e.message}`);
      }
    }
    return n;
  }

  /**
   * v91 (Supabase passou da cota de banda): o bot procura leads novos a cada 5 s. Antes buscava desde o dia em que a Lia
   * foi instalada e baixava de novo, toda vez, até 25 leads antigos parados em "Novo" (com o detalhamento do cálculo).
   * Lead com mais de MAX_IDADE_LEAD_HORAS nunca recebe abertura (ver abrirConversa), então só busca essa janela.
   */
  function janelaDeLeads() {
    const limite = new Date(Date.now() - (config.maxIdadeLeadHoras + 1) * 3600 * 1000).toISOString();
    return inicioDoBot > limite ? inicioDoBot : limite;
  }

  async function processarNovosLeads() {
    if (parado() || !wa.conectado()) return;
    inicioDoBot ??= await store.inicioDoBot();
    const leads = await store.leadsNovos(janelaDeLeads());
    for (const lead of leads) {
      if (vistos.has(lead.id)) continue;
      vistos.add(lead.id);
      try {
        await abrirConversa(lead);
      } catch (e) {
        const n = (falhasLead.get(lead.id) || 0) + 1;
        falhasLead.set(lead.id, n);
        log.error(`[bot] erro ao abrir conversa do lead ${lead.id} (tentativa ${n}):`, e.message);
        if (n < 3) vistos.delete(lead.id);
        else await notificar.avisar({ tipo: 'Bot com erro', lead, telefone: normalizarTelefoneBR(lead.whatsapp), motivo: `Não consegui abordar este lead (${e.message}). Chame manualmente.` });
      }
    }
  }

  /**
   * Quem baixou o e-book vira um lead no CRM (id `ebook-<n>`), e daí em diante segue o mesmo caminho dos outros leads novos
   * (processarNovosLeads confere o número, cria a conversa e manda a abertura própria do e-book).
   * A chave `ebook:<n>` em bot_estado garante que o mesmo download nunca gere dois cards, mesmo se o bot reiniciar.
   */
  async function processarNovosEbooks() {
    if (parado() || !wa.conectado()) return 0;
    inicioDoBot ??= await store.inicioDoBot();
    const lista = await store.ebooksNovos(janelaDeLeads());
    let criados = 0;
    for (const g of lista) {
      const chave = `ebook:${g.id}`;
      if (ebooksVistos.has(g.id)) continue;
      ebooksVistos.add(g.id);
      try {
        if (await store.lerEstado(chave)) continue;
        await store.gravarEstado(chave, new Date().toISOString());
        const obs = `Baixou o e-book "Como reduzir o INSS da sua obra".${g.email ? ` E-mail: ${g.email}.` : ''}`;
        await store.criarLeadExterno({ id: idLeadEbook(g.id), nome: g.nome, whatsapp: g.whatsapp, observacoes: obs, status: 'novo', created_at: g.created_at });
        criados += 1;
      } catch (e) {
        const n = (falhasEbook.get(g.id) || 0) + 1;
        falhasEbook.set(g.id, n);
        log.error(`[bot] erro ao registrar o download do e-book ${g.id} (tentativa ${n}):`, e.message);
        if (n < 3) ebooksVistos.delete(g.id);
      }
    }
    return criados;
  }

  // ---------------------------------------------------------------------------
  // 2) Mensagens que chegam
  // ---------------------------------------------------------------------------

  /**
   * Primeira mensagem de alguém que ainda não tem conversa. Só reage se vier de um botão do site (mensagem pronta "Olá, Gabriel!
   * Vim pelo seu site e ...", cuja frase diz de qual botão veio): cria o lead no CRM, abre a conversa, manda a boas-vindas própria do botão e avisa o Gabriel por e-mail.
   * Qualquer outro número desconhecido continua sendo ignorado.
   */
  async function abrirPorSite({ telefone, jid, texto, tipo, nome, waId }) {
    if (tipo !== 'texto') return;
    const det = detectarOrigemSite(texto);
    if (!det) {
      log.info(`[bot] mensagem de ${telefone} ignorada: esse número não tem conversa e a mensagem não é a mensagem pronta de um botão do site.`);
      return;
    }
    if (foraDaListaTeste(telefone)) {
      log.warn(`[bot] mensagem do botão do site de ${telefone} ignorada: o bot está em MODO DE TESTE (LISTA_TESTE no arquivo .env) e esse número não está na lista.`);
      return;
    }
    if (det.origem === 'calculadora' && (await juntarComSimulacao({ telefone, jid, det, waId }))) return;
    if (!(await abaixoDoTeto())) {
      await avisarTeto();
      return;
    }

    const nomePessoa = det.nome || limparNomeInformado(nome) || '';
    const lead = await store.criarLeadExterno({
      id: novoIdLeadExterno(det.origem),
      nome: nomePessoa || null,
      whatsapp: telefone,
      observacoes: `Origem: ${rotuloDaOrigem(det.origem)}. Mensagem: ${det.textoLimpo}`.slice(0, 600),
      status: 'contatado',
    });
    if (!lead) return;
    const jidFinal = jid || (await wa.resolverJid(telefone));
    const conversa = await store.criarConversa({ lead_id: lead.id, telefone, jid: jidFinal });
    if (!conversa) return;
    await store.addMensagem({ conversa_id: conversa.id, direcao: 'lead', texto: det.textoLimpo, wa_id: waId });
    await store.atualizarLead(lead.id, { nota: `Chamou pelo WhatsApp do site (${rotuloDaOrigem(det.origem)}).` });

    const pausado = parado();
    await notificar.avisar({
      tipo: 'Novo contato pelo WhatsApp do site',
      lead,
      telefone,
      motivo: `Veio do ${rotuloDaOrigem(det.origem)}.${pausado ? ' O bot está PARADO, então ninguém respondeu: chame a pessoa.' : ' O bot já está conversando.'}`,
      historico: [{ direcao: 'lead', texto: det.textoLimpo }],
    });
    if (pausado) return;

    if (!det.soModelo) {
      // Ela escreveu algo além da mensagem pronta: o assistente responde ao que ela disse (com o roteiro da origem).
      agendarResposta(conversa.id, config.debounceMs);
      return;
    }

    const mensagens = montarBoasVindas({ origem: det.origem, nome: primeiroNomePessoa(det.nome || ''), nomeConfirmado: Boolean(det.nome), assistente: config.assistenteNome });
    await dormirFn(aleatorio(config.aberturaMinMs, config.aberturaMaxMs));
    for (const m of mensagens) {
      const v = validarSaida(m, lead);
      if (!v.ok) {
        await notificar.avisar({ tipo: 'Bot não enviou a boas-vindas', lead, telefone, motivo: `A mensagem foi bloqueada (${v.motivo}). Responda a pessoa manualmente.` });
        return;
      }
      try {
        await enviar(conversa, m);
      } catch (e) {
        await store.setEstado(conversa.id, 'encerrada', `falha ao enviar: ${e.message}`);
        await notificar.avisar({ tipo: 'Bot falhou ao enviar', lead, telefone, motivo: `Não consegui enviar a boas-vindas (${e.message}). Responda a pessoa manualmente.` });
        return;
      }
      if (m !== mensagens[mensagens.length - 1]) await dormirFn(aleatorio(1200, 2500));
    }
    log.info(`[bot] boas-vindas enviadas a ${telefone} (origem: ${det.origem})`);
  }

  /**
   * Mensagem da tela final da simulação ("Acabei de enviar os dados da minha obra pelo site...") de um número sem conversa.
   * Procura o card da simulação dessa pessoa (pelo telefone; se ela digitou outro número na calculadora, pelo nome completo):
   *  - card sem conversa: abre a conversa normal da calculadora agora (abertura + simulação), no número de onde ela chamou;
   *  - card com conversa presa a outro número (ou encerrada): a conversa passa para este número e a Lia responde.
   * Devolve false quando não acha o card: aí ela é atendida como contato do site (a Lia usa os dados que vieram na mensagem).
   */
  async function juntarComSimulacao({ telefone, jid, det, waId }) {
    const desde = new Date(Date.now() - config.maxIdadeLeadHoras * 3600 * 1000).toISOString();
    const recentes = ((await store.leadsRecentes?.(desde)) || []).filter((l) => !ehLeadExterno(l));
    const fim = telefone.slice(-8);
    const normNome = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const porTelefone = recentes.find((l) => soDigitos(l.whatsapp).slice(-8) === fim);
    const porNome = !porTelefone && det.nome && normNome(det.nome).includes(' ') ? recentes.find((l) => normNome(l.nome) === normNome(det.nome)) : null;
    const lead = porTelefone || porNome;
    if (!lead) {
      log.warn(`[bot] mensagem da tela final da simulação de ${telefone} sem card da simulação: atendendo como contato do site.`);
      return false;
    }
    if (porNome) {
      await store.trocarWhatsappDoLead(lead.id, telefone);
      await store.atualizarLead(lead.id, { nota: `Na simulação o WhatsApp foi digitado como ${lead.whatsapp}, mas ela chamou do ${telefone}. O card passou a usar o ${telefone}.` });
      lead.whatsapp = telefone;
    }

    const conversa = await store.conversaPorLead(lead.id);
    if (!conversa) {
      if (parado()) {
        log.info(`[bot] ${telefone} mandou a mensagem da simulação com o bot parado: a abertura sai quando ele voltar.`);
        return true;
      }
      vistos.add(lead.id);
      await abrirConversa(lead);
      const aberta = await store.conversaPorLead(lead.id);
      if (aberta) await store.addMensagem({ conversa_id: aberta.id, direcao: 'lead', texto: det.textoLimpo, wa_id: waId });
      log.info(`[bot] ${telefone} mandou a mensagem da simulação antes da abertura: conversa da calculadora aberta na hora.`);
      return true;
    }

    const jidFinal = jid || (await wa.resolverJid(telefone));
    // Encerrada (ex.: o número digitado não tinha WhatsApp) volta a ficar ativa; com o Gabriel ou "pediu para parar" continua como está.
    const novoEstado = conversa.estado === 'encerrada' ? 'ativa' : conversa.estado;
    await store.reabrirConversaNoTelefone(conversa.id, telefone, jidFinal, novoEstado);
    await store.addMensagem({ conversa_id: conversa.id, direcao: 'lead', texto: det.textoLimpo, wa_id: waId });
    await notificar.avisar({
      tipo: 'Cliente chamou de outro número',
      lead,
      telefone,
      motivo: `A conversa dessa simulação estava no número ${conversa.telefone} (${conversa.estado}). Ela chamou do ${telefone} e a conversa passou para esse número.`,
      historico: [{ direcao: 'lead', texto: det.textoLimpo }],
    });
    if (novoEstado === 'ativa' && !String(conversa.observacao || '').startsWith(MARCA_ESPERA) && !parado()) agendarResposta(conversa.id, config.debounceMs);
    return true;
  }

  async function aoReceber({ telefone, texto, tipo = 'texto', waId = null, jid = null, nome = null, anexo = null, audio = false }) {
    let conversa = await store.conversaPorTelefone(telefone);
    // Conversa antiga já encerrada (ex.: teste anterior) e a pessoa voltou pelo botão do site: abre uma conversa nova.
    if (conversa && conversa.estado === 'encerrada' && tipo === 'texto' && detectarOrigemSite(texto)) conversa = null;
    if (!conversa) {
      // Só reage a quem veio de um botão do site; qualquer outro número desconhecido é ignorado (o bot nunca puxa assunto sozinho).
      if (abrindoPorSite.has(telefone)) {
        await abrindoPorSite.get(telefone);
        return aoReceber({ telefone, texto, tipo, waId, jid, nome, audio });
      }
      const tarefa = abrirPorSite({ telefone, jid, texto, tipo, nome, waId })
        .catch((e) => log.error(`[bot] erro ao abrir conversa pelo botão do site (${telefone}):`, e.message))
        .finally(() => abrindoPorSite.delete(telefone));
      abrindoPorSite.set(telefone, tarefa);
      await tarefa;
      return;
    }

    const rotuloAnexo = anexo ? (anexo.tipo === 'pdf' ? 'PDF' : 'imagem') : null;
    const conteudo = texto && texto.trim()
      ? `${audio ? MARCA_AUDIO : ''}${texto.trim()}${rotuloAnexo ? ` [com ${rotuloAnexo}]` : ''}`
      : `[o lead enviou ${rotuloAnexo || tipo}]`;
    await store.addMensagem({ conversa_id: conversa.id, direcao: 'lead', texto: conteudo, wa_id: waId });
    if (ehDocumentoDoLead(tipo) || anexo) await tratarDocumentoDoLead(conversa, rotuloAnexo || tipo);
    if (anexo && conversa.estado === 'ativa' && !String(conversa.observacao || '').startsWith(MARCA_ESPERA)) {
      const lista = anexosPendentes.get(conversa.id) || [];
      lista.push({ ...anexo, texto: conteudo });
      anexosPendentes.set(conversa.id, lista.slice(-MAX_ANEXOS));
    }
    // Conversa com o Gabriel (ele assumiu ou o bot passou para ele): o bot fica calado e só avisa o Gabriel.
    if (conversa.estado === 'humano' || String(conversa.observacao || '').startsWith(MARCA_ESPERA)) {
      cancelarTimer(conversa.id);
      anexosPendentes.delete(conversa.id);
      log.info(`[bot] mensagem de ${telefone} não respondida: a conversa está com o Gabriel (${conversa.observacao || conversa.estado}).`);
      await avisarLeadEsperando(conversa, conteudo);
      return;
    }
    if (conversa.estado !== 'ativa') {
      log.info(`[bot] mensagem de ${telefone} guardada, mas não respondida: a conversa está "${conversa.estado}".`);
      return;
    }

    const lead = await store.leadPorId(conversa.lead_id);
    const historico = await store.historico(conversa.id);

    // v84: respondeu à mensagem de reativação (estava em Perdido): o card volta para Contatado e o Gabriel fica sabendo.
    if (lead?.status === 'perdido' && String(conversa.observacao || '').startsWith(MARCA_REATIVACAO) && !(tipo === 'texto' && pediuParar(audio ? texto : conteudo))) {
      try {
        await store.setEstado(conversa.id, 'ativa', null);
        await store.atualizarLead(conversa.lead_id, { status: 'contatado', regredirDe: 'perdido', nota: 'Respondeu à mensagem de reativação: card voltou para Contatado.' });
        lead.status = 'contatado';
        await notificar.avisar({ tipo: 'Cliente antigo respondeu', lead, telefone: conversa.telefone, motivo: `Estava em Perdido e respondeu à mensagem de reativação: "${String(conteudo || '').slice(0, 200)}". A Lia continua a conversa.` });
      } catch (e) {
        log.warn(`[bot] não consegui reabrir o card reativado: ${e.message}`);
      }
    }

    // O lead respondeu: se o card estava em "Sem resposta", volta para "Contatado".
    if (lead?.status === 'sem_resposta') {
      try {
        await store.atualizarLead(conversa.lead_id, { status: 'contatado' });
      } catch (e) {
        log.warn(`[bot] não consegui tirar o card de "Sem resposta": ${e.message}`);
      }
    }

    // O lead respondeu: a contagem dos acompanhamentos (24h / 3 dias / 7 dias) recomeça do zero.
    if ((conversa.followup_nivel ?? 0) > 0) {
      try {
        await store.zerarFollowup(conversa.id);
      } catch (e) {
        log.warn(`[bot] não consegui zerar o acompanhamento: ${e.message}`);
      }
    }

    if (tipo === 'texto' && pediuParar(audio ? texto : conteudo)) {
      cancelarTimer(conversa.id);
      await enviar(conversa, 'Tudo bem, não te envio mais mensagens. Obrigado pelo seu tempo!');
      await store.setEstado(conversa.id, 'optout', 'pediu para parar');
      await store.atualizarLead(conversa.lead_id, { status: 'perdido', nota: 'Pediu para não receber mais mensagens.', motivoPerda: 'pediu_para_parar', recusa: true });
      return;
    }

    await avisarLeadGrande(conversa, lead, 'resposta', historico);

    if (tipo !== 'texto' && !(texto && texto.trim()) && !anexo) {
      const ultimo = avisosMidia.get(conversa.id) || 0;
      if (Date.now() - ultimo >= TRINTA_MIN) {
        avisosMidia.set(conversa.id, Date.now());
        await notificar.avisar({ tipo: 'Lead enviou mídia', lead, telefone: conversa.telefone, motivo: `O lead enviou ${tipo}, que o bot não lê. Vale olhar no seu WhatsApp.`, historico });
      }
    }
    // Arquivos também esperam o lead terminar (um álbum de fotos vira UMA resposta só, nunca uma por foto).

    agendarResposta(conversa.id, config.debounceMs);
  }

  /**
   * O lead mandou documento ou foto: é sinal de interesse real. O card avança para "Decidindo" (só avança, nunca volta),
   * entra uma nota e o Gabriel recebe um e-mail (no máximo um a cada 30 minutos por conversa, mesmo se mandar vários arquivos).
   */
  async function tratarDocumentoDoLead(conversa, tipo) {
    const ultimo = avisosDocumento.get(conversa.id) || 0;
    if (Date.now() - ultimo < TRINTA_MIN) return;
    avisosDocumento.set(conversa.id, Date.now());
    try {
      const lead = await store.leadPorId(conversa.lead_id);
      await store.atualizarLead(conversa.lead_id, { status: 'decidindo', nota: `Lead enviou ${tipo} pelo WhatsApp.` });
      await notificar.avisar({
        tipo: 'Lead enviou documento',
        lead,
        telefone: conversa.telefone,
        motivo: `O lead enviou ${tipo} pelo WhatsApp. O card foi para "Decidindo". A Lia lê fotos e PDFs, mas vale conferir no seu WhatsApp.`,
        historico: await store.historico(conversa.id),
      });
    } catch (e) {
      log.warn(`[bot] não consegui tratar o documento do lead: ${e.message}`);
    }
  }

  // Conversa passada para o Gabriel que ele ainda não respondeu: o lead escreveu de novo e está esperando.
  // Avisa por e-mail, no máximo uma vez a cada 30 minutos por conversa.
  async function avisarLeadEsperando(conversa, conteudo) {
    const hist = await store.historico(conversa.id);
    if (hist.some((m) => m.direcao === 'humano')) return; // o Gabriel já está conversando
    const ultimo = avisosEspera.get(conversa.id) || 0;
    if (Date.now() - ultimo < TRINTA_MIN) return;
    avisosEspera.set(conversa.id, Date.now());
    const lead = await store.leadPorId(conversa.lead_id);
    await notificar.avisar({
      tipo: 'Lead esperando resposta',
      lead,
      telefone: conversa.telefone,
      motivo: `O lead escreveu de novo depois que a conversa foi passada para você e o bot não responde mais. Última mensagem: "${String(conteudo).slice(0, 300)}"`,
      historico: hist,
    });
  }

  async function aoHumano({ telefone, texto, waId = null }) {
    const conversa = await store.conversaPorTelefone(telefone);
    if (!conversa) return;
    // Mensagem automática do WhatsApp Business (saudação/ausência): não foi o Gabriel digitando, o bot continua.
    if (ehMensagemAutomaticaDoWhatsApp(texto, config)) {
      log.info(`[bot] mensagem automática do WhatsApp Business para ${telefone} ignorada (o bot continua atendendo).`);
      return;
    }
    cancelarTimer(conversa.id);
    await store.addMensagem({ conversa_id: conversa.id, direcao: 'humano', texto: texto || '[mensagem sem texto]', wa_id: waId });
    if (conversa.estado === 'ativa') {
      await store.setEstado(conversa.id, 'humano', 'Gabriel respondeu pelo WhatsApp');
      log.info(`[bot] Gabriel respondeu pelo WhatsApp a ${telefone}; o bot se calou nessa conversa.`);
    }
    // O quadro também acompanha o que o Gabriel fala: se ele apresentou os honorários, o card vai para "Proposta enviada".
    if (citouHonorarios(texto)) {
      try {
        const lead = await store.leadPorId(conversa.lead_id);
        if (lead && podeMover(lead.status, 'proposta_enviada')) {
          await store.atualizarLead(conversa.lead_id, { status: 'proposta_enviada', nota: 'Gabriel apresentou os honorários pelo WhatsApp.' });
        }
      } catch (e) {
        log.warn(`[bot] não consegui mover o card após a mensagem do Gabriel: ${e.message}`);
      }
    }
  }

  function cancelarTimer(conversaId) {
    const t = timers.get(conversaId);
    if (t) clearTimeout(t);
    timers.delete(conversaId);
  }

  function agendarResposta(conversaId, ms) {
    cancelarTimer(conversaId);
    timers.set(
      conversaId,
      setTimeout(() => {
        timers.delete(conversaId);
        responder(conversaId).catch((e) => log.error('[bot] erro em responder:', e.message));
      }, ms)
    );
  }

  // ---------------------------------------------------------------------------
  // 3) Resposta do assistente
  // ---------------------------------------------------------------------------
  function montarFerramentas(conversa, lead) {
    let nomeAtual = conversa.nome_contato || '';
    return {
      ver_horarios: () => site.verHorarios(),
      agendar_consultoria: async ({ inicio, email }) => {
        const r = await site.agendar({
          nome: nomeAtual || lead.nome,
          email,
          whatsapp: lead.whatsapp,
          inicio,
          observacoes: 'Agendado pela assistente de WhatsApp.',
        });
        if (r.ok) {
          try {
            // Card vai para a coluna "Agendamento" do CRM.
            await store.atualizarLead(lead.id, { status: 'agendado', nota: `Consultoria agendada pelo bot para ${r.confirmado_para}.` });
          } catch (e) {
            log.warn(`[bot] agendou, mas não consegui mover o card para "Agendamento" (rodou o supabase_bot_painel.sql de novo?): ${e.message}`);
          }
          try {
            await store.marcarAgendou(conversa.id);
          } catch (e) {
            log.warn(`[bot] não consegui marcar o agendamento no painel: ${e.message}`);
          }
        }
        return r;
      },
      passar_para_gabriel: async () => ({ ok: true }),
      encerrar_conversa: async () => ({ ok: true }),
      registrar_nome: async ({ nome }) => {
        const limpo = limparNomeInformado(nome);
        if (!limpo) return { ok: false, erro: 'isso não parece um nome; pergunte de novo' };
        nomeAtual = limpo;
        try {
          await store.salvarNomeContato(conversa.id, limpo);
        } catch (e) {
          log.warn(`[bot] não consegui guardar o nome (rodou o supabase_bot_painel.sql de novo?): ${e.message}`);
        }
        await store.atualizarLead(lead.id, { nota: `Nome informado no WhatsApp: ${limpo}` });
        return { ok: true, nome: limpo };
      },
      // v81: "vou pensar" com dia marcado. O lembrete sai nesse dia, no lugar da régua normal (processarFollowups).
      combinar_retorno: async ({ data, periodo }) => {
        const dia = String(data || '').slice(0, 10);
        const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
        const limite = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + 366 * 86400000));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia < hoje || dia > limite) return { ok: false, erro: `data inválida: use AAAA-MM-DD entre ${hoje} e ${limite}` };
        const retornos = await lerRetornos();
        retornos[conversa.id] = { data: dia, periodo: periodo || 'qualquer', criado: Date.now() };
        await gravarRetornos(retornos);
        const [a, m, d] = dia.split('-');
        try {
          await store.atualizarLead(lead.id, { nota: `Combinou retorno para ${d}/${m}/${a}${periodo && periodo !== 'qualquer' ? ` (${periodo === 'manha' ? 'manhã' : 'tarde'})` : ''}.` });
        } catch (e) {
          log.warn(`[bot] não consegui anotar o retorno combinado: ${e.message}`);
        }
        return { ok: true, orientacao: 'Guardado. Responda em uma frase curta que vai chamar nesse dia, sem nova pergunta.' };
      },
      registrar_status: async ({ status, nota, motivo_perda: motivoPerda }) => {
        await store.atualizarLead(lead.id, { status, nota, motivoPerda });
        return { ok: true };
      },
      // Lead da calculadora: a Lia mostra a simulação mandando o PDF (os números não vão no texto da conversa).
      enviar_simulacao_pdf: async () => {
        const sim = simulacaoDoLead(lead);
        if (!sim) return { ok: false, erro: 'este lead não tem simulação com valores; siga o roteiro sem números' };
        const historicoAtual = await store.historico(conversa.id);
        if (historicoAtual.some((m) => m.direcao === 'bot' && (m.texto === MARCA_PDF || citouNumerosDoCalculo(m.texto, lead))))
          return { ok: true, ja_enviado: true, orientacao: 'A simulação já foi mostrada antes nesta conversa; não mande de novo. Siga o atendimento.' };
        const nomeSim = nomeAtual || conversa.nome_contato || primeiroNomePessoa(lead.nome) || '';
        const foi = await mostrarSimulacao(conversa, { nome: nomeSim, ...sim });
        if (!foi) return { ok: false, erro: 'não consegui mandar a simulação agora; use passar_para_gabriel com o motivo "falha ao mandar a simulação"' };
        return { ok: true, enviado: true, orientacao: ORIENTACAO_DEPOIS_DA_ECONOMIA };
      },
      // Simulação do INSS feita na conversa (quem chegou pelo botão do site): calcula, ENVIA ao cliente, avisa o Gabriel por e-mail e preenche o card.
      calcular_simulacao: async (args) => {
        // Pedido do Gabriel (02/12): tipo construtivo e categoria que a pessoa não informou NUNCA viram pergunta: vale alvenaria e obra nova.
        const entrada = normalizarEntrada({ ...args, tipo_obra: args?.tipo_obra || 'alvenaria', categoria: args?.categoria || 'obra_nova' });
        if (!entrada.ok) return { ok: false, erro: entrada.erro, ...(entrada.faltando ? { faltando: entrada.faltando } : {}) };
        const { dados } = entrada;
        const origem = origemDoLead(lead);
        const nomeCliente = nomeAtual || primeiroNomePessoa(lead.nome) || '';

        if (dados.responsavel === 'PJ') {
          await store.salvarDadosObra(lead.id, camposDoLead(dados));
          try {
            await store.atualizarLead(lead.id, { nota: 'Obra em nome de EMPRESA: o Fator de Ajuste não se aplica, então o bot não fez simulação com valores.' });
          } catch (e) {
            log.warn(`[bot] não consegui anotar que é empresa: ${e.message}`);
          }
          return {
            ok: true,
            simulacao: false,
            orientacao:
              'É empresa: o Fator de Ajuste não se aplica e não existe simulação com valores. O tipo já foi registrado no cadastro. Explique em 2 frases as frentes que valem para empresa (use o CONHECIMENTO, "formas de reduzir"), sem citar valores em reais, e faça UMA pergunta objetiva (por exemplo, se na época da obra havia funcionários registrados). Na resposta seguinte: VALOR e o convite para mostrar o investimento; honorário (linha HONORÁRIO) só quando ela perguntar ou aceitar.',
          };
        }

        const feitas = simulacoesFeitas.get(conversa.id) || 0;
        if (feitas >= 3) return { ok: false, erro: 'o limite de simulações desta conversa foi atingido; se ela quiser outra, use passar_para_gabriel' };

        const r = simular(dados);
        await store.salvarDadosObra(lead.id, camposDoLead(dados, r));
        // v77 (Gabriel, 07/12): a simulação vai escrita na conversa, sem PDF.
        const temEconomiaTxt = r.regime !== 'gfip_anterior_2021' && r.economiaEstimada > 0;
        const mostrou = await mostrarSimulacao(conversa, { nome: nomeCliente || primeiroNomePessoa(lead.nome) || '', dados, r });
        if (!mostrou) return { ok: false, erro: 'não consegui mandar a simulação agora; use passar_para_gabriel com o motivo "falha ao mandar a simulação"' };
        const empolgou = temEconomiaTxt;
        simulacoesFeitas.set(conversa.id, feitas + 1);
        log.info(`[bot] simulação enviada a ${conversa.telefone} (${dados.estado}, ${dados.areaPrincipal} m²).`);

        const temEconomia = r.regime !== 'gfip_anterior_2021' && r.economiaEstimada > 0;
        try {
          await store.atualizarLead(lead.id, {
            nota: `Simulação feita pelo bot na conversa: INSS estimado ${formatarReaisInteiros(r.inssEstimado)}${temEconomia ? `, economia estimada ${formatarReaisInteiros(r.economiaEstimada)}` : ' (sem estimativa de economia: caso para análise)'}.`,
          });
        } catch (e) {
          log.warn(`[bot] não consegui anotar a simulação no card: ${e.message}`);
        }
        try {
          const email = montarEmailSimulacao({ nome: nomeCliente || lead.nome, telefone: conversa.telefone, origem: origem ? rotuloDaOrigem(origem) : '', dados, r });
          const enviado = await notificar.enviar(email.assunto, email.html);
          if (enviado === false) log.warn('[bot] a simulação foi enviada ao cliente, mas o e-mail para o Gabriel não saiu (confira RESEND_API_KEY).');
        } catch (e) {
          log.warn(`[bot] não consegui mandar o e-mail da simulação: ${e.message}`);
        }
        return {
          ok: true,
          enviada: true,
          tem_estimativa_de_economia: temEconomia,
          orientacao: empolgou
            ? ORIENTACAO_DEPOIS_DA_ECONOMIA
            : 'A simulação JÁ foi mandada escrita na conversa (só o INSS sem planejamento, sem economia calculada) e por e-mail ao Gabriel. Agora escreva UMA mensagem curta, SEM repetir valores, dizendo que obras assim costumam ter boas frentes de redução (como a decadência, com prova da época da obra), sem dizer que o Gabriel vai analisar ou confirmar, e termine com UMA pergunta objetiva (por exemplo, se ela tem habite-se, alvará ou IPTU da época). Na resposta seguinte: VALOR (como a redução funciona, o que o Gabriel faz, prova) e o convite para mostrar o investimento; honorário só quando ela perguntar ou aceitar.',
        };
      },
    };
  }

  async function responder(conversaId) {
    if (emAndamento.has(conversaId)) {
      agendarResposta(conversaId, 5000);
      return;
    }
    emAndamento.add(conversaId);
    try {
      if (parado()) {
        log.info(`[bot] não respondi a conversa ${conversaId}: a Lia está parada agora (respondo quando ela voltar).`);
        return;
      }
      let conversa = await store.conversaPorId(conversaId);
      if (!conversa || conversa.estado !== 'ativa') return;
      if (!(await abaixoDoTeto())) {
        await avisarTeto();
        return;
      }

      const lead = await store.leadPorId(conversa.lead_id);
      const historico = await store.historico(conversa.id);
      const ultima = historico[historico.length - 1];
      if (!ultima || ultima.direcao !== 'lead') return; // nada novo para responder

      if (String(conversa.observacao || '').startsWith(MARCA_ESPERA)) return; // já passou para o Gabriel: o bot não fala mais nessa conversa
      // Desde a última fala do bot, o lead só mandou arquivos (sem texto): o bot pede texto UMA vez na conversa e depois fica calado.
      const novas = [];
      for (let i = historico.length - 1; i >= 0 && historico[i].direcao === 'lead'; i--) novas.push(historico[i]);
      const anexos = anexosPendentes.get(conversaId) || [];
      if (novas.length && novas.every((m) => ehMarcaDeMidia(m.texto)) && anexos.length === 0) {
        if (!historico.some((m) => m.direcao === 'bot' && m.texto === MSG_SO_TEXTO)) await enviar(conversa, MSG_SO_TEXTO);
        return;
      }

      const emEspera = String(conversa.observacao || '').startsWith(MARCA_ESPERA);
      if (emEspera) return; // já passou para o Gabriel: o bot não fala mais nessa conversa
      const motivoEspera = emEspera ? conversa.observacao.slice(MARCA_ESPERA.length) : '';

      let resultado;
      try {
        resultado = await cerebro.gerarResposta({ lead, historico, ferramentas: montarFerramentas(conversa, lead), log, espera: emEspera ? motivoEspera : null, nomeContato: conversa.nome_contato || '', anexos });
        falhasResposta.delete(conversaId);
        anexosPendentes.delete(conversaId);
        if (resultado.uso && (resultado.uso.entrada || resultado.uso.saida)) {
          try {
            await store.registrarUso({ conversa_id: conversaId, entrada: resultado.uso.entrada, saida: resultado.uso.saida });
          } catch (e) {
            log.warn(`[bot] não consegui registrar o consumo: ${e.message}`);
          }
        }
      } catch (e) {
        const n = (falhasResposta.get(conversaId) || 0) + 1;
        falhasResposta.set(conversaId, n);
        log.error(`[bot] falha ao gerar resposta para ${conversa?.telefone || conversaId} (tentativa ${n}):`, e.message);
        if (n < 2) {
          agendarResposta(conversaId, 30000);
        } else {
          await store.setEstado(conversaId, 'humano', `falha técnica: ${e.message}`);
          await notificar.avisar({ tipo: 'Bot com falha técnica', lead, telefone: conversa.telefone, motivo: `Não consegui responder este lead (${e.message}). A conversa ficou com você.`, historico });
        }
        return;
      }

      // O Gabriel pode ter respondido enquanto o Claude pensava: se sim, descarta a resposta do bot.
      conversa = await store.conversaPorId(conversaId);
      if (!conversa || conversa.estado !== 'ativa') return;

      resultado.mensagens = resultado.mensagens.filter((m) => String(m).trim() !== MARCA_PDF); // a marca é só do histórico
      for (const [i, msg] of resultado.mensagens.entries()) {
        if (i > 0) await dormirFn(aleatorio(800, 1800));
        await enviar(conversa, msg);
      }
      log.info(`[bot] respondeu ${conversa.telefone} (${resultado.mensagens.length} mensagem(ns)).`);

      // Falou dos honorários? Então a proposta foi apresentada: card vai para "Proposta enviada".
      if (resultado.mensagens.some(citouHonorarios)) {
        try {
          await store.atualizarLead(lead.id, { status: 'proposta_enviada', nota: 'Bot apresentou os honorários ao lead.' });
        } catch (e) {
          log.warn(`[bot] não consegui mover o card para "Proposta enviada": ${e.message}`);
        }
      }

      const acao = resultado.acao;
      if (acao?.tipo === 'passar') {
        const hist = await store.historico(conversaId);
        const detalhe = `${acao.motivo}${acao.resumo ? ` — ${acao.resumo}` : ''}`;
        // O lead aceitou uma ligação rápida hoje: aviso próprio e sempre imediato (não entra na trava de 30 min).
        const ligacao = /^\s*liga[cç][aã]o hoje/i.test(acao.motivo || '');
        if (ligacao) {
          avisosEspera.set(conversaId, Date.now());
          cancelarTimer(conversaId);
          await store.setEstado(conversaId, 'humano', `Passou para o Gabriel: ${acao.motivo}`);
          try {
            await store.atualizarLead(lead.id, { nota: `LIGAR HOJE: ${acao.resumo || acao.motivo}`.trim() });
          } catch (e) {
            log.warn(`[bot] não consegui gravar a nota da ligação: ${e.message}`);
          }
          await notificar.avisar({ tipo: 'LIGAR HOJE', lead, telefone: conversa.telefone, motivo: detalhe, historico: hist });
        } else if (emEspera) {
          // Já tinha passado antes: o bot continua disponível; só avisa o Gabriel (no máximo 1x a cada 30 min).
          const ultimo = avisosEspera.get(conversaId) || 0;
          if (Date.now() - ultimo >= TRINTA_MIN) {
            avisosEspera.set(conversaId, Date.now());
            await notificar.avisar({ tipo: 'Lead com nova dúvida para você', lead, telefone: conversa.telefone, motivo: detalhe, historico: hist });
          }
        } else {
          // Passou para o Gabriel: a partir daqui o bot fica calado nessa conversa (se o lead escrever, o Gabriel recebe aviso).
          cancelarTimer(conversaId);
          await store.setEstado(conversaId, 'humano', `Passou para o Gabriel: ${acao.motivo}`);
          log.info(`[bot] conversa com ${conversa.telefone} passada para o Gabriel: ${acao.motivo}`);
          await store.atualizarLead(lead.id, { nota: `Passou para o Gabriel: ${acao.motivo}. ${acao.resumo || ''}`.trim() });
          avisosEspera.set(conversaId, Date.now());
          await notificar.avisar({ tipo: 'Passou para você', lead, telefone: conversa.telefone, motivo: detalhe, historico: hist });
        }
      } else if (acao?.tipo === 'encerrar') {
        await store.setEstado(conversaId, 'encerrada', acao.motivo);
        log.info(`[bot] conversa com ${conversa.telefone} encerrada: ${acao.motivo}`);
        // recusa: a conversa terminou com o cliente não querendo fechar; vai para Perdido mesmo se o Gabriel moveu o card à mão.
        await store.atualizarLead(lead.id, { status: 'perdido', nota: `Conversa encerrada pelo bot: ${acao.motivo}`, motivoPerda: acao.motivo_perda || 'outro', recusa: true });
      }
    } finally {
      emAndamento.delete(conversaId);
    }
  }

  // ---------------------------------------------------------------------------
  // 4) Ações pedidas pelo painel do CRM
  // ---------------------------------------------------------------------------
  async function assumir(conversaId, observacao = 'Assumida pelo CRM') {
    cancelarTimer(conversaId);
    await store.setEstado(conversaId, 'humano', observacao);
  }

  /**
   * "Devolver ao bot" (CRM): a Lia volta a cuidar da conversa. Se a última mensagem é do lead (ficou sem resposta),
   * ela lê a conversa toda, inclusive o que o Gabriel escreveu, e responde na hora, sem esperar o lead escrever de novo.
   * Retorna true quando vai responder agora.
   */
  async function devolver(conversaId) {
    // v95 (caso Marcio): conversa marcada "sem WhatsApp" (o número existia com outra forma do nono dígito). Ao devolver,
    // confere o número de novo (com e sem o 9) e, se existir, religa a conversa nesse WhatsApp.
    const atual = typeof store.conversaPorId === 'function' ? await store.conversaPorId(conversaId) : null;
    if (atual && (!atual.jid || /inválido|não está no WhatsApp/.test(atual.observacao || ''))) {
      const telefone = normalizarTelefoneBR(atual.telefone);
      const jid = telefone ? await wa.resolverJid(telefone) : null;
      if (!jid) throw new Error('esse número continua sem WhatsApp');
      await store.reabrirConversaNoTelefone(conversaId, telefone, jid, 'ativa');
      log.info(`[bot] conversa ${conversaId} religada: o número tem WhatsApp (${jid.split('@')[0]}).`);
    }
    await store.setEstado(conversaId, 'ativa', null);
    falhasResposta.delete(conversaId);
    avisosEspera.delete(conversaId);
    const historico = await store.historico(conversaId);
    const ultima = historico[historico.length - 1];
    if (ultima && ultima.direcao === 'lead') {
      log.info(`[bot] conversa ${conversaId} devolvida para a Lia: o cliente estava esperando resposta, respondendo agora.`);
      agendarResposta(conversaId, 1500);
      return true;
    }
    // v61: devolvida = a Lia retoma o acompanhamento desde o 1º lembrete, escrito a partir da conversa (Gabriel, 01/12).
    try {
      await store.zerarFollowup(conversaId);
    } catch (e) {
      log.warn(`[bot] não consegui recomeçar o acompanhamento: ${e.message}`);
    }
    log.info(`[bot] conversa ${conversaId} devolvida para a Lia: a última mensagem não é do cliente, ela retoma o acompanhamento.`);
    return false;
  }

  async function enviarComoGabriel(conversa, texto) {
    const waId = await wa.enviarTexto(conversa.jid, texto);
    await store.addMensagem({ conversa_id: conversa.id, direcao: 'humano', texto, wa_id: waId });
    if (conversa.estado === 'ativa') await assumir(conversa.id, 'Gabriel enviou mensagem pelo CRM');
  }

  /** Depois de uma pausa (painel, horário ou PARAR.txt): responde quem escreveu enquanto o bot estava parado. */
  /**
   * Conversas ativas em que o cliente falou por último e ninguém respondeu.
   * Roda depois de uma pausa, ao ligar a Lia e a cada 10 minutos (v65: rede de segurança, para nenhum cliente ficar no vácuo).
   * Com `minimoMs`, só pega mensagens com pelo menos esse tempo (dá tempo da resposta normal sair); cada mensagem é retomada uma vez só.
   */
  const retomadas = new Set();
  async function retomarPendentes({ minimoMs = 0, motivo = 'durante a pausa' } = {}) {
    if (parado()) return 0;
    const conversas = await store.conversasAtivas();
    let n = 0;
    for (const c of conversas) {
      if (minimoMs && (timers.has(c.id) || emAndamento.has(c.id))) continue;
      if (String(c.observacao || '').startsWith(MARCA_ESPERA)) continue;
      const historico = await store.historico(c.id);
      const ultima = historico[historico.length - 1];
      if (!ultima || ultima.direcao !== 'lead') continue;
      const idade = Date.now() - Date.parse(ultima.criado_em);
      if (idade > config.maxIdadeLeadHoras * 3600 * 1000) continue;
      if (minimoMs && !(idade >= minimoMs)) continue;
      const marca = `${c.id}:${ultima.id ?? ultima.criado_em}`;
      if (minimoMs && retomadas.has(marca)) continue;
      retomadas.add(marca);
      if (minimoMs) log.warn(`[bot] ${c.telefone} escreveu e ficou sem resposta: respondendo agora.`);
      agendarResposta(c.id, aleatorio(2000, 8000));
      n += 1;
    }
    if (n) log.info(`[bot] retomando ${n} conversa(s) que ficaram sem resposta ${motivo}.`);
    return n;
  }

  function pararTimers() {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
  }

  return { processarNovosLeads, processarNovosEbooks, processarNovosParceiros, marcarSemResposta, sincronizarCardsConsultorias, processarFollowups, processarIndicacoes, processarReativacoes, checarNumero, processarConsultorias, aoReceber, aoHumano, responder, assumir, devolver, enviarComoGabriel, retomarPendentes, pararTimers, _dividir: dividirMensagens };
}
