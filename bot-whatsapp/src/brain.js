/**
 * "Cérebro" do bot: monta a conversa, chama o Claude, executa as ferramentas
 * (horários, agendamento, passar para o Gabriel...) e só devolve texto que
 * passou nas travas de conteúdo (guards.js).
 */
import Anthropic from '@anthropic-ai/sdk';
import { aceitouListaDeDados, aceitouVerInvestimento, jaConvidouInvestimento, pediuInvestimentoNaConversa, tirarPerguntasRepetidas, citouNumerosDoCalculo, jaTemListaDeDados, prometeDadosSemLista, dividirMensagens, falaDeHonorario, leadPerguntouPreco, muitoLonga, passagemJustificada, precisaExplicarNumeros, repeticaoExcessiva, validarSaida } from './guards.js';
import { citouHonorarios } from './funil.js';
import { formatarTrechos } from './documentos.js';
import { MARCA_PDF } from './pdf-simulacao.js';
import { formatarAprendidos } from './aprendizado.js';
import { ehLeadExterno } from './origem.js';
import { formatarCasosReais, lerCasosReais, montarSistema } from './prompt.js';
import { historicoParaAcompanhamento, instrucoesDoAcompanhamento } from './acompanhamento.js';
import { criarChamador, mensagemDadosContrato, mensagemInvestimento, prazoDoHonorario, primeiroNome, primeiroNomePessoa } from './util.js';

export const FERRAMENTAS = [
  {
    name: 'ver_horarios',
    description:
      'Lista horários livres para a consultoria gratuita com o Gabriel (a partir de 24h depois de agora). Use quando a pessoa topar a consultoria. Ofereça 2 ou 3 opções.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'agendar_consultoria',
    description:
      'Marca a consultoria gratuita. Precisa do e-mail da pessoa e de um horário exato devolvido por ver_horarios (campo "inicio").',
    input_schema: {
      type: 'object',
      properties: {
        inicio: { type: 'string', description: 'Horário escolhido, exatamente como veio em ver_horarios (ISO).' },
        email: { type: 'string', description: 'E-mail da pessoa.' },
      },
      required: ['inicio', 'email'],
      additionalProperties: false,
    },
  },
  {
    name: 'passar_para_gabriel',
    description:
      'Encerra a participação do assistente e avisa o Gabriel para continuar pessoalmente. Escreva também uma mensagem curta ao lead dizendo que o Gabriel continua a conversa. NÃO use nas primeiras respostas só porque a pessoa pediu uma explicação geral ("como funciona?"): explique você mesma. Use só por motivo claro (pediu pessoa ou desconto, irritação, documentos, pronta para contratar, dúvida técnica sem base).',
    input_schema: {
      type: 'object',
      properties: {
        motivo: { type: 'string', description: 'Por que está passando (ex.: pediu desconto, dúvida técnica).' },
        resumo: { type: 'string', description: 'Resumo de 1 a 3 frases do que a pessoa quer e do ponto em que a conversa está.' },
      },
      required: ['motivo', 'resumo'],
      additionalProperties: false,
    },
  },
  {
    name: 'encerrar_conversa',
    description: 'Encerra a conversa quando a pessoa deixou claro que não quer seguir ou já resolveu de outro jeito.',
    input_schema: {
      type: 'object',
      properties: {
        motivo: { type: 'string' },
        motivo_perda: { type: 'string', enum: ['preco', 'vai_fazer_sozinho', 'desconfianca', 'ja_resolveu', 'sem_interesse', 'outro'], description: 'Categoria do motivo (preco = achou caro; vai_fazer_sozinho; desconfianca; ja_resolveu = já resolveu com outro profissional ou já regularizou; sem_interesse; outro).' },
      },
      required: ['motivo'],
      additionalProperties: false,
    },
  },
  {
    name: 'registrar_nome',
    description: 'Guarda o nome pelo qual a pessoa quer ser chamada (quando ela disser como prefere ser tratada).',
    input_schema: {
      type: 'object',
      properties: { nome: { type: 'string', description: 'Nome informado pela pessoa, só o nome (ex.: "João").' } },
      required: ['nome'],
      additionalProperties: false,
    },
  },
  {
    name: 'combinar_retorno',
    description:
      'v81: guarda o dia que a pessoa combinou para você voltar a falar com ela ("vou pensar" e aceitou um dia, ou "mais pra frente" e respondeu quando: "semana que vem", "sexta", "dia 20", "depois do Natal"). Se ela não deu data, não use. O lembrete sai nesse dia, no lugar da régua normal. Use só depois que ela aceitou o dia ou disse o mês.',
    input_schema: {
      type: 'object',
      properties: {
        data: { type: 'string', description: 'Dia combinado, AAAA-MM-DD (veja a DATA DE HOJE no fim das instruções).' },
        periodo: { type: 'string', enum: ['manha', 'tarde', 'qualquer'], description: 'Período combinado, se ela disse.' },
      },
      required: ['data'],
      additionalProperties: false,
    },
  },
  {
    name: 'registrar_status',
    description: 'Atualiza o status do lead no funil do Gabriel, quando houver mudança real.',
    input_schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['contatado', 'decidindo', 'proposta_enviada', 'perdido'] },
        nota: { type: 'string', description: 'Observação curta para o Gabriel.' },
        motivo_perda: { type: 'string', enum: ['preco', 'vai_fazer_sozinho', 'desconfianca', 'ja_resolveu', 'sem_interesse', 'outro'], description: 'Obrigatório quando status = perdido.' },
      },
      required: ['status'],
      additionalProperties: false,
    },
  },
];

