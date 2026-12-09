/**
 * Mensagens automáticas do bot depois da abertura:
 *   - ACOMPANHAMENTO insistente de quem parou de responder (7 mensagens em ~6 semanas; ver ESPERA_FOLLOWUP_MS);
 *   - LEMBRETES da consultoria (24h antes e 1h antes);
 *   - PÓS-CONSULTORIA (quando o Gabriel marca "Realizado" na aba Agenda do CRM);
 *   - NÃO COMPARECEU (quando o Gabriel marca "Não compareceu"): oferece remarcar.
 *
 * Os textos são modelos fixos (nada é inventado pelo Claude). Os únicos números
 * usados vêm dos dados do lead e todo texto ainda passa por `validarSaida` antes de sair.
 * O site NÃO mostra o resultado do cálculo ao lead, então os lembretes de acompanhamento não citam valores
 * (o lead ainda pode nem ter visto os números: eles aparecem na conversa, na hora certa).
 */
import { formatarReaisInteiros, primeiroNomePessoa } from './util.js';

const HORA = 3600 * 1000;
const FUSO = 'America/Sao_Paulo';

/**
 * Acompanhamento INSISTENTE (pedido do Gabriel, 27/11/2026): com leads em Novo, Contatado, Sem resposta, Proposta enviada e
 * Decidindo, a Lia insiste até o lead fechar ou dizer que não vai fechar (aí o card vai para Perdido).
 * Tempo depois da ÚLTIMA mensagem do bot sem resposta: 1, 2, 3, 4, 7, 10 e 14 dias
 * (somando: dia 1, 3, 6, 10, 17, 27 e 41). A última pergunta é "você desistiu?" e depois disso ela para.
 */
const DIA = 24 * HORA;
export const ESPERA_FOLLOWUP_MS = [1 * DIA, 2 * DIA, 3 * DIA, 4 * DIA, 7 * DIA, 10 * DIA, 14 * DIA];
export const MAX_FOLLOWUPS = ESPERA_FOLLOWUP_MS.length;

/** Colunas em que a Lia insiste. Agendamento (tem consultoria marcada), Fechado e Perdido ficam de fora. */
export const COLUNAS_COM_ACOMPANHAMENTO = ['novo', 'contatado', 'sem_resposta', 'proposta_enviada', 'decidindo'];
/** Colunas em que o lead já viu o preço: as mensagens falam do investimento e do fechamento. */
const DEPOIS_DO_PRECO = ['proposta_enviada', 'decidindo'];

/** Janela em que o bot pode mandar mensagens automáticas (horário de Brasília). */
export const JANELA_AUTOMATICA = { inicio: 8 * 60, fim: 20 * 60 };

