/** Funções pequenas usadas em vários arquivos. */

export const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

export const aleatorio = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

export function soDigitos(valor) {
  return String(valor ?? '').replace(/\D/g, '');
}

/**
 * Normaliza o telefone do lead para o formato 55 + DDD + número (só dígitos).
 * O campo do site pede DDD + número; se já vier com 55, mantém.
 * Retorna null se não parecer um celular/fixo brasileiro válido.
 */
export function normalizarTelefoneBR(valor) {
  let d = soDigitos(valor);
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return null;
  const ddd = Number(d.slice(0, 2));
  if (ddd < 11 || ddd > 99) return null;
  return `55${d}`;
}

export function primeiroNome(nome) {
  const first = String(nome ?? '').trim().split(/\s+/)[0] || '';
  if (!first) return '';
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

const SEM_ACENTO = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Palavras que indicam empresa/organização (e não o nome de uma pessoa).
const PALAVRAS_DE_EMPRESA = new Set(
  (
    'ltda ltd me mei epp eireli sa cia companhia construtora construtoras construcao construcoes engenharia empreendimentos empreendimento ' +
    'incorporadora incorporacoes imobiliaria imoveis comercio servicos servico industria industrias grupo holding associacao condominio ' +
    'instituto clinica escritorio arquitetura projetos reformas obras engenheiros arquitetos consultoria assessoria agro transportes ' +
    'transportadora locacao empreiteira sociedade fundacao igreja prefeitura loja mercado supermercado hotel pousada restaurante ' +
    'distribuidora comercial materiais concreto madeireira marmoraria metalurgica tecnologia solucoes sistemas participacoes patrimonial ' +
    'construtech tech investimentos gestao negocios importadora exportadora cooperativa sindicato ong'
  ).split(' ')
);

/** O texto digitado no cadastro parece o nome de uma pessoa (e não uma empresa, sigla ou vazio)? */
export function nomeParecePessoa(nome) {
  const bruto = String(nome ?? '').trim();
  if (!bruto) return false;
  if (/[0-9@&/\\_]/.test(bruto)) return false;
  const tokens = SEM_ACENTO(bruto).split(/[^a-z]+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 6) return false;
  if (tokens.some((t) => PALAVRAS_DE_EMPRESA.has(t))) return false;
  if (tokens.length === 1 && tokens[0].length <= 3) return false; // sigla, ex.: "JMX"
  return true;
}

/** Primeiro nome só quando o cadastro parece um nome de pessoa; caso contrário, vazio. */
export function primeiroNomePessoa(nome) {
  return nomeParecePessoa(nome) ? primeiroNome(nome) : '';
}

/** Limpa o nome que a pessoa informou no WhatsApp ("me chama de joão" → "João"). Vazio se não parecer um nome. */
export function limparNomeInformado(nome) {
  let t = String(nome ?? '').trim().replace(/^(me chamo|meu nome é|meu nome e|sou o|sou a|pode me chamar de|me chama de|aqui é o|aqui é a|aqui é)\s+/i, '');
  t = t.replace(/[.!,;:]+$/g, '').trim();
  if (!t || t.length > 40 || /[0-9@/\\_]/.test(t)) return '';
  const partes = t.split(/\s+/);
  if (partes.length > 3) return '';
  return partes.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ');
}

export function formatarReaisInteiros(valor) {
  return Number(valor).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

export function formatarArea(valor) {
  return `${Number(valor).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m²`;
}

export function dataHoraBR(iso) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** Mesma regra do site (notify-lead.js): quando a obra começou antes de 2021, o cálculo é pelo GFIP. */
export function regimeApuracao(dataInicio) {
  if (!dataInicio) return 'esocial';
  if (dataInicio >= '2021-10-01') return 'esocial';
  if (dataInicio >= '2021-01-01') return 'esocial_ajustado';
  return 'gfip_anterior_2021';
}

// --- Honorários -------------------------------------------------------------
export const HONORARIO_PERCENTUAL = 0.12;
export const HONORARIO_MINIMO_PF = 800;
export const HONORARIO_BASE_PJ = 1000;

/**
 * Honorário do Gabriel calculado em código (o modelo nunca faz essa conta):
 *  - Pessoa física: 12% da economia estimada pela calculadora; se der menos de R$ 800, fica R$ 800.
 *  - Pessoa jurídica: R$ 1.000 mais 12% sobre a economia que for conseguida (confirmada só na análise).
 */
export function calcularHonorario(lead) {
  if (lead?.responsavel === 'PJ') return { tipo: 'PJ', base: HONORARIO_BASE_PJ };
  const eco = lead?.economia_estimada;
  if (eco === null || eco === undefined || eco === '' || !Number.isFinite(Number(eco))) {
    return { tipo: 'PF', economiaConhecida: false, minimoAplicado: false };
  }
  const bruto = Number(eco) * HONORARIO_PERCENTUAL;
  // Atenção: o bot NUNCA diz quanto "sobra" para a pessoa depois do honorário (a conta líquida é implícita).
  if (bruto < HONORARIO_MINIMO_PF) {
    return { tipo: 'PF', economiaConhecida: true, valor: HONORARIO_MINIMO_PF, doze: Math.round(bruto), minimoAplicado: true };
  }
  return { tipo: 'PF', economiaConhecida: true, valor: Math.round(bruto), minimoAplicado: false };
}

/**
 * Pergunta objetiva (sim ou não) que fecha a conversa depois do honorário. Não é pergunta aberta: a resposta
 * esperada é "sim" (e aí o bot envia a lista de dados do contrato) ou uma objeção.
 */
/**
 * Pergunta depois do honorário. v78 (Gabriel, 07/12: "já sai perguntando se pode mandar o contrato"): primeiro ela quer saber
 * como o investimento ficou para a pessoa; a lista de dados do contrato só vai quando a pessoa mostra que quer seguir.
 */
// v81 (curso Máquina de Vendas, Gabriel 09/12): depois do honorário, uma pergunta só, curta.
export const PERGUNTA_FECHAMENTO = 'Ficou alguma dúvida?';
/** Oferta da lista de dados: só quando a pessoa já disse que quer seguir (ou perguntou como contratar). */
export const OFERTA_LISTA = 'Posso te passar a lista de dados para já preparar o seu contrato?';

const FORMAS_PAGAMENTO = 'Você pode pagar à vista, 50% no início e 50% no fim, ou no cartão em até 6x sem juros.';

/**
 * Mensagem pronta do investimento (honorário + formas de pagamento + pergunta de fechamento), com os valores calculados
 * pelo sistema. Vai quando a pessoa pede o investimento e a resposta do modelo não traz o honorário (bug de 27/11/2026:
 * a Lia explicou o serviço de novo em vez de mostrar o preço).
 */
/** v81: prazo real do valor do honorário (Gabriel, 09/12: 1 semana). "dd/mm" do dia em que o valor deixa de valer. */
export const DIAS_PRAZO_HONORARIO = 7;
export function prazoDoHonorario(apresentadoEm = Date.now()) {
  const t = new Date(apresentadoEm).getTime();
  const fim = new Date((Number.isFinite(t) ? t : Date.now()) + DIAS_PRAZO_HONORARIO * 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(fim);
}

/** v81 (ancoragem): antes do honorário, uma frase com os 3 ganhos da pessoa. */
export function recapituloDosGanhos(lead) {
  const h = calcularHonorario(lead || {});
  const eco = h.tipo === 'PF' && h.economiaConhecida && Number(lead?.economia_estimada) > 0 ? formatarReaisInteiros(lead.economia_estimada) : '';
  return eco
    ? `Recapitulando: você deixa de pagar ${eco} de INSS, sai com a obra regularizada, com a CND para averbar, vender ou financiar, e não precisa correr atrás de nada, o Gabriel cuida de tudo.`
    : 'Recapitulando: você paga só o INSS que a normativa exige, sai com a obra regularizada, com a CND para averbar, vender ou financiar, e não precisa correr atrás de nada, o Gabriel cuida de tudo.';
}

/**
 * v94 (Gabriel, 11/12): honorário de OBRA EM ANDAMENTO (pessoa física). O total é o mesmo (12% da economia, mínimo R$ 800),
 * mas é pago por mês, nos meses que faltam da obra depois da assinatura, com parcela mínima de R$ 200 (se a divisão der
 * menos, são menos parcelas de R$ 200). Quando as parcelas acabam e ainda há guia para emitir (meses que faltam ou atraso
 * da obra), cobra R$ 100 por mês de guia. Ex.: R$ 800 em 10 meses = 4x R$ 200 + 6x R$ 100; R$ 3.600 em 12 meses = 12x R$ 300.
 */
export const PARCELA_MINIMA_ANDAMENTO = 200;
export const GUIA_MENSAL = 100;

/** Meses do mês seguinte ao de hoje até o mês do fim da obra (inclusive). Mínimo 1. null sem data de fim. */
export function mesesQueFaltam(dataFim, hoje = new Date().toISOString().slice(0, 10)) {
  const m = String(dataFim || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return null;
  const h = String(hoje).match(/^(\d{4})-(\d{2})/);
  const n = (Number(m[1]) * 12 + Number(m[2])) - (Number(h[1]) * 12 + Number(h[2]));
  return Math.max(1, n);
}

export function planoAndamento(lead, hoje = new Date().toISOString().slice(0, 10)) {
  if (lead?.responsavel === 'PJ' || !obraEmAndamento(lead, hoje)) return null;
  const h = calcularHonorario(lead);
  const meses = mesesQueFaltam(lead?.data_fim, hoje);
  if (!h.economiaConhecida || !meses) return { generico: true };
  const total = h.valor;
  const parcelas = Math.max(1, Math.min(meses, Math.floor(total / PARCELA_MINIMA_ANDAMENTO)));
  const valor = Math.round(total / parcelas);
  const [ano, mes] = String(lead.data_fim).split('-');
  return { generico: false, total, meses, parcelas, valor, mesesSoGuia: meses - parcelas, fim: `${mes}/${ano}` };
}

/**
 * Frase do pagamento para obra em andamento (substitui à vista / 50-50 / cartão). Gabriel (11/12): na conversa só as
 * parcelas; a regra dos R$ 100 por mês de guia depois das parcelas (e no atraso) fica só no contrato, para não confundir.
 */
export function textoPlanoAndamento(p) {
  if (!p) return '';
  if (p.generico) return 'Como a obra está em andamento, o honorário é pago em parcelas mensais que acompanham a obra.';
  if (p.parcelas === 1) return 'Como a obra está em andamento, o honorário é pago na assinatura do contrato.';
  return `Como a obra está em andamento, o pagamento acompanha a obra: ${p.parcelas}x de ${formatarReaisInteiros(p.valor)}, uma por mês a partir da assinatura.`;
}

/** Valores em reais que o plano de obra em andamento pode citar (a trava de valores precisa conhecer). */
export function valoresDoPlanoAndamento(lead) {
  const p = planoAndamento(lead);
  if (!p) return [];
  return p.generico ? [] : [p.valor];
}

export function mensagemInvestimento(lead, { externo = false, prazo = '' } = {}) {
  const cobre = 'e cobre o processo inteiro, do cadastro no CNO até a certidão';
  const h = calcularHonorario(lead);
  let frase;
  if (externo) {
    frase = `O honorário do Gabriel é de 12% sobre a economia conseguida (para empresa, ${formatarReaisInteiros(HONORARIO_BASE_PJ)} mais 12% sobre a economia), ${cobre}.`;
  } else if (h.tipo === 'PJ') {
    frase = `O honorário é de ${formatarReaisInteiros(h.base)} mais 12% sobre a economia conseguida com as frentes de redução, ${cobre}.`;
  } else if (h.economiaConhecida && h.minimoAplicado) {
    frase = `O honorário é de ${formatarReaisInteiros(h.valor)} ${cobre}.`;
  } else if (h.economiaConhecida) {
    frase = `O honorário é de ${formatarReaisInteiros(h.valor)}, que são 12% sobre a economia de ${formatarReaisInteiros(lead.economia_estimada)}, ${cobre}.`;
  } else {
    frase = `O honorário é de 12% sobre a economia conseguida (se der menos de ${formatarReaisInteiros(HONORARIO_MINIMO_PF)}, fica em ${formatarReaisInteiros(HONORARIO_MINIMO_PF)}), ${cobre}.`;
  }
  const recap = externo ? '' : `${recapituloDosGanhos(lead)} `;
  const segura = prazo ? ` Consigo manter esse valor até ${prazo}.` : '';
  const plano = !externo ? planoAndamento(lead) : null;
  const pagamento = plano ? textoPlanoAndamento(plano) : FORMAS_PAGAMENTO;
  return `${recap}${frase} ${pagamento}${segura}\n\n${PERGUNTA_FECHAMENTO}`;
}

/**
 * Dados que o Gabriel precisa para preparar o contrato. Para mudar a lista, edite só aqui.
 */
export const DADOS_CONTRATO_PF = ['Nome completo', 'CPF', 'Endereço completo', 'E-mail'];
export const DADOS_CONTRATO_PJ = ['Razão social', 'CNPJ', 'Endereço completo da empresa', 'Nome e CPF do representante que assina', 'E-mail'];

/** Mensagem pronta com a lista de dados do contrato (enviada quando a pessoa aceita seguir). */
export function mensagemDadosContrato(lead) {
  const lista = lead?.responsavel === 'PJ' ? DADOS_CONTRATO_PJ : DADOS_CONTRATO_PF;
  // Sem linha em branco: sai como UMA mensagem só no WhatsApp.
  return `Perfeito! Para o Gabriel preparar o seu contrato, me envie por aqui:\n${lista.map((d) => `• ${d}`).join('\n')}\nAssim que eu receber, já encaminho para ele.`;
}

/**
 * Honorário (em R$) ACIMA do qual o lead é "de valor alto": o objetivo da conversa é agendar a consultoria com o Gabriel
 * (e o preço só entra se a pessoa perguntar). Até esse valor (inclusive), o bot explica os números e só no fim fala do honorário.
 */
export const HONORARIO_ALTO_PADRAO = 1300;

/** Pessoa física com honorário ACIMA de R$ 1.300 (ex.: R$ 5.725 de honorário sobre R$ 47.705 de economia). Empresa não entra: a economia dela não é conhecida. */
export function leadValorAlto(lead, config = {}) {
  const limite = Number.isFinite(Number(config?.honorarioAlto)) && Number(config.honorarioAlto) > 0 ? Number(config.honorarioAlto) : HONORARIO_ALTO_PADRAO;
  const h = calcularHonorario(lead);
  return h.tipo === 'PF' && h.economiaConhecida === true && Number(h.valor) > limite;
}

/**
 * Chamada ao Claude com o "pensamento" desligado: num bot de WhatsApp ele só gasta tokens (e tempo) e,
 * com limite curto de resposta, chegou a cortar mensagens no meio da frase. Se a API recusar o parâmetro,
 * tenta de novo sem ele e passa a chamar sempre sem.
 */
export function criarChamador(anthropic, log = console) {
  let comParametro = true;
  return async function chamar(params) {
    if (comParametro) {
      try {
        return await anthropic.messages.create({ ...params, thinking: { type: 'disabled' } });
      } catch (e) {
        if (e?.status === 400 && /thinking/i.test(String(e?.message))) {
          comParametro = false;
          log.warn('[claude] a API não aceitou desligar o pensamento; seguindo sem esse parâmetro.');
        } else {
          throw e;
        }
      }
    }
    return anthropic.messages.create(params);
  };
}

/**
 * A obra ainda está em andamento (ou vai começar)? Nesse caso NÃO existe parcelamento: o INSS é pago mês a mês, conforme a obra avança.
 * O parcelamento só vale para o saldo de meses já em atraso (obra concluída ou competências vencidas).
 * Usa a situação (em_construcao / iniciar_em_breve / concluida...; a simulação feita pelo bot grava em_construcao) e, na falta dela, só considera em andamento se a data de término for futura.
 */
export function obraEmAndamento(lead, hoje = new Date().toISOString().slice(0, 10)) {
  const situacao = String(lead?.situacao || '');
  if (/^(em_construcao|iniciar_em_breve)$/.test(situacao)) return true;
  if (/^(concluida|construida)/.test(situacao)) return false;
  const fim = String(lead?.data_fim || '').slice(0, 7);
  return Boolean(fim && fim >= hoje.slice(0, 7));
}