/** Só é oferecida para quem chegou pelo botão de WhatsApp do site ou pelo e-book (quem veio da calculadora já tem a simulação). */
export const FERRAMENTA_SIMULACAO = {
  name: 'calcular_simulacao',
  description:
    'Faz a simulação do INSS da obra com os dados que a pessoa informou na conversa. O sistema calcula, ENVIA a simulação para a pessoa no WhatsApp, manda por e-mail para o Gabriel e registra os dados no card. Você NÃO escreve os números. Para pessoa física precisa de: estado, destinacao, area_principal e data_inicio. tipo_obra e categoria: passe só se a pessoa disse; se não disse, NÃO pergunte (o sistema usa alvenaria e obra nova). Para empresa (PJ) só registra o tipo e os dados que já tiver (não há simulação com valores). Se faltar algo, devolve o que falta: pergunte só isso. Se a pessoa corrigir um dado depois, chame de novo com todos os dados corrigidos.',
  input_schema: {
    type: 'object',
    properties: {
      responsavel: { type: 'string', enum: ['PF', 'PJ'], description: 'PF = obra em nome de pessoa física; PJ = em nome de empresa.' },
      estado: { type: 'string', description: 'Sigla do estado onde fica a obra (ex.: SP).' },
      destinacao: {
        type: 'string',
        enum: ['residencial_unifamiliar', 'multifamiliar', 'comercial_salas_lojas', 'galpao_industrial', 'conjunto_habitacional', 'edificio_garagem'],
        description: 'Uso da obra: casa = residencial_unifamiliar; prédio de apartamentos = multifamiliar; salas e lojas = comercial_salas_lojas.',
      },
      tipo_obra: { type: 'string', enum: ['alvenaria', 'madeira', 'mista'] },
      categoria: { type: 'string', enum: ['obra_nova', 'acrescimo', 'reforma', 'demolicao'] },
      area_principal: { type: 'number', description: 'Área construída principal, em m² (só o número).' },
      area_complementar: { type: 'number', description: 'Piscina ou área externa/complementar, em m². Omita se não houver.' },
      data_inicio: { type: 'string', description: 'Início da obra: AAAA-MM ou AAAA-MM-DD (mês e ano bastam).' },
      data_fim: { type: 'string', description: 'Término da obra: AAAA-MM ou AAAA-MM-DD. Omita se a obra ainda está em andamento.' },
    },
    required: ['responsavel'],
    additionalProperties: false,
  },
};

/** Lead da calculadora com números: a ferramenta manda a simulação ESCRITA na conversa (v77, Gabriel 07/12: sem PDF). O nome ficou o mesmo. */
const FERRAMENTA_PDF = {
  name: 'enviar_simulacao_pdf',
  description:
    'Manda à pessoa, na conversa do WhatsApp, a mensagem pronta com a simulação da obra (o que a Receita cobraria, quanto ela paga com o planejamento, a economia em reais e a porcentagem). É ASSIM que você mostra a simulação: use direto, sem pedir para ela confirmar os dados (se já foi mostrada, a ferramenta avisa). Não escreva os números você mesma antes dela. Não existe PDF.',
  input_schema: { type: 'object', properties: {}, additionalProperties: false },
};