export function horaDeBrasilia(agora = new Date()) {
  const partes = new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(agora);
  const h = Number(partes.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(partes.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

export function dentroDaJanelaAutomatica(agora = new Date()) {
  const t = horaDeBrasilia(agora);
  return t >= JANELA_AUTOMATICA.inicio && t < JANELA_AUTOMATICA.fim;
}

function saudacao(nome) {
  return nome ? `Oi, ${nome}!` : 'Oi!';
}

function nomeDe(lead, nomeContato) {
  return nomeContato || primeiroNomePessoa(lead?.nome) || '';
}

const MSG_DESISTIU = (oi) =>
  `${oi} Como não tive retorno, devo entender que você desistiu de regularizar o INSS da sua obra? Se for só falta de tempo, sem problema: é só me chamar aqui que eu retomo de onde paramos.`;

/**
 * Textos fixos, com as técnicas de negociação (Voss): rótulo ("Parece que..."), pergunta calibrada ("O que..."),
 * pergunta que convida ao "não" ("Você é contra...?"; nunca "Seria absurdo", pedido do Gabriel), auditoria de acusações, aversão à perda
 * com fatos reais (sem a CND o imóvel não averba, não vende nem financia) e, no fim, "você desistiu?".
 * Nunca: "estimativa", "análise", "confirmar", "cerca de", percentual do honorário, valores que não estão no cadastro.
 *
 * @param {object} p
 * @param {object} p.lead
 * @param {number} p.nivel    qual acompanhamento (1 a MAX_FOLLOWUPS)
 * @param {boolean} p.respondeuAntes  o lead já tinha respondido alguma vez?
 * @param {string} [p.nomeContato]
 * @param {boolean} [p.economiaApresentada]  o bot já mostrou a economia na conversa?
 */
export function montarFollowup({ lead, nivel, respondeuAntes, nomeContato = '', economiaApresentada = false }) {
  const oi = saudacao(nomeDe(lead, nomeContato));
  const economia = Number(lead?.economia_estimada) > 0 && lead?.responsavel !== 'PJ' ? formatarReaisInteiros(lead.economia_estimada) : '';
  const n = Math.min(Math.max(Number(nivel) || 1, 1), MAX_FOLLOWUPS);
  if (n === MAX_FOLLOWUPS) return MSG_DESISTIU(oi);

  if (DEPOIS_DO_PRECO.includes(lead?.status)) {
    switch (n) {
      // v81 (cliente QUENTE, já viu o honorário): o 1º lembrete (24h) já é para fechar; o 2º oferece a ligação do Gabriel.
      // v82 (kit do curso, "sumiu depois do preço"): descobrir o que pesou.
      case 1:
        return `${oi} Te mandei os valores e imagino que algo tenha pesado. Foi o valor, o momento ou ficou alguma dúvida?`;
      case 2:
        return MSG_LIGACAO(oi);
      // v85 (Modo Hard, Gabriel 09/12): silêncio depois do honorário.
      case 4:
        return `${oi} O mais caro aqui não é o valor, é continuar sem regularizar o INSS da sua obra. Seguimos?`;
      case 3:
        return `${oi} Quer que eu já te mande a lista de dados do contrato, só para você ter em mãos quando decidir?`;
      case 4:
        return `${oi} Um ponto que pesa: enquanto o INSS da obra não é regularizado, o imóvel fica sem a CND, e sem ela não dá para averbar, vender nem financiar. O que falta para você decidir?`;
      case 5:
        return `${oi} Se o que pesa é o momento do caixa: o honorário pode ser à vista, 50% no início e 50% no fim, ou no cartão em até 6x sem juros. Alguma dessas formas funciona para você?`;
      default:
        return `${oi} Parece que alguma coisa ainda está travando a sua decisão. O que precisaria acontecer para você se sentir seguro em seguir com o Gabriel?`;
    }
  }

  switch (n) {
    case 1:
      // v77 (Gabriel, 07/12): o 1º lembrete cita a economia em reais da obra do cliente.
      if (economiaApresentada && economia) return `${oi} A sua obra tem ${economia} de economia no INSS. Quer que eu te mostre como funciona?`;
      // v82 (kit do curso): nunca "viu minha mensagem?"; pergunta fácil de responder.
      if (respondeuAntes) return `${oi} Quer que eu te mande um resumo curtinho do que conversamos, para você ver quando puder?`;
      return `${oi} Sei que o dia corre. Pode responder só com sim ou não: regularizar o INSS da sua obra ainda está nos seus planos?`;
    case 2:
      return `${oi} Um ponto que pesa: sem planejamento, a Receita calcula o INSS da obra pelo pior cenário, e sem a CND o imóvel não averba, não vende nem financia. O que falta para você decidir?`;
    case 3:
      return `${oi} Parece que a correria da obra apertou a sua agenda. Quer que eu te mostre por aqui mesmo, em poucas mensagens, como a redução funciona no caso da sua obra?`;
    case 4:
      return `${oi} Pode parecer mais uma promessa de economia que não se sustenta. O Gabriel trabalha com contrato formal, tem nota 5,0 no Google e já economizou mais de 1 milhão de reais para os clientes. Você é contra eu te mostrar como isso funciona na sua obra?`;
    case 5:
      return `${oi} O que acontece com o seu imóvel se o INSS da obra ficar sem regularizar? Sem a CND ele não averba, não vende e não financia. Se fizer sentido resolver isso agora, eu te ajudo por aqui.`;
    default:
      return `${oi} Para eu não te incomodar à toa: regularizar o INSS da sua obra ainda está nos seus planos, ou já não faz sentido para você?`;
  }
}

/** v84 (kit do curso): mensagens com um tique só há 24h. Pergunta uma vez se o número está certo, antes do Perdido. */
export function msgChecarNumero({ lead, nomeContato = '' }) {
  return `${saudacao(nomeDe(lead, nomeContato))} Te mandei uma mensagem aqui, mas pode ser que não tenha chegado. Este é o melhor número para falar com você?`;
}

/** v84 (kit do curso, reativação): cliente em Perdido há mais de 6 meses recebe UMA mensagem. */
export function msgReativacao({ lead, nomeContato = '' }) {
  return `${saudacao(nomeDe(lead, nomeContato))} Estou organizando os contatos por aqui. Você ainda quer regularizar o INSS da sua obra ou posso arquivar?`;
}
export const MARCA_REATIVACAO = 'REATIVACAO: ';

/** v81: oferta da ligação do Gabriel (cliente quente travado). Ele liga a qualquer hora, assim que vê o aviso. */
export const MSG_LIGACAO = (oi) => `${oi} Quer que o Gabriel te ligue rapidinho para tirar suas dúvidas?`;

/** v81: o dia que a pessoa combinou ("vou pensar" com dia marcado). v82: se foi combinado há mais de 20 dias ("mais pra frente"), reativação. */
export function msgRetornoCombinado({ lead, nomeContato = '', combinadoHaDias = 0 }) {
  const oi = saudacao(nomeDe(lead, nomeContato));
  if (combinadoHaDias > 20) return `${oi} Como combinamos, estou te procurando agora. Faz um tempo que conversamos sobre o INSS da sua obra: regularizar ainda está nos seus planos?`;
  return `${oi} Como combinamos, estou passando para retomar a regularização da sua obra. Ficou alguma dúvida que eu possa tirar agora?`;
}

/** v82 (kit do curso): "vou pensar" sem dia marcado. O 1º lembrete, no dia seguinte, pergunta o que ficou em dúvida. */
export const REGEX_VOU_PENSAR = /\b(?:vou|preciso|deixa eu|deixe eu|vou dar uma|quero)\s+(?:pensar|analisar|ver com calma)\b/i;
export function msgVouPensar({ lead, nomeContato = '' }) {
  return `${saudacao(nomeDe(lead, nomeContato))} Conseguiu pensar sobre a regularização da sua obra? Qual ponto mais te deixou em dúvida?`;
}

/** v81: depois do contrato fechado, uma mensagem só pedindo indicação (programa de parceiros). */
export function msgIndicacao({ lead, nomeContato = '' }) {
  return `${saudacao(nomeDe(lead, nomeContato))} Fico feliz que deu certo! Conhece mais alguém construindo que precise regularizar o INSS da obra?`;
}

/**
 * v81: o retorno combinado já está na hora? `retorno` = { data: 'AAAA-MM-DD', periodo }.
 * 'espera' = ainda não chegou o dia (nenhum lembrete sai); 'agora' = manda hoje; null = sem retorno válido.
 */
export function situacaoDoRetorno(retorno, agora = new Date()) {
  const data = String(retorno?.data || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return null;
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(agora);
  if (hoje < data) return 'espera';
  if (hoje === data) {
    const t = horaDeBrasilia(agora);
    if (retorno.periodo === 'tarde' && t < 13 * 60) return 'espera';
    if (t < 9 * 60) return 'espera';
  }
  return 'agora';
}

/** Níveis em que a Lia pergunta direto se a pessoa desistiu (mensagem pronta, sem gastar crédito). */
export const NIVEIS_DESISTIU = [3, MAX_FOLLOWUPS];

export function msgDesistiuCurta({ lead, nomeContato = '' }) {
  return `${saudacao(nomeDe(lead, nomeContato))} Você desistiu de regularizar o INSS da sua obra?`;
}

/** Quem fala no histórico, para o modelo que escreve o lembrete. */
const QUEM = { lead: 'CLIENTE', bot: 'LIA', humano: 'GABRIEL' };

/**
 * Instruções para a Lia escrever o lembrete a partir da conversa (pedido do Gabriel, 30/11/2026: o lembrete pronto "Ficou alguma
 * dúvida?" tinha 9% de resposta). Ela retoma o assunto em que a conversa parou e termina com UMA pergunta ligada a ele.
 * Se a pessoa já disse que só estava pesquisando, que não tem obra, que foi engano ou que não quer, a resposta é só "PARAR".
 */
export function instrucoesDoAcompanhamento({ lead, nivel, nomeContato = '', assistente = 'Lia', casos = '' }) {
  const nome = nomeDe(lead, nomeContato);
  return [
    `Você é ${assistente}, assistente do Gabriel Zaneloti, especialista em redução de INSS de obra, conversando pelo WhatsApp.`,
    `O cliente parou de responder. Este é o lembrete número ${nivel}. Escreva UMA mensagem curta (no máximo 2 frases, sem lista), começando com "${nome ? `Oi, ${nome}!` : 'Oi!'}".`,
    'A mensagem tem de ser PERTINENTE ao que foi conversado: retome o ponto exato em que a conversa parou (a última pergunta sem resposta, um documento que ficou de mandar, o financiamento, a averbação, a venda, o prazo, a obra que vai começar, a economia que a simulação mostrou) e termine com UMA pergunta fácil de responder sobre esse ponto.',
    'Se o Gabriel (GABRIEL) já tiver conversado, continue coerente com o que ele disse, falando dele na terceira pessoa.',
    'CADA LEMBRETE TRAZ ALGO NOVO (kit do curso): um ângulo diferente, uma dica útil (ex.: sem a CND o imóvel não averba, não vende nem financia), um caso real da lista CASOS REAIS (só mês e porcentagem, se houver) ou uma pergunta mais fácil de responder (sim ou não). Nunca "sumiu?", "viu minha mensagem?", "está aí?" nem repetir o lembrete anterior.',
    'TEMPERATURA: se a LIA já disse o honorário ou o cliente perguntou de parcela, prazo ou como paga (cliente QUENTE), o lembrete é para fechar: pergunte se pode mandar o que precisa para o contrato, ou ofereça que o Gabriel ligue rapidinho para tirar as dúvidas. Se o cliente conversou mas ainda não viu o honorário (MORNO), tire a dúvida que ficou e puxe o próximo passo (por exemplo, mostrar como funciona). Senão, retome o ponto em que parou.',
    'A simulação já é o resultado COM planejamento: ela JÁ usa o Fator de Ajuste com o INSS dos autônomos. Nunca pergunte se a pessoa teve pedreiro, pintor ou eletricista, nunca fale de autônomos ou do Fator de Ajuste como forma de aumentar a economia e nunca prometa economia maior que a da simulação.',
    'Proibido: "Seria absurdo"; "acho que"; "talvez"; "concordo"; "custo"; "pacote"; "desconto"; "e aí, decidiu?"; "qualquer coisa estou à disposição"; "última chance"; "Ficou alguma dúvida sobre o que conversamos"; "Um ponto que pesa"; cobrança ou culpa ("algum retorno", "não custa nada responder", "preciso de um retorno"); as palavras "estimativa", "cerca de", "aproximado", "análise", "analisar", "confirmar"; valor em reais que não esteja na conversa; honorário, se ainda não foi dito na conversa; repetir uma pergunta já feita com as mesmas palavras; prometer resultado.',
    'Se o CLIENTE já disse que só estava pesquisando, que não tem obra, que o número está errado, que já resolveu com outra pessoa ou que não quer seguir, responda só a palavra PARAR seguida do motivo em poucas palavras.',
    'Responda só com o texto da mensagem (ou PARAR ...), sem aspas e sem explicação.',
    ...(casos ? [`CASOS REAIS (sem nomes; cite só o mês e a porcentagem, nunca valor em reais; prefira o MAIS PARECIDO):\n${casos}`] : []),
  ].join('\n');
}

export function historicoParaAcompanhamento(historico, max = 30) {
  return historico
    .slice(-max)
    .map((m) => `${QUEM[m.direcao] || 'LIA'}: ${String(m.texto || '').replace(/\s+/g, ' ').slice(0, 600)}`)
    .join('\n');
}

/**
 * Obra que ainda vai começar (início daqui a mais de 30 dias): depois de 2 lembretes, o próximo só sai 15 dias antes do início.
 * @returns {boolean} true = segura o lembrete por enquanto
 */
export function segurarAteOInicio({ lead, nivelAtual = 0, agora = Date.now() }) {
  if (nivelAtual < 2) return false;
  const ini = Date.parse(String(lead?.data_inicio || '').slice(0, 10));
  if (!Number.isFinite(ini)) return false;
  return ini - agora > 15 * DIA;
}

/**
 * Qual acompanhamento está na hora de sair? (null = nenhum)
 * @param {object} p
 * @param {number} p.nivelAtual         acompanhamentos já enviados desde a última resposta do lead
 * @param {string} p.ultimaDirecao      direção da última mensagem da conversa ('bot' | 'lead' | 'humano')
 * @param {string|number|Date} p.ultimaEm   quando foi a última mensagem
 */
export function proximoFollowup({ nivelAtual = 0, ultimaDirecao, ultimaEm, agora = Date.now() }) {
  // O lead está esperando resposta: quem responde é a Lia, não o lembrete. Se a Lia OU o Gabriel falou por último, conta o silêncio
  // (v61, Gabriel 01/12: conversa devolvida em que ele falou por último também recebe acompanhamento).
  if (ultimaDirecao !== 'bot' && ultimaDirecao !== 'humano') return null;
  if (nivelAtual >= MAX_FOLLOWUPS) return null;
  const t = new Date(ultimaEm).getTime();
  if (!Number.isFinite(t)) return null;
  return agora - t >= ESPERA_FOLLOWUP_MS[nivelAtual] ? nivelAtual + 1 : null;
}

// ------------------------------------------------------------------------- consultoria

function partesData(data) {
  const f = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = {};
  for (const p of f.formatToParts(data)) o[p.type] = p.value;
  return o;
}

function chaveDia(data) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(data); // AAAA-MM-DD
}

export function horaCurta(data) {
  const p = partesData(data);
  return p.minute === '00' ? `${Number(p.hour)}h` : `${Number(p.hour)}h${p.minute}`;
}

/** "hoje às 12h", "amanhã às 12h" ou "sábado, 24/10, às 12h" (horário de Brasília). */
export function descreverQuando(inicio, agora = new Date()) {
  const d = new Date(inicio);
  const dia = chaveDia(d);
  if (dia === chaveDia(agora)) return `hoje às ${horaCurta(d)}`;
  if (dia === chaveDia(new Date(agora.getTime() + 24 * HORA))) return `amanhã às ${horaCurta(d)}`;
  const p = partesData(d);
  return `${p.weekday}, ${p.day}/${p.month}, às ${horaCurta(d)}`;
}

const DADOS_CONTRATO_PF = 'nome completo, CPF, endereço e e-mail';

/** Marcas que o CRM grava nas observações do agendamento quando o Gabriel marca a call à mão (api/agendar-manual.js). */
export const MARCA_CALL_MANUAL = '[Call online marcada no CRM]';
export const MARCA_AVISAR_CLIENTE = '[Avisar o cliente]';

/** Dados da call marcada à mão no CRM, lidos das observações do agendamento. null = agendamento do site. */
export function callManual(observacoes) {
  const texto = String(observacoes || '');
  if (!texto.includes(MARCA_CALL_MANUAL)) return null;
  const link = texto.match(/Link da call:\s*(https?:\/\/\S+)/i)?.[1] || '';
  return { link, avisar: texto.includes(MARCA_AVISAR_CLIENTE) };
}

/**
 * @param {'marcada'|'24h'|'1h'|'pos'|'faltou'} tipo
 * @param {{link?: string}|null} [call] call online marcada à mão no CRM (muda o texto e leva o link)
 */
export function montarMensagemConsultoria({ tipo, lead, inicio, nomeContato = '', agora = new Date(), call = null }) {
  const oi = saudacao(nomeDe(lead, nomeContato));
  if (call) {
    const comoEntrar = call.link ? ` O link para entrar é este: ${call.link}` : ' No horário, o Gabriel te chama por aqui.';
    if (tipo === 'marcada') {
      return `${oi} Deixei marcada a sua call online com o Gabriel ${descreverQuando(inicio, agora)} (horário de Brasília).${comoEntrar} Se tiver qualquer imprevisto, me avisa por aqui que eu remarco.`;
    }
    if (tipo === '24h') {
      return `${oi} Passando para lembrar da sua call online com o Gabriel ${descreverQuando(inicio, agora)} (horário de Brasília).${comoEntrar} Se tiver qualquer imprevisto, me avisa por aqui que eu remarco.`;
    }
    if (tipo === '1h') {
      return `${oi} Daqui a pouco, às ${horaCurta(new Date(inicio))}, é a sua call online com o Gabriel.${comoEntrar}`;
    }
  }
  if (tipo === '24h') {
    return `${oi} Passando para lembrar da nossa consultoria gratuita ${descreverQuando(inicio, agora)} (horário de Brasília). Se puder, deixe à mão o alvará, o projeto e o habite-se, se já tiver: ajuda a gente a avançar mais rápido. Se tiver qualquer imprevisto, me avisa por aqui que eu remarco.`;
  }
  if (tipo === '1h') {
    return `${oi} Daqui a pouco, às ${horaCurta(new Date(inicio))}, é a nossa consultoria gratuita. Se precisar de qualquer coisa ou não conseguir participar, me avisa por aqui.`;
  }
  if (tipo === 'pos') {
    const dados = lead?.responsavel === 'PJ'
      ? 'é só me avisar que eu peço os dados para preparar o contrato'
      : `é só me enviar ${DADOS_CONTRATO_PF}`;
    return `${oi} Foi um prazer conversar com você. Ficou alguma dúvida sobre o que o Gabriel explicou? Se quiser seguir com a regularização, já deixo o contrato pronto: ${dados}.`;
  }
  return `${oi} Vi que não conseguimos nos falar na consultoria. Imprevistos acontecem! Quer que eu veja um novo horário para você?`;
}

/**
 * Qual mensagem da consultoria está na hora de sair para este agendamento? (null = nenhuma)
 * Cada tipo sai no máximo uma vez (o chamador guarda o que já foi enviado).
 */
export function lembreteDevido({ status, inicio, fim, criadoEm, agora = Date.now(), call = null }) {
  const ini = new Date(inicio).getTime();
  const fi = new Date(fim).getTime();
  if (!Number.isFinite(ini) || !Number.isFinite(fi)) return [];
  const devidos = [];
  if (status === 'agendado') {
    const falta = ini - agora;
    // Call marcada à mão no CRM com "avisar o cliente": a Lia manda a confirmação uma vez (até 24h depois de marcada).
    if (call?.avisar && falta > 5 * 60 * 1000 && agora - new Date(criadoEm).getTime() <= 24 * HORA) devidos.push('marcada');
    const recente = agora - new Date(criadoEm).getTime() < 12 * HORA; // acabou de marcar: a confirmação já serve
    if (falta > 3 * HORA && falta <= 24 * HORA && !recente) devidos.push('24h');
    if (falta > 5 * 60 * 1000 && falta <= 75 * 60 * 1000) devidos.push('1h');
  }
  if (status === 'realizado' && agora >= fi + 20 * 60 * 1000 && agora <= fi + 48 * HORA) devidos.push('pos');
  if (status === 'nao_compareceu' && agora >= ini && agora <= fi + 48 * HORA) devidos.push('faltou');
  return devidos;
}
