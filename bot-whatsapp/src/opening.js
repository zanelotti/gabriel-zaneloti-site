/**
 * Primeira mensagem enviada ao lead (a mesma lógica do aviso por e-mail do site,
 * em notify-lead.js), com uma diferença deliberada: o bot se apresenta pelo nome
 * (ASSISTENTE_NOME) como assistente do Gabriel, e não como se fosse o próprio Gabriel.
 *
 * IMPORTANTE: o site NÃO mostra mais o resultado do cálculo ao visitante. Por isso a abertura NÃO cita nenhum valor
 * (INSS, economia, honorário). Ela NUNCA pede para a pessoa confirmar os dados (pedido do Gabriel, 29/11: o cliente já mandou os dados,
 * perguntar de novo é esquisito). Quando há simulação com economia, o PDF vai logo depois da abertura (bot.js).
 *
 * Regras de conteúdo (alinhadas com o Gabriel): nada de "só paga se economizar",
 * sem mencionar honorários na abertura, e sem as palavras "legal", "direito" ou "advogado"
 * (nem "jurídico" fora de "pessoa jurídica").
 */
import { montarAberturaEbook, ehLeadExterno } from './origem.js';
import { formatarArea, leadValorAlto, obraEmAndamento, primeiroNomePessoa, regimeApuracao } from './util.js';
import { precisaExplicarNumeros } from './guards.js';

/** "2023-03-01" -> "03/2023" */
function mesAno(iso) {
  const m = /^(\d{4})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[2]}/${m[1]}` : '';
}

/**
 * A ÚNICA pergunta de diagnóstico (passo 2 da estratégia de venda), que já leva ao contrato.
 * Obra em andamento ou que vai começar: CNO. Obra concluída: para que ela precisa da CND.
 */
export function perguntaDaObra(lead) {
  return obraEmAndamento(lead) ? 'A obra já tem CNO aberto ou ainda vai abrir?' : 'Você vai precisar da CND para averbar a obra, vender ou financiar o imóvel?';
}

/** Fecho da abertura: nunca pede confirmação do que a pessoa já informou. Só pede a metragem/prazo se eles NÃO vieram. */
function fechoDaAbertura(lead) {
  const area = Number(lead.area_principal) + (Number(lead.area_piscina) > 0 ? Number(lead.area_piscina) : 0);
  const inicio = mesAno(lead.data_inicio);
  if (Number.isFinite(area) && area > 0 && inicio) return perguntaDaObra(lead);
  return 'Para fazer a sua simulação, me passa a metragem da obra e o prazo (mês e ano de início e de término)?';
}

export function montarAbertura(lead, nomeAssistente = 'Lia', config = {}) {
  // Quem baixou o e-book (sem simulação): abertura própria, sem números.
  if (ehLeadExterno(lead)) return montarAberturaEbook({ nome: primeiroNomePessoa(lead.nome), assistente: nomeAssistente });
  const isPJ = lead.responsavel === 'PJ';
  const primeiro = primeiroNomePessoa(lead.nome); // empresa/sigla/vazio: abre sem nome (a assistente pergunta depois)
  const saudacao = primeiro
    ? `Oi, ${primeiro}, tudo bem? Aqui é ${nomeAssistente}, assistente do Gabriel Zaneloti, especialista em regularização de INSS de obra.`
    : `Oi, tudo bem? Aqui é ${nomeAssistente}, assistente do Gabriel Zaneloti, especialista em regularização de INSS de obra.`;

  // A área da obra na mensagem é a soma da área principal com a complementar (piscina, garagem coberta etc.).
  const complementar = Number(lead.area_piscina);
  const area = Number(lead.area_principal) + (Number.isFinite(complementar) && complementar > 0 ? complementar : 0);
  const obra = Number.isFinite(area) && area > 0 ? `da obra de ${formatarArea(area)}` : 'da sua obra';

  const gfipAnterior = !isPJ && regimeApuracao(lead.data_inicio) === 'gfip_anterior_2021';
  const semCalculo = !isPJ && (lead.inss_estimado === null || lead.inss_estimado === undefined);
  const valorAlto = leadValorAlto(lead, config);

  // Com economia calculada: a abertura avisa que a simulação está pronta. Sem pedir confirmação de dados (Gabriel, 29/11).
  // Padrão (Gabriel, 01/12): pergunta se pode mandar e o PDF vai na 1ª resposta. Com pdfNaAbertura ligado, o PDF vai na hora (bot.js).
  const comNumeros = precisaExplicarNumeros(lead);
  const fecho = comNumeros
    ? config?.pdfNaAbertura === true
      ? 'Já preparei a sua simulação e vou te mandar agora em PDF.'
      : 'Já preparei a sua simulação. Posso te mandar por aqui?'
    : fechoDaAbertura(lead);

  let variante;
  let corpo;

  if (isPJ) {
    variante = 'PJ';
    corpo = `Recebi os dados da obra da sua empresa pelo site. Para obra em nome de empresa o caminho de redução é outro, e eu te explico como funciona. ${fecho}`;
  } else if (gfipAnterior) {
    variante = 'Obra antes de 10/2021';
    corpo = `Recebi os dados ${obra} pelo site. Obra iniciada antes de 2021 tem um cálculo diferente, com regras próprias de redução. ${fecho}`;
  } else if (semCalculo) {
    variante = 'Sem estimativa automática';
    corpo = `Recebi os dados ${obra} pelo site. ${fecho}`;
  } else {
    variante = valorAlto ? 'Valor alto' : 'Padrão';
    corpo = `Recebi os dados da sua obra pelo site. ${fecho}`;
  }

  return { variante, texto: `${saudacao} ${corpo}` };
}