/** Só é oferecida quando existe a pasta de documentos (normativa, manual do SERO...). */
const FERRAMENTA_DOCUMENTOS = {
  name: 'consultar_documentos',
  description:
    'Pesquisa na normativa e nos manuais oficiais (IN RFB 2.021/2021, Manual do SERO etc.). Use quando a pessoa perguntar COMO algo funciona (como reduz, o que conta como crédito, pré-moldado, decadência, documentos) e os trechos já fornecidos não responderem. Passe de 3 a 8 palavras-chave TÉCNICAS, não a frase da pessoa (ex.: "nota fiscal pré-moldado redução remuneração", "crédito remuneração GFIP eSocial CNO", "decadência cinco anos prova").',
  input_schema: {
    type: 'object',
    properties: { termos: { type: 'string', description: 'Palavras-chave técnicas separadas por espaço.' } },
    required: ['termos'],
    additionalProperties: false,
  },
};
const MAX_CONSULTAS = 3;
// Folga grande de propósito: se o modelo "pensar" antes de responder, esses tokens também contam, e um limite curto corta a mensagem no meio da frase.
const MAX_TOKENS_RESPOSTA = 4000;

const TEXTO_PADRAO = {
  passar: 'Vou pedir para o Gabriel continuar essa conversa com você pessoalmente, ele te responde por aqui.',
  encerrar: 'Tudo bem! Obrigado pelo seu tempo. Se mudar de ideia ou surgir alguma dúvida, é só me chamar por aqui.',
};

/** Marca das mensagens escritas pelo próprio Gabriel no histórico enviado ao Claude (nunca vai para o lead). */
export const MARCA_GABRIEL = '(Mensagem do Gabriel:)';

/** Converte o histórico do banco em mensagens da API (alternando user/assistant, começando por user). */
export function montarHistorico(historico) {
  const base = [
    {
      role: 'user',
      content:
        '[Nota do sistema: o lead acabou de preencher a calculadora do site. A primeira mensagem abaixo já foi enviada por você. Continue a conversa a partir das mensagens do lead.]',
    },
  ];
  // Mensagens que o próprio Gabriel escreveu (pelo CRM ou pelo celular) entram marcadas, para a assistente saber o que ELE disse.
  let temGabriel = false;
  for (const m of historico) {
    const role = m.direcao === 'lead' ? 'user' : 'assistant';
    let texto = m.texto;
    if (m.direcao === 'humano') {
      temGabriel = true;
      texto = `${MARCA_GABRIEL} ${m.texto}`;
    }
    const ultimo = base[base.length - 1];
    if (ultimo.role === role && typeof ultimo.content === 'string') {
      ultimo.content += `\n\n${texto}`;
    } else {
      base.push({ role, content: texto });
    }
  }
  if (base[base.length - 1].role !== 'user') {
    base.push({ role: 'user', content: '[Nota do sistema: continue a conversa de forma natural.]' });
  }
  if (temGabriel) {
    const ultima = base[base.length - 1];
    ultima.content +=
      `\n\n[Nota do sistema: as mensagens que começam com ${MARCA_GABRIEL} foram escritas pelo próprio Gabriel, pessoalmente. ` +
      'Ele devolveu a conversa para você. Leia a conversa toda e continue de onde parou, coerente com o que o Gabriel disse: ' +
      'responda direto a última mensagem da pessoa, sem se reapresentar, sem repetir o que já foi dito e sem contradizer o Gabriel. ' +
      `Fale dele na terceira pessoa ("o Gabriel", "ele"). Nunca escreva ${MARCA_GABRIEL} na sua resposta.]`;
  }
  return base;
}

/**
 * Fotos e PDFs que o lead mandou desde a última resposta: entram na última mensagem dele, para o Claude ler.
 * @param {Array<{tipo:'imagem'|'pdf', mime:string, base64:string, nome?:string|null}>} anexos
 */
export function anexarArquivos(messages, anexos = []) {
  if (!anexos || anexos.length === 0) return messages;
  const ultima = messages[messages.length - 1];
  if (!ultima || ultima.role !== 'user') return messages;
  const blocos = anexos.map((a) =>
    a.tipo === 'pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.base64 }, ...(a.nome ? { title: String(a.nome).slice(0, 200) } : {}) }
      : { type: 'image', source: { type: 'base64', media_type: a.mime, data: a.base64 } },
  );
  const textoOriginal = typeof ultima.content === 'string' ? ultima.content : '';
  const nota =
    `[Nota do sistema: acima estão ${anexos.length === 1 ? 'o arquivo' : `os ${anexos.length} arquivos`} (foto/PDF) que a pessoa acabou de mandar. ` +
    'LEIA o conteúdo. NUNCA diga que só consegue ler texto. Use o que estiver legível como dados da obra (área em m², datas de início e término, se é pessoa física ou empresa, habite-se, alvará, CNO): ' +
    'use direto, sem pedir para a pessoa confirmar o que está no documento (no máximo diga em poucas palavras o que você identificou). Se não der para ler ou não tiver relação com a obra, diga isso em uma frase e peça a informação por escrito. ' +
    'NÃO repita CPF, RG, endereço completo ou outros dados pessoais do documento.]';
  ultima.content = [...blocos, { type: 'text', text: textoOriginal ? `${textoOriginal}\n\n${nota}` : nota }];
  return messages;
}

export function criarCerebro({ apiKey, modelo, config, client, conhecimento = { texto: '', valores: [] }, documentos = null, aprendizado = null }) {
  const anthropic = client || new Anthropic({ apiKey });
  const chamar = criarChamador(anthropic);

  /**
   * @returns {Promise<{mensagens: string[], acao: null | {tipo: 'passar'|'encerrar', motivo: string, resumo?: string}}>}
   */
  async function gerarResposta({ lead, historico, ferramentas, log = console, espera = null, nomeContato = '', anexos = [] }) {
    // A pessoa aceitou receber a lista de dados do contrato: manda a lista na hora, sem passar pelo modelo
    // (em 27/11/2026 a Lia respondeu só "Assim que você mandar os dados..." e a lista não foi).
    if (!anexos.length && aceitouListaDeDados(historico)) {
      log.info?.('[cerebro] a pessoa aceitou a lista de dados do contrato; enviando a lista.');
      return { mensagens: [mensagemDadosContrato(lead)], acao: null, uso: { entrada: 0, saida: 0 } };
    }
    // Busca nos documentos grandes (normativa, manual) os trechos ligados ao que o lead disse por último.
    let trechos = { texto: '', valores: [] };
    if (documentos && documentos.total > 0) {
      try {
        const consulta = historico
          .filter((m) => m.direcao === 'lead')
          .slice(-3)
          .map((m) => m.texto)
          .join(' ');
        trechos = formatarTrechos(documentos.buscar(consulta, { k: 4 }));
      } catch (e) {
        log.warn(`[cerebro] busca nos documentos falhou: ${e.message}`);
      }
    }
    // Respostas que o Gabriel já deu a dúvidas parecidas (aprendidas das conversas dele com outros leads).
    let aprendidos = '';
    if (aprendizado && aprendizado.total > 0) {
      try {
        const consultaL = historico
          .filter((m) => m.direcao === 'lead')
          .slice(-3)
          .map((m) => m.texto)
          .join(' ');
        aprendidos = formatarAprendidos(aprendizado.buscar(consultaL, { k: 3 }));
      } catch (e) {
        log.warn(`[cerebro] busca no aprendizado falhou: ${e.message}`);
      }
    }
    // O parcelamento é um diferencial que a assistente precisa citar em algum momento (a abertura não fala dele).
    const parcelamentoCitado = historico.some((m) => m.direcao !== 'lead' && /parcel/i.test(m.texto || ''));
    // Cautela com preço: o honorário só entra na conversa quando a pessoa pergunta (ou, em lead comum, no FINAL: depois de algumas trocas
    // e depois de o bot ter explicado os números do cálculo).
    // Nunca o bot oferece "mostrar a conta com o honorário" por conta própria.
    const msgsLead = historico.filter((m) => m.direcao === 'lead');
    const perguntouPreco = leadPerguntouPreco(msgsLead.slice(-2).map((m) => m.texto).join(' '));
    const jaFalouHonorario = historico.some((m) => m.direcao !== 'lead' && citouHonorarios(m.texto));
    const numerosExplicados = !precisaExplicarNumeros(lead) || historico.some((m) => m.direcao !== 'lead' && (m.texto === MARCA_PDF || citouNumerosDoCalculo(m.texto, lead)));
    // O honorário só sai quando: o lead perguntou o preço, OU aceitou o convite "posso te mostrar o investimento?",
    // OU a conversa já vai longe (5+ mensagens do lead, com os números explicados). Nunca logo depois dos números.
    const aceitou = aceitouVerInvestimento(historico);
    const precoPrematuro = (t) =>
      falaDeHonorario(t) && !perguntouPreco && !jaFalouHonorario && !aceitou && (msgsLead.length < 5 || !numerosExplicados);
    const convidou = jaConvidouInvestimento(historico);
    const MOTIVO_PRECO_CEDO = convidou
      ? 'fala de honorário/preço, mas a pessoa ainda não pediu o investimento. Reescreva SEM citar honorário, percentual ou valor do serviço, respondendo só o que ela disse, e NÃO repita o convite para mostrar o investimento (ele já foi feito)'
      : 'fala de honorário/preço, mas a pessoa não perguntou o custo e ainda não aceitou ver o investimento. Reescreva SEM citar honorário, percentual ou valor do serviço: passe VALOR (como a redução funciona no caso dela, o que o Gabriel faz do começo ao fim, prova real) e termine convidando: "Ficou alguma dúvida sobre como funciona, ou posso te mostrar o investimento?"';
    // A pessoa pediu o investimento (aceitou o convite ou perguntou o preço) e o honorário ainda não foi dito:
    // a resposta TEM de trazer o honorário. Se o modelo insistir em outra coisa, vai a mensagem pronta (mensagemInvestimento).
    const ultimaDoLead = msgsLead.length ? msgsLead[msgsLead.length - 1].texto : '';
    const pediuInvestimento = !jaFalouHonorario && (aceitou || leadPerguntouPreco(ultimaDoLead) || pediuInvestimentoNaConversa(historico));
    const MOTIVO_SEM_PRECO =
      'a pessoa PEDIU o investimento e a resposta não trouxe o honorário. Responda AGORA, direto (se ela fez outra pergunta, responda em UMA frase antes): o honorário exatamente como na linha "COMO APRESENTAR O HONORÁRIO" (ou "HONORÁRIO") dos DADOS, as formas de pagamento em meia frase e a pergunta de fechamento. NÃO explique o serviço de novo e NÃO repita o convite';
    let jaPediuPreco = false;
    // Deu o preço: fala de honorário/investimento/cobrança junto de um valor em R$ ou de um percentual.
    const deuPreco = (t) => citouHonorarios(t) || (/honor[aá]rio|investimento|cobr|custa|percentual|valor do servi/i.test(t) && /R\$\s*\d|\d\s*%/.test(t));
    const valoresExtras = [...conhecimento.valores, ...trechos.valores];
    const temBusca = (documentos && documentos.total > 0) || (aprendizado && aprendizado.total > 0);
    const comPdf = !ehLeadExterno(lead) && precisaExplicarNumeros(lead);
    const base = ehLeadExterno(lead) ? [...FERRAMENTAS, FERRAMENTA_SIMULACAO] : comPdf ? [...FERRAMENTAS, FERRAMENTA_PDF] : FERRAMENTAS;
    // Antes do PDF, os números da simulação não podem ir no texto da conversa.
    // (Conversas antigas, de antes do PDF, que já tiveram os números no texto, seguem normalmente.)
    let pdfEnviado = historico.some((m) => m.direcao !== 'lead' && (m.texto === MARCA_PDF || citouNumerosDoCalculo(m.texto, lead)));
    // A apresentação do honorário cita a economia ("12% sobre a economia estimada de..."): isso pode.
    const numerosAntesDoPdf = (t) => comPdf && !pdfEnviado && citouNumerosDoCalculo(t, lead) && !falaDeHonorario(t);
    const MOTIVO_NUMEROS_SEM_PDF =
      'escreveu você mesma os números da simulação. Use a ferramenta enviar_simulacao_pdf (ela manda a mensagem pronta com os valores) e depois escreva só o convite que ela devolver';
    const ferramentasApi = temBusca ? [...base, FERRAMENTA_DOCUMENTOS] : base;
    let consultas = 0;
    let system = montarSistema(lead, config, conhecimento.texto, trechos.texto, espera, nomeContato, aprendidos, parcelamentoCitado);
    // v81: data de hoje (para combinar o dia do retorno) e prazo real do valor do honorário (1 semana desde que foi apresentado).
    const agoraMs = Date.now();
    const hojeTxt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(agoraMs));
    const hojeIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(agoraMs));
    const primeiraDoPreco = historico.find((m) => m.direcao !== 'lead' && citouHonorarios(m.texto));
    const prazo = prazoDoHonorario(primeiraDoPreco?.criado_em || agoraMs);
    system += `\n\n# DATA DE HOJE\n${hojeTxt} (${hojeIso}), horário de Brasília.\n\n# PRAZO DO VALOR\nO valor do honorário fica mantido até ${prazo} (1 semana desde que ${primeiraDoPreco ? 'foi apresentado' : 'for apresentado hoje'}). Use só como na regra 6.`;
    // v82 (kit do curso, "cliente voltou"): voltou depois de 2 semanas ou mais? Acolhe sem cobrar o sumiço e retoma.
    const iUltimaLead = historico.map((m) => m.direcao).lastIndexOf('lead');
    if (iUltimaLead > 0) {
      const lacuna = Date.parse(historico[iUltimaLead].criado_em) - Date.parse(historico[iUltimaLead - 1].criado_em);
      const dias = Math.floor(lacuna / 86400000);
      if (Number.isFinite(dias) && dias >= 14 && historico[iUltimaLead - 1].direcao !== 'lead') {
        system += `\n\n# O CLIENTE VOLTOU DEPOIS DE ${dias} DIAS\nAcolha sem cobrar o sumiço ("Que bom falar com você de novo, sem problema pelo tempo."), responda o que ele disse e retome de onde a conversa parou com UMA pergunta (ex.: "Retomando de onde paramos: você quer seguir?"; se ele ainda não viu o honorário, retome o próximo passo da ESTRATÉGIA DE VENDA).`;
      }
    }
    if (pediuInvestimento) {
      system += '\n\n# AGORA (prioridade máxima)\nA pessoa pediu para ver o investimento (agora ou antes nesta conversa) e ainda não recebeu o preço. Se a última mensagem dela trouxer outra pergunta, responda-a em UMA frase curta; em seguida, nesta MESMA resposta, apresente o honorário (linha "COMO APRESENTAR O HONORÁRIO" ou "HONORÁRIO" dos DADOS DO LEAD), as formas de pagamento em meia frase e termine com a pergunta de fechamento. Não explique o serviço de novo e não repita nenhuma pergunta já feita.';
    }
    // Nunca repete uma pergunta já feita na conversa (pedido do Gabriel, 27/11/2026). Se só sobrar pergunta repetida, manda o texto como veio.
    const semRepetir = (msgs) => {
      const limpas = tirarPerguntasRepetidas(msgs, historico);
      if (limpas.length < msgs.length || limpas.some((m, i) => m !== msgs[i])) log.warn('[cerebro] tirei da resposta uma pergunta que já tinha sido feita.');
      return limpas.length ? limpas : msgs;
    };
    const messages = anexarArquivos(montarHistorico(historico), anexos);
    let acao = null;
    const consumo = { entrada: 0, saida: 0 };
    let bloqueios = 0;
    let jaPediuResumo = false;
    let jaPediuVariar = false;
    const nomesDaPessoa = [primeiroNome(nomeContato), primeiroNomePessoa(lead.nome)].filter(Boolean);
    let ultimoMotivo = '';

    for (let rodada = 0; rodada < 8; rodada++) {
      const resp = await chamar({
        model: modelo,
        max_tokens: MAX_TOKENS_RESPOSTA,
        system,
        tools: ferramentasApi,
        messages,
      });

      if (resp.stop_reason && !['end_turn', 'tool_use'].includes(resp.stop_reason)) {
        log.warn(`[cerebro] o Claude parou com motivo "${resp.stop_reason}" (${resp.usage?.output_tokens ?? '?'} tokens de saída).`);
      }
      consumo.entrada += resp.usage?.input_tokens || 0;
      consumo.saida += resp.usage?.output_tokens || 0;
      const blocos = resp.content || [];
      const usos = blocos.filter((b) => b.type === 'tool_use');
      const texto = blocos
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n\n')
        .trim();

      if (usos.length > 0) {
        messages.push({ role: 'assistant', content: blocos });
        const resultados = [];
        for (const uso of usos) {
          if (uso.name === 'consultar_documentos') {
            consultas += 1;
            let saida;
            if (!temBusca) saida = { erro: 'sem documentos disponíveis' };
            else if (consultas > MAX_CONSULTAS) saida = { erro: 'limite de consultas atingido; responda com o que já tem ou use passar_para_gabriel' };
            else {
              const termos = String(uso.input?.termos || '');
              const achados = documentos && documentos.total > 0 ? formatarTrechos(documentos.buscar(termos, { k: 4 })) : { texto: '', valores: [] };
              valoresExtras.push(...achados.valores);
              const jaResp = aprendizado && aprendizado.total > 0 ? formatarAprendidos(aprendizado.buscar(termos, { k: 2 })) : '';
              const partes = [achados.texto, jaResp ? `Respostas anteriores do Gabriel a dúvidas parecidas:\n${jaResp}` : ''].filter(Boolean);
              saida = partes.length
                ? { trechos: partes.join('\n\n') }
                : { trechos: 'Nada encontrado com esses termos. Tente outras palavras-chave técnicas ou use o CONHECIMENTO.' };
            }
            resultados.push({ type: 'tool_result', tool_use_id: uso.id, content: JSON.stringify(saida) });
            continue;
          }
          try {
            if (uso.name === 'passar_para_gabriel' && !espera && msgsLead.length <= 2 && !passagemJustificada(uso.input?.motivo)) {
              // Cedo demais: "me explica como funciona" não é motivo para largar o lead. Devolve a vez para a assistente responder.
              resultados.push({
                type: 'tool_result',
                tool_use_id: uso.id,
                content: JSON.stringify({ ok: false, erro: 'Ainda é cedo para passar para o Gabriel e esse motivo não justifica. Responda você mesma: explique em 2 ou 3 frases curtas como o serviço funciona (use o CONHECIMENTO) e faça UMA pergunta para entender a obra dela.' }),
              });
              continue;
            }
            const fn = ferramentas[uso.name];
            if (!fn) throw new Error(`ferramenta desconhecida: ${uso.name}`);
            const saida = await fn(uso.input || {});
            if (uso.name === 'enviar_simulacao_pdf' && saida?.ok) pdfEnviado = true;
            if (uso.name === 'passar_para_gabriel') {
              acao = { tipo: 'passar', motivo: uso.input?.motivo || '', resumo: uso.input?.resumo || '' };
            } else if (uso.name === 'encerrar_conversa') {
              acao = { tipo: 'encerrar', motivo: uso.input?.motivo || '', motivo_perda: uso.input?.motivo_perda || '' };
            }
            resultados.push({ type: 'tool_result', tool_use_id: uso.id, content: JSON.stringify(saida ?? { ok: true }) });
          } catch (e) {
            log.error(`[cerebro] ferramenta ${uso.name} falhou:`, e.message);
            resultados.push({ type: 'tool_result', tool_use_id: uso.id, is_error: true, content: `erro: ${e.message}` });
          }
        }
        messages.push({ role: 'user', content: resultados });

        if (acao) {
          // Ação terminal: usa o texto que o modelo escreveu junto (se passar nas travas) ou um padrão seguro.
          const v = texto && !precoPrematuro(texto) ? validarSaida(texto, lead, valoresExtras) : { ok: false };
          const msgs = v.ok ? dividirMensagens(texto) : [TEXTO_PADRAO[acao.tipo]];
          return { mensagens: msgs, acao, uso: consumo };
        }
        continue;
      }

      // Resposta final em texto. Se foi cortada por limite de tamanho, NUNCA envia (sairia pela metade).
      const cortada = resp.stop_reason === 'max_tokens';
      let v = cortada
        ? { ok: false, motivo: 'a resposta foi cortada por ser longa demais (escreva mais curta, em no máximo 3 mensagens pequenas)' }
        : validarSaida(texto, lead, valoresExtras);
      if (v.ok && precoPrematuro(texto)) v = { ok: false, motivo: MOTIVO_PRECO_CEDO };
      if (v.ok && numerosAntesDoPdf(texto)) v = { ok: false, motivo: MOTIVO_NUMEROS_SEM_PDF };
      if (v.ok && pediuInvestimento && !deuPreco(texto) && !prometeDadosSemLista(texto, historico) && !jaTemListaDeDados(texto)) {
        if (jaPediuPreco) {
          log.warn('[cerebro] a pessoa pediu o investimento e o modelo não deu o preço de novo; enviando a mensagem pronta do investimento.');
          return { mensagens: dividirMensagens(mensagemInvestimento(lead, { externo: ehLeadExterno(lead) && !lead?.responsavel, prazo })), acao, uso: consumo };
        }
        jaPediuPreco = true;
        log.warn('[cerebro] a pessoa pediu o investimento e a resposta não trouxe o preço; pedindo outra versão.');
        messages.push({ role: 'assistant', content: texto || '(vazio)' });
        messages.push({ role: 'user', content: `[AVISO INTERNO, não mencione ao lead: ${MOTIVO_SEM_PRECO}.]` });
        continue;
      }
      if (v.ok && prometeDadosSemLista(texto, historico)) {
        // Falou em mandar os dados mas esqueceu a lista: a lista vai junto, como mensagem pronta.
        log.warn('[cerebro] a resposta pede os dados do contrato sem a lista; enviando a lista.');
        return { mensagens: [mensagemDadosContrato(lead)], acao, uso: consumo };
      }
      // A lista de dados é mensagem pronta: não pede para encurtar nem para variar (isso já fez a lista sumir).
      if (v.ok && jaTemListaDeDados(texto)) return { mensagens: dividirMensagens(texto), acao, uso: consumo };
      if (v.ok && muitoLonga(texto) && !jaPediuResumo) {
        // Resposta correta mas comprida: pede UMA reescrita mais curta (não conta como bloqueio; se continuar longa, envia assim mesmo).
        jaPediuResumo = true;
        log.warn(`[cerebro] resposta longa (${texto.length} caracteres); pedindo versão mais curta.`);
        messages.push({ role: 'assistant', content: texto });
        messages.push({
          role: 'user',
          content: '[AVISO INTERNO, não mencione ao lead: a resposta anterior ficou comprida demais para WhatsApp e o lead perde a paciência. Reescreva em no máximo 2 frases curtas (3 ou 4 só se for dar o preço ou explicar um mecanismo), uma técnica e uma pergunta, deixando o resto para as próximas mensagens. Mantenha todas as regras.]',
        });
        continue;
      }
      if (v.ok && !jaPediuVariar) {
        // Repete o nome da pessoa, o nome do Gabriel, a abertura ou uma pergunta: pede UMA reescrita (se continuar igual, envia assim mesmo).
        const rep = repeticaoExcessiva(texto, historico, nomesDaPessoa);
        if (rep) {
          jaPediuVariar = true;
          log.warn(`[cerebro] resposta repetitiva (${rep}); pedindo outra versão.`);
          messages.push({ role: 'assistant', content: texto });
          messages.push({
            role: 'user',
            content: `[AVISO INTERNO, não mencione ao lead: a resposta anterior ficou repetitiva porque ${rep}. Reescreva mais direta e objetiva: sem chamar a pessoa pelo nome nem repetir o nome do Gabriel à toa, sem repetir ressalvas ou perguntas já feitas, no máximo UMA pergunta e só se ela mudar o próximo passo. Mantenha todas as regras.]`,
          });
          continue;
        }
      }
      if (v.ok) return { mensagens: semRepetir(dividirMensagens(texto)), acao, uso: consumo };

      bloqueios += 1;
      ultimoMotivo = v.motivo;
      log.warn(`[cerebro] resposta bloqueada (${v.motivo}). Tentativa ${bloqueios}.`);
      if (bloqueios >= 3) break;
      messages.push({ role: 'assistant', content: texto || '(vazio)' });
      messages.push({
        role: 'user',
        content: `[AVISO INTERNO, não mencione ao lead: a mensagem anterior foi bloqueada porque ${v.motivo}. Reescreva a resposta respeitando as regras, mais curta e sem esse problema.]`,
      });
    }

    // Não conseguiu produzir uma resposta segura: passa para o Gabriel em vez de arriscar.
    return {
      mensagens: [TEXTO_PADRAO.passar],
      acao: { tipo: 'passar', motivo: `Resposta bloqueada pelas travas de conteúdo (${ultimoMotivo || 'sem resposta'})`, resumo: '' },
      uso: consumo,
    };
  }

  /**
   * Lembrete de acompanhamento escrito a partir da conversa (v55). Chamada pequena: sem ferramentas e sem o conhecimento inteiro.
   * @returns {Promise<{texto?: string, parar?: string} | null>} null = não deu (usa o lembrete pronto)
   */
  async function gerarAcompanhamento({ lead, historico, nivel, nomeContato = '', log = console }) {
    try {
      const resp = await chamar({
        model: modelo,
        max_tokens: 300,
        system: instrucoesDoAcompanhamento({ lead, nivel, nomeContato, assistente: config?.assistenteNome || 'Lia', casos: formatarCasosReais(lerCasosReais(), lead?.responsavel === 'PJ' ? null : lead?.inss_estimado) }),
        messages: [{ role: 'user', content: `CONVERSA:\n${historicoParaAcompanhamento(historico)}\n\nEscreva o lembrete.` }],
      });
      const texto = (resp.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim().replace(/^["“]|["”]$/g, '');
      if (!texto) return null;
      if (/^PARAR\b/i.test(texto)) return { parar: texto.replace(/^PARAR\W*/i, '').slice(0, 200) || 'a pessoa não quer seguir' };
      if (/seria absurdo/i.test(texto) || muitoLonga(texto)) return null;
      const v = validarSaida(texto, lead);
      if (!v.ok) {
        log.warn?.(`[acompanhamento] lembrete escrito pela Lia bloqueado (${v.motivo}); vai o pronto.`);
        return null;
      }
      return { texto };
    } catch (e) {
      log.warn?.(`[acompanhamento] não consegui escrever o lembrete: ${e.message}`);
      return null;
    }
  }

  return { gerarResposta, gerarAcompanhamento };
}
